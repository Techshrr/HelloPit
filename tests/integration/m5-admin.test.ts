import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools } from "@/db/client";
import { decryptEnvelope } from "@/lib/crypto";
import { isAppError } from "@/lib/http/errors";
import { GET as overviewGet } from "@/app/api/admin/overview/route";
import { PUT as settingsPut, GET as settingsGet } from "@/app/api/admin/settings/route";
import {
  adjustUserGrowthXp,
  createAdminAnnouncement,
  createAdminBadge,
  createAdminCategory,
  createAdminInvitesBatch,
  createAdminTag,
  createAdminTask,
  decideAdminWaitlist,
  executeAdminUserAction,
  getAdminGrowthConfig,
  getAdminInviteTree,
  getAdminOverview,
  getAdminRankingsStatus,
  getIntegrationStatus,
  listActiveAnnouncements,
  listAdminMailLogs,
  listAuditLogs,
  mergeAdminTags,
  moveAdminCategory,
  previewAdminMailTemplate,
  rebuildAdminRanking,
  retryAdminMailJob,
  retryDeadJob,
  revokeAdminInvite,
  searchAdminUsers,
  toggleAdminRankingBoard,
  updateAdminCategory,
  updateAdminGrowthRules,
  updateAdminTask,
  updateAdminUserBadge,
  updateAdminUserRole,
  updateIntegrationConfig,
} from "@/modules/admin";
import type { AuthActor } from "@/modules/identity/authorize";
import { createSession, resolveSessionCookiePolicy } from "@/modules/identity";
import { enqueueMailJob } from "@/modules/mail";
import { getMyRank, getPublicRankings } from "@/modules/rankings";
import { getDefaultSection } from "@/modules/site";

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (process.env[key] !== undefined) continue;
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

describe("M5 管理后台全量 API 与运营服务 PG 集成测试 (Q032, Q037–Q040, Q060, X015)", () => {
  const tag = `m5ad_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTagIds: string[] = [];
  const createdTagSlugs: string[] = [];
  const createdCategorySlugs: string[] = [];
  const createdTopicIds: string[] = [];
  const createdBadgeIds: string[] = [];
  const createdAnnouncementIds: string[] = [];
  const createdInviteIds: string[] = [];
  const createdWaitlistIds: string[] = [];
  const createdMailJobIds: string[] = [];
  const createdCaseIds: string[] = [];
  const createdTaskDefIds: string[] = [];
  const createdOutboxIdsBefore = new Set<string>();
  const createdSettingIdsBefore = new Set<string>();
  const createdSecretKeys: string[] = [];
  const createdLevelRevisionsBefore = new Set<string>();
  let savedSmtpSecret: { existed: boolean; key_id?: string; envelope?: string } = { existed: false };

  let ownerActor!: AuthActor;
  let adminActor!: AuthActor;
  let modActor!: AuthActor;
  let memberActor!: AuthActor & { email: string; username: string };
  let noMfaAdminActor!: AuthActor;
  let invitee1!: AuthActor;
  let invitee2!: AuthActor;

  let catAId = "";
  let catBId = "";
  let topicAId = "";
  let caseId = "";
  let systemBadgeId = "";
  let normalBadgeId = "";

  async function createTestUser(
    suffix: string,
    opts: {
      role?: "user" | "moderator" | "admin" | "owner";
      mfa?: boolean;
      recentlyElevated?: boolean;
      mailPrefs?: Record<string, unknown>;
      xp?: number;
      level?: number;
    } = {},
  ): Promise<AuthActor & { email: string; username: string }> {
    const uname = `${tag}_${suffix}`.slice(0, 24);
    const email = `${tag}_${suffix}@example.invalid`;
    const role = opts.role ?? "user";
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status",
          "auth_epoch", "verified_at", "sandbox_until", "mail_prefs", "created_at", "updated_at")
       VALUES ($1, $2, $2, $3, $4, 'active', 0, now() - interval '1 day', now() - interval '1 day', $5::jsonb, now(), now())
       RETURNING "id"::text`,
      [uname, email, `测试_${suffix}`, role, JSON.stringify(opts.mailPrefs ?? {})],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);

    if (opts.mfa) {
      await migrationPool.query(
        `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
         VALUES ($1, 'test:sealed', 0, now())`,
        [id],
      );
    }

    if (opts.xp !== undefined || opts.level !== undefined) {
      await migrationPool.query(
        `INSERT INTO "growth_accounts" ("user_id", "xp", "level", "actual_total", "actual_streak", "display_streak", "longest")
         VALUES ($1, $2, $3, 0, 0, 0, 0)`,
        [id, String(opts.xp ?? 0), opts.level ?? 1],
      );
    }

    return {
      id,
      role,
      status: "active",
      mfaEnabled: Boolean(opts.mfa),
      recentlyElevated: Boolean(opts.recentlyElevated),
      email,
      username: uname,
    };
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    migrationPool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });

    // 记录既有 settings 与 level_rules 快照 ID，方便 afterAll 精准还原
    const sRes = await migrationPool.query<{ id: string }>(`SELECT "id"::text FROM "settings"`);
    for (const r of sRes.rows) createdSettingIdsBefore.add(r.id);

    const obRes = await migrationPool.query<{ id: string }>(`SELECT "id"::text FROM "outbox"`);
    for (const r of obRes.rows) createdOutboxIdsBefore.add(r.id);

    const lrRes = await migrationPool.query<{ revision: string }>(
      `SELECT DISTINCT "revision"::text FROM "level_rules"`,
    );
    for (const r of lrRes.rows) createdLevelRevisionsBefore.add(r.revision);

    const secRes = await migrationPool.query<{ key_id: string; envelope: string }>(
      `SELECT "key_id", "envelope" FROM "secrets" WHERE "config_key" = 'smtp:password'`,
    );
    if (secRes.rows[0]) {
      savedSmtpSecret = {
        existed: true,
        key_id: secRes.rows[0].key_id,
        envelope: secRes.rows[0].envelope,
      };
    }

    ownerActor = await createTestUser("own", { role: "owner", mfa: true, recentlyElevated: true });
    adminActor = await createTestUser("adm", { role: "admin", mfa: true, recentlyElevated: true });
    noMfaAdminActor = await createTestUser("nomfa", { role: "admin", mfa: false, recentlyElevated: true });
    modActor = await createTestUser("mod", { role: "moderator", mfa: true });
    memberActor = await createTestUser("mem", {
      role: "user",
      xp: 120,
      level: 3,
      mailPrefs: { reply: "off" },
    });
    invitee1 = await createTestUser("inv1", { role: "user" });
    invitee2 = await createTestUser("inv2", { role: "user" });

    // 创建分类 A/B
    const catASlug = `${tag}-ca`;
    const catBSlug = `${tag}-cb`;
    createdCategorySlugs.push(catASlug, catBSlug);
    const catA = await createAdminCategory({
      actor: adminActor,
      fields: {
        slug: catASlug,
        name: "测试分类A",
        description: "用于分类迁移测试",
        icon: "FolderOpen",
        color: "#2563eb",
        position: 90,
        isQa: false,
        status: "active",
      },
      requestId: `req_${tag}_cata`,
    });
    const catB = await createAdminCategory({
      actor: adminActor,
      fields: {
        slug: catBSlug,
        name: "测试分类B",
        description: "目标分类",
        icon: "FolderOpen",
        color: "#059669",
        position: 91,
        isQa: false,
        status: "active",
      },
      requestId: `req_${tag}_catb`,
    });
    catAId = catA.id;
    catBId = catB.id;
    createdCategoryIds.push(catAId, catBId);

    // 给版主仅授予分类 A 任期
    await migrationPool.query(
      `INSERT INTO "moderator_scopes"
         ("user_id", "category_id", "state", "permissions", "starts_at", "ends_at", "accept_until", "assigned_by", "accepted_at", "reason")
       VALUES ($1, $2, 'active', '["review","lock","report"]'::jsonb, now() - interval '1 hour', now() + interval '7 days', now() + interval '1 day', $3, now(), '测试任命')`,
      [modActor.id, catAId, ownerActor.id],
    );

    // 创建主题 A（属于 catA）与关联案件
    const tRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at", "last_bump_at")
       VALUES ($1, $2, $3, '正文', '<p>正文</p>', 'discussion', 'published', now(), now())
       RETURNING "id"::text`,
      [catAId, memberActor.id, `${tag} 迁移测试主题`],
    );
    topicAId = tRes.rows[0]!.id;
    createdTopicIds.push(topicAId);

    const cRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "cases" ("kind", "resource_id", "category_id", "status", "priority")
       VALUES ('topic', $1, $2, 'open', 1)
       RETURNING "id"::text`,
      [topicAId, catAId],
    );
    caseId = cRes.rows[0]!.id;
    createdCaseIds.push(caseId);

    // 创建系统角色徽章（或复用现有）与普通测试徽章
    const sysRes = await migrationPool.query<{ id: string }>(
      `SELECT "id"::text FROM "badges" WHERE "system" = true ORDER BY "id" ASC LIMIT 1`,
    );
    if (sysRes.rows[0]) {
      systemBadgeId = sysRes.rows[0].id;
    } else {
      const ins = await migrationPool.query<{ id: string }>(
        `INSERT INTO "badges" ("slug", "name", "icon", "color", "priority", "system")
         VALUES ($1, '系统管理员', 'ShieldCheck', '#dc2626', 999, true)
         RETURNING "id"::text`,
        [`${tag}-sys`],
      );
      systemBadgeId = ins.rows[0]!.id;
      createdBadgeIds.push(systemBadgeId);
    }

    const normBadge = await createAdminBadge({
      actor: adminActor,
      fields: {
        slug: `${tag}-honor`,
        name: "测试荣誉",
        icon: "Award",
        color: "#f59e0b",
        priority: 10,
      },
      requestId: `req_${tag}_badge`,
    });
    normalBadgeId = normBadge.id;
    createdBadgeIds.push(normalBadgeId);
  });

  afterAll(async () => {
    try {
      // 1. 恢复 settings 至测试前快照
      const curSettings = await migrationPool.query<{ id: string }>(`SELECT "id"::text FROM "settings"`);
      const newSettingIds = curSettings.rows.map((r) => r.id).filter((id) => !createdSettingIdsBefore.has(id));
      if (newSettingIds.length > 0) {
        await migrationPool.query(`DELETE FROM "settings" WHERE "id" = ANY($1::bigint[])`, [newSettingIds]);
      }
      // 恢复被归档的原有 published 行
      if (createdSettingIdsBefore.size > 0) {
        const beforeIds = Array.from(createdSettingIdsBefore);
        await migrationPool.query(
          `UPDATE "settings" SET "state" = 'published'
           WHERE "id" IN (
             SELECT DISTINCT ON ("config_key") "id"
             FROM "settings"
             WHERE "id" = ANY($1::bigint[]) AND "state" = 'archived'
             ORDER BY "config_key", "revision" DESC
           )
           AND NOT EXISTS (
             SELECT 1 FROM "settings" s2
             WHERE s2."config_key" = "settings"."config_key" AND s2."state" = 'published'
           )`,
          [beforeIds],
        );
      }

      // 2. 恢复 smtp:password secret
      if (savedSmtpSecret.existed && savedSmtpSecret.key_id && savedSmtpSecret.envelope) {
        await migrationPool.query(
          `INSERT INTO "secrets" ("config_key", "key_id", "envelope")
           VALUES ('smtp:password', $1, $2)
           ON CONFLICT ("config_key") DO UPDATE SET "key_id" = EXCLUDED."key_id", "envelope" = EXCLUDED."envelope"`,
          [savedSmtpSecret.key_id, savedSmtpSecret.envelope],
        );
      } else if (createdSecretKeys.length > 0) {
        await migrationPool.query(`DELETE FROM "secrets" WHERE "config_key" = ANY($1::text[])`, [createdSecretKeys]);
      }

      // 3. 删除新增 level_rules 修订
      const curRevs = await migrationPool.query<{ revision: string }>(
        `SELECT DISTINCT "revision"::text FROM "level_rules"`,
      );
      const newRevs = curRevs.rows.map((r) => r.revision).filter((rev) => !createdLevelRevisionsBefore.has(rev));
      if (newRevs.length > 0) {
        await migrationPool.query(`DELETE FROM "level_rules" WHERE "revision" = ANY($1::bigint[])`, [newRevs]);
      }

      // 4. 清理业务表（严格按外键逆序）
      if (createdMailJobIds.length > 0) {
        await migrationPool.query(`DELETE FROM "mail_logs" WHERE "job_id" = ANY($1::bigint[])`, [createdMailJobIds]);
        await migrationPool.query(`DELETE FROM "mail_jobs" WHERE "id" = ANY($1::bigint[])`, [createdMailJobIds]);
      }
      if (createdWaitlistIds.length > 0) {
        const wlKeys = createdWaitlistIds.flatMap((id) => [`waitlist_approved:${id}`, `waitlist_declined:${id}`]);
        const wlMailRes = await migrationPool.query<{ id: string }>(
          `SELECT "id"::text FROM "mail_jobs" WHERE "event_key" = ANY($1::text[])`,
          [wlKeys],
        );
        const wlMailIds = wlMailRes.rows.map((r) => r.id);
        if (wlMailIds.length > 0) {
          await migrationPool.query(`DELETE FROM "mail_logs" WHERE "job_id" = ANY($1::bigint[])`, [wlMailIds]);
          await migrationPool.query(`DELETE FROM "mail_jobs" WHERE "id" = ANY($1::bigint[])`, [wlMailIds]);
        }
        await migrationPool.query(`DELETE FROM "waitlist" WHERE "id" = ANY($1::bigint[])`, [createdWaitlistIds]);
      }
      const curOutbox = await migrationPool.query<{ id: string }>(`SELECT "id"::text FROM "outbox"`);
      const newOutboxIds = curOutbox.rows.map((r) => r.id).filter((id) => !createdOutboxIdsBefore.has(id));
      if (newOutboxIds.length > 0) {
        await migrationPool.query(`DELETE FROM "outbox" WHERE "id" = ANY($1::bigint[])`, [newOutboxIds]);
      }
      if (createdAnnouncementIds.length > 0) {
        await migrationPool.query(`DELETE FROM "announcements" WHERE "id" = ANY($1::bigint[])`, [createdAnnouncementIds]);
      }
      if (createdTaskDefIds.length > 0) {
        await migrationPool.query(`DELETE FROM "task_instances" WHERE "definition_id" = ANY($1::bigint[])`, [createdTaskDefIds]);
        await migrationPool.query(`DELETE FROM "task_definitions" WHERE "id" = ANY($1::bigint[])`, [createdTaskDefIds]);
      }
      if (createdUserIds.length > 0) {
        await migrationPool.query(`DELETE FROM "rank_rows" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "redemptions" WHERE "user_id" = ANY($1::bigint[]) OR "inviter_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "invites" WHERE "creator_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "restrictions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "reputation_events" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "badge_sources" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "user_badges" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "cases" WHERE "assignee_id" = ANY($1::bigint[]) OR "resource_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "moderator_history" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "moderator_scopes" WHERE "user_id" = ANY($1::bigint[]) OR "assigned_by" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "user_sessions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[]) OR "request_id" LIKE $2`, [createdUserIds, `%${tag}%`]);
      }
      if (createdInviteIds.length > 0) {
        await migrationPool.query(`DELETE FROM "invites" WHERE "id" = ANY($1::bigint[])`, [createdInviteIds]);
      }
      if (createdTopicIds.length > 0) {
        await migrationPool.query(`DELETE FROM "topic_tags" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds]);
        await migrationPool.query(`DELETE FROM "cases" WHERE "id" = ANY($1::bigint[])`, [createdCaseIds]);
        await migrationPool.query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
      }
      if (createdTagSlugs.length > 0 || createdCategorySlugs.length > 0) {
        await migrationPool.query(
          `DELETE FROM "aliases" WHERE "slug" = ANY($1::text[]) OR "canonical_slug" = ANY($1::text[])`,
          [[...createdTagSlugs, ...createdCategorySlugs]],
        );
      }
      if (createdTagIds.length > 0) {
        await migrationPool.query(`DELETE FROM "tags" WHERE "id" = ANY($1::bigint[])`, [createdTagIds]);
      }
      if (createdCategoryIds.length > 0) {
        await migrationPool.query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds]);
      }
      if (createdBadgeIds.length > 0) {
        await migrationPool.query(`DELETE FROM "badges" WHERE "id" = ANY($1::bigint[])`, [createdBadgeIds]);
      }
      if (createdUserIds.length > 0) {
        await migrationPool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]);
      }
    } finally {
      await migrationPool.end();
      await closeAllPools();
    }
  });

  it("Q032：未登录返回 401，普通用户直达返回 403，管理角色未开 MFA 返回 403 MFA_REQUIRED，版主仅看辖区", async () => {
    const anonRes = await overviewGet(new Request("http://127.0.0.1:3000/api/admin/overview"));
    expect(anonRes.status).toBe(401);

    const cookiePolicy = resolveSessionCookiePolicy({ appUrl: "http://127.0.0.1:3000" });
    const memberSess = await createSession({ userId: memberActor.id! });
    const memberRes = await overviewGet(
      new Request("http://127.0.0.1:3000/api/admin/overview", {
        headers: { cookie: `${cookiePolicy.name}=${memberSess.rawToken}` },
      }),
    );
    expect(memberRes.status).toBe(403);

    await expect(getAdminOverview({ actor: noMfaAdminActor })).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.code === "MFA_REQUIRED",
    );

    const modOverview = await getAdminOverview({ actor: modActor });
    expect(modOverview.scope).toBe("moderator");
    expect(modOverview.categoryIds).toEqual([catAId]);
    expect(modOverview.adminOps).toBeNull();
    expect(modOverview.communityOps).toBeNull();

    const adminOverview = await getAdminOverview({ actor: adminActor });
    expect(adminOverview.scope).toBe("global");
    expect(adminOverview.adminOps).not.toBeNull();
    expect(adminOverview.communityOps).not.toBeNull();
  });

  it("Q037：用户掩码检索、禁手授系统徽章、保护最后 owner、角色变更撤销会话及只读脱敏审计", async () => {
    const searchRes = await searchAdminUsers({
      actor: adminActor,
      query: memberActor.email,
      requestId: `req_${tag}_search`,
    });
    expect(searchRes.items).toHaveLength(1);
    expect(searchRes.items[0]?.maskedEmail).not.toBe(memberActor.email);
    expect(searchRes.items[0]?.maskedEmail).toContain("***@");

    // 禁止手授系统角色徽章并写 denied 审计
    await expect(
      updateAdminUserBadge({
        actor: adminActor,
        userId: memberActor.id!,
        badgeId: systemBadgeId,
        enabled: true,
        reason: "尝试越权授予系统角色徽章",
        requestId: `req_${tag}_sysbadge`,
      }),
    ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "FORBIDDEN");

    const auditDenied = await listAuditLogs({
      actor: adminActor,
      target: `user:${memberActor.id!}:badge:`,
    });
    expect(auditDenied.items.some((a) => a.result === "denied")).toBe(true);

    // 允许手授/回收普通徽章
    const granted = await updateAdminUserBadge({
      actor: adminActor,
      userId: memberActor.id!,
      badgeId: normalBadgeId,
      enabled: true,
      reason: "社区测试贡献授予荣誉徽章",
      requestId: `req_${tag}_normbadge_on`,
    });
    expect(granted.status).toBe("granted");

    // 管理员不能降级/变更角色
    await expect(
      updateAdminUserRole({
        actor: adminActor,
        userId: memberActor.id!,
        role: "admin",
        scopeIds: [],
        reason: "管理员越权变更角色测试",
        requestId: `req_${tag}_role_adm`,
      }),
    ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "FORBIDDEN");

    // 若当前库只有 1 位有效 owner，则阻止降级或封禁自己
    const ownerCntRes = await migrationPool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM "users" WHERE "role" = 'owner' AND "status" NOT IN ('banned','closing','erased')`,
    );
    if (Number(ownerCntRes.rows[0]?.cnt ?? "0") === 1) {
      await expect(
        updateAdminUserRole({
          actor: ownerActor,
          userId: ownerActor.id!,
          role: "admin",
          scopeIds: [],
          reason: "尝试降级最后一位所有者",
          requestId: `req_${tag}_last_owner`,
        }),
      ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "FORBIDDEN");

      await expect(
        executeAdminUserAction({
          actor: ownerActor,
          userId: ownerActor.id!,
          action: "ban",
          reason: "尝试封禁最后一位所有者",
          requestId: `req_${tag}_ban_owner`,
        }),
      ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "FORBIDDEN");
    }

    // 所有者变更普通成员为 admin 再改回 user，校验 auth_epoch + 1 且活跃会话全部撤销
    const sessBefore = await createSession({ userId: invitee2.id! });
    await updateAdminUserRole({
      actor: ownerActor,
      userId: invitee2.id!,
      role: "admin",
      scopeIds: [],
      reason: "测试提权撤销会话",
      requestId: `req_${tag}_role_up`,
    });
    const revCheck = await migrationPool.query<{ revoked_at: Date | null }>(
      `SELECT "revoked_at" FROM "user_sessions" WHERE "id" = $1`,
      [sessBefore.session.id],
    );
    expect(revCheck.rows[0]?.revoked_at).not.toBeNull();
    await updateAdminUserRole({
      actor: ownerActor,
      userId: invitee2.id!,
      role: "user",
      scopeIds: [],
      reason: "测试恢复普通成员角色",
      requestId: `req_${tag}_role_down`,
    });
  });

  it("Q038：标签去重合并、非空分类禁归档与迁移、公告到期、批量邀请与候补审批及两层邀请树", async () => {
    const srcSlug = `${tag}-tsrc`;
    const dstSlug = `${tag}-tdst`;
    createdTagSlugs.push(srcSlug, dstSlug);
    const srcTag = await createAdminTag({
      actor: adminActor,
      fields: { slug: srcSlug, name: "源标签", status: "active" },
      requestId: `req_${tag}_tsrc`,
    });
    const dstTag = await createAdminTag({
      actor: adminActor,
      fields: { slug: dstSlug, name: "目标标签", status: "active" },
      requestId: `req_${tag}_tdst`,
    });
    createdTagIds.push(srcTag.id, dstTag.id);

    // 同一主题同时挂两标签（测试合并去重）
    await migrationPool.query(
      `INSERT INTO "topic_tags" ("topic_id", "tag_id") VALUES ($1, $2), ($1, $3)`,
      [topicAId, srcTag.id, dstTag.id],
    );

    const previewMerge = await mergeAdminTags({
      actor: adminActor,
      sourceId: srcTag.id,
      targetId: dstTag.id,
      preview: true,
      reason: "预览重复标签合并影响",
      requestId: `req_${tag}_merge_p`,
    });
    expect(previewMerge.preview).toBe(true);
    expect(previewMerge.deduplicatedTopics).toBe(1);
    expect(previewMerge.projectedTargetUsage).toBe(1);

    const realMerge = await mergeAdminTags({
      actor: adminActor,
      sourceId: srcTag.id,
      targetId: dstTag.id,
      preview: false,
      reason: "执行重复标签合并并保留别名",
      requestId: `req_${tag}_merge_r`,
    });
    expect(realMerge.status).toBe("merged");
    expect(realMerge.projectedTargetUsage).toBe(1);

    const aliasRow = await migrationPool.query<{ canonical_slug: string }>(
      `SELECT "canonical_slug" FROM "aliases" WHERE "kind" = 'tag' AND "slug" = $1`,
      [srcSlug],
    );
    expect(aliasRow.rows[0]?.canonical_slug).toBe(dstSlug);

    // 非空分类禁直接归档
    await expect(
      updateAdminCategory({
        actor: adminActor,
        id: catAId,
        fields: { status: "archived" },
        reason: "尝试归档仍有主题的分类",
        requestId: `req_${tag}_arch_deny`,
      }),
    ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "VERSION_CONFLICT");

    // 迁移预览不影响数据，正式迁移后可归档
    const movePreview = await moveAdminCategory({
      actor: adminActor,
      sourceId: catAId,
      targetId: catBId,
      preview: true,
      reason: "预览迁移主题到分类B",
      requestId: `req_${tag}_move_p`,
    });
    expect(movePreview.affectedTopics).toBe(1);

    await moveAdminCategory({
      actor: adminActor,
      sourceId: catAId,
      targetId: catBId,
      preview: false,
      reason: "执行主题迁移至分类B",
      requestId: `req_${tag}_move_r`,
    });
    const archived = await updateAdminCategory({
      actor: adminActor,
      id: catAId,
      fields: { status: "archived" },
      reason: "主题迁移完毕归档分类A",
      requestId: `req_${tag}_arch_ok`,
    });
    expect(archived.status).toBe("archived");

    // 公告起止校验与到期自动不展
    const pastStart = new Date(Date.now() - 2 * 3600_000).toISOString();
    const pastEnd = new Date(Date.now() - 3600_000).toISOString();
    const expiredAnn = await createAdminAnnouncement({
      actor: adminActor,
      fields: {
        title: `${tag} 已过期公告`,
        body: "此公告应自动下线",
        startsAt: pastStart,
        endsAt: pastEnd,
        status: "published",
      },
      requestId: `req_${tag}_ann_exp`,
    });
    createdAnnouncementIds.push(expiredAnn.id);
    const activeAnns = await listActiveAnnouncements();
    expect(activeAnns.some((a) => a.id === expiredAnn.id)).toBe(false);

    // 批量邀请、撤销、候补审批与两层邀请树
    const batch = await createAdminInvitesBatch({
      actor: adminActor,
      count: 2,
      maxUses: 1,
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      appUrl: "http://127.0.0.1:3000",
      requestId: `req_${tag}_inv_batch`,
    });
    createdInviteIds.push(...batch.items.map((i) => i.id));
    expect(batch.items).toHaveLength(2);
    expect((await revokeAdminInvite({ actor: adminActor, inviteId: batch.items[0]!.id, requestId: `req_${tag}_inv_rev` })).ok).toBe(true);

    // 两层邀请树：member -> invitee1 -> invitee2
    await migrationPool.query(
      `INSERT INTO "redemptions" ("invite_id", "user_id", "inviter_id", "redeemed_at")
       VALUES ($1, $2, $3, now())`,
      [batch.items[1]!.id, invitee1.id, memberActor.id],
    );
    const batch2 = await createAdminInvitesBatch({
      actor: adminActor,
      count: 1,
      maxUses: 1,
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      appUrl: "http://127.0.0.1:3000",
      requestId: `req_${tag}_inv_batch2`,
    });
    createdInviteIds.push(batch2.items[0]!.id);
    await migrationPool.query(
      `INSERT INTO "redemptions" ("invite_id", "user_id", "inviter_id", "redeemed_at")
       VALUES ($1, $2, $3, now())`,
      [batch2.items[0]!.id, invitee2.id, invitee1.id],
    );

    const tree = await getAdminInviteTree({ actor: adminActor, userId: memberActor.id! });
    expect(tree.items).toHaveLength(1);
    expect(tree.items[0]?.userId).toBe(invitee1.id);
    expect(tree.items[0]?.children[0]?.userId).toBe(invitee2.id);

    // 候补审批发绑定邮箱 7 日单次码
    const wlRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "waitlist" ("email_key", "reason", "status", "verified_at")
       VALUES ($1, '希望加入社区讨论', 'pending', now())
       RETURNING "id"::text`,
      [`${tag}_wl@example.invalid`],
    );
    const wlId = wlRes.rows[0]!.id;
    createdWaitlistIds.push(wlId);
    const wlDone = await decideAdminWaitlist({
      actor: adminActor,
      id: wlId,
      decision: "approve",
      reason: "审核资料齐全通过候补",
      appUrl: "http://127.0.0.1:3000",
      requestId: `req_${tag}_wl_ok`,
    });
    expect(wlDone.status).toBe("approved");
  });

  it("Q039：settings If-Match 428/409、改名预览；SMTP 密钥只写不读且空密码保留原密文", async () => {
    const cookiePolicy = resolveSessionCookiePolicy({ appUrl: "http://127.0.0.1:3000" });
    const adminSess = await createSession({ userId: adminActor.id!, elevated: true });

    // 读当前配置
    const getRes = await settingsGet(
      new Request("http://127.0.0.1:3000/api/admin/settings?section=site", {
        headers: { cookie: `${cookiePolicy.name}=${adminSess.rawToken}` },
      }),
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      data: {
        version: number;
        revision: number;
        publishedVersion: number;
        publishedRevision: number;
        values: Record<string, unknown>;
      };
    };
    const currentVersion = getJson.data.version;
    const initialPublishedRevision = getJson.data.publishedRevision;
    expect(getJson.data.publishedVersion).toBe(currentVersion);

    // 缺 If-Match -> 428
    const { issueCsrfToken } = await import("@/modules/identity/http-helpers");
    const csrf = issueCsrfToken(
      {
        session: adminSess.session,
        user: {
          id: adminActor.id!,
          username: "u",
          displayName: "d",
          role: "admin",
          status: "active",
          authEpoch: 0,
          mfaEnabled: true,
        },
        recentlyElevated: true,
      },
      "unused",
    );
    const missingIfMatch = await settingsPut(
      new Request("http://127.0.0.1:3000/api/admin/settings", {
        method: "PUT",
        headers: {
          origin: "http://127.0.0.1:3000",
          "content-type": "application/json",
          "x-csrf-token": csrf,
          cookie: `${cookiePolicy.name}=${adminSess.rawToken}; of_csrf=${csrf}`,
        },
        body: JSON.stringify({
          section: "site",
          mode: "publish",
          reason: "尝试不带版本头发布配置",
          fields: { ...getDefaultSection("site"), name: "新测试站名" },
        }),
      }),
    );
    expect(missingIfMatch.status).toBe(428);

    // 错 If-Match -> 409
    const badIfMatch = await settingsPut(
      new Request("http://127.0.0.1:3000/api/admin/settings", {
        method: "PUT",
        headers: {
          origin: "http://127.0.0.1:3000",
          "content-type": "application/json",
          "x-csrf-token": csrf,
          "if-match": `"${currentVersion + 99}"`,
          cookie: `${cookiePolicy.name}=${adminSess.rawToken}; of_csrf=${csrf}`,
        },
        body: JSON.stringify({
          section: "site",
          mode: "publish",
          reason: "尝试使用过期版本发布配置",
          fields: { ...getDefaultSection("site"), name: "新测试站名" },
        }),
      }),
    );
    expect(badIfMatch.status).toBe(409);

    // 端到端全链路：GET -> PUT draft(If-Match: version) -> GET -> PUT publish(If-Match: publishedVersion) -> PUT revert(If-Match: newPublishedVersion)
    const draftRes = await settingsPut(
      new Request("http://127.0.0.1:3000/api/admin/settings", {
        method: "PUT",
        headers: {
          origin: "http://127.0.0.1:3000",
          "content-type": "application/json",
          "x-csrf-token": csrf,
          "if-match": `"${currentVersion}"`,
          cookie: `${cookiePolicy.name}=${adminSess.rawToken}; of_csrf=${csrf}`,
        },
        body: JSON.stringify({
          section: "site",
          mode: "draft",
          reason: "测试改名预览差异",
          fields: { ...getDefaultSection("site"), name: "改名预览站" },
        }),
      }),
    );
    expect(draftRes.status).toBe(200);
    const draftJson = (await draftRes.json()) as {
      data: { version: number; status: string; diffPreview: Array<{ field: string }> };
    };
    expect(draftJson.data.status).toBe("draft");
    expect(draftJson.data.diffPreview.some((d) => d.field === "site.name")).toBe(true);

    // 再次 GET，应同时返回草稿 version 与已发布 publishedVersion
    const getAfterDraftRes = await settingsGet(
      new Request("http://127.0.0.1:3000/api/admin/settings?section=site", {
        headers: { cookie: `${cookiePolicy.name}=${adminSess.rawToken}` },
      }),
    );
    expect(getAfterDraftRes.status).toBe(200);
    const afterDraftJson = (await getAfterDraftRes.json()) as {
      data: { version: number; publishedVersion: number; publishedRevision: number; state: string };
    };
    expect(afterDraftJson.data.state).toBe("draft");
    expect(afterDraftJson.data.version).toBe(draftJson.data.version);
    expect(afterDraftJson.data.publishedVersion).toBe(currentVersion);

    // 使用 publishedVersion 发布（不得触发 409）
    const pubRes = await settingsPut(
      new Request("http://127.0.0.1:3000/api/admin/settings", {
        method: "PUT",
        headers: {
          origin: "http://127.0.0.1:3000",
          "content-type": "application/json",
          "x-csrf-token": csrf,
          "if-match": `"${afterDraftJson.data.publishedVersion}"`,
          cookie: `${cookiePolicy.name}=${adminSess.rawToken}; of_csrf=${csrf}`,
        },
        body: JSON.stringify({
          section: "site",
          mode: "publish",
          reason: "确认发布改名站配置",
          fields: { ...getDefaultSection("site"), name: "改名发布站" },
        }),
      }),
    );
    expect(pubRes.status).toBe(200);
    const pubJson = (await pubRes.json()) as { data: { version: number; status: string } };
    expect(pubJson.data.status).toBe("published");

    // 若初始存在已发布 revision，验证 PUT revert 全链路
    if (initialPublishedRevision >= 1) {
      const revertRes = await settingsPut(
        new Request("http://127.0.0.1:3000/api/admin/settings", {
          method: "PUT",
          headers: {
            origin: "http://127.0.0.1:3000",
            "content-type": "application/json",
            "x-csrf-token": csrf,
            "if-match": `"${pubJson.data.version}"`,
            cookie: `${cookiePolicy.name}=${adminSess.rawToken}; of_csrf=${csrf}`,
          },
          body: JSON.stringify({
            section: "site",
            mode: "revert",
            reason: "回退至发布前站名配置",
            fields: { revision: initialPublishedRevision },
          }),
        }),
      );
      expect(revertRes.status).toBe(200);
      const revertJson = (await revertRes.json()) as { data: { status: string } };
      expect(revertJson.data.status).toBe("published");
    }

    // SMTP 密钥只写不读 & 空密码保留原密文
    createdSecretKeys.push("smtp:password");
    const firstPass = "FirstSecretPass!2345";
    await updateIntegrationConfig({
      actor: ownerActor,
      service: "smtp",
      fields: {
        enabled: true,
        host: "smtp.example.invalid",
        port: 587,
        tlsMode: "starttls",
        username: "mailer",
        password: firstPass,
        fromName: "OpenForum",
        fromEmail: "noreply@example.invalid",
      },
      reason: "首次配置 SMTP 密钥",
      requestId: `req_${tag}_smtp1`,
    });

    const smtpStatus = await getIntegrationStatus({ actor: ownerActor, service: "smtp" });
    expect(smtpStatus.configured).toBe(true);
    expect(JSON.stringify(smtpStatus)).not.toContain(firstPass);
    expect("password" in smtpStatus).toBe(false);

    // 空密码更新 host 时必须保留原加密密码
    await updateIntegrationConfig({
      actor: ownerActor,
      service: "smtp",
      fields: {
        host: "mail.example.invalid",
        password: "",
      },
      reason: "保留密文仅更新主机名",
      requestId: `req_${tag}_smtp2`,
    });
    const secretRow = await migrationPool.query<{ envelope: string }>(
      `SELECT "envelope" FROM "secrets" WHERE "config_key" = 'smtp:password'`,
    );
    expect(decryptEnvelope(secretRow.rows[0]!.envelope, "integration:smtp:password")).toBe(firstPass);
  });

  it("Q040：邮件脱敏日志、虚拟模板预览、退订后队列重试仍强制抑制", async () => {
    const preview = await previewAdminMailTemplate({
      actor: adminActor,
      template: "notification_reply",
    });
    expect(preview.html).toContain("example.invalid");
    expect(preview.optional).toBe(true);

    const job = await enqueueMailJob(migrationPool, {
      eventKey: `test_optout:${tag}`,
      template: "notification_reply",
      expiresAt: new Date(Date.now() + 3600_000),
      payload: {
        userId: memberActor.id!,
        to: memberActor.email,
        template: "notification_reply",
        siteName: "OpenForum",
        contactEmail: "support@example.invalid",
        appUrl: "http://127.0.0.1:3000",
        variables: { actor: "bob", title: "测试主题", id: "1", page: "1", floor: "2" },
      },
    });
    createdMailJobIds.push(job.id);

    // memberActor 已将 reply 设为 off，重试必须被抑制且清除 sealed_payload
    const retryRes = await retryAdminMailJob({
      actor: adminActor,
      mailJobId: job.id,
      reason: "测试退订后队列重试是否抑制",
      requestId: `req_${tag}_mail_retry`,
    });
    expect(retryRes.status).toBe("cancelled");
    expect(retryRes.reason).toBe("PREF_OPTED_OUT");

    const dbJob = await migrationPool.query<{ status: string; sealed_payload: string | null }>(
      `SELECT "status", "sealed_payload" FROM "mail_jobs" WHERE "id" = $1`,
      [job.id],
    );
    expect(dbJob.rows[0]?.status).toBe("suppressed");
    expect(dbJob.rows[0]?.sealed_payload).toBeNull();

    const logs = await listAdminMailLogs({ actor: adminActor });
    expect(JSON.stringify(logs)).not.toContain("sealed_payload");
    expect(JSON.stringify(logs)).not.toContain(memberActor.email);
  });

  it("Q060 & X015：成长阈值预览不影响线上等级、发布回退生成新版本、所有者带案件号调账与死信重放", async () => {
    const currentGrowth = await getAdminGrowthConfig({ actor: adminActor });

    // 将 Lv.3 阈值从 100 改成 500：仅 preview，memberActor(120 XP) 在线上仍必须为 Lv.3
    const alteredLevels = currentGrowth.levels.map((l) =>
      l.level >= 3 ? { ...l, minXp: l.minXp + 400 } : l,
    );
    const preview = await updateAdminGrowthRules({
      actor: adminActor,
      mode: "preview",
      fields: {
        levels: alteredLevels,
        events: currentGrowth.events,
        repair: currentGrowth.repair,
      },
      reason: "预览提高三级经验门槛影响",
      requestId: `req_${tag}_gp`,
    });
    expect("mode" in preview && preview.mode === "preview").toBe(true);
    expect("downgrades" in preview && preview.downgrades >= 1).toBe(true);

    // X015 核心断言：预览未发布绝不影响线上等级！
    const memberGa = await migrationPool.query<{ level: number }>(
      `SELECT "level" FROM "growth_accounts" WHERE "user_id" = $1`,
      [memberActor.id],
    );
    expect(memberGa.rows[0]?.level).toBe(3);

    // 发布新 revision 后，线上等级必须即时重算（memberActor 120 XP -> Lv.2），rules_revision 更新为新版本
    const pub = await updateAdminGrowthRules({
      actor: adminActor,
      mode: "publish",
      fields: {
        levels: alteredLevels,
        events: currentGrowth.events,
        repair: currentGrowth.repair,
      },
      reason: "正式发布新等级门槛",
      requestId: `req_${tag}_gpub`,
    });
    expect("status" in pub && pub.status === "published").toBe(true);
    const pubRev = "revision" in pub ? pub.revision : 0;

    const memberGaAfterPub = await migrationPool.query<{ level: number; rules_revision: string }>(
      `SELECT "level", "rules_revision"::text FROM "growth_accounts" WHERE "user_id" = $1`,
      [memberActor.id],
    );
    expect(memberGaAfterPub.rows[0]?.level).toBe(2);
    expect(memberGaAfterPub.rows[0]?.rules_revision).toBe(String(pubRev));

    // 回退产生更新 revision，且线上等级即时恢复为 Lv.3
    const rev = await updateAdminGrowthRules({
      actor: adminActor,
      mode: "revert",
      fields: { revision: Number(currentGrowth.revision) },
      reason: "回退至原等级门槛",
      requestId: `req_${tag}_grev`,
    });
    expect("revision" in rev && rev.revision > pubRev).toBe(true);
    const revNum = "revision" in rev ? rev.revision : 0;

    const memberGaAfterRev = await migrationPool.query<{ level: number; rules_revision: string }>(
      `SELECT "level", "rules_revision"::text FROM "growth_accounts" WHERE "user_id" = $1`,
      [memberActor.id],
    );
    expect(memberGaAfterRev.rows[0]?.level).toBe(3);
    expect(memberGaAfterRev.rows[0]?.rules_revision).toBe(String(revNum));

    // 越权 XP 调账：admin 必须被拒
    await expect(
      adjustUserGrowthXp({
        actor: adminActor,
        userId: memberActor.id!,
        quantity: 50,
        caseId,
        reason: "管理员越权调分应当拒绝",
        requestId: `req_${tag}_adj_deny`,
      }),
    ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "FORBIDDEN");

    // 扣减超过可用 XP 必须被拒
    await expect(
      adjustUserGrowthXp({
        actor: ownerActor,
        userId: memberActor.id!,
        quantity: -500,
        caseId,
        reason: "尝试超额扣减经验值",
        requestId: `req_${tag}_adj_over`,
      }),
    ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "VALIDATION_ERROR");

    // 所有者合法调账
    const adjOk = await adjustUserGrowthXp({
      actor: ownerActor,
      userId: memberActor.id!,
      quantity: 20,
      caseId,
      reason: "核实案件误扣补回经验",
      requestId: `req_${tag}_adj_ok`,
    });
    expect(adjOk.status).toBe("applied");

    // 任务创建与停用
    const task = await createAdminTask({
      actor: adminActor,
      fields: {
        slug: `${tag}-task`,
        title: "测试运营任务",
        type: "once",
        event: "profile",
        target: 1,
        xp: 5,
        enabled: true,
      },
      requestId: `req_${tag}_task_c`,
    });
    createdTaskDefIds.push(task.id);
    const taskOff = await updateAdminTask({
      actor: adminActor,
      id: task.id,
      fields: { enabled: false },
      reason: "停用测试任务定义",
      requestId: `req_${tag}_task_off`,
    });
    expect(taskOff.status).toBe("disabled");

    // 榜单开关与重算
    await toggleAdminRankingBoard({
      actor: adminActor,
      board: "checkin",
      enabled: false,
      reason: "临时维护关闭签到榜",
      requestId: `req_${tag}_rk_off`,
    });
    const rkStatus = await getAdminRankingsStatus({ actor: adminActor });
    expect(rkStatus.boards.find((b) => b.board === "checkin")?.enabled).toBe(false);
    // 前台公开榜单与本人排名均须返回 404 NOT_FOUND
    await expect(
      getPublicRankings({ board: "checkin", period: "week" }),
    ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "NOT_FOUND");
    await expect(
      getMyRank({ userId: memberActor.id!, board: "checkin", period: "week" }),
    ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "NOT_FOUND");
    const rkRebuild = await rebuildAdminRanking({
      actor: adminActor,
      board: "level",
      period: "all",
      reason: "手动重算等级排行榜",
      requestId: `req_${tag}_rk_reb`,
    });
    expect(rkRebuild.status).toBe("succeeded");

    // 死信任务重放仅 owner
    const deadRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'search.index', 1, 1, '{}'::jsonb, 'dead', 6, now())
       RETURNING "id"::text`,
      [`dead_${tag}`],
    );
    const deadId = deadRes.rows[0]!.id;

    await expect(
      retryDeadJob({
        actor: adminActor,
        jobId: deadId,
        reason: "管理员越权重放死信",
        requestId: `req_${tag}_job_deny`,
      }),
    ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "FORBIDDEN");

    const retried = await retryDeadJob({
      actor: ownerActor,
      jobId: deadId,
      reason: "所有者确认恢复重放死信",
      requestId: `req_${tag}_job_ok`,
    });
    expect(retried.status).toBe("queued");
  });
});
