import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { generate } from "otplib";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools, getAppPool } from "@/db/client";
import { decryptEnvelope, hashToken } from "@/lib/crypto";
import { listAccountGiveaways, listPublicGiveaways } from "@/modules/giveaways";
import {
  confirmMfaRotationForUser,
  regenerateRecoveryCodesForUser,
  startMfaRotationForUser,
} from "@/modules/identity/account-security";
import {
  authenticateSession,
  confirmMfaEnrollment,
  createSession,
  mfaAadForUser,
  prepareMfaEnrollment,
  verifyAndConsumeTotp,
} from "@/modules/identity";
import { evaluateRegistrationAvailability } from "@/modules/identity/registration-availability";
import {
  createLegalDraft,
  getLegalDocumentPreviewForAdmin,
  getPublicLegalDocument,
  publishLegalDraftById,
} from "@/modules/privacy/legal-admin";
import { listPublicRulings } from "@/modules/moderation";
import { listUserTasks } from "@/modules/tasks";

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (process.env[key] !== undefined) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

describe("RC.4.1 PG 集成回归：法律防泄漏、注册可用性、MFA 无缝重绑与分页稳定性", () => {
  const repoRoot = process.cwd();
  const tag = `rc41i_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;
  let appPool: Pool;
  const createdUserIds: string[] = [];
  const createdLegalDocIds: string[] = [];
  const createdGiveawayIds: string[] = [];
  const createdCategoryIds: string[] = [];

  beforeAll(async () => {
    loadDotEnvIfPresent(repoRoot);
    if (!process.env.APP_ENCRYPTION_KEY) {
      process.env.APP_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    }
    migrationPool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL!, max: 4 });
    migrationPool.on("error", () => {});
    appPool = getAppPool();
  });

  afterAll(async () => {
    if (createdGiveawayIds.length > 0) {
      await migrationPool.query(`DELETE FROM "giveaways" WHERE "id" = ANY($1::bigint[])`, [createdGiveawayIds]).catch(() => {});
    }
    if (createdLegalDocIds.length > 0) {
      await migrationPool.query(`DELETE FROM "legal_documents" WHERE "id" = ANY($1::bigint[])`, [createdLegalDocIds]).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await migrationPool.query(`DELETE FROM "task_instances" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await migrationPool.query(`DELETE FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await migrationPool.query(`DELETE FROM "checkins" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await migrationPool.query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await migrationPool.query(`DELETE FROM "wallets" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await migrationPool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await migrationPool.query(`DELETE FROM "auth_challenges" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await migrationPool.query(`DELETE FROM "recovery_codes" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await migrationPool.query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await migrationPool.query(`DELETE FROM "user_sessions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await migrationPool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
    }
    if (createdCategoryIds.length > 0) {
      await migrationPool.query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds]).catch(() => {});
    }
    await closeAllPools();
    await migrationPool.end().catch(() => {});
  });

  it("未发布法律文档不向公开访问泄漏模板或 {{...}}；后台预览自动注入；发布拦截未替换占位符", async () => {
    const ownerRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until")
       VALUES ($1, $2, $3, $4, 'owner', 'active', now())
       RETURNING "id"::text`,
      [tag, `${tag}@example.test`, `${tag}@example.test`, "RC41 Tester"],
    );
    const ownerId = ownerRes.rows[0]!.id;
    createdUserIds.push(ownerId);

    // 1. 若 cookies 尚无已发布中文版，公开访问必须返回 unpublished 且无模板变量
    const existingPub = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "legal_documents" WHERE "slug" = 'cookies' AND "locale" = 'zh-CN' AND "status" = 'published'`,
    );
    if (Number(existingPub.rows[0]?.cnt ?? "0") === 0) {
      const pub = await getPublicLegalDocument({ slug: "cookies", locale: "zh-CN" });
      expect(pub.document.published).toBe(false);
      expect(pub.document.status).toBe("unpublished");
      expect(pub.document.bodyMd).toBe("");
      expect(pub.document.bodyMd).not.toContain("{{");
    }

    // 2. 后台模板预览仅给授权管理端用，自动填充站点信息但不虚构运营主体
    const preview = await getLegalDocumentPreviewForAdmin({ slug: "terms", locale: "zh-CN" });
    expect(preview.autoFilledKeys.length).toBeGreaterThan(0);
    expect(preview.filledBodyMd).not.toContain("{{siteName}}");
    expect(preview.validation.valid).toBe(false);

    // 3. 含未解析占位符草稿发布必须被拒绝
    const badDraft = await createLegalDraft({
      slug: "dmca",
      locale: "zh-CN",
      body: "# 版权投诉\n\n请联系 {{operator}} 提交申诉材料。",
      actorId: ownerId,
      requestId: `req_${tag}_bad`,
    });
    createdLegalDocIds.push(badDraft.id);
    await expect(
      publishLegalDraftById({
        id: badDraft.id,
        effectiveAt: new Date().toISOString(),
        mandatory: false,
        reason: "测试含占位符阻断发布",
        actorId: ownerId,
        requestId: `req_${tag}_bad_pub`,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("注册可用性严格校验三份必选文档与 Mailpit 沙箱策略", async () => {
    // 当前空库若缺少已发布中文 terms/privacy/guidelines，staging 下必须不可用
    const res = await evaluateRegistrationAvailability({
      pool: appPool,
      env: {
        APP_ENV: "staging",
        NODE_ENV: "production",
        BOOTSTRAP_SMTP_URL: "smtp://mailpit:1025",
      },
    });
    expect(res.available).toBe(false);
    expect(["site_not_installed", "legal_incomplete", "mail_test_sandbox_only", "registration_closed"]).toContain(
      res.reason,
    );
  });

  it("站长正式交接闭环：重绑中途取消不破坏原 MFA → 确认后替换密钥/重发恢复码/撤销全部旧会话/记审计", async () => {
    const uName = `${tag}_mfa`.slice(0, 24);
    const uRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until")
       VALUES ($1, $2, $3, 'RC41 Owner', 'owner', 'active', now())
       RETURNING "id"::text`,
      [uName, `${uName}@example.test`, `${uName}@example.test`],
    );
    const userId = uRes.rows[0]!.id;
    createdUserIds.push(userId);

    // 初始绑定旧 TOTP
    const oldSetup = await prepareMfaEnrollment({ userId, accountLabel: `${uName}@example.test` });
    const nowSec = Math.floor(Date.now() / 1000);
    const oldCode0 = await generate({ secret: oldSetup.secret, epoch: nowSec });
    const oldConfirm = await confirmMfaEnrollment({ userId, token: oldCode0 });
    expect(oldConfirm.recoveryCodes).toHaveLength(10);

    const s1 = await createSession({ userId, elevated: true, client: appPool });
    const s2 = await createSession({ userId, elevated: false, client: appPool });

    // 1. 发起无缝重绑，暂不确认：验证原 MFA 密文未被改动
    const rot1 = await startMfaRotationForUser({
      userId,
      recentlyElevated: true,
      browserHash: hashToken(`browser:${tag}`),
    });
    expect(rot1.secret).not.toBe(oldSetup.secret);
    const factorMid = await migrationPool.query<{ sealed_secret: string }>(
      `SELECT "sealed_secret" FROM "mfa_factors" WHERE "user_id" = $1`,
      [userId],
    );
    expect(decryptEnvelope(factorMid.rows[0]!.sealed_secret, mfaAadForUser(userId))).toBe(oldSetup.secret);

    // 2. 使用新密钥完成确认 -> 原子替换密钥、发新 10 枚恢复码、全端撤销旧会话、写审计 mfa.rotate
    const rotNow = new Date((nowSec + 30) * 1000);
    const newCode = await generate({ secret: rot1.secret, epoch: nowSec + 30 });
    const rotDone = await confirmMfaRotationForUser({
      userId,
      challengeId: rot1.challengeId,
      totp: newCode,
      recentlyElevated: true,
      browserHash: hashToken(`browser:${tag}`),
      requestId: `req_${tag}_rot`,
      now: rotNow,
    });
    expect(rotDone.recoveryCodes).toHaveLength(10);
    expect(rotDone.requiresRelogin).toBe(true);
    expect(rotDone.revokedSessions).toBeGreaterThanOrEqual(2);
    expect(await authenticateSession(s1.rawToken, { client: appPool })).toBeNull();
    expect(await authenticateSession(s2.rawToken, { client: appPool })).toBeNull();

    const factorAfter = await migrationPool.query<{ sealed_secret: string }>(
      `SELECT "sealed_secret" FROM "mfa_factors" WHERE "user_id" = $1`,
      [userId],
    );
    expect(decryptEnvelope(factorAfter.rows[0]!.sealed_secret, mfaAadForUser(userId))).toBe(rot1.secret);

    // 3. 重新生成恢复码（推进至下一个 30s 时间步，验证新密钥有效 TOTP + 写审计 mfa.recovery_codes.regenerate）
    const s3 = await createSession({ userId, elevated: true, client: appPool });
    const regenNow = new Date((nowSec + 60) * 1000);
    const newCodeNext = await generate({ secret: rot1.secret, epoch: nowSec + 60 });
    const regen = await regenerateRecoveryCodesForUser({
      userId,
      totp: newCodeNext,
      recentlyElevated: true,
      sessionId: s3.session.id,
      requestId: `req_${tag}_regen`,
      now: regenNow,
    });
    expect(regen.recoveryCodes).toHaveLength(10);
    expect(regen.recoveryCodes).not.toEqual(rotDone.recoveryCodes);

    // 确认审计日志记录完整
    const auditRes = await migrationPool.query<{ action: string }>(
      `SELECT "action" FROM "audit" WHERE "actor_id" = $1 AND "action" IN ('mfa.rotate', 'mfa.recovery_codes.regenerate')`,
      [userId],
    );
    const actions = new Set(auditRes.rows.map((r) => r.action));
    expect(actions.has("mfa.rotate")).toBe(true);
    expect(actions.has("mfa.recovery_codes.regenerate")).toBe(true);

    // 确认原 TOTP 不再通过
    await expect(
      verifyAndConsumeTotp({ userId, token: oldCode0, now: new Date((nowSec + 120) * 1000) }),
    ).rejects.toMatchObject({ code: "MFA_REQUIRED" });
  });

  it("分页接口（giveaways / my giveaways / ruling / tasks）稳定无重无漏", async () => {
    const uName = `${tag}_pg`.slice(0, 24);
    const uRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until")
       VALUES ($1, $2, $3, 'RC41 Pager', 'user', 'active', now())
       RETURNING "id"::text`,
      [uName, `${uName}@example.test`, `${uName}@example.test`],
    );
    const userId = uRes.rows[0]!.id;
    createdUserIds.push(userId);

    // 插入 25 条公开抽奖活动（同时间戳边界验证 id DESC 稳定排序）
    const baseTs = new Date("2026-12-01T00:00:00.000Z");
    const closeTs = new Date("2027-01-01T00:00:00.000Z");
    const drawTs = new Date("2027-01-01T01:00:00.000Z");
    for (let i = 0; i < 25; i += 1) {
      const gRes = await migrationPool.query<{ id: string }>(
        `INSERT INTO "giveaways"
           ("owner_id", "official", "entry_mode", "allow_op", "result_visibility",
            "title", "description", "starts_at", "closes_at", "draw_at",
            "rules_revision", "rules_snapshot", "max_entries", "minimum", "state",
            "created_at", "updated_at")
         VALUES ($1, true, 'button', false, 'masked',
                 $2, '测试抽奖活动描述', $3, $4, $5,
                 1, '{}'::jsonb, 100, 1, 'open',
                 $3, $3)
         RETURNING "id"::text`,
        [userId, `${tag} 活动 ${i}`, baseTs, closeTs, drawTs],
      );
      createdGiveawayIds.push(gRes.rows[0]!.id);
    }

    const p1 = await listPublicGiveaways({ state: "open", page: 1, pageSize: 12 });
    const p2 = await listPublicGiveaways({ state: "open", page: 2, pageSize: 12 });
    const p3 = await listPublicGiveaways({ state: "open", page: 3, pageSize: 12 });
    const ids = [...p1.items, ...p2.items, ...p3.items].map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const gid of createdGiveawayIds) {
      expect(ids).toContain(gid);
    }

    const mine = await listAccountGiveaways({
      actor: { id: userId, role: "user", mfaEnabled: false },
      tab: "hosted",
      page: 2,
      pageSize: 10,
    });
    expect(mine.total).toBe(25);
    expect(mine.items).toHaveLength(10);
    expect(mine.hasMore).toBe(true);

    const rulings = await listPublicRulings({ page: 1, pageSize: 10 });
    expect(typeof rulings.total).toBe("number");

    const tasks = await listUserTasks(userId, { page: 1, pageSize: 5 });
    expect(typeof tasks.total).toBe("number");
  });
});
