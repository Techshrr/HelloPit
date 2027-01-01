import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from "jose";
import { generate } from "otplib";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decryptEnvelope } from "@/lib/crypto";
import { closeAllPools, getAppPool } from "@/db/client";
import { hashToken } from "@/lib/crypto";
import {
  getPublicUserProfile,
  listUserActiveSessions,
  revokeAllOwnSessions,
  revokeOwnSession,
  updateOwnProfile,
} from "@/modules/account";
import {
  authenticateSession,
  confirmMfaEnrollment,
  createSession,
  prepareMfaEnrollment,
} from "@/modules/identity";
import {
  confirmIdentityLink,
  disableMfaForUser,
  unlinkIdentity,
} from "@/modules/identity/account-security";
import {
  handleGitHubCallback,
  startGitHubOAuth,
} from "@/modules/identity/github";
import {
  handleGoogleCallback,
  startGoogleOAuth,
  type GoogleOAuthConfig,
} from "@/modules/identity/google";
import {
  completeLoginMfaChallenge,
  confirmEmailVerificationToken,
} from "@/modules/identity/local-auth";
import {
  hashBrowserId,
  recordSecurityAuditAndNotify,
} from "@/modules/identity/oauth-common";
import {
  issueOneTapChallenge,
  verifyAndConsumeOneTap,
} from "@/modules/identity/onetap";
import { createAuthChallenge } from "@/modules/identity/pending";
import { finalizeRegistration } from "@/modules/identity/registration";
import { renderMailTemplate } from "@/modules/mail/render";
import type { MailJobSealedPayload } from "@/modules/mail/queue";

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

describe("M3-04/05/06/08 OAuth、One Tap、账号绑定与个人空间集成测试", () => {
  const repoRoot = process.cwd();
  const appUrl = "http://127.0.0.1:3000";
  const googleConfig: GoogleOAuthConfig = {
    clientId: "m3-test-google-client.apps.googleusercontent.com",
    clientSecret: "m3-test-google-secret",
    trustedHostedDomains: ["trusted-corp.example"],
  };
  const githubConfig = {
    clientId: "m3-test-gh-client",
    clientSecret: "m3-test-gh-secret",
  };

  let migrationPool: Pool;
  let appPool: Pool;
  let privateKey: CryptoKey;
  let jwks: JSONWebKeySet;

  const createdUserIds: string[] = [];
  const createdChallengeDigests: string[] = [];
  const createdBrowserHashes: string[] = [];
  const createdMailEventPrefixes: string[] = [];
  const createdSettingIds: string[] = [];
  const createdLegalDocIds: string[] = [];
  const restoredSettingStates: Array<{ id: string; state: string }> = [];

  async function createTestUser(opts: {
    label: string;
    role?: "user" | "moderator" | "admin" | "owner";
    withPassword?: boolean;
    email?: string;
  }): Promise<{ id: string; username: string; email: string }> {
    const suffix = `${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const username = `m3_${opts.label}_${suffix}`.replace(/[^a-z0-9_]/gi, "_").slice(0, 24).toLowerCase();
    const email = (opts.email ?? `${username}@example.test`).toLowerCase();
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "password_hash", "display_name", "role", "status", "sandbox_until")
       VALUES ($1, $2, $3, $4, $5, $6, 'active', now() + interval '7 days')
       RETURNING "id"::text`,
      [
        username,
        email,
        email,
        opts.withPassword ? "scrypt$v1$dummy_hash_for_m3_presence_check" : null,
        `M3 ${opts.label}`,
        opts.role ?? "user",
      ],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);
    return { id, username, email };
  }

  async function signGoogleJwt(claims: Record<string, unknown>): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    return new SignJWT({
      iss: "https://accounts.google.com",
      aud: googleConfig.clientId,
      email_verified: true,
      iat: nowSec,
      exp: nowSec + 600,
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: "m3-test-key" })
      .sign(privateKey);
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(repoRoot);
    if (!process.env.APP_ENCRYPTION_KEY) {
      process.env.APP_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    }
    if (!process.env.CSRF_SECRET) {
      process.env.CSRF_SECRET = crypto.randomBytes(32).toString("hex");
    }
    const migUrl = process.env.MIGRATION_DATABASE_URL;
    if (!migUrl || !process.env.DATABASE_URL) {
      throw new Error("缺少 MIGRATION_DATABASE_URL 或 DATABASE_URL");
    }

    const pair = await generateKeyPair("RS256", { modulusLength: 2048 });
    privateKey = pair.privateKey;
    const pubJwk = await exportJWK(pair.publicKey);
    pubJwk.kid = "m3-test-key";
    pubJwk.alg = "RS256";
    pubJwk.use = "sig";
    jwks = { keys: [pubJwk] };

    migrationPool = new Pool({ connectionString: migUrl, max: 4 });
    migrationPool.on("error", () => {});
    appPool = getAppPool();

    // 确保测试夹具具备活跃 owner 与已发布且无占位符的必选中文法律文档（terms/privacy/guidelines）
    const ownerRes = await migrationPool.query<{ exists: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM "users" WHERE "role" = 'owner' AND "status" <> 'erased') AS exists`,
    );
    if (!ownerRes.rows[0]?.exists) {
      const ownerU = await createTestUser({ label: "owner", role: "owner", withPassword: true });
      await migrationPool.query(`UPDATE "users" SET "verified_at" = now() WHERE "id" = $1`, [ownerU.id]);
    }
    for (const slug of ["terms", "privacy", "guidelines"] as const) {
      const existing = await migrationPool.query<{ id: string; snapshot: { bodyMd?: string } }>(
        `SELECT "id"::text, "snapshot" FROM "legal_documents"
         WHERE "slug" = $1 AND "locale" = 'zh-CN' AND "status" = 'published'
         ORDER BY "revision" DESC LIMIT 1`,
        [slug],
      );
      const bodyMd = existing.rows[0]?.snapshot?.bodyMd ?? "";
      if (existing.rows[0] && bodyMd.trim() && !bodyMd.includes("{{")) continue;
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
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      // 删除用户前先精确清理双分录账本与欢迎/成长/条款/外发事件
      const userWallets = await migrationPool
        .query<{ id: string }>(
          `SELECT "id"::text FROM "wallets" WHERE "user_id" = ANY($1::bigint[])`,
          [createdUserIds],
        )
        .catch(() => ({ rows: [] as Array<{ id: string }> }));
      const walletIds = userWallets.rows.map((r) => r.id);
      if (walletIds.length > 0) {
        const userTransfers = await migrationPool
          .query<{ id: string; from_id: string; to_id: string; amount: string }>(
            `SELECT "id"::text, "from_id"::text, "to_id"::text, "amount"::text
             FROM "transfers"
             WHERE "from_id" = ANY($1::bigint[]) OR "to_id" = ANY($1::bigint[])`,
            [walletIds],
          )
          .catch(() => ({ rows: [] as Array<{ id: string; from_id: string; to_id: string; amount: string }> }));
        const transferIds = userTransfers.rows.map((r) => r.id);
        if (transferIds.length > 0) {
          // 按分录回退系统钱包余额
          for (const tr of userTransfers.rows) {
            if (!walletIds.includes(tr.from_id)) {
              await migrationPool
                .query(
                  `UPDATE "wallets" SET "balance" = "balance" + $2::bigint WHERE "id" = $1`,
                  [tr.from_id, tr.amount],
                )
                .catch(() => {});
            }
          }
          await migrationPool
            .query(`ALTER TABLE "entries" DISABLE TRIGGER trg_entries_double_entry`)
            .catch(() => {});
          await migrationPool
            .query(`ALTER TABLE "transfers" DISABLE TRIGGER trg_transfers_double_entry`)
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "entries" WHERE "transfer_id" = ANY($1::bigint[])`, [transferIds])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "transfers" WHERE "id" = ANY($1::bigint[])`, [transferIds])
            .catch(() => {});
          await migrationPool
            .query(`ALTER TABLE "entries" ENABLE TRIGGER trg_entries_double_entry`)
            .catch(() => {});
          await migrationPool
            .query(`ALTER TABLE "transfers" ENABLE TRIGGER trg_transfers_double_entry`)
            .catch(() => {});
        }
        await migrationPool
          .query(`DELETE FROM "wallets" WHERE "id" = ANY($1::bigint[])`, [walletIds])
          .catch(() => {});
      }

      // 清理本批用户触发的 mail_jobs / outbox / consents / growth / xp_entries / user_badges
      await migrationPool
        .query(
          `DELETE FROM "mail_logs" WHERE "job_id" IN (
             SELECT "id" FROM "mail_jobs"
             WHERE "event_key" LIKE ANY($1::text[])
           )`,
          [
            [
              ...createdUserIds.map((uid) => `%:${uid}:%`),
              ...createdUserIds.map((uid) => `welcome:${uid}`),
              ...createdMailEventPrefixes.map((p) => `${p}%`),
            ],
          ],
        )
        .catch(() => {});
      await migrationPool
        .query(
          `DELETE FROM "mail_jobs" WHERE "event_key" LIKE ANY($1::text[])`,
          [
            [
              ...createdUserIds.map((uid) => `%:${uid}:%`),
              ...createdUserIds.map((uid) => `welcome:${uid}`),
              ...createdMailEventPrefixes.map((p) => `${p}%`),
            ],
          ],
        )
        .catch(() => {});
      await migrationPool
        .query(
          `DELETE FROM "outbox"
           WHERE "aggregate_id" = ANY($1::bigint[])
             AND ("event_key" LIKE 'welcome:%' OR "kind" IN ('mail.welcome', 'mail.welcome_seed', 'user.welcome', 'user.welcome_seed'))`,
          [createdUserIds],
        )
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "consents" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "user_badges" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "identities" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "recovery_codes" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "user_sessions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "auth_challenges" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
    }
    if (createdMailEventPrefixes.length > 0) {
      await migrationPool
        .query(`DELETE FROM "mail_jobs" WHERE "event_key" LIKE ANY($1::text[])`, [
          createdMailEventPrefixes.map((p) => `${p}%`),
        ])
        .catch(() => {});
    }
    if (createdBrowserHashes.length > 0) {
      await migrationPool
        .query(`DELETE FROM "pending_signups" WHERE "browser_hash" = ANY($1::text[])`, [
          createdBrowserHashes,
        ])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "auth_challenges" WHERE "browser_hash" = ANY($1::text[])`, [
          createdBrowserHashes,
        ])
        .catch(() => {});
    }
    if (createdChallengeDigests.length > 0) {
      await migrationPool
        .query(`DELETE FROM "auth_challenges" WHERE "digest" = ANY($1::text[])`, [
          createdChallengeDigests,
        ])
        .catch(() => {});
    }
    if (createdSettingIds.length > 0) {
      await migrationPool
        .query(`DELETE FROM "settings" WHERE "id" = ANY($1::bigint[])`, [createdSettingIds])
        .catch(() => {});
    }
    for (const prev of restoredSettingStates) {
      await migrationPool
        .query(`UPDATE "settings" SET "state" = $2 WHERE "id" = $1`, [prev.id, prev.state])
        .catch(() => {});
    }
    if (createdLegalDocIds.length > 0) {
      await migrationPool
        .query(`DELETE FROM "legal_documents" WHERE "id" = ANY($1::bigint[])`, [
          createdLegalDocIds,
        ])
        .catch(() => {});
    }
    await closeAllPools();
    await migrationPool.end().catch(() => {});
  });

  it("Q018: Google OAuth 取消、错 state、撞邮不自动合并、新用户仅签 pending、非 Gmail 补邮、绑定确认", async () => {
    const browserHash = hashBrowserId(`m3_g_${crypto.randomBytes(12).toString("hex")}`);
    createdBrowserHashes.push(browserHash);

    // 1. 用户取消授权 -> 消费挑战并返回 cancelled
    const startCancel = await startGoogleOAuth({
      intent: "login",
      returnTo: "/settings/profile",
      browserHash,
      appUrl,
      config: googleConfig,
    });
    createdChallengeDigests.push(hashToken(startCancel.state));
    const cancelRes = await handleGoogleCallback(
      { state: startCancel.state, error: "access_denied", browserHash },
      { config: googleConfig, jwks },
    );
    expect(cancelRes.cancelled).toBe(true);

    // 重放同一个 state 必须失败
    await expect(
      handleGoogleCallback(
        { state: startCancel.state, code: "fake", browserHash },
        { config: googleConfig, jwks },
      ),
    ).rejects.toMatchObject({ code: "TOKEN_EXPIRED" });

    // 2. 错 state / 错浏览器绑定失败
    const startWrongBrowser = await startGoogleOAuth({
      intent: "login",
      returnTo: "/",
      browserHash,
      appUrl,
      config: googleConfig,
    });
    createdChallengeDigests.push(hashToken(startWrongBrowser.state));
    await expect(
      handleGoogleCallback(
        { state: startWrongBrowser.state, code: "fake", browserHash: hashBrowserId("other-browser") },
        { config: googleConfig, jwks },
      ),
    ).rejects.toMatchObject({ code: "TOKEN_EXPIRED" });

    // 3. 撞邮严禁自动合并
    const collideUser = await createTestUser({
      label: "collide",
      email: `collide_${crypto.randomBytes(4).toString("hex")}@gmail.com`,
      withPassword: true,
    });
    const startCollide = await startGoogleOAuth({
      intent: "login",
      returnTo: "/",
      browserHash,
      appUrl,
      config: googleConfig,
    });
    const collideNonce = new URL(startCollide.url).searchParams.get("nonce")!;
    const collideJwt = await signGoogleJwt({
      sub: `google_sub_collide_${crypto.randomBytes(4).toString("hex")}`,
      email: collideUser.email,
      nonce: collideNonce,
    });
    const collideOutcome = await handleGoogleCallback(
      { state: startCollide.state, code: "ok_code", browserHash },
      {
        config: googleConfig,
        jwks,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ id_token: collideJwt, access_token: "SHOULD_BE_DISCARDED_G1" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      },
    );
    expect(collideOutcome.cancelled).toBe(false);
    if (!collideOutcome.cancelled) {
      expect(collideOutcome.result.next).toBe("login");
      expect("conflict" in collideOutcome.result && collideOutcome.result.conflict).toBe("email_exists");
    }
    // 确认未自动写入 identities
    const autoMerged = await appPool.query(
      `SELECT 1 FROM "identities" WHERE "user_id" = $1`,
      [collideUser.id],
    );
    expect(autoMerged.rowCount).toBe(0);

    // 4. 新 Gmail 用户仅签 pending_signups，不提前创建 users 行
    const newGmail = `new_${crypto.randomBytes(4).toString("hex")}@gmail.com`;
    const newSub = `google_new_${crypto.randomBytes(4).toString("hex")}`;
    const startNew = await startGoogleOAuth({
      intent: "login",
      returnTo: "/",
      browserHash,
      appUrl,
      config: googleConfig,
    });
    const newNonce = new URL(startNew.url).searchParams.get("nonce")!;
    const newJwt = await signGoogleJwt({
      sub: newSub,
      email: newGmail,
      name: "New User",
      nonce: newNonce,
    });
    const newOutcome = await handleGoogleCallback(
      { state: startNew.state, code: "ok_new", browserHash },
      {
        config: googleConfig,
        jwks,
        fetchImpl: async () =>
          new Response(JSON.stringify({ id_token: newJwt, access_token: "DISCARD_ME" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
    );
    expect(newOutcome.cancelled).toBe(false);
    if (!newOutcome.cancelled) {
      expect(newOutcome.result.next).toBe("complete_signup");
    }
    const prematureUser = await appPool.query(
      `SELECT 1 FROM "users" WHERE "email_key" = $1`,
      [newGmail.toLowerCase()],
    );
    expect(prematureUser.rowCount).toBe(0);

    // 5. 非 Gmail 无受信 hd -> 走站内补邮（verified_at IS NULL）
    const startCorp = await startGoogleOAuth({
      intent: "login",
      returnTo: "/",
      browserHash,
      appUrl,
      config: googleConfig,
    });
    const corpNonce = new URL(startCorp.url).searchParams.get("nonce")!;
    const corpJwt = await signGoogleJwt({
      sub: `google_corp_${crypto.randomBytes(4).toString("hex")}`,
      email: `u_${crypto.randomBytes(3).toString("hex")}@untrusted-corp.example`,
      hd: "untrusted-corp.example",
      nonce: corpNonce,
    });
    const corpOutcome = await handleGoogleCallback(
      { state: startCorp.state, code: "ok_corp", browserHash },
      {
        config: googleConfig,
        jwks,
        fetchImpl: async () =>
          new Response(JSON.stringify({ id_token: corpJwt }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
    );
    expect(corpOutcome.cancelled).toBe(false);
    if (!corpOutcome.cancelled && corpOutcome.result.next === "verify_email") {
      const pRow = await appPool.query<{ verified_at: Date | null }>(
        `SELECT "verified_at" FROM "pending_signups" WHERE "digest" = $1`,
        [hashToken(corpOutcome.result.pendingToken)],
      );
      expect(pRow.rows[0]?.verified_at).toBeNull();
    } else {
      throw new Error("预期非 Gmail 无受信 hd 走 verify_email");
    }

    // 6. 已登录近期认证用户走 link 二次确认绑定，且绑定已被他人占用的 subject 返回 409
    const linkSub = `google_link_${crypto.randomBytes(4).toString("hex")}`;
    const startLink = await startGoogleOAuth({
      intent: "link",
      returnTo: "/settings/security",
      browserHash,
      userId: collideUser.id,
      appUrl,
      config: googleConfig,
    });
    const linkNonce = new URL(startLink.url).searchParams.get("nonce")!;
    const linkJwt = await signGoogleJwt({
      sub: linkSub,
      email: "linked@gmail.com",
      nonce: linkNonce,
    });
    const linkOutcome = await handleGoogleCallback(
      {
        state: startLink.state,
        code: "ok_link",
        browserHash,
        currentUserId: collideUser.id,
        sessionRecentlyElevated: true,
      },
      {
        config: googleConfig,
        jwks,
        fetchImpl: async () =>
          new Response(JSON.stringify({ id_token: linkJwt }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
    );
    expect(linkOutcome.cancelled).toBe(false);
    if (linkOutcome.cancelled || linkOutcome.result.next !== "link") {
      throw new Error("预期返回 link 二次确认挑战");
    }
    const confirmed = await confirmIdentityLink({
      userId: collideUser.id,
      challengeId: linkOutcome.result.challengeId,
      recentlyElevated: true,
      browserHash,
      requestId: "req_m3_link_confirm",
    });
    expect(confirmed.ok).toBe(true);

    // 另一用户尝试绑定同一 linkSub -> 409 IDENTITY_CONFLICT
    const otherUser = await createTestUser({ label: "other", withPassword: true });
    const startDupLink = await startGoogleOAuth({
      intent: "link",
      returnTo: "/settings/security",
      browserHash,
      userId: otherUser.id,
      appUrl,
      config: googleConfig,
    });
    const dupNonce = new URL(startDupLink.url).searchParams.get("nonce")!;
    const dupJwt = await signGoogleJwt({ sub: linkSub, email: "linked@gmail.com", nonce: dupNonce });
    await expect(
      handleGoogleCallback(
        {
          state: startDupLink.state,
          code: "ok_dup",
          browserHash,
          currentUserId: otherUser.id,
          sessionRecentlyElevated: true,
        },
        {
          config: googleConfig,
          jwks,
          fetchImpl: async () =>
            new Response(JSON.stringify({ id_token: dupJwt }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
        },
      ),
    ).rejects.toMatchObject({ code: "IDENTITY_CONFLICT", status: 409 });
  });

  it("Q019: GitHub OAuth 隐藏邮箱补邮、hybrid 老号 364 vs 365 天记录 bypass_evidence、不落 access token", async () => {
    const browserHash = hashBrowserId(`m3_gh_${crypto.randomBytes(12).toString("hex")}`);
    createdBrowserHashes.push(browserHash);
    const secretAccessToken = `gho_SECRET_NEVER_STORE_${crypto.randomBytes(6).toString("hex")}`;
    const now = new Date("2026-12-01T00:00:00.000Z");

    const makeFetch = (opts: {
      id: number;
      createdDaysAgo: number;
      publicRepos: number;
      emails: Array<{ email: string; primary: boolean; verified: boolean }>;
    }): typeof fetch => {
      return async (input) => {
        const url = String(input);
        if (url.includes("/access_token")) {
          return new Response(JSON.stringify({ access_token: secretAccessToken }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/user/emails")) {
          return new Response(JSON.stringify(opts.emails), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            id: opts.id,
            login: `ghuser${opts.id}`,
            created_at: new Date(now.getTime() - opts.createdDaysAgo * 86_400_000).toISOString(),
            public_repos: opts.publicRepos,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      };
    };

    const hybridPolicy = {
      enabled: true,
      mode: "hybrid" as const,
      githubVeteran: true,
      minDays: 365,
      minPublicRepos: 1,
      pendingMinutes: 15,
    };

    // 1. 隐藏/无已验证主邮箱 + 364 天老号未达标
    const s1 = await startGitHubOAuth({
      intent: "login",
      returnTo: "/",
      browserHash,
      appUrl,
      config: githubConfig,
      now,
    });
    const out1 = await handleGitHubCallback(
      { state: s1.state, code: "gh_c1", browserHash },
      {
        config: githubConfig,
        registrationPolicy: hybridPolicy,
        now,
        fetchImpl: makeFetch({
          id: 90001,
          createdDaysAgo: 364,
          publicRepos: 3,
          emails: [{ email: "hidden@example.com", primary: true, verified: false }],
        }),
      },
    );
    expect(out1.cancelled).toBe(false);
    if (!out1.cancelled && out1.result.next === "verify_email") {
      const pRow = await appPool.query<{
        verified_at: Date | null;
        bypass_evidence: { passed?: boolean; accountAgeDays?: number };
        subject: string;
      }>(
        `SELECT "verified_at", "bypass_evidence", "subject"
         FROM "pending_signups"
         WHERE "digest" = $1`,
        [hashToken(out1.result.pendingToken)],
      );
      expect(pRow.rows[0]?.verified_at).toBeNull();
      expect(pRow.rows[0]?.subject).toBe("90001");
      expect(pRow.rows[0]?.bypass_evidence.passed).toBe(false);
      expect(pRow.rows[0]?.bypass_evidence.accountAgeDays).toBe(364);
      expect(JSON.stringify(pRow.rows[0])).not.toContain(secretAccessToken);
    } else {
      throw new Error("预期无已验证主邮箱进入 verify_email");
    }

    // 2. 365 天 + 1 个公开仓库 -> 通过并记录 bypass_evidence
    const s2 = await startGitHubOAuth({
      intent: "login",
      returnTo: "/",
      browserHash,
      appUrl,
      config: githubConfig,
      now,
    });
    const out2 = await handleGitHubCallback(
      { state: s2.state, code: "gh_c2", browserHash },
      {
        config: githubConfig,
        registrationPolicy: hybridPolicy,
        now,
        fetchImpl: makeFetch({
          id: 90002,
          createdDaysAgo: 365,
          publicRepos: 1,
          emails: [
            { email: `vet_${crypto.randomBytes(3).toString("hex")}@example.com`, primary: true, verified: true },
          ],
        }),
      },
    );
    expect(out2.cancelled).toBe(false);
    if (!out2.cancelled && out2.result.next === "complete_signup") {
      expect(out2.result.bypassEvidence.passed).toBe(true);
      expect(out2.result.bypassEvidence.accountAgeDays).toBe(365);
    } else {
      throw new Error("预期已验证邮箱进入 complete_signup");
    }
  });

  it("Q020: Google One Tap nonce 并发重放仅一次成功、错浏览器拒绝", async () => {
    const browserHash = hashBrowserId(`m3_ot_${crypto.randomBytes(12).toString("hex")}`);
    createdBrowserHashes.push(browserHash);

    const boundUser = await createTestUser({ label: "onetap" });
    const sub = `google_ot_${crypto.randomBytes(4).toString("hex")}`;
    await migrationPool.query(
      `INSERT INTO "identities" ("user_id", "provider", "subject", "linked_at")
       VALUES ($1, 'google', $2, now())`,
      [boundUser.id, sub],
    );

    const ch = await issueOneTapChallenge({ browserHash });
    const jwt = await signGoogleJwt({
      sub,
      email: "new-alias@gmail.com", // 必须不覆盖 boundUser.email
      nonce: ch.nonce,
    });

    // 错浏览器必须拒绝
    await expect(
      verifyAndConsumeOneTap(
        {
          challengeId: ch.challengeId,
          credential: jwt,
          browserHash: hashBrowserId("wrong-browser"),
        },
        { config: googleConfig, jwks },
      ),
    ).rejects.toMatchObject({ code: "TOKEN_EXPIRED" });

    // 并发重放同一 nonce/challengeId -> 严格仅 1 次成功
    const [r1, r2] = await Promise.allSettled([
      verifyAndConsumeOneTap(
        { challengeId: ch.challengeId, credential: jwt, browserHash },
        { config: googleConfig, jwks },
      ),
      verifyAndConsumeOneTap(
        { challengeId: ch.challengeId, credential: jwt, browserHash },
        { config: googleConfig, jwks },
      ),
    ]);
    const ok = [r1, r2].filter((r) => r.status === "fulfilled");
    const fail = [r1, r2].filter((r) => r.status === "rejected");
    expect(ok.length).toBe(1);
    expect(fail.length).toBe(1);

    // 验证绑定登录未覆盖用户站内邮箱
    const userAfter = await appPool.query<{ email: string }>(
      `SELECT "email" FROM "users" WHERE "id" = $1`,
      [boundUser.id],
    );
    expect(userAfter.rows[0]?.email).toBe(boundUser.email);
  });

  it("Q022: 并发解绑最后两凭据保留其一、管理角色禁关 MFA、设备撤销即时失效、公开空间零隐私泄露", async () => {
    // 1. 无密码用户绑定 Google + GitHub，并发解绑 -> 严格仅 1 次成功，保留另 1 个
    const u = await createTestUser({ label: "unlink2", withPassword: false });
    await migrationPool.query(
      `INSERT INTO "identities" ("user_id", "provider", "subject", "linked_at")
       VALUES ($1, 'google', $2, now()), ($1, 'github', $3, now())`,
      [u.id, `g_${crypto.randomBytes(4).toString("hex")}`, `gh_${crypto.randomBytes(4).toString("hex")}`],
    );

    const [delG, delGh] = await Promise.allSettled([
      unlinkIdentity({ userId: u.id, provider: "google", recentlyElevated: true, requestId: "req_u_g" }),
      unlinkIdentity({ userId: u.id, provider: "github", recentlyElevated: true, requestId: "req_u_gh" }),
    ]);
    const delOk = [delG, delGh].filter((r) => r.status === "fulfilled");
    const delFail = [delG, delGh].filter((r) => r.status === "rejected");
    expect(delOk.length).toBe(1);
    expect(delFail.length).toBe(1);
    const remaining = await appPool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "identities" WHERE "user_id" = $1`,
      [u.id],
    );
    expect(Number(remaining.rows[0]?.count)).toBe(1);

    // 2. 管理角色禁关二步；普通用户允许关闭
    const admin = await createTestUser({ label: "adm_mfa", role: "admin", withPassword: true });
    const now = new Date();
    const adminSetup = await prepareMfaEnrollment({ userId: admin.id, accountLabel: admin.email });
    const adminCode = await generate({ secret: adminSetup.secret, epoch: Math.floor(now.getTime() / 1000) });
    await confirmMfaEnrollment({ userId: admin.id, token: adminCode, now });
    await expect(
      disableMfaForUser({ userId: admin.id, recentlyElevated: true, requestId: "req_mfa_adm", now }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    const normalSetup = await prepareMfaEnrollment({ userId: u.id, accountLabel: u.email });
    const normalCode = await generate({ secret: normalSetup.secret, epoch: Math.floor(now.getTime() / 1000) });
    await confirmMfaEnrollment({ userId: u.id, token: normalCode, now });
    await expect(
      disableMfaForUser({ userId: u.id, recentlyElevated: true, requestId: "req_mfa_usr", now }),
    ).resolves.toEqual({ ok: true });

    // 3. 设备管理：单设备撤销即时失效、全端撤销须近期认证
    const s1 = await createSession({ userId: u.id, agentLabel: "Phone", now });
    const s2 = await createSession({ userId: u.id, agentLabel: "Desktop", now });
    const list = await listUserActiveSessions({
      userId: u.id,
      currentSessionId: s1.session.id,
      now,
    });
    expect(list.items.length).toBe(2);
    await revokeOwnSession({ userId: u.id, targetSessionId: s2.session.id, now });
    expect(await authenticateSession(s2.rawToken, { now })).toBeNull();
    expect(await authenticateSession(s1.rawToken, { now })).not.toBeNull();

    await expect(
      revokeAllOwnSessions({ userId: u.id, recentlyElevated: false, now }),
    ).rejects.toMatchObject({ code: "REAUTH_REQUIRED", status: 403 });
    await revokeAllOwnSessions({ userId: u.id, recentlyElevated: true, now });
    expect(await authenticateSession(s1.rawToken, { now })).toBeNull();

    // 4. 公开个人空间严禁泄露 email / IP / inviter / device / password_hash
    const pub = await getPublicUserProfile({ username: u.username });
    const serialized = JSON.stringify(pub);
    expect(serialized).not.toContain(u.email);
    expect(serialized).not.toContain("passwordHash");
    expect(serialized).not.toContain("emailKey");
    expect(serialized).not.toContain("inviter");
    expect(serialized).not.toContain("agentLabel");
    expect(pub.growth).toBeUndefined();

    // 5. 更新资料乐观锁 If-Match 与防冒充显示名
    await expect(
      updateOwnProfile({
        userId: u.id,
        input: { displayName: "管理员" },
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      updateOwnProfile({
        userId: u.id,
        input: { displayName: "新昵称" },
        ifMatchHeader: null,
      }),
    ).rejects.toMatchObject({ code: "PRECONDITION_REQUIRED", status: 428 });
    await expect(
      updateOwnProfile({
        userId: u.id,
        input: { displayName: "新昵称" },
        ifMatchHeader: '"999"',
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT", status: 409 });

    const updated = await updateOwnProfile({
      userId: u.id,
      input: { displayName: "山野旅人", bio: "喜欢徒步与摄影" },
      ifMatchHeader: '"1"',
    });
    expect(updated.displayName).toBe("山野旅人");
    expect(updated.version).toBe(2);
  });

  it("跨模块联调: hybrid GitHub 364 vs 365 天 -> finalizeRegistration、补邮保留 OAuth、MFA 登录挑战、security_changed 模板渲染与回滚", async () => {
    const browserHash = hashBrowserId(`m3_xm_${crypto.randomBytes(12).toString("hex")}`);
    createdBrowserHashes.push(browserHash);
    const now = new Date();

    // 准备已发布法律条款与 hybrid + githubVeteran 站点策略（测试后精确回滚/删除）
    const existingLegal = await migrationPool.query<{ id: string; revision: string }>(
      `SELECT "id"::text, "revision"::text
       FROM "legal_documents"
       WHERE "slug" IN ('terms', 'privacy', 'guidelines') AND "locale" = 'zh-CN' AND "status" = 'published'`,
    );
    let policyIds = existingLegal.rows.map((r) => r.id);
    let policyRevision = existingLegal.rows.reduce(
      (max, r) => Math.max(max, Number(r.revision)),
      0,
    );
    if (policyIds.length < 3) {
      const existingSlugs = new Set<string>();
      const curRows = await migrationPool.query<{ slug: string }>(
        `SELECT "slug" FROM "legal_documents"
         WHERE "slug" IN ('terms', 'privacy', 'guidelines') AND "locale" = 'zh-CN' AND "status" = 'published'`,
      );
      for (const r of curRows.rows) existingSlugs.add(r.slug);

      for (const slug of ["terms", "privacy", "guidelines"] as const) {
        if (existingSlugs.has(slug)) continue;
        const maxRev = await migrationPool.query<{ max_rev: string | null }>(
          `SELECT MAX("revision")::text AS max_rev
           FROM "legal_documents"
           WHERE "slug" = $1 AND "locale" = 'zh-CN'`,
          [slug],
        );
        const nextRev = Number(maxRev.rows[0]?.max_rev ?? 0) + 1;
        const title = slug === "terms" ? "服务条款" : slug === "privacy" ? "隐私政策" : "社区准则";
        const snapshot = {
          title,
          bodyMd: `# ${title}\n\n测试条款正文内容。`,
          html: `<h1>${title}</h1><p>测试条款正文内容。</p>`,
        };
        const checksum = hashToken(JSON.stringify(snapshot));
        const ins = await migrationPool.query<{ id: string }>(
          `INSERT INTO "legal_documents"
             ("slug", "locale", "revision", "snapshot", "checksum", "status", "effective_at", "published_at", "mandatory")
           VALUES ($1, 'zh-CN', $2, $3::jsonb, $4, 'published', now() - interval '1 day', now() - interval '1 day', false)
           RETURNING "id"::text`,
          [slug, nextRev, JSON.stringify(snapshot), checksum],
        );
        if (ins.rows[0]) {
          createdLegalDocIds.push(ins.rows[0].id);
        }
      }
      const reloadLegal = await migrationPool.query<{ id: string; revision: string }>(
        `SELECT "id"::text, "revision"::text
         FROM "legal_documents"
         WHERE "slug" IN ('terms', 'privacy', 'guidelines') AND "locale" = 'zh-CN' AND "status" = 'published'`,
      );
      policyIds = reloadLegal.rows.map((r) => r.id);
      policyRevision = reloadLegal.rows.reduce(
        (max, r) => Math.max(max, Number(r.revision)),
        1,
      );
    }

    const prevReg = await migrationPool.query<{ id: string; revision: string; state: string }>(
      `SELECT "id"::text, "revision"::text, "state"
       FROM "settings"
       WHERE "config_key" = 'registration' AND "state" = 'published'`,
    );
    for (const row of prevReg.rows) {
      restoredSettingStates.push({ id: row.id, state: row.state });
      await migrationPool.query(`UPDATE "settings" SET "state" = 'archived' WHERE "id" = $1`, [row.id]);
    }
    const maxRevRes = await migrationPool.query<{ max_rev: string | null }>(
      `SELECT MAX("revision")::text AS max_rev FROM "settings" WHERE "config_key" = 'registration'`,
    );
    const nextRegRev = Number(maxRevRes.rows[0]?.max_rev ?? 0) + 1;
    const regSettingIns = await migrationPool.query<{ id: string }>(
      `INSERT INTO "settings" ("config_key", "value", "state", "revision", "version")
       VALUES ('registration', $1::jsonb, 'published', $2, $2)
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
        nextRegRev,
      ],
    );
    createdSettingIds.push(regSettingIns.rows[0]!.id);

    const prevSite = await migrationPool.query<{ id: string; state: string }>(
      `SELECT "id"::text, "state"
       FROM "settings"
       WHERE "config_key" = 'site' AND "state" = 'published'`,
    );
    for (const row of prevSite.rows) {
      restoredSettingStates.push({ id: row.id, state: row.state });
      await migrationPool.query(`UPDATE "settings" SET "state" = 'archived' WHERE "id" = $1`, [row.id]);
    }
    const maxSiteRevRes = await migrationPool.query<{ max_rev: string | null }>(
      `SELECT MAX("revision")::text AS max_rev FROM "settings" WHERE "config_key" = 'site'`,
    );
    const nextSiteRev = Number(maxSiteRevRes.rows[0]?.max_rev ?? 0) + 1;
    const siteSettingIns = await migrationPool.query<{ id: string }>(
      `INSERT INTO "settings" ("config_key", "value", "state", "revision", "version")
       VALUES ('site', $1::jsonb, 'published', $2, $2)
       RETURNING "id"::text`,
      [
        JSON.stringify({
          name: "OpenForum",
          shortName: "OpenForum",
          description: "分享经验、提出问题，一起找到可用的答案。",
          locale: "zh-CN",
          timezone: "Asia/Shanghai",
          public: false,
          contactEmail: "support@example.test",
          icp: null,
          policeRecord: null,
        }),
        nextSiteRev,
      ],
    );
    createdSettingIds.push(siteSettingIns.rows[0]!.id);

    const hybridPolicy = {
      enabled: true,
      mode: "hybrid" as const,
      githubVeteran: true,
      minDays: 365,
      minPublicRepos: 1,
      pendingMinutes: 15,
    };

    const makeGhFetch = (id: number, daysAgo: number, email: string): typeof fetch => async (input) => {
      const url = String(input);
      if (url.includes("/access_token")) {
        return new Response(JSON.stringify({ access_token: "gho_xm_discard" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/user/emails")) {
        return new Response(
          JSON.stringify([{ email, primary: true, verified: true }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          id,
          login: `ghxm${id}`,
          created_at: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(),
          public_repos: 2,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    // 1. 364 天 GitHub -> finalizeRegistration 无码必须返回 409 INVITE_REQUIRED
    const s364 = await startGitHubOAuth({
      intent: "login",
      returnTo: "/",
      browserHash,
      appUrl,
      config: githubConfig,
      now,
    });
    const out364 = await handleGitHubCallback(
      { state: s364.state, code: "c364", browserHash },
      {
        config: githubConfig,
        registrationPolicy: hybridPolicy,
        now,
        fetchImpl: makeGhFetch(95001, 364, `gh364_${crypto.randomBytes(3).toString("hex")}@example.test`),
      },
    );
    expect(out364.cancelled).toBe(false);
    if (out364.cancelled || out364.result.next !== "complete_signup") {
      throw new Error("预期 364 天已验证邮箱进入 complete_signup");
    }
    await expect(
      finalizeRegistration({
        pendingToken: out364.result.pendingToken,
        browserHash,
        username: `gh364_${crypto.randomBytes(3).toString("hex")}`.slice(0, 20),
        policyIds,
        policyRevision,
        accept: true,
        privacyRead: true,
        appUrl,
        now,
      }),
    ).rejects.toMatchObject({ code: "INVITE_REQUIRED", status: 409 });

    // 2. 365 天 GitHub -> finalizeRegistration 无码成功建号并绑定 GitHub 身份
    const s365 = await startGitHubOAuth({
      intent: "login",
      returnTo: "/",
      browserHash,
      appUrl,
      config: githubConfig,
      now,
    });
    const out365 = await handleGitHubCallback(
      { state: s365.state, code: "c365", browserHash },
      {
        config: githubConfig,
        registrationPolicy: hybridPolicy,
        now,
        fetchImpl: makeGhFetch(95002, 365, `gh365_${crypto.randomBytes(3).toString("hex")}@example.test`),
      },
    );
    expect(out365.cancelled).toBe(false);
    if (out365.cancelled || out365.result.next !== "complete_signup") {
      throw new Error("预期 365 天已验证邮箱进入 complete_signup");
    }
    const fin365 = await finalizeRegistration({
      pendingToken: out365.result.pendingToken,
      browserHash,
      username: `gh365_${crypto.randomBytes(3).toString("hex")}`.slice(0, 20),
      policyIds,
      policyRevision,
      accept: true,
      privacyRead: true,
      appUrl,
      now,
    });
    createdUserIds.push(fin365.user.id);
    const id365 = await appPool.query<{ provider: string; subject: string }>(
      `SELECT "provider", "subject" FROM "identities" WHERE "user_id" = $1`,
      [fin365.user.id],
    );
    expect(id365.rows[0]).toEqual({ provider: "github", subject: "95002" });

    // 3. Google 非 Gmail 补邮 -> confirmEmailVerificationToken -> finalizeRegistration（保留 provider/subject 且无需密码）
    const gPatchSub = `google_patch_${crypto.randomBytes(4).toString("hex")}`;
    const sPatch = await startGoogleOAuth({
      intent: "login",
      returnTo: "/",
      browserHash,
      appUrl,
      config: googleConfig,
      now,
    });
    const patchNonce = new URL(sPatch.url).searchParams.get("nonce")!;
    const patchJwt = await signGoogleJwt({
      sub: gPatchSub,
      email: `p_${crypto.randomBytes(3).toString("hex")}@untrusted-hd.example`,
      hd: "untrusted-hd.example",
      nonce: patchNonce,
    });
    const outPatch = await handleGoogleCallback(
      { state: sPatch.state, code: "ok_patch", browserHash },
      {
        config: googleConfig,
        jwks,
        now,
        fetchImpl: async () =>
          new Response(JSON.stringify({ id_token: patchJwt }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
    );
    expect(outPatch.cancelled).toBe(false);
    if (outPatch.cancelled || outPatch.result.next !== "verify_email") {
      throw new Error("预期非 Gmail 走 verify_email");
    }
    const origPendingRow = await appPool.query<{ id: string }>(
      `SELECT "id"::text FROM "pending_signups" WHERE "digest" = $1`,
      [hashToken(outPatch.result.pendingToken)],
    );
    const patchedEmail = `patched_${crypto.randomBytes(3).toString("hex")}@example.test`;
    const patchChallenge = await createAuthChallenge({
      kind: "pending_email",
      browserHash,
      payload: {
        pendingId: origPendingRow.rows[0]!.id,
        email: patchedEmail,
        emailKey: patchedEmail.toLowerCase(),
      },
      ttlMs: 30 * 60_000,
      now,
    });
    createdChallengeDigests.push(hashToken(patchChallenge.rawToken));
    const confirmedEmail = await confirmEmailVerificationToken({
      rawToken: patchChallenge.rawToken,
      browserHash,
      now,
    });
    expect(confirmedEmail.next).toBe("complete_signup");
    if (confirmedEmail.next !== "complete_signup") {
      throw new Error("预期补邮确认返回 complete_signup");
    }
    // 切换为 open 以验证纯补邮 OAuth 无需密码即可完成建号并绑定 Google
    await migrationPool.query(
      `UPDATE "settings" SET "value" = jsonb_set("value", '{mode}', '"open"'::jsonb) WHERE "id" = $1`,
      [regSettingIns.rows[0]!.id],
    );
    const finPatch = await finalizeRegistration({
      pendingToken: confirmedEmail.pendingToken,
      browserHash,
      username: `gp_${crypto.randomBytes(3).toString("hex")}`.slice(0, 20),
      policyIds,
      policyRevision,
      accept: true,
      privacyRead: true,
      appUrl,
      now,
    });
    createdUserIds.push(finPatch.user.id);
    const idPatch = await appPool.query<{ provider: string; subject: string }>(
      `SELECT "provider", "subject" FROM "identities" WHERE "user_id" = $1`,
      [finPatch.user.id],
    );
    expect(idPatch.rows[0]).toEqual({ provider: "google", subject: gPatchSub });

    // 4. One Tap / OAuth 触发 MFA -> kind='mfa_login' -> completeLoginMfaChallenge 成功换发业务会话
    const mfaUser = await createTestUser({ label: "mfa_ot" });
    const mfaSub = `google_mfa_${crypto.randomBytes(4).toString("hex")}`;
    await migrationPool.query(
      `INSERT INTO "identities" ("user_id", "provider", "subject", "linked_at")
       VALUES ($1, 'google', $2, now())`,
      [mfaUser.id, mfaSub],
    );
    const mfaSetup = await prepareMfaEnrollment({ userId: mfaUser.id, accountLabel: mfaUser.email });
    const enrollTok = await generate({
      secret: mfaSetup.secret,
      epoch: Math.floor(now.getTime() / 1000) - 60,
    });
    await confirmMfaEnrollment({
      userId: mfaUser.id,
      token: enrollTok,
      now: new Date(now.getTime() - 60_000),
    });
    const otCh = await issueOneTapChallenge({ browserHash, now });
    const otJwt = await signGoogleJwt({
      sub: mfaSub,
      email: mfaUser.email,
      nonce: otCh.nonce,
    });
    const otRes = await verifyAndConsumeOneTap(
      { challengeId: otCh.challengeId, credential: otJwt, browserHash },
      { config: googleConfig, jwks, now },
    );
    expect(otRes.next).toBe("mfa");
    if (otRes.next !== "mfa") throw new Error("预期触发 MFA 挑战");
    const loginTok = await generate({
      secret: mfaSetup.secret,
      epoch: Math.floor(now.getTime() / 1000),
    });
    const completedMfa = await completeLoginMfaChallenge({
      challengeToken: otRes.mfaToken,
      totp: loginTok,
      now,
    });
    expect(await authenticateSession(completedMfa.session.rawToken, { now })).not.toBeNull();

    // 5. recordSecurityAuditAndNotify 写入的 security_changed 可被 renderMailTemplate 真实渲染，且事务回滚不留 mail_jobs
    const secReqOk = `req_sec_ok_${crypto.randomBytes(4).toString("hex")}`;
    const secReqRb = `req_sec_rb_${crypto.randomBytes(4).toString("hex")}`;
    createdMailEventPrefixes.push(`sec:m3.test:${mfaUser.id}:${secReqOk}`);
    createdMailEventPrefixes.push(`sec:m3.test:${mfaUser.id}:${secReqRb}`);

    await recordSecurityAuditAndNotify({
      userId: mfaUser.id,
      action: "m3.test",
      target: `user:${mfaUser.id}`,
      requestId: secReqOk,
      summary: "测试安全变更通知",
      appUrl,
    });
    const mailRow = await migrationPool.query<{
      event_key: string;
      sealed_payload: string;
    }>(
      `SELECT "event_key", "sealed_payload"
       FROM "mail_jobs"
       WHERE "event_key" LIKE $1
       LIMIT 1`,
      [`sec:m3.test:${mfaUser.id}:${secReqOk}%`],
    );
    expect(mailRow.rows[0]).toBeTruthy();
    const decryptedPayload = JSON.parse(
      decryptEnvelope(mailRow.rows[0]!.sealed_payload, `mail_job:${mailRow.rows[0]!.event_key}`),
    ) as MailJobSealedPayload;
    const rendered = renderMailTemplate({
      template: "security_changed",
      variables: decryptedPayload.variables,
      siteName: decryptedPayload.siteName,
      contactEmail: decryptedPayload.contactEmail,
      appUrl: decryptedPayload.appUrl,
    });
    expect(rendered.text).toContain("测试安全变更通知");

    // 事务回滚时，SAVEPOINT 内入队的邮件必须随外层回滚一并撤销
    const txClient = await appPool.connect();
    try {
      await txClient.query("BEGIN");
      await recordSecurityAuditAndNotify({
        userId: mfaUser.id,
        action: "m3.test",
        target: `user:${mfaUser.id}`,
        requestId: secReqRb,
        summary: "会被回滚的安全变更",
        appUrl,
        client: txClient,
      });
      await txClient.query("ROLLBACK");
    } finally {
      txClient.release();
    }
    const rbCheck = await migrationPool.query(
      `SELECT 1 FROM "mail_jobs" WHERE "event_key" LIKE $1`,
      [`sec:m3.test:${mfaUser.id}:${secReqRb}%`],
    );
    expect(rbCheck.rowCount).toBe(0);
  });
});
