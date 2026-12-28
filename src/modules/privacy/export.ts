import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getAppPool } from "@/db/client";
import { decryptEnvelope, encryptEnvelope } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { writeAdminAudit } from "@/modules/admin/guard";
import { enqueueMailJob } from "@/modules/mail";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";

export const EXPORT_TTL_HOURS = 24;
export const EXPORT_FORMAT_VERSION = "1.2.0";

function getExportBaseDir(): string {
  return path.resolve(process.env.EXPORT_DIR ?? path.join(process.cwd(), "data", "exports"));
}

function assertSafeExportKey(objectKey: string): string {
  if (!/^exports\/[a-f0-9]{32}\.json\.enc$/.test(objectKey)) {
    throw new AppError("VALIDATION_ERROR", { message: "无效的导出对象键" });
  }
  return objectKey;
}

async function writeEncryptedExport(objectKey: string, jobId: string, json: string): Promise<void> {
  const safeKey = assertSafeExportKey(objectKey);
  const baseDir = getExportBaseDir();
  const target = path.resolve(baseDir, safeKey);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const sealed = encryptEnvelope(json, `export_job:${jobId}`).envelope;
  const tmp = `${target}.tmp-${crypto.randomBytes(6).toString("hex")}`;
  await fs.writeFile(tmp, sealed, "utf8");
  await fs.rename(tmp, target);
}

async function readDecryptedExport(objectKey: string, jobId: string): Promise<Buffer | null> {
  const safeKey = assertSafeExportKey(objectKey);
  const baseDir = getExportBaseDir();
  const target = path.resolve(baseDir, safeKey);
  try {
    const sealed = await fs.readFile(target, "utf8");
    const plaintext = decryptEnvelope(sealed, `export_job:${jobId}`);
    return Buffer.from(plaintext, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function deleteExportFile(objectKey: string | null | undefined): Promise<void> {
  if (!objectKey) return;
  try {
    const safeKey = assertSafeExportKey(objectKey);
    const target = path.resolve(getExportBaseDir(), safeKey);
    await fs.unlink(target);
  } catch {
    // 已删除或不存在则忽略
  }
}

/**
 * 发起异步导出任务（要求近期认证，docs/11）。
 */
export async function requestAccountExport(params: {
  userId: string;
  recentlyElevated: boolean;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; status: string; createdAt: string }> {
  if (!params.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "发起个人数据导出需要 5 分钟内完成身份再认证",
    });
  }
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const active = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "privacy_jobs"
       WHERE "user_id" = $1 AND "kind" = 'export' AND "status" IN ('queued', 'processing')
       LIMIT 1`,
      [params.userId],
    );
    if (active.rows[0]) {
      throw new AppError("VERSION_CONFLICT", {
        message: "您已有一项正在处理中的导出任务，请等待完成或先取消后再申请",
        details: { jobId: active.rows[0].id },
      });
    }

    const ins = await client.query<{ id: string; status: string; created_at: Date }>(
      `INSERT INTO "privacy_jobs" ("user_id", "kind", "status", "due_at", "created_at", "updated_at")
       VALUES ($1, 'export', 'queued', $2, $2, $2)
       RETURNING "id"::text, "status", "created_at"`,
      [params.userId, now],
    );
    const row = ins.rows[0]!;

    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'privacy.requested', $2, 1, $3::jsonb, 'pending', 0, $4)
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `privacy.requested:${row.id}`,
        row.id,
        JSON.stringify({ jobId: row.id, userId: params.userId, kind: "export" }),
        now,
      ],
    );

    await writeAdminAudit(client, {
      actorId: params.userId,
      action: "privacy.export.request",
      target: `privacy_job:${row.id}`,
      reason: "用户发起个人数据导出",
      maskedDiff: { jobId: row.id },
      requestId: params.requestId,
      result: "ok",
    });

    await client.query("COMMIT");
    return {
      id: row.id,
      status: row.status,
      createdAt: row.created_at.toISOString(),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 构建本人私有导出 UTF-8 JSON（R035 / docs/11）：
 * - 包含资料、内容、收藏、偏好、账本、回执、成长 XP/签到/任务/参榜、活动/领奖、版主任期/回避/楼主申请/报名来源
 * - 绝不包含密码哈希、令牌、密钥、他人隐私、完整兑换码、内部风控、原始外链、收件地址密文
 */
export async function generateAccountExportPayload(
  userId: string,
  now: Date = new Date(),
): Promise<Record<string, unknown>> {
  const db = getAppPool();

  const [
    userRes,
    topicsRes,
    commentsRes,
    bookmarksRes,
    followsRes,
    consentsRes,
    walletRes,
    entriesRes,
    growthRes,
    xpRes,
    checkinsRes,
    tasksRes,
    badgeSrcRes,
    rankRes,
    hostedGaRes,
    gaEntriesRes,
    gaIntentsRes,
    awardsRes,
    scopesRes,
    topicReqRes,
    topicPermRes,
    notifRes,
  ] = await Promise.all([
    db.query<{
      id: string;
      username: string;
      display_name: string;
      bio: string | null;
      role: string;
      status: string;
      mail_prefs: unknown;
      reputation: number;
      received_likes: number;
      verified_at: Date | null;
      created_at: Date;
    }>(
      `SELECT "id"::text, "username", "display_name", "bio", "role", "status",
              "mail_prefs", "reputation", "received_likes", "verified_at", "created_at"
       FROM "users" WHERE "id" = $1`,
      [userId],
    ),
    db.query<{
      id: string;
      category_id: string;
      title: string;
      body_md: string;
      kind: string;
      status: string;
      published_at: Date | null;
      created_at: Date;
    }>(
      `SELECT "id"::text, "category_id"::text, "title", "body_md", "kind", "status", "published_at", "created_at"
       FROM "topics" WHERE "author_id" = $1 ORDER BY "created_at" DESC`,
      [userId],
    ),
    db.query<{
      id: string;
      topic_id: string;
      floor: string | null;
      body_md: string;
      status: string;
      activity_phrase: boolean;
      published_at: Date | null;
      created_at: Date;
    }>(
      `SELECT "id"::text, "topic_id"::text, "floor"::text, "body_md", "status", "activity_phrase", "published_at", "created_at"
       FROM "comments" WHERE "author_id" = $1 ORDER BY "created_at" DESC`,
      [userId],
    ),
    db.query<{ kind: string; resource_id: string; created_at: Date }>(
      `SELECT "kind", "resource_id"::text, "created_at" FROM "bookmarks" WHERE "user_id" = $1 ORDER BY "created_at" DESC`,
      [userId],
    ),
    db.query<{ kind: string; resource_id: string; created_at: Date }>(
      `SELECT "kind", "resource_id"::text, "created_at" FROM "follows" WHERE "user_id" = $1 ORDER BY "created_at" DESC`,
      [userId],
    ),
    db.query<{
      document_id: string;
      slug: string;
      locale: string;
      revision: string;
      action: string;
      occurred_at: Date;
    }>(
      `SELECT c."document_id"::text, d."slug", d."locale", d."revision"::text, c."action", c."occurred_at"
       FROM "consents" c
       INNER JOIN "legal_documents" d ON d."id" = c."document_id"
       WHERE c."user_id" = $1
       ORDER BY c."occurred_at" DESC`,
      [userId],
    ),
    db.query<{ id: string; balance: string; frozen: string; kind: string }>(
      `SELECT "id"::text, "balance"::text, "frozen"::text, "kind" FROM "wallets" WHERE "user_id" = $1 LIMIT 1`,
      [userId],
    ),
    db.query<{
      transfer_id: string;
      delta: string;
      kind: string;
      resource_id: string | null;
      created_at: Date;
    }>(
      `SELECT e."transfer_id"::text, e."delta"::text, t."kind", t."resource_id"::text, e."created_at"
       FROM "entries" e
       INNER JOIN "wallets" w ON w."id" = e."wallet_id"
       INNER JOIN "transfers" t ON t."id" = e."transfer_id"
       WHERE w."user_id" = $1
       ORDER BY e."created_at" DESC`,
      [userId],
    ),
    db.query<{
      xp: string;
      level: number;
      rules_revision: string;
      actual_total: string;
      actual_streak: number;
      display_streak: number;
      longest: number;
      last_day: string | null;
      show_level: boolean;
      join_ranking: boolean;
      signature: string | null;
      pins: unknown;
      frame: string | null;
    }>(
      `SELECT "xp"::text, "level", "rules_revision"::text, "actual_total"::text,
              "actual_streak", "display_streak", "longest", "last_day"::text,
              "show_level", "join_ranking", "signature", "pins", "frame"
       FROM "growth_accounts" WHERE "user_id" = $1 LIMIT 1`,
      [userId],
    ),
    db.query<{
      id: string;
      kind: string;
      delta: number;
      day: string;
      reason: string;
      revision: string;
      created_at: Date;
    }>(
      `SELECT "id"::text, "kind", "delta", "day"::text, "reason", "revision"::text, "created_at"
       FROM "xp_entries" WHERE "user_id" = $1 ORDER BY "created_at" DESC`,
      [userId],
    ),
    db.query<{
      day: string;
      kind: string;
      action_month: string;
      rules_revision: string;
      created_at: Date;
    }>(
      `SELECT "day"::text, "kind", "action_month", "rules_revision"::text, "created_at"
       FROM "checkins" WHERE "user_id" = $1 ORDER BY "day" DESC`,
      [userId],
    ),
    db.query<{
      task_key: string;
      period: string;
      progress: number;
      state: string;
      claimed_at: Date | null;
    }>(
      `SELECT "task_key", "period", "progress", "state", "claimed_at"
       FROM "task_instances" WHERE "user_id" = $1 ORDER BY "created_at" DESC`,
      [userId],
    ),
    db.query<{ badge_slug: string; source_key: string; revoked_at: Date | null }>(
      `SELECT b."slug" AS badge_slug, bs."source_key", bs."revoked_at"
       FROM "badge_sources" bs
       INNER JOIN "badges" b ON b."id" = bs."badge_id"
       WHERE bs."user_id" = $1`,
      [userId],
    ),
    db.query<{
      board: string;
      period: string;
      start_day: string;
      rank: number;
      score: string;
    }>(
      `SELECT "board", "period", "start_day"::text, "rank", "score"::text
       FROM "rank_rows" WHERE "user_id" = $1 ORDER BY "start_day" DESC`,
      [userId],
    ),
    db.query<{
      id: string;
      title: string;
      entry_mode: string;
      state: string;
      starts_at: Date;
      closes_at: Date;
      draw_at: Date;
    }>(
      `SELECT "id"::text, "title", "entry_mode", "state", "starts_at", "closes_at", "draw_at"
       FROM "giveaways" WHERE "owner_id" = $1 ORDER BY "created_at" DESC`,
      [userId],
    ),
    db.query<{
      giveaway_id: string;
      ticket: string;
      source_comment_id: string | null;
      source_version: string | null;
      rules_revision: string;
      state: string;
      eligible: boolean;
      reason: string | null;
      entered_at: Date;
      accepted_at: Date;
    }>(
      `SELECT "giveaway_id"::text, "ticket", "source_comment_id"::text, "source_version"::text,
              "rules_revision"::text, "state", "eligible", "reason", "entered_at", "accepted_at"
       FROM "giveaway_entries" WHERE "user_id" = $1 ORDER BY "entered_at" DESC`,
      [userId],
    ),
    db.query<{
      giveaway_id: string;
      comment_id: string;
      rules_revision: string;
      status: string;
      reason: string | null;
      accepted_at: Date;
    }>(
      `SELECT "giveaway_id"::text, "comment_id"::text, "rules_revision"::text, "status", "reason", "accepted_at"
       FROM "entry_intents" WHERE "user_id" = $1 ORDER BY "accepted_at" DESC`,
      [userId],
    ),
    db.query<{
      award_id: string;
      giveaway_id: string;
      round: number;
      status: string;
      prize_kind: string;
      prize_label: string;
      claimed_at: Date | null;
      delivered_at: Date | null;
      expires_at: Date;
    }>(
      `SELECT a."id"::text AS award_id, a."giveaway_id"::text, a."round", a."status",
              pu."kind" AS prize_kind, pu."label" AS prize_label,
              a."claimed_at", a."delivered_at", a."expires_at"
       FROM "awards" a
       INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
       INNER JOIN "prize_units" pu ON pu."id" = a."unit_id"
       WHERE ge."user_id" = $1
       ORDER BY a."created_at" DESC`,
      [userId],
    ),
    db.query<{
      id: string;
      category_id: string;
      state: string;
      permissions: unknown;
      starts_at: Date;
      ends_at: Date;
      accepted_at: Date | null;
    }>(
      `SELECT "id"::text, "category_id"::text, "state", "permissions", "starts_at", "ends_at", "accepted_at"
       FROM "moderator_scopes" WHERE "user_id" = $1 ORDER BY "starts_at" DESC`,
      [userId],
    ),
    db.query<{
      id: string;
      topic_id: string;
      kind: string;
      target_category_id: string | null;
      status: string;
      reason: string;
      created_at: Date;
    }>(
      `SELECT "id"::text, "topic_id"::text, "kind", "target_category_id"::text, "status", "reason", "created_at"
       FROM "topic_requests" WHERE "author_id" = $1 ORDER BY "created_at" DESC`,
      [userId],
    ),
    db.query<{
      giveaway_id: string;
      topic_id: string;
      rules_revision: string;
      decision: string;
      responded_at: Date | null;
    }>(
      `SELECT "giveaway_id"::text, "topic_id"::text, "rules_revision"::text, "decision", "responded_at"
       FROM "topic_permissions" WHERE "author_id" = $1 ORDER BY "created_at" DESC`,
      [userId],
    ),
    db.query<{ id: string; kind: string; read_at: Date | null; created_at: Date }>(
      `SELECT "id"::text, "kind", "read_at", "created_at"
       FROM "notifications" WHERE "recipient_id" = $1 ORDER BY "created_at" DESC LIMIT 500`,
      [userId],
    ),
  ]);

  const u = userRes.rows[0];
  if (!u) {
    throw new AppError("NOT_FOUND", { message: "用户不存在" });
  }

  return {
    formatVersion: EXPORT_FORMAT_VERSION,
    exportedAt: now.toISOString(),
    account: {
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      bio: u.bio,
      role: u.role,
      status: u.status,
      reputation: u.reputation,
      receivedLikes: u.received_likes,
      mailPrefs: u.mail_prefs,
      verifiedAt: u.verified_at?.toISOString() ?? null,
      createdAt: u.created_at.toISOString(),
    },
    content: {
      topics: topicsRes.rows.map((t) => ({
        id: t.id,
        categoryId: t.category_id,
        title: t.title,
        bodyMd: t.body_md,
        kind: t.kind,
        status: t.status,
        publishedAt: t.published_at?.toISOString() ?? null,
        createdAt: t.created_at.toISOString(),
      })),
      comments: commentsRes.rows.map((c) => ({
        id: c.id,
        topicId: c.topic_id,
        floor: c.floor ? Number(c.floor) : null,
        bodyMd: c.body_md,
        status: c.status,
        activityPhrase: c.activity_phrase,
        publishedAt: c.published_at?.toISOString() ?? null,
        createdAt: c.created_at.toISOString(),
      })),
    },
    social: {
      bookmarks: bookmarksRes.rows.map((b) => ({
        kind: b.kind,
        resourceId: b.resource_id,
        createdAt: b.created_at.toISOString(),
      })),
      follows: followsRes.rows.map((f) => ({
        kind: f.kind,
        resourceId: f.resource_id,
        createdAt: f.created_at.toISOString(),
      })),
    },
    legalConsents: consentsRes.rows.map((c) => ({
      documentId: c.document_id,
      slug: c.slug,
      locale: c.locale,
      revision: Number(c.revision),
      action: c.action,
      occurredAt: c.occurred_at.toISOString(),
    })),
    wallet: walletRes.rows[0]
      ? {
          balance: Number(walletRes.rows[0].balance),
          frozen: Number(walletRes.rows[0].frozen),
          ledger: entriesRes.rows.map((e) => ({
            transferId: e.transfer_id,
            delta: Number(e.delta),
            kind: e.kind,
            resourceId: e.resource_id,
            createdAt: e.created_at.toISOString(),
          })),
        }
      : null,
    growth: {
      account: growthRes.rows[0]
        ? {
            xp: Number(growthRes.rows[0].xp),
            level: growthRes.rows[0].level,
            rulesRevision: Number(growthRes.rows[0].rules_revision),
            actualTotal: Number(growthRes.rows[0].actual_total),
            actualStreak: growthRes.rows[0].actual_streak,
            displayStreak: growthRes.rows[0].display_streak,
            longest: growthRes.rows[0].longest,
            lastDay: growthRes.rows[0].last_day,
            showLevel: growthRes.rows[0].show_level,
            joinRanking: growthRes.rows[0].join_ranking,
            signature: growthRes.rows[0].signature,
            pins: growthRes.rows[0].pins,
            frame: growthRes.rows[0].frame,
          }
        : null,
      xpEntries: xpRes.rows.map((x) => ({
        id: x.id,
        kind: x.kind,
        delta: x.delta,
        day: x.day,
        reason: x.reason,
        revision: Number(x.revision),
        createdAt: x.created_at.toISOString(),
      })),
      checkins: checkinsRes.rows.map((c) => ({
        day: c.day,
        kind: c.kind,
        actionMonth: c.action_month,
        rulesRevision: Number(c.rules_revision),
        createdAt: c.created_at.toISOString(),
      })),
      tasks: tasksRes.rows.map((t) => ({
        taskKey: t.task_key,
        period: t.period,
        progress: t.progress,
        state: t.state,
        claimedAt: t.claimed_at?.toISOString() ?? null,
      })),
      badgeSources: badgeSrcRes.rows.map((b) => ({
        badgeSlug: b.badge_slug,
        sourceKey: b.source_key,
        revokedAt: b.revoked_at?.toISOString() ?? null,
      })),
      rankings: rankRes.rows.map((r) => ({
        board: r.board,
        period: r.period,
        startDay: r.start_day,
        rank: r.rank,
        score: Number(r.score),
      })),
    },
    giveaways: {
      hosted: hostedGaRes.rows.map((g) => ({
        id: g.id,
        title: g.title,
        entryMode: g.entry_mode,
        state: g.state,
        startsAt: g.starts_at.toISOString(),
        closesAt: g.closes_at.toISOString(),
        drawAt: g.draw_at.toISOString(),
      })),
      entries: gaEntriesRes.rows.map((e) => ({
        giveawayId: e.giveaway_id,
        ticket: e.ticket,
        sourceCommentId: e.source_comment_id,
        sourceVersion: e.source_version ? Number(e.source_version) : null,
        rulesRevision: Number(e.rules_revision),
        state: e.state,
        eligible: e.eligible,
        reason: e.reason,
        enteredAt: e.entered_at.toISOString(),
        acceptedAt: e.accepted_at.toISOString(),
      })),
      entryIntents: gaIntentsRes.rows.map((i) => ({
        giveawayId: i.giveaway_id,
        commentId: i.comment_id,
        rulesRevision: Number(i.rules_revision),
        status: i.status,
        reason: i.reason,
        acceptedAt: i.accepted_at.toISOString(),
      })),
      awards: awardsRes.rows.map((a) => ({
        awardId: a.award_id,
        giveawayId: a.giveaway_id,
        round: a.round,
        status: a.status,
        prizeKind: a.prize_kind,
        prizeLabel: a.prize_label,
        claimedAt: a.claimed_at?.toISOString() ?? null,
        deliveredAt: a.delivered_at?.toISOString() ?? null,
        expiresAt: a.expires_at.toISOString(),
      })),
    },
    rolesAndRequests: {
      moderatorScopes: scopesRes.rows.map((s) => ({
        id: s.id,
        categoryId: s.category_id,
        state: s.state,
        permissions: s.permissions,
        startsAt: s.starts_at.toISOString(),
        endsAt: s.ends_at.toISOString(),
        acceptedAt: s.accepted_at?.toISOString() ?? null,
      })),
      topicRequests: topicReqRes.rows.map((r) => ({
        id: r.id,
        topicId: r.topic_id,
        kind: r.kind,
        targetCategoryId: r.target_category_id,
        status: r.status,
        reason: r.reason,
        createdAt: r.created_at.toISOString(),
      })),
      topicPermissions: topicPermRes.rows.map((p) => ({
        giveawayId: p.giveaway_id,
        topicId: p.topic_id,
        rulesRevision: Number(p.rules_revision),
        decision: p.decision,
        respondedAt: p.responded_at?.toISOString() ?? null,
      })),
    },
    notifications: notifRes.rows.map((n) => ({
      id: n.id,
      kind: n.kind,
      readAt: n.read_at?.toISOString() ?? null,
      createdAt: n.created_at.toISOString(),
    })),
  };
}

/**
 * 执行单个 queued 导出任务，落盘加密 JSON，设置 24h 有效期并发送站内通知。
 */
export async function buildAndStoreExportJob(
  jobId: string,
  now: Date = new Date(),
): Promise<{ status: string; expiresAt: string }> {
  const client = await getAppPool().connect();
  let userId = "";
  try {
    await client.query("BEGIN");
    const jobRes = await client.query<{ id: string; user_id: string; status: string }>(
      `UPDATE "privacy_jobs"
       SET "status" = 'processing', "updated_at" = $2
       WHERE "id" = $1 AND "kind" = 'export' AND "status" = 'queued'
       RETURNING "id"::text, "user_id"::text, "status"`,
      [jobId, now],
    );
    const job = jobRes.rows[0];
    if (!job) {
      throw new AppError("NOT_FOUND", { message: "导出任务不存在或不可执行" });
    }
    userId = job.user_id;
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  try {
    const payload = await generateAccountExportPayload(userId, now);
    const json = JSON.stringify(payload, null, 2);
    const objectKey = `exports/${crypto.randomBytes(16).toString("hex")}.json.enc`;
    await writeEncryptedExport(objectKey, jobId, json);
    const siteService = new SiteSettingsService(new PgSiteRepository(getAppPool()));
    const [privacyCfg, siteCfg] = await Promise.all([
      siteService.getEffectiveSection("privacy").catch(() => null),
      siteService.getEffectiveSection("site").catch(() => null),
    ]);
    const exportTtlHours =
      privacyCfg?.values && typeof privacyCfg.values.exportHours === "number"
        ? privacyCfg.values.exportHours
        : EXPORT_TTL_HOURS;
    const expiresAt = new Date(now.getTime() + exportTtlHours * 60 * 60 * 1000);

    const db = getAppPool();
    await db.query(
      `UPDATE "privacy_jobs"
       SET "status" = 'ready', "object_key" = $2, "expires_at" = $3, "updated_at" = $4
       WHERE "id" = $1`,
      [jobId, objectKey, expiresAt, now],
    );

    await db.query(
      `INSERT INTO "notifications" ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
       VALUES ($1, $2, 'privacy', $3::jsonb, $4, $4)
       ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
      [
        userId,
        `privacy.export_ready:${jobId}`,
        JSON.stringify({
          title: "个人数据导出已就绪",
          excerpt: `您的个人数据导出文件已生成，请在 ${exportTtlHours} 小时内完成一次性下载。`,
          link: "/settings/privacy/confirm",
          jobId,
        }),
        now,
      ],
    );

    // 同步入队强制必达邮件 export_ready（optional: false）
    const userRes = await db.query<{ email: string }>(
      `SELECT "email" FROM "users" WHERE "id" = $1 LIMIT 1`,
      [userId],
    );
    const userEmail = userRes.rows[0]?.email;
    if (userEmail && !userEmail.toLowerCase().endsWith("@erased.invalid")) {
      await enqueueMailJob(db, {
        eventKey: `export_ready:${jobId}`,
        template: "export_ready",
        expiresAt,
        payload: {
          to: userEmail,
          template: "export_ready",
          siteName: siteCfg?.values.name ?? "OpenForum",
          contactEmail: siteCfg?.values.contactEmail ?? "support@example.invalid",
          appUrl: process.env.APP_URL?.trim() || "http://127.0.0.1:3000",
          timezone: siteCfg?.values.timezone ?? "Asia/Shanghai",
          variables: {},
        },
      }).catch(() => undefined);
    }

    return { status: "ready", expiresAt: expiresAt.toISOString() };
  } catch (err) {
    await getAppPool().query(
      `UPDATE "privacy_jobs" SET "status" = 'failed', "updated_at" = now() WHERE "id" = $1`,
      [jobId],
    );
    throw err;
  }
}

/**
 * 本人一次性下载导出 JSON（二次下载/他人/超 24h 严格拒绝）。
 */
export async function downloadExportJob(params: {
  jobId: string;
  userId: string;
  now?: Date;
}): Promise<{ buffer: Buffer; filename: string }> {
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();
  let objectKey = "";
  try {
    await client.query("BEGIN");
    const res = await client.query<{
      id: string;
      user_id: string;
      kind: string;
      status: string;
      object_key: string | null;
      expires_at: Date | null;
    }>(
      `SELECT "id"::text, "user_id"::text, "kind", "status", "object_key", "expires_at"
       FROM "privacy_jobs"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.jobId],
    );
    const job = res.rows[0];
    if (!job || job.kind !== "export") {
      throw new AppError("NOT_FOUND", { message: "导出任务不存在" });
    }
    if (job.user_id !== params.userId) {
      throw new AppError("FORBIDDEN", { message: "无权下载他人的导出文件" });
    }
    if (job.status === "completed") {
      throw new AppError("TOKEN_EXPIRED", { message: "导出文件已下载并销毁，如需再次获取请重新申请" });
    }
    if (job.status !== "ready" || !job.object_key) {
      throw new AppError("VERSION_CONFLICT", { message: "导出文件尚未就绪或已取消" });
    }
    if (job.expires_at && job.expires_at.getTime() <= now.getTime()) {
      await client.query(
        `UPDATE "privacy_jobs" SET "status" = 'completed', "object_key" = NULL, "updated_at" = $2 WHERE "id" = $1`,
        [job.id, now],
      );
      await client.query("COMMIT");
      await deleteExportFile(job.object_key);
      throw new AppError("TOKEN_EXPIRED", { message: "导出文件已超过 24 小时有效期并已自动销毁" });
    }

    objectKey = job.object_key;
    // 原子标记为已消费，彻底杜绝并发二次下载
    await client.query(
      `UPDATE "privacy_jobs"
       SET "status" = 'completed', "object_key" = NULL, "completed_at" = $2, "updated_at" = $2
       WHERE "id" = $1`,
      [job.id, now],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  const buffer = await readDecryptedExport(objectKey, params.jobId);
  await deleteExportFile(objectKey);
  if (!buffer) {
    throw new AppError("TOKEN_EXPIRED", { message: "导出文件已不存在或已销毁" });
  }
  return {
    buffer,
    filename: `openforum-export-${params.jobId}.json`,
  };
}

/**
 * 查询本人的隐私任务状态（绝不泄漏 object_key）。
 */
export async function getPrivacyJobForUser(jobId: string, userId: string) {
  const res = await getAppPool().query<{
    id: string;
    user_id: string;
    kind: string;
    status: string;
    due_at: Date | null;
    expires_at: Date | null;
    completed_at: Date | null;
    created_at: Date;
  }>(
    `SELECT "id"::text, "user_id"::text, "kind", "status", "due_at", "expires_at", "completed_at", "created_at"
     FROM "privacy_jobs"
     WHERE "id" = $1`,
    [jobId],
  );
  const job = res.rows[0];
  if (!job) {
    throw new AppError("NOT_FOUND", { message: "任务不存在" });
  }
  if (job.user_id !== userId) {
    throw new AppError("FORBIDDEN", { message: "无权查看他人的隐私任务" });
  }
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    dueAt: job.due_at?.toISOString() ?? null,
    expiresAt: job.expires_at?.toISOString() ?? null,
    completedAt: job.completed_at?.toISOString() ?? null,
    createdAt: job.created_at.toISOString(),
  };
}

/**
 * 取消尚未执行的隐私任务（queued / processing）。
 */
export async function cancelPrivacyJobForUser(params: {
  jobId: string;
  userId: string;
  requestId: string;
}): Promise<{ id: string; status: "cancelled" }> {
  const client = await getAppPool().connect();
  let objectKeyToDelete: string | null = null;
  try {
    await client.query("BEGIN");
    const res = await client.query<{
      id: string;
      user_id: string;
      kind: string;
      status: string;
      object_key: string | null;
    }>(
      `SELECT "id"::text, "user_id"::text, "kind", "status", "object_key"
       FROM "privacy_jobs"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.jobId],
    );
    const job = res.rows[0];
    if (!job) {
      throw new AppError("NOT_FOUND", { message: "任务不存在" });
    }
    if (job.user_id !== params.userId) {
      throw new AppError("FORBIDDEN", { message: "无权取消他人的隐私任务" });
    }
    if (job.kind === "delete") {
      throw new AppError("FORBIDDEN", {
        message: "注销任务请通过冷静期撤销链接和原身份验证恢复",
      });
    }
    if (!["queued", "processing", "ready"].includes(job.status)) {
      throw new AppError("VERSION_CONFLICT", { message: "当前任务状态不可取消" });
    }
    objectKeyToDelete = job.object_key;
    await client.query(
      `UPDATE "privacy_jobs"
       SET "status" = 'cancelled', "object_key" = NULL, "updated_at" = now()
       WHERE "id" = $1`,
      [job.id],
    );
    await writeAdminAudit(client, {
      actorId: params.userId,
      action: "privacy.export.cancel",
      target: `privacy_job:${job.id}`,
      reason: "用户取消导出任务",
      requestId: params.requestId,
      result: "ok",
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  await deleteExportFile(objectKeyToDelete);
  return { id: params.jobId, status: "cancelled" };
}

/**
 * 清理超过 24 小时有效期的导出文件与对象键。
 */
export async function cleanupExpiredExports(now: Date = new Date()): Promise<number> {
  const db = getAppPool();
  const res = await db.query<{ id: string; object_key: string | null }>(
    `UPDATE "privacy_jobs"
     SET "status" = 'completed', "object_key" = NULL, "updated_at" = $1
     WHERE "kind" = 'export' AND "status" = 'ready' AND "expires_at" <= $1
     RETURNING "id"::text, "object_key"`,
    [now],
  );
  for (const row of res.rows) {
    await deleteExportFile(row.object_key);
  }
  return res.rowCount ?? 0;
}
