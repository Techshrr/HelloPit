import crypto from "node:crypto";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import { maskEmailForDisplay, normalizeEmailAddress } from "@/modules/identity/pending";
import { generateInviteCode, hashInviteCode } from "@/modules/invites";
import { enqueueMailJob } from "@/modules/mail";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";
import { normalizePage, withPgTransaction, writeAdminAudit } from "./guard";

export interface AdminInviteItemDto {
  id: string;
  creatorId: string;
  creatorUsername: string | null;
  status: "active" | "used" | "revoked" | "expired";
  maxUses: number;
  usedCount: number;
  emailBound: boolean;
  batchId: string | null;
  expiresAt: string;
  createdAt: string;
}

export async function listAdminInvites(params: {
  actor: AuthActor;
  status?: "active" | "used" | "revoked" | "expired";
  page?: number;
  pageSize?: number;
  now?: Date;
}): Promise<{
  items: AdminInviteItemDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const now = params.now ?? new Date();
  const pool = getAppPool();

  const conditions: string[] = [];
  const values: unknown[] = [now];
  if (params.status === "revoked") {
    conditions.push(`i."status" = 'revoked'`);
  } else if (params.status === "used") {
    conditions.push(`i."status" <> 'revoked' AND (i."used_count" >= i."max_uses" OR i."status" = 'used')`);
  } else if (params.status === "expired") {
    conditions.push(`i."status" = 'active' AND i."used_count" < i."max_uses" AND i."expires_at" <= $1`);
  } else if (params.status === "active") {
    conditions.push(`i."status" = 'active' AND i."used_count" < i."max_uses" AND i."expires_at" > $1`);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM "invites" i ${whereSql}`, values),
    pool.query<{
      id: string;
      creator_id: string;
      creator_username: string | null;
      status: string;
      max_uses: number;
      used_count: number;
      email_hash: string | null;
      batch_id: string | null;
      expires_at: Date;
      created_at: Date;
    }>(
      `SELECT
         i."id"::text,
         i."creator_id"::text,
         u."username" AS creator_username,
         i."status",
         i."max_uses",
         i."used_count",
         i."email_hash",
         i."batch_id",
         i."expires_at",
         i."created_at"
       FROM "invites" i
       LEFT JOIN "users" u ON u."id" = i."creator_id"
       ${whereSql}
       ORDER BY i."created_at" DESC, i."id" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AdminInviteItemDto[] = rowsRes.rows.slice(0, pageSize).map((r) => {
    let computedStatus: AdminInviteItemDto["status"] = "active";
    if (r.status === "revoked") computedStatus = "revoked";
    else if (r.used_count >= r.max_uses || r.status === "used") computedStatus = "used";
    else if (r.expires_at.getTime() <= now.getTime()) computedStatus = "expired";
    return {
      id: r.id,
      creatorId: r.creator_id,
      creatorUsername: r.creator_username,
      status: computedStatus,
      maxUses: r.max_uses,
      usedCount: r.used_count,
      emailBound: r.email_hash !== null,
      batchId: r.batch_id,
      expiresAt: r.expires_at.toISOString(),
      createdAt: r.created_at.toISOString(),
    };
  });

  return { items, page, pageSize, hasMore, total };
}

/**
 * 批量生成邀请码（POST /api/admin/invites）：
 * - 单批严格上限 100 项
 * - 明文仅此次响应返回一次，PG 仅存 SHA-256 摘要，审计不记录明文
 */
export async function createAdminInvitesBatch(params: {
  actor: AuthActor;
  count: number;
  maxUses: number;
  expiresAt: string;
  email?: string;
  appUrl: string;
  requestId: string;
}): Promise<{
  batchId: string;
  items: Array<{ id: string; ok: true; status: "succeeded"; code: string; expiresAt: string }>;
}> {
  await assertAuthorized(params.actor, "site:settings");

  if (!Number.isInteger(params.count) || params.count < 1 || params.count > 100) {
    throw new AppError("VALIDATION_ERROR", { message: "批量邀请码数量必须为 1–100" });
  }
  const expiresAt = new Date(params.expiresAt);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
    throw new AppError("VALIDATION_ERROR", { message: "邀请码过期时间必须晚于当前时间" });
  }

  const normalizedEmail = params.email ? normalizeEmailAddress(params.email) : null;
  const batchId = `batch_${crypto.randomBytes(8).toString("hex")}`;

  const siteCfg = await new SiteSettingsService(new PgSiteRepository(getAppPool())).getEffectiveSection("site");

  return withPgTransaction(async (client) => {
    const items: Array<{ id: string; ok: true; status: "succeeded"; code: string; expiresAt: string }> = [];

    for (let i = 0; i < params.count; i++) {
      const code = generateInviteCode();
      const codeHash = hashInviteCode(code);
      const ins = await client.query<{ id: string }>(
        `INSERT INTO "invites"
           ("code_hash", "creator_id", "status", "max_uses", "used_count", "email_hash", "expires_at", "batch_id")
         VALUES ($1, $2, 'active', $3, 0, $4, $5, $6)
         RETURNING "id"::text`,
        [
          codeHash,
          params.actor.id,
          params.maxUses,
          normalizedEmail ? normalizedEmail.emailHash : null,
          expiresAt,
          batchId,
        ],
      );
      const inviteId = ins.rows[0]!.id;
      items.push({
        id: inviteId,
        ok: true,
        status: "succeeded",
        code,
        expiresAt: expiresAt.toISOString(),
      });

      if (normalizedEmail && params.count === 1) {
        await enqueueMailJob(client, {
          eventKey: `admin_invite_sent:${inviteId}`,
          template: "invite_sent",
          expiresAt,
          payload: {
            to: normalizedEmail.original,
            template: "invite_sent",
            siteName: siteCfg.values.name,
            contactEmail: siteCfg.values.contactEmail || "support@example.invalid",
            appUrl: params.appUrl,
            timezone: siteCfg.values.timezone,
            variables: {
              inviter: siteCfg.values.name,
              code,
              expiresAt: expiresAt.toISOString(),
            },
          },
        });
      }
    }

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "invite.batch_create",
      target: `invite_batch:${batchId}`,
      maskedDiff: {
        count: params.count,
        maxUses: params.maxUses,
        expiresAt: expiresAt.toISOString(),
        emailBound: Boolean(normalizedEmail),
      },
      requestId: params.requestId,
      result: "ok",
    });

    return { batchId, items };
  });
}

/**
 * 撤销活动邀请码（DELETE /api/admin/invites/[id]）。
 */
export async function revokeAdminInvite(params: {
  actor: AuthActor;
  inviteId: string;
  requestId: string;
}): Promise<{ ok: true }> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    const res = await client.query<{ id: string }>(
      `UPDATE "invites"
       SET "status" = 'revoked', "updated_at" = now()
       WHERE "id" = $1 AND "status" = 'active'
       RETURNING "id"::text`,
      [params.inviteId],
    );
    if (!res.rows[0]) {
      throw new AppError("NOT_FOUND", { message: "邀请码不存在或已无法撤销" });
    }

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "invite.revoke",
      target: `invite:${params.inviteId}`,
      maskedDiff: { status: "revoked" },
      requestId: params.requestId,
      result: "ok",
    });

    return { ok: true };
  });
}

export interface InviteTreeNode {
  userId: string;
  username: string;
  displayName: string;
  status: string;
  redeemedAt: string;
  children: Array<{
    userId: string;
    username: string;
    displayName: string;
    status: string;
    redeemedAt: string;
  }>;
}

/**
 * 两层邀请关系树（GET /api/admin/invites/tree）：
 * 仅只读展示两层关系，严禁批量连坐封禁（docs/07）。
 */
export async function getAdminInviteTree(params: {
  actor: AuthActor;
  userId: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  rootUser: { id: string; username: string; displayName: string; status: string };
  items: InviteTreeNode[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const pool = getAppPool();

  const rootRes = await pool.query<{
    id: string;
    username: string;
    display_name: string;
    status: string;
  }>(`SELECT "id"::text, "username", "display_name", "status" FROM "users" WHERE "id" = $1`, [params.userId]);
  const root = rootRes.rows[0];
  if (!root) {
    throw new AppError("NOT_FOUND", { message: "用户不存在" });
  }

  const [countRes, layer1Res] = await Promise.all([
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM "redemptions" WHERE "inviter_id" = $1`,
      [params.userId],
    ),
    pool.query<{
      user_id: string;
      username: string;
      display_name: string;
      status: string;
      redeemed_at: Date;
    }>(
      `SELECT
         r."user_id"::text,
         u."username",
         u."display_name",
         u."status",
         r."redeemed_at"
       FROM "redemptions" r
       INNER JOIN "users" u ON u."id" = r."user_id"
       WHERE r."inviter_id" = $1
       ORDER BY r."redeemed_at" DESC, r."id" DESC
       LIMIT $2 OFFSET $3`,
      [params.userId, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = layer1Res.rows.length > pageSize;
  const layer1 = layer1Res.rows.slice(0, pageSize);
  const layer1Ids = layer1.map((r) => r.user_id);

  const childrenMap = new Map<string, InviteTreeNode["children"]>();
  if (layer1Ids.length > 0) {
    const layer2Res = await pool.query<{
      inviter_id: string;
      user_id: string;
      username: string;
      display_name: string;
      status: string;
      redeemed_at: Date;
    }>(
      `SELECT
         r."inviter_id"::text,
         r."user_id"::text,
         u."username",
         u."display_name",
         u."status",
         r."redeemed_at"
       FROM "redemptions" r
       INNER JOIN "users" u ON u."id" = r."user_id"
       WHERE r."inviter_id" = ANY($1::bigint[])
       ORDER BY r."redeemed_at" DESC`,
      [layer1Ids],
    );
    for (const r of layer2Res.rows) {
      const list = childrenMap.get(r.inviter_id) ?? [];
      list.push({
        userId: r.user_id,
        username: r.username,
        displayName: r.display_name,
        status: r.status,
        redeemedAt: r.redeemed_at.toISOString(),
      });
      childrenMap.set(r.inviter_id, list);
    }
  }

  return {
    rootUser: {
      id: root.id,
      username: root.username,
      displayName: root.display_name,
      status: root.status,
    },
    items: layer1.map((r) => ({
      userId: r.user_id,
      username: r.username,
      displayName: r.display_name,
      status: r.status,
      redeemedAt: r.redeemed_at.toISOString(),
      children: childrenMap.get(r.user_id) ?? [],
    })),
    page,
    pageSize,
    hasMore,
    total,
  };
}

export interface AdminWaitlistItemDto {
  id: string;
  maskedEmail: string;
  reason: string;
  status: string;
  verifiedAt: string | null;
  reviewerId: string | null;
  reviewedAt: string | null;
  inviteId: string | null;
  createdAt: string;
}

export async function listAdminWaitlist(params: {
  actor: AuthActor;
  status?: "pending" | "verified" | "approved" | "declined";
  page?: number;
  pageSize?: number;
}): Promise<{
  items: AdminWaitlistItemDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const pool = getAppPool();

  let whereSql = "";
  const values: unknown[] = [];
  if (params.status === "verified") {
    whereSql = `WHERE "status" = 'pending' AND "verified_at" IS NOT NULL`;
  } else if (params.status) {
    values.push(params.status);
    whereSql = `WHERE "status" = $1`;
  }

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM "waitlist" ${whereSql}`, values),
    pool.query<{
      id: string;
      email_key: string;
      reason: string;
      status: string;
      verified_at: Date | null;
      reviewer_id: string | null;
      reviewed_at: Date | null;
      invite_id: string | null;
      created_at: Date;
    }>(
      `SELECT
         "id"::text,
         "email_key",
         "reason",
         "status",
         "verified_at",
         "reviewer_id"::text,
         "reviewed_at",
         "invite_id"::text,
         "created_at"
       FROM "waitlist"
       ${whereSql}
       ORDER BY "created_at" ASC, "id" ASC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AdminWaitlistItemDto[] = rowsRes.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    maskedEmail: maskEmailForDisplay(r.email_key),
    reason: r.reason,
    status: r.status,
    verifiedAt: r.verified_at ? r.verified_at.toISOString() : null,
    reviewerId: r.reviewer_id,
    reviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null,
    inviteId: r.invite_id,
    createdAt: r.created_at.toISOString(),
  }));

  return { items, page, pageSize, hasMore, total };
}

/**
 * 候补审批（POST /api/admin/invites/waitlist）：
 * - approve：仅已验证邮箱的候补可审批通过；生成绑定该邮箱的 7 日单次邀请码并入队 waitlist_approved 邮件
 * - decline：标记拒绝并入队 waitlist_declined 邮件
 */
export async function decideAdminWaitlist(params: {
  actor: AuthActor;
  id: string;
  decision: "approve" | "decline";
  reason: string;
  appUrl: string;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");
  const siteCfg = await new SiteSettingsService(new PgSiteRepository(getAppPool())).getEffectiveSection("site");

  return withPgTransaction(async (client) => {
    const wlRes = await client.query<{
      id: string;
      email_key: string;
      status: string;
      verified_at: Date | null;
      version: string;
    }>(
      `SELECT "id"::text, "email_key", "status", "verified_at", "version"::text
       FROM "waitlist"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.id],
    );
    const wl = wlRes.rows[0];
    if (!wl) {
      throw new AppError("NOT_FOUND", { message: "候补记录不存在" });
    }
    if (wl.status === "approved" || wl.status === "declined") {
      throw new AppError("VERSION_CONFLICT", { message: "该候补申请已处理" });
    }

    const now = new Date();
    if (params.decision === "approve") {
      if (!wl.verified_at) {
        throw new AppError("VALIDATION_ERROR", {
          message: "候补邮箱尚未完成验证，无法审批通过",
        });
      }
      const normalized = normalizeEmailAddress(wl.email_key);
      const code = generateInviteCode();
      const codeHash = hashInviteCode(code);
      const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

      const invRes = await client.query<{ id: string }>(
        `INSERT INTO "invites"
           ("code_hash", "creator_id", "status", "max_uses", "used_count", "email_hash", "expires_at", "batch_id")
         VALUES ($1, $2, 'active', 1, 0, $3, $4, $5)
         RETURNING "id"::text`,
        [codeHash, params.actor.id, normalized.emailHash, expiresAt, `waitlist_${wl.id}`],
      );
      const inviteId = invRes.rows[0]!.id;

      const upd = await client.query<{ version: string }>(
        `UPDATE "waitlist"
         SET "status" = 'approved',
             "reviewer_id" = $2,
             "reviewed_at" = $3,
             "invite_id" = $4,
             "version" = "version" + 1,
             "updated_at" = $3
         WHERE "id" = $1
         RETURNING "version"::text`,
        [wl.id, params.actor.id, now, inviteId],
      );

      await enqueueMailJob(client, {
        eventKey: `waitlist_approved:${wl.id}`,
        template: "waitlist_approved",
        expiresAt,
        payload: {
          to: normalized.original,
          template: "waitlist_approved",
          siteName: siteCfg.values.name,
          contactEmail: siteCfg.values.contactEmail || "support@example.invalid",
          appUrl: params.appUrl,
          timezone: siteCfg.values.timezone,
          variables: { code },
        },
      });

      await writeAdminAudit(client, {
        actorId: params.actor.id,
        action: "waitlist.approve",
        target: `waitlist:${wl.id}`,
        reason: params.reason,
        maskedDiff: { maskedEmail: maskEmailForDisplay(wl.email_key), inviteId },
        requestId: params.requestId,
        result: "ok",
      });

      return { id: wl.id, version: Number(upd.rows[0]?.version ?? wl.version), status: "approved" };
    }

    const upd = await client.query<{ version: string }>(
      `UPDATE "waitlist"
       SET "status" = 'declined',
           "reviewer_id" = $2,
           "reviewed_at" = $3,
           "version" = "version" + 1,
           "updated_at" = $3
       WHERE "id" = $1
       RETURNING "version"::text`,
      [wl.id, params.actor.id, now],
    );

    const normalized = normalizeEmailAddress(wl.email_key);
    await enqueueMailJob(client, {
      eventKey: `waitlist_declined:${wl.id}`,
      template: "waitlist_declined",
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
      payload: {
        to: normalized.original,
        template: "waitlist_declined",
        siteName: siteCfg.values.name,
        contactEmail: siteCfg.values.contactEmail || "support@example.invalid",
        appUrl: params.appUrl,
        timezone: siteCfg.values.timezone,
      },
    });

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "waitlist.decline",
      target: `waitlist:${wl.id}`,
      reason: params.reason,
      maskedDiff: { maskedEmail: maskEmailForDisplay(wl.email_key), status: "declined" },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: wl.id, version: Number(upd.rows[0]?.version ?? wl.version), status: "declined" };
  });
}
