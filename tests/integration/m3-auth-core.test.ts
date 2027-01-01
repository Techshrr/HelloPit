import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools, getAppPool } from "@/db/client";
import { hashToken } from "@/lib/crypto";
import { AppError, isAppError } from "@/lib/http/errors";
import { authenticateSession, createSession } from "@/modules/identity/session";
import {
  createPendingSignup,
  normalizeEmailAddress,
} from "@/modules/identity/pending";
import {
  INITIAL_SIGNUP_POINTS,
  finalizeRegistration,
  readPublicRegistrationContext,
} from "@/modules/identity/registration";
import {
  GENERIC_LOGIN_ERROR,
  GENERIC_REGISTER_MESSAGE,
  confirmEmailVerificationToken,
  loginWithPassword,
  previewEmailVerificationToken,
  requestEmailRegistration,
} from "@/modules/identity/local-auth";
import {
  GENERIC_FORGOT_MESSAGE,
  confirmEmailChange,
  confirmPasswordReset,
  requestEmailChange,
  requestPasswordReset,
} from "@/modules/identity/password-email";
import {
  createPersonalInvite,
  generateInviteCode,
  hashInviteCode,
  inspectInviteCode,
  submitWaitlistRequest,
  validateAndCreateInviteHint,
} from "@/modules/invites";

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
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

describe("M3 auth-core PostgreSQL 集成测试 (Q015, Q016, Q017, Q021)", () => {
  const repoRoot = process.cwd();
  const tag = `m3ac_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;
  let appPool: Pool;
  const createdUserIds = new Set<string>();
  const createdInviteIds = new Set<string>();
  const createdPendingDigests = new Set<string>();
  const createdEmailKeys = new Set<string>();
  const createdSettingIds = new Set<string>();
  const createdBrowserHashes = new Set<string>();
  const createdLegalDocIds: string[] = [];
  let creatorUserId = "";
  let policyRevision = 1;
  let mandatoryPolicyIds: string[] = [];
  let originalSysWalletBalance = "0";
  const STRONG_PWD = "Mount!Rainier Trail 2026 Safe";
  const STRONG_PWD_2 = "Pacific!Northwest Forest 2027";

  async function seedTempUser(opts: {
    label: string;
    password?: string | null;
    daysAgo?: number;
    likes?: number;
    role?: "user" | "admin";
    mfa?: boolean;
  }): Promise<{ id: string; email: string; emailKey: string; username: string }> {
    const email = `${tag}_${opts.label}@example.test`;
    const emailKey = email.toLowerCase();
    const username = `${tag}_${opts.label}`.toLowerCase().slice(0, 24);
    createdEmailKeys.add(emailKey);
    const { hashPassword } = await import("@/lib/crypto");
    const passwordHash =
      opts.password === null
        ? null
        : await hashPassword(opts.password ?? STRONG_PWD, { skipPolicyCheck: true } as never, {
            skipPolicyCheck: true,
          });
    const createdAt = new Date(Date.now() - (opts.daysAgo ?? 0) * 24 * 60 * 60 * 1000);
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "password_hash", "verified_at", "display_name",
          "role", "status", "auth_epoch", "sandbox_until", "reputation", "received_likes",
          "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', 0, now() + interval '7 days', 10, $8, $5, $5)
       RETURNING "id"::text`,
      [
        username,
        email,
        emailKey,
        passwordHash,
        createdAt,
        `Test ${opts.label}`,
        opts.role ?? "user",
        opts.likes ?? 0,
      ],
    );
    const id = res.rows[0]!.id;
    createdUserIds.add(id);

    if (opts.mfa) {
      const { generateTotpSetup } = await import("@/modules/identity/mfa");
      const setup = await generateTotpSetup({ userId: id, accountLabel: email });
      await migrationPool.query(
        `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
         VALUES ($1, $2, 0, now())`,
        [id, setup.sealedSecret],
      );
    }

    return { id, email, emailKey, username };
  }

  async function createInviteRow(maxUses = 1, expiresOffsetMs = 7 * 24 * 3600 * 1000): Promise<{
    id: string;
    code: string;
  }> {
    const code = generateInviteCode();
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "invites"
         ("code_hash", "creator_id", "status", "max_uses", "used_count", "expires_at")
       VALUES ($1, $2, 'active', $3, 0, $4)
       RETURNING "id"::text`,
      [hashInviteCode(code), creatorUserId, maxUses, new Date(Date.now() + expiresOffsetMs)],
    );
    const id = res.rows[0]!.id;
    createdInviteIds.add(id);
    return { id, code };
  }

  async function makeVerifiedPending(
    label: string,
    opts?: { oauth?: boolean },
  ): Promise<{
    rawToken: string;
    emailKey: string;
    browserHash: string;
  }> {
    const email = `${tag}_${label}@example.test`;
    const normalized = normalizeEmailAddress(email);
    createdEmailKeys.add(normalized.key);
    const browserHash = hashToken(`browser:${tag}:${label}`);
    createdBrowserHashes.add(browserHash);
    const created = await createPendingSignup({
      emailKey: normalized.key,
      verifiedAt: new Date(),
      provider: opts?.oauth ? "google" : null,
      subject: opts?.oauth ? `sub_${tag}_${label}` : null,
      browserHash,
      bypassEvidence: { emailOriginal: normalized.original },
      client: appPool,
    });
    createdPendingDigests.add(created.pending.digest);
    return { rawToken: created.rawToken, emailKey: normalized.key, browserHash };
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(repoRoot);
    if (!process.env.APP_ENCRYPTION_KEY) {
      process.env.APP_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    }
    const migUrl = process.env.MIGRATION_DATABASE_URL;
    if (!migUrl || !process.env.DATABASE_URL) {
      throw new Error("缺少 MIGRATION_DATABASE_URL 或 DATABASE_URL");
    }
    migrationPool = new Pool({ connectionString: migUrl, max: 6 });
    migrationPool.on("error", () => {});
    appPool = getAppPool();

    const sysWallet = await migrationPool.query<{ balance: string }>(
      `SELECT "balance"::text FROM "wallets" WHERE "kind" = 'system'`,
    );
    originalSysWalletBalance = sysWallet.rows[0]?.balance ?? "0";

    const creator = await seedTempUser({
      label: "inviter",
      daysAgo: 45,
      likes: 20,
    });
    creatorUserId = creator.id;

    // 准备已发布且无未解析占位符的必选中文法律文档（terms / privacy / guidelines）
    for (const slug of ["terms", "privacy", "guidelines"] as const) {
      const existing = await migrationPool.query<{ id: string; snapshot: { bodyMd?: string } }>(
        `SELECT "id"::text, "snapshot" FROM "legal_documents"
         WHERE "slug" = $1 AND "locale" = 'zh-CN' AND "status" = 'published'
         ORDER BY "revision" DESC LIMIT 1`,
        [slug],
      );
      const bodyMd = existing.rows[0]?.snapshot?.bodyMd ?? "";
      if (existing.rows[0] && bodyMd.trim() && !bodyMd.includes("{{")) {
        continue;
      }
      const maxRev = await migrationPool.query<{ max_rev: string | null }>(
        `SELECT MAX("revision")::text AS max_rev FROM "legal_documents" WHERE "slug" = $1 AND "locale" = 'zh-CN'`,
        [slug],
      );
      const nextRev = Number(maxRev.rows[0]?.max_rev ?? 0) + 1;
      const title = slug === "terms" ? "服务条款" : slug === "privacy" ? "隐私政策" : "社区准则";
      const snap = { title, bodyMd: `# ${title}\n\n测试用正式中文条款正文内容。` };
      const ins = await migrationPool.query<{ id: string }>(
        `INSERT INTO "legal_documents"
           ("slug", "locale", "revision", "snapshot", "checksum", "status", "effective_at", "published_at", "mandatory")
         VALUES ($1, 'zh-CN', $2, $3::jsonb, $4, 'published', now() - interval '1 day', now() - interval '1 day', true)
         RETURNING "id"::text`,
        [slug, nextRev, JSON.stringify(snap), hashToken(JSON.stringify(snap))],
      );
      if (ins.rows[0]) createdLegalDocIds.push(ins.rows[0].id);
    }

    const ctx = await readPublicRegistrationContext(appPool);
    policyRevision = ctx.policyRevision;
    mandatoryPolicyIds = ctx.mandatoryLegalDocs.map((d) => d.id);
  });

  afterAll(async () => {
    if (migrationPool) {
      try {
        // 先找所有因本次测试建号产生的新用户 ID
        if (createdEmailKeys.size > 0) {
          const emailList = [...createdEmailKeys];
          const foundUsers = await migrationPool.query<{ id: string }>(
            `SELECT "id"::text FROM "users" WHERE "email_key" = ANY($1::text[])`,
            [emailList],
          );
          for (const r of foundUsers.rows) createdUserIds.add(r.id);

          // 清理 mail_jobs（按 recipient_hash）
          const recipientHashes = emailList.map((e) => hashToken(`recipient:${e}`));
          const mjRes = await migrationPool.query<{ id: string }>(
            `SELECT "id"::text FROM "mail_jobs" WHERE "recipient_hash" = ANY($1::text[])`,
            [recipientHashes],
          );
          const mjIds = mjRes.rows.map((r) => r.id);
          if (mjIds.length > 0) {
            await migrationPool.query(`DELETE FROM "mail_logs" WHERE "job_id" = ANY($1::bigint[])`, [mjIds]);
            await migrationPool.query(`DELETE FROM "mail_jobs" WHERE "id" = ANY($1::bigint[])`, [mjIds]);
          }

          await migrationPool.query(`DELETE FROM "waitlist" WHERE "email_key" = ANY($1::text[])`, [emailList]);
          await migrationPool.query(`DELETE FROM "pending_signups" WHERE "email_key" = ANY($1::text[])`, [emailList]);
          await migrationPool.query(
            `DELETE FROM "auth_challenges" WHERE "state_hash" = ANY($1::text[])`,
            [emailList.map((e) => hashToken(`email:${e}`))],
          );
        }

        if (createdBrowserHashes.size > 0) {
          await migrationPool.query(
            `DELETE FROM "auth_challenges" WHERE "browser_hash" = ANY($1::text[])`,
            [[...createdBrowserHashes]],
          );
        }

        if (createdPendingDigests.size > 0) {
          await migrationPool.query(
            `DELETE FROM "pending_signups" WHERE "digest" = ANY($1::text[])`,
            [[...createdPendingDigests]],
          );
        }

        const userIds = [...createdUserIds];
        if (userIds.length > 0) {
          // 找这些用户创建的所有邀请码
          const invRes = await migrationPool.query<{ id: string }>(
            `SELECT "id"::text FROM "invites" WHERE "creator_id" = ANY($1::bigint[])`,
            [userIds],
          );
          for (const r of invRes.rows) createdInviteIds.add(r.id);

          // 找这些用户涉及的 wallets / transfers / entries
          const walletRes = await migrationPool.query<{ id: string }>(
            `SELECT "id"::text FROM "wallets" WHERE "user_id" = ANY($1::bigint[])`,
            [userIds],
          );
          const walletIds = walletRes.rows.map((r) => r.id);
          if (walletIds.length > 0) {
            const trRes = await migrationPool.query<{ id: string }>(
              `SELECT "id"::text FROM "transfers"
               WHERE "from_id" = ANY($1::bigint[]) OR "to_id" = ANY($1::bigint[])`,
              [walletIds],
            );
            const trIds = trRes.rows.map((r) => r.id);
            if (trIds.length > 0) {
              const cleanupClient = await migrationPool.connect();
              try {
                await cleanupClient.query("BEGIN");
                await cleanupClient.query(`DELETE FROM "entries" WHERE "transfer_id" = ANY($1::bigint[])`, [trIds]);
                await cleanupClient.query(`DELETE FROM "transfers" WHERE "id" = ANY($1::bigint[])`, [trIds]);
                await cleanupClient.query("COMMIT");
              } catch (err) {
                await cleanupClient.query("ROLLBACK").catch(() => {});
                throw err;
              } finally {
                cleanupClient.release();
              }
            }
            await migrationPool.query(`DELETE FROM "wallets" WHERE "id" = ANY($1::bigint[])`, [walletIds]);
          }

          await migrationPool.query(`DELETE FROM "redemptions" WHERE "user_id" = ANY($1::bigint[]) OR "inviter_id" = ANY($1::bigint[])`, [userIds]);
          await migrationPool.query(`DELETE FROM "invite_quotas" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
          await migrationPool.query(`DELETE FROM "consents" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
          await migrationPool.query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
          await migrationPool.query(`DELETE FROM "user_badges" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
          await migrationPool.query(`DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[]) AND "kind" LIKE 'mail.welcome%'`, [userIds]);
          await migrationPool.query(`DELETE FROM "auth_challenges" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
          await migrationPool.query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
          await migrationPool.query(`DELETE FROM "recovery_codes" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
          await migrationPool.query(`DELETE FROM "user_sessions" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
          await migrationPool.query(`DELETE FROM "identities" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
        }

        if (createdInviteIds.size > 0) {
          const invIds = [...createdInviteIds];
          await migrationPool.query(`DELETE FROM "redemptions" WHERE "invite_id" = ANY($1::bigint[])`, [invIds]);
          await migrationPool.query(`DELETE FROM "invites" WHERE "id" = ANY($1::bigint[])`, [invIds]);
        }

        if (userIds.length > 0) {
          await migrationPool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [userIds]);
        }

        if (createdSettingIds.size > 0) {
          await migrationPool.query(`DELETE FROM "settings" WHERE "id" = ANY($1::bigint[])`, [[...createdSettingIds]]);
          await migrationPool.query(`UPDATE "settings" SET "state" = 'published' WHERE "config_key" = 'seed' AND "revision" = 1`);
          await migrationPool.query(`UPDATE "settings" SET "state" = 'published' WHERE "config_key" = 'registration' AND "revision" = 1`);
        }

        if (createdLegalDocIds.length > 0) {
          await migrationPool.query(`DELETE FROM "legal_documents" WHERE "id" = ANY($1::bigint[])`, [createdLegalDocIds]);
        }

        // 恢复系统钱包余额至测试前基线
        await migrationPool.query(
          `UPDATE "wallets" SET "balance" = $1 WHERE "kind" = 'system'`,
          [originalSysWalletBalance],
        );
      } finally {
        await migrationPool.end().catch(() => {});
      }
    }
    await closeAllPools();
  });

  it("Q015: 10 个已验证 pending 并发抢末码 -> 恰 1 成功、9 INVITE_INVALID、双分录 10 积分与单一欢迎事件", async () => {
    const invite = await createInviteRow(1);
    const pendings = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        makeVerifiedPending(`race_${idx}`, { oauth: true }),
      ),
    );

    const results = await Promise.allSettled(
      pendings.map((p, idx) =>
        finalizeRegistration({
          pendingToken: p.rawToken,
          browserHash: p.browserHash,
          username: `${tag}_r${idx}`.toLowerCase().slice(0, 24),
          inviteCode: invite.code,
          policyIds: mandatoryPolicyIds,
          policyRevision,
          accept: true,
          privacyRead: true,
          pool: appPool,
        }),
      ),
    );

    const succeeded = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");

    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(9);
    for (const f of failed) {
      expect(isAppError(f.reason) && f.reason.code === "INVITE_INVALID").toBe(true);
    }

    const winner = succeeded[0]!.value;
    createdUserIds.add(winner.user.id);

    // 校验邀请码恰好扣 1 次
    const invRow = await migrationPool.query<{ used_count: number; status: string }>(
      `SELECT "used_count", "status" FROM "invites" WHERE "id" = $1`,
      [invite.id],
    );
    expect(invRow.rows[0]?.used_count).toBe(1);
    expect(invRow.rows[0]?.status).toBe("used");

    // 校验恰好 1 条 redemption
    const redRes = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "redemptions" WHERE "invite_id" = $1`,
      [invite.id],
    );
    expect(Number(redRes.rows[0]?.cnt)).toBe(1);

    // 校验 growth_accounts 初始化 + 用户钱包 10 积分 + 双分录平衡
    const gaRes = await migrationPool.query<{ level: number; xp: string }>(
      `SELECT "level", "xp"::text FROM "growth_accounts" WHERE "user_id" = $1`,
      [winner.user.id],
    );
    expect(gaRes.rows[0]?.level).toBe(1);
    expect(gaRes.rows[0]?.xp).toBe("0");

    const wRes = await migrationPool.query<{ id: string; balance: string }>(
      `SELECT "id"::text, "balance"::text FROM "wallets" WHERE "user_id" = $1`,
      [winner.user.id],
    );
    expect(Number(wRes.rows[0]?.balance)).toBe(INITIAL_SIGNUP_POINTS);

    const entRes = await migrationPool.query<{ sum_delta: string }>(
      `SELECT sum("delta")::text AS sum_delta
       FROM "entries"
       WHERE "transfer_id" IN (SELECT "id" FROM "transfers" WHERE "to_id" = $1)`,
      [wRes.rows[0]!.id],
    );
    expect(entRes.rows[0]?.sum_delta).toBe("0");

    // 校验恰好 1 条 welcome / welcome_seed outbox
    const obRes = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "outbox"
       WHERE "aggregate_id" = $1 AND "kind" LIKE 'mail.welcome%'`,
      [winner.user.id],
    );
    expect(Number(obRes.rows[0]?.cnt)).toBe(1);
  });

  it("Q015: 核销后发生冲突整笔回滚，绝不扣码也不留孤儿数据", async () => {
    const invite = await createInviteRow(1);
    const pending = await makeVerifiedPending("rollback_case");

    await expect(
      finalizeRegistration({
        pendingToken: pending.rawToken,
        browserHash: pending.browserHash,
        username: `${tag}_rb1`.toLowerCase().slice(0, 24),
        password: STRONG_PWD,
        inviteCode: invite.code,
        policyIds: mandatoryPolicyIds,
        policyRevision,
        accept: true,
        privacyRead: true,
        pool: appPool,
        beforeCommitHook: async () => {
          throw new AppError("VERSION_CONFLICT", { message: "模拟核销后用户名冲突" });
        },
      }),
    ).rejects.toThrow();

    const invRow = await migrationPool.query<{ used_count: number; status: string }>(
      `SELECT "used_count", "status" FROM "invites" WHERE "id" = $1`,
      [invite.id],
    );
    expect(invRow.rows[0]?.used_count).toBe(0);
    expect(invRow.rows[0]?.status).toBe("active");

    const userRow = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "users" WHERE "email_key" = $1`,
      [pending.emailKey],
    );
    expect(Number(userRow.rows[0]?.cnt)).toBe(0);
  });

  it("Q015: 策略修订变更返回 409 POLICY_CHANGED", async () => {
    const pending = await makeVerifiedPending("policy_changed");
    await expect(
      finalizeRegistration({
        pendingToken: pending.rawToken,
        browserHash: pending.browserHash,
        username: `${tag}_pc1`.toLowerCase().slice(0, 24),
        password: STRONG_PWD,
        policyIds: mandatoryPolicyIds,
        policyRevision: policyRevision + 99,
        accept: true,
        privacyRead: true,
        pool: appPool,
      }),
    ).rejects.toMatchObject({ code: "POLICY_CHANGED" });
  });

  it("Q015: 种子窗口 [launch_at, deadline_at) 窗口内授徽章、截止瞬间不授", async () => {
    const launchAt = new Date("2026-06-01T00:00:00.000Z");
    const deadlineAt = new Date(launchAt.getTime() + 10 * 24 * 60 * 60 * 1000);

    // 临时发布测试用 seed 配置修订
    await migrationPool.query(`UPDATE "settings" SET "state" = 'archived' WHERE "config_key" = 'seed' AND "state" = 'published'`);
    const maxRevRes = await migrationPool.query<{ m: string | null }>(
      `SELECT MAX("revision")::text AS m FROM "settings" WHERE "config_key" = 'seed'`,
    );
    const nextRev = Number(maxRevRes.rows[0]?.m ?? 1) + 1;
    const insertedSetting = await migrationPool.query<{ id: string }>(
      `INSERT INTO "settings" ("config_key", "value", "state", "revision")
       VALUES ('seed', $1::jsonb, 'published', $2)
       RETURNING "id"::text`,
      [
        JSON.stringify({
          enabled: true,
          launchAt: launchAt.toISOString(),
          windowDays: 10,
          badge: "seed_member",
          label: "种子用户",
        }),
        nextRev,
      ],
    );
    createdSettingIds.add(insertedSetting.rows[0]!.id);

    const pInside = await makeVerifiedPending("seed_in");
    const pAtDeadline = await makeVerifiedPending("seed_out");

    const rIn = await finalizeRegistration({
      pendingToken: pInside.rawToken,
      browserHash: pInside.browserHash,
      username: `${tag}_sdin`.toLowerCase().slice(0, 24),
      password: STRONG_PWD,
      policyIds: mandatoryPolicyIds,
      policyRevision,
      accept: true,
      privacyRead: true,
      now: new Date(deadlineAt.getTime() - 1),
      pool: appPool,
    });
    createdUserIds.add(rIn.user.id);
    expect(rIn.seedGranted).toBe(true);
    expect(rIn.welcomeTemplate).toBe("welcome_seed");

    const rOut = await finalizeRegistration({
      pendingToken: pAtDeadline.rawToken,
      browserHash: pAtDeadline.browserHash,
      username: `${tag}_sdout`.toLowerCase().slice(0, 24),
      password: STRONG_PWD,
      policyIds: mandatoryPolicyIds,
      policyRevision,
      accept: true,
      privacyRead: true,
      now: deadlineAt,
      pool: appPool,
    });
    createdUserIds.add(rOut.user.id);
    expect(rOut.seedGranted).toBe(false);
    expect(rOut.welcomeTemplate).toBe("welcome");
  });

  it("Q016: register 防枚举、verify-email GET 不消费且 POST 单次消费、MFA 受限挑战", async () => {
    const newEmail = `${tag}_reg_new@example.test`;
    createdEmailKeys.add(newEmail.toLowerCase());
    const existing = await seedTempUser({ label: "reg_old", mfa: true });

    const rNew = await requestEmailRegistration({
      email: newEmail,
      siteName: "OpenForum",
      contactEmail: "support@example.invalid",
      appUrl: "http://127.0.0.1:3000",
      pool: appPool,
    });
    const rOld = await requestEmailRegistration({
      email: existing.email,
      siteName: "OpenForum",
      contactEmail: "support@example.invalid",
      appUrl: "http://127.0.0.1:3000",
      pool: appPool,
    });
    expect(rNew.message).toBe(GENERIC_REGISTER_MESSAGE);
    expect(rOld.message).toBe(GENERIC_REGISTER_MESSAGE);

    // 验证旧号投递的是 existing_login
    const mjOld = await migrationPool.query<{ template: string }>(
      `SELECT "template" FROM "mail_jobs" WHERE "recipient_hash" = $1`,
      [hashToken(`recipient:${existing.emailKey}`)],
    );
    expect(mjOld.rows[0]?.template).toBe("existing_login");

    // 创建 verify_email 令牌并测试 GET 不消费 + POST 单次消费
    const { createAuthChallenge, VERIFY_EMAIL_TTL_MS } = await import("@/modules/identity/pending");
    const ch = await createAuthChallenge({
      kind: "verify_email",
      stateHash: hashToken(`email:${newEmail.toLowerCase()}`),
      payload: { email: newEmail, emailKey: newEmail.toLowerCase() },
      ttlMs: VERIFY_EMAIL_TTL_MS,
      client: appPool,
    });

    const p1 = await previewEmailVerificationToken(ch.rawToken, { pool: appPool });
    const p2 = await previewEmailVerificationToken(ch.rawToken, { pool: appPool });
    expect(p1.valid).toBe(true);
    expect(p2.valid).toBe(true);

    const browserHash = hashToken(`browser:${tag}:verify`);
    createdBrowserHashes.add(browserHash);
    const confirmed = await confirmEmailVerificationToken({
      rawToken: ch.rawToken,
      browserHash,
      pool: appPool,
    });
    expect(confirmed.next).toBe("complete_signup");
    if (confirmed.next === "complete_signup") {
      createdPendingDigests.add(hashToken(confirmed.pendingToken));
    }
    await expect(
      confirmEmailVerificationToken({ rawToken: ch.rawToken, browserHash, pool: appPool }),
    ).rejects.toMatchObject({ code: "TOKEN_EXPIRED" });

    // 登录错误与用户不存在均返回相同错误文案
    await expect(
      loginWithPassword({
        email: `${tag}_ghost@example.test`,
        password: "wrong-password-12345",
        pool: appPool,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", message: GENERIC_LOGIN_ERROR });

    // 开 MFA 用户登录返回 next: 'mfa' 且不直接创建正式会话
    const mfaLogin = await loginWithPassword({
      email: existing.email,
      password: STRONG_PWD,
      pool: appPool,
    });
    expect(mfaLogin.next).toBe("mfa");
    const sessCount = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "user_sessions" WHERE "user_id" = $1`,
      [existing.id],
    );
    expect(Number(sessCount.rows[0]?.cnt)).toBe(0);
  });

  it("Q017: 忘记密码防枚举、纯第三方 provider_hint、并发重置仅一次成功、旧会话失效与换邮", async () => {
    const localUser = await seedTempUser({ label: "pwd_local" });
    const oauthUser = await seedTempUser({ label: "pwd_oauth", password: null });

    const f1 = await requestPasswordReset({
      email: localUser.email,
      siteName: "OpenForum",
      contactEmail: "support@example.invalid",
      appUrl: "http://127.0.0.1:3000",
      pool: appPool,
    });
    const f2 = await requestPasswordReset({
      email: oauthUser.email,
      siteName: "OpenForum",
      contactEmail: "support@example.invalid",
      appUrl: "http://127.0.0.1:3000",
      pool: appPool,
    });
    expect(f1.message).toBe(GENERIC_FORGOT_MESSAGE);
    expect(f2.message).toBe(GENERIC_FORGOT_MESSAGE);

    const oauthMail = await migrationPool.query<{ template: string }>(
      `SELECT "template" FROM "mail_jobs" WHERE "recipient_hash" = $1`,
      [hashToken(`recipient:${oauthUser.emailKey}`)],
    );
    expect(oauthMail.rows[0]?.template).toBe("provider_hint");

    // 创建活跃旧会话
    const oldSess = await createSession({ userId: localUser.id, client: appPool });
    expect(await authenticateSession(oldSess.rawToken, { client: appPool })).not.toBeNull();

    // 生成重置令牌并并发双击
    const { createAuthChallenge, RESET_PASSWORD_TTL_MS } = await import("@/modules/identity/pending");
    const resetCh = await createAuthChallenge({
      kind: "reset_password",
      userId: localUser.id,
      epoch: 0,
      payload: { emailKey: localUser.emailKey },
      ttlMs: RESET_PASSWORD_TTL_MS,
      client: appPool,
    });

    const resetAttempts = await Promise.allSettled([
      confirmPasswordReset({
        rawToken: resetCh.rawToken,
        newPassword: STRONG_PWD_2,
        siteName: "OpenForum",
        contactEmail: "support@example.invalid",
        appUrl: "http://127.0.0.1:3000",
        pool: appPool,
      }),
      confirmPasswordReset({
        rawToken: resetCh.rawToken,
        newPassword: STRONG_PWD_2,
        siteName: "OpenForum",
        contactEmail: "support@example.invalid",
        appUrl: "http://127.0.0.1:3000",
        pool: appPool,
      }),
    ]);
    expect(resetAttempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(resetAttempts.filter((r) => r.status === "rejected")).toHaveLength(1);

    // 旧会话立即失效
    expect(await authenticateSession(oldSess.rawToken, { client: appPool })).toBeNull();

    // 换邮须近期认证 -> 双发确认与告警 -> 确认后旧会话失效
    const normalSess = await createSession({ userId: localUser.id, elevated: false, client: appPool });
    const authNormal = (await authenticateSession(normalSess.rawToken, { client: appPool }))!;
    await expect(
      requestEmailChange({
        session: authNormal,
        newEmail: `${tag}_newmail@example.test`,
        siteName: "OpenForum",
        contactEmail: "support@example.invalid",
        appUrl: "http://127.0.0.1:3000",
        pool: appPool,
      }),
    ).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });

    const newEmail = `${tag}_newmail@example.test`;
    createdEmailKeys.add(newEmail.toLowerCase());
    const elevSess = await createSession({ userId: localUser.id, elevated: true, client: appPool });
    const authElev = (await authenticateSession(elevSess.rawToken, { client: appPool }))!;
    await requestEmailChange({
      session: authElev,
      newEmail,
      siteName: "OpenForum",
      contactEmail: "support@example.invalid",
      appUrl: "http://127.0.0.1:3000",
      pool: appPool,
    });

    const changeCh = await createAuthChallenge({
      kind: "change_email",
      userId: localUser.id,
      epoch: authElev.user.authEpoch,
      payload: {
        newEmail,
        newEmailKey: newEmail.toLowerCase(),
        oldEmailKey: localUser.emailKey,
      },
      ttlMs: RESET_PASSWORD_TTL_MS,
      client: appPool,
    });
    await confirmEmailChange({
      rawToken: changeCh.rawToken,
      siteName: "OpenForum",
      contactEmail: "support@example.invalid",
      appUrl: "http://127.0.0.1:3000",
      pool: appPool,
    });
    expect(await authenticateSession(elevSess.rawToken, { client: appPool })).toBeNull();
  });

  it("Q021: 个人码月锁 3 枚、GET 只读不核销、候补重复泛化提示", async () => {
    // 满 30 日 + 获赞 20 的 creatorUserId 并发创建 5 枚 -> 严格只成功 3 枚
    const batch = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        createPersonalInvite({
          userId: creatorUserId,
          timezone: "Asia/Shanghai",
          pool: appPool,
        }),
      ),
    );
    const createdInvites = batch.filter((r) => r.status === "fulfilled");
    expect(createdInvites).toHaveLength(3);
    for (const item of createdInvites) {
      createdInviteIds.add(item.value.invite.id);
    }

    // 检查只读 inspect + POST validate 建线索不扣码
    const firstCode = createdInvites[0]!.value.invite.code;
    const insp1 = await inspectInviteCode(firstCode, { client: appPool });
    const insp2 = await inspectInviteCode(firstCode, { client: appPool });
    expect(insp1.valid).toBe(true);
    expect(insp2.remainingUses).toBe(1);

    const browserHash = hashToken(`browser:${tag}:hint`);
    createdBrowserHashes.add(browserHash);
    const hint = await validateAndCreateInviteHint({
      rawCode: firstCode,
      browserHash,
      client: appPool,
    });
    expect(hint.inviteId).toBe(createdInvites[0]!.value.invite.id);
    const afterHint = await inspectInviteCode(firstCode, { client: appPool });
    expect(afterHint.remainingUses).toBe(1);

    // 候补重复申请返回相同泛化提示
    const wlEmail = `${tag}_wl@example.test`;
    createdEmailKeys.add(wlEmail.toLowerCase());
    const wl1 = await submitWaitlistRequest({
      email: wlEmail,
      reason: "我对这个社区的技术分享很感兴趣，希望能参与讨论。",
      siteName: "OpenForum",
      contactEmail: "support@example.invalid",
      appUrl: "http://127.0.0.1:3000",
      pool: appPool,
    });
    const wl2 = await submitWaitlistRequest({
      email: wlEmail,
      reason: "重复申请看看会不会暴露状态信息。",
      siteName: "OpenForum",
      contactEmail: "support@example.invalid",
      appUrl: "http://127.0.0.1:3000",
      pool: appPool,
    });
    expect(wl1.message).toBe(wl2.message);
  });

  it("跨模块联调: hybrid 老号豁免(passed/failed)、OAuth 补邮继承身份防撞邮、of_mfa Cookie 与 reauth_proof", async () => {
    const {
      MFA_CHALLENGE_TTL_MS,
      createAuthChallenge,
      updatePendingEmailForVerification,
    } = await import("@/modules/identity/pending");
    const { completeLoginMfaChallenge, performRecentReauth } = await import(
      "@/modules/identity/local-auth"
    );
    const { generate } = await import("otplib");
    const { decryptEnvelope } = await import("@/lib/crypto");
    const { mfaAadForUser } = await import("@/modules/identity/mfa");

    // 1. 临时切换为 hybrid + githubVeteran=true
    await migrationPool.query(
      `UPDATE "settings" SET "state" = 'archived' WHERE "config_key" = 'registration' AND "state" = 'published'`,
    );
    const maxRegRev = await migrationPool.query<{ m: string | null }>(
      `SELECT MAX("revision")::text AS m FROM "settings" WHERE "config_key" = 'registration'`,
    );
    const regRev = Number(maxRegRev.rows[0]?.m ?? 1) + 1;
    const regSetting = await migrationPool.query<{ id: string }>(
      `INSERT INTO "settings" ("config_key", "value", "state", "revision")
       VALUES ('registration', $1::jsonb, 'published', $2)
       RETURNING "id"::text`,
      [
        JSON.stringify({
          enabled: true,
          mode: "hybrid",
          githubVeteran: true,
          minDays: 365,
          minPublicRepos: 1,
          monthlyInvites: 3,
          inviteDays: 7,
          pendingMinutes: 15,
        }),
        regRev,
      ],
    );
    createdSettingIds.add(regSetting.rows[0]!.id);

    const browserHash = hashToken(`browser:${tag}:cross`);
    createdBrowserHashes.add(browserHash);

    // 1a. passed=false 在 hybrid 无码时应拒绝 INVITE_REQUIRED
    const failEmail = `${tag}_gh_fail@example.test`;
    createdEmailKeys.add(failEmail.toLowerCase());
    const pFail = await createPendingSignup({
      emailKey: failEmail.toLowerCase(),
      verifiedAt: new Date(),
      provider: "github",
      subject: `gh_${tag}_fail`,
      browserHash,
      bypassEvidence: { rule: "github_veteran", passed: false },
      client: appPool,
    });
    createdPendingDigests.add(pFail.pending.digest);

    await expect(
      finalizeRegistration({
        pendingToken: pFail.rawToken,
        browserHash,
        username: `${tag}_ghf`.toLowerCase().slice(0, 24),
        policyIds: mandatoryPolicyIds,
        policyRevision: regRev,
        accept: true,
        privacyRead: true,
        pool: appPool,
      }),
    ).rejects.toMatchObject({ code: "INVITE_REQUIRED" });

    // 1b. 未验证邮箱的 GitHub 老号 pending -> 补邮撞邮拦截 -> 正常补邮继承 provider/subject/bypassEvidence -> 无码建号
    const existingVictim = await seedTempUser({ label: "victim_email" });
    const okEmail = `${tag}_gh_ok@example.test`;
    createdEmailKeys.add(okEmail.toLowerCase());
    const pUnverified = await createPendingSignup({
      emailKey: `${tag}_pending_placeholder@invalid.local`,
      verifiedAt: null,
      provider: "github",
      subject: `gh_${tag}_ok`,
      browserHash,
      bypassEvidence: { rule: "github_veteran", passed: true },
      client: appPool,
    });
    createdPendingDigests.add(pUnverified.pending.digest);

    // 撞已有账号邮箱应抛出 IDENTITY_CONFLICT，绝不静默合并
    const clashUpd = await updatePendingEmailForVerification(appPool, null, {
      pendingToken: pUnverified.rawToken,
      emailKey: existingVictim.emailKey,
      emailOriginal: existingVictim.email,
      browserHash,
    });
    await expect(
      confirmEmailVerificationToken({
        rawToken: clashUpd.rawVerifyToken,
        browserHash,
        pool: appPool,
      }),
    ).rejects.toMatchObject({ code: "IDENTITY_CONFLICT" });

    // 正常邮箱确认应消费原行、继承 provider/subject 与 bypass_evidence
    const okUpd = await updatePendingEmailForVerification(appPool, null, {
      pendingToken: pUnverified.rawToken,
      emailKey: okEmail.toLowerCase(),
      emailOriginal: okEmail,
      browserHash,
    });
    const confirmed = await confirmEmailVerificationToken({
      rawToken: okUpd.rawVerifyToken,
      browserHash,
      pool: appPool,
    });
    expect(confirmed.next).toBe("complete_signup");
    if (confirmed.next !== "complete_signup") throw new Error("expected complete_signup");
    createdPendingDigests.add(hashToken(confirmed.pendingToken));

    const origCheck = await migrationPool.query<{ consumed_at: Date | null }>(
      `SELECT "consumed_at" FROM "pending_signups" WHERE "id" = $1`,
      [pUnverified.pending.id],
    );
    expect(origCheck.rows[0]?.consumed_at).not.toBeNull();

    const ghReg = await finalizeRegistration({
      pendingToken: confirmed.pendingToken,
      browserHash,
      username: `${tag}_ghok`.toLowerCase().slice(0, 24),
      policyIds: mandatoryPolicyIds,
      policyRevision: regRev,
      accept: true,
      privacyRead: true,
      pool: appPool,
    });
    createdUserIds.add(ghReg.user.id);
    const idRow = await migrationPool.query<{ provider: string; subject: string }>(
      `SELECT "provider", "subject" FROM "identities" WHERE "user_id" = $1`,
      [ghReg.user.id],
    );
    expect(idRow.rows[0]).toEqual({ provider: "github", subject: `gh_${tag}_ok` });

    // 2. OAuth mfa_login 挑战完成登录
    const mfaUser = await seedTempUser({ label: "cross_mfa", mfa: true });
    const factorRes = await migrationPool.query<{ sealed_secret: string }>(
      `SELECT "sealed_secret" FROM "mfa_factors" WHERE "user_id" = $1`,
      [mfaUser.id],
    );
    const secret = decryptEnvelope(factorRes.rows[0]!.sealed_secret, mfaAadForUser(mfaUser.id));
    const totp = await generate({ secret });

    const mfaCh = await createAuthChallenge({
      kind: "mfa_login",
      userId: mfaUser.id,
      browserHash,
      epoch: 0,
      ttlMs: MFA_CHALLENGE_TTL_MS,
      client: appPool,
    });
    const mfaDone = await completeLoginMfaChallenge({
      challengeToken: mfaCh.rawToken,
      totp,
      pool: appPool,
    });
    expect(await authenticateSession(mfaDone.session.rawToken, { client: appPool })).not.toBeNull();

    // 2b. 直接经 Route Handler POST /api/auth/challenge 仅凭 HttpOnly of_mfa Cookie 完成验证并清 Cookie
    const { POST: challengePost } = await import("@/app/api/auth/challenge/route");
    const { issueCsrfToken } = await import("@/modules/identity/http-helpers");
    const { generate: genOtp2 } = await import("otplib");
    const totp2 = await genOtp2({ secret, epoch: Math.floor(Date.now() / 1000) + 30 });
    const mfaCh2 = await createAuthChallenge({
      kind: "mfa_login",
      userId: mfaUser.id,
      browserHash,
      epoch: 0,
      ttlMs: MFA_CHALLENGE_TTL_MS,
      client: appPool,
    });
    const rawBrowserId = `${tag}_br_1234567890123456789012345678`;
    const routeBrowserHash = hashToken(`browser:${rawBrowserId}`);
    const csrfToken = issueCsrfToken(null, routeBrowserHash);
    const req = new Request("http://127.0.0.1:3000/api/auth/challenge", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:3000",
        "X-CSRF-Token": csrfToken,
        Cookie: `of_browser=${rawBrowserId}; of_csrf=${csrfToken}; of_mfa=${mfaCh2.rawToken}`,
      },
      body: JSON.stringify({ totp: totp2 }),
    });
    const res = await challengePost(req);
    expect(res.status).toBe(200);
    const setCookies = res.headers.getSetCookie().join("; ");
    expect(setCookies).toContain("of_mfa=;");
    expect(setCookies).toContain("Max-Age=0");
    expect(setCookies).toContain("of_session=");

    // 3. reauth_proof 消费后提升 elevated_at，重复使用拒绝
    const oauthOnly = await seedTempUser({ label: "cross_reauth", password: null });
    const baseSess = await createSession({ userId: oauthOnly.id, elevated: false, client: appPool });
    const authBase = (await authenticateSession(baseSess.rawToken, { client: appPool }))!;
    expect(authBase.recentlyElevated).toBe(false);

    const proofCh = await createAuthChallenge({
      kind: "reauth_proof",
      userId: oauthOnly.id,
      browserHash,
      epoch: 0,
      ttlMs: 5 * 60 * 1000,
      client: appPool,
    });
    const elevated = await performRecentReauth({
      session: authBase,
      proof: proofCh.rawToken,
      browserHash,
      pool: appPool,
    });
    const authElevated = await authenticateSession(elevated.rawToken, { client: appPool });
    expect(authElevated?.recentlyElevated).toBe(true);

    // 重复消费 reauth_proof 必须失败
    await expect(
      performRecentReauth({
        session: authElevated!,
        proof: proofCh.rawToken,
        browserHash,
        pool: appPool,
      }),
    ).rejects.toMatchObject({ code: "TOKEN_EXPIRED" });
  });
});
