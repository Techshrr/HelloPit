import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { generate } from "otplib";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools, getAppPool } from "@/db/client";
import { decryptEnvelope, loadKeyRingFromEnv } from "@/lib/crypto";
import {
  ADMIN_ABSOLUTE_TIMEOUT_MS,
  ADMIN_IDLE_TIMEOUT_MS,
  MAX_TOTP_ATTEMPTS,
  RECOVERY_CODE_COUNT,
  USER_ABSOLUTE_TIMEOUT_MS,
  USER_IDLE_TIMEOUT_MS,
  authenticateSession,
  authorize,
  confirmMfaEnrollment,
  consumeRecoveryCode,
  createSession,
  hashRecoveryCode,
  hashSessionToken,
  mfaAadForUser,
  prepareMfaEnrollment,
  revokeAllSessions,
  revokeSession,
  rotateSession,
  verifyAndConsumeTotp,
} from "@/modules/identity";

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

describe("M2-05 PostgreSQL 会话、TOTP、恢复码与实时授权集成测试", () => {
  const repoRoot = process.cwd();
  let migrationPool: Pool;
  let appPool: Pool;
  const createdUserIds: string[] = [];
  const createdChallengeHashes: string[] = [];
  let categoryAId = "";
  let categoryBId = "";

  async function createTestUser(
    label: string,
    role: "user" | "moderator" | "admin" | "owner" = "user",
  ): Promise<string> {
    const suffix = `${Date.now()}_${crypto.randomBytes(4).toString("hex")}_${label}`;
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until")
       VALUES ($1, $2, $3, $4, $5, 'active', now() + interval '7 days')
       RETURNING "id"::text`,
      [
        `m2_${suffix}`.slice(0, 24),
        `m2_${suffix}@example.test`,
        `m2_${suffix}@example.test`,
        `M2 ${label}`,
        role,
      ],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);
    return id;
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
    migrationPool = new Pool({ connectionString: migUrl, max: 4 });
    migrationPool.on("error", () => {});
    appPool = getAppPool();

    const cats = await migrationPool.query<{ id: string }>(
      `SELECT "id"::text FROM "categories" ORDER BY "id" ASC LIMIT 2`,
    );
    categoryAId = cats.rows[0]!.id;
    categoryBId = cats.rows[1]!.id;
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await migrationPool
        .query(`DELETE FROM "moderator_scopes" WHERE "user_id" = ANY($1::bigint[])`, [
          createdUserIds,
        ])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "recovery_codes" WHERE "user_id" = ANY($1::bigint[])`, [
          createdUserIds,
        ])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [
          createdUserIds,
        ])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "user_sessions" WHERE "user_id" = ANY($1::bigint[])`, [
          createdUserIds,
        ])
        .catch(() => {});
      await migrationPool
        .query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds])
        .catch(() => {});
    }
    if (createdChallengeHashes.length > 0) {
      await migrationPool
        .query(`DELETE FROM "rate_windows" WHERE "bucket_hash" = ANY($1::text[])`, [
          createdChallengeHashes,
        ])
        .catch(() => {});
    }
    await closeAllPools();
    await migrationPool.end().catch(() => {});
  });

  it("Q014: 会话仅存 SHA-256 摘要，普通 7d/30d，管理 20m/8h，递增 auth_epoch 旧会话立即失效", async () => {
    const userId = await createTestUser("u1", "user");
    const adminId = await createTestUser("a1", "admin");
    const t0 = new Date("2026-06-01T10:00:00.000Z");

    const userSess = await createSession({ userId, agentLabel: "Vitest Browser", now: t0 });
    const adminSess = await createSession({ userId: adminId, agentLabel: "Admin Browser", now: t0 });

    // PG 仅存 SHA-256 摘要，不含明文令牌
    const dbRow = await appPool.query<{ digest: string }>(
      `SELECT "digest" FROM "user_sessions" WHERE "id" = $1`,
      [userSess.session.id],
    );
    expect(dbRow.rows[0]!.digest).toBe(hashSessionToken(userSess.rawToken));
    expect(dbRow.rows[0]!.digest).not.toBe(userSess.rawToken);

    // 超时窗口验证
    expect(userSess.session.expiresAt.getTime() - t0.getTime()).toBe(USER_IDLE_TIMEOUT_MS);
    expect(userSess.session.absoluteAt.getTime() - t0.getTime()).toBe(USER_ABSOLUTE_TIMEOUT_MS);
    expect(adminSess.session.expiresAt.getTime() - t0.getTime()).toBe(ADMIN_IDLE_TIMEOUT_MS);
    expect(adminSess.session.absoluteAt.getTime() - t0.getTime()).toBe(ADMIN_ABSOLUTE_TIMEOUT_MS);

    // 5 分钟内不触发滑动续期
    const authAt2m = await authenticateSession(userSess.rawToken, {
      now: new Date(t0.getTime() + 2 * 60_000),
    });
    expect(authAt2m).not.toBeNull();
    expect(authAt2m!.session.seenAt.getTime()).toBe(t0.getTime());

    // 超过 5 分钟触发滑动续期
    const t10m = new Date(t0.getTime() + 10 * 60_000);
    const authAt10m = await authenticateSession(userSess.rawToken, { now: t10m });
    expect(authAt10m).not.toBeNull();
    expect(authAt10m!.session.seenAt.getTime()).toBe(t10m.getTime());
    expect(authAt10m!.session.expiresAt.getTime()).toBe(t10m.getTime() + USER_IDLE_TIMEOUT_MS);

    // 空闲超时后失效
    expect(
      await authenticateSession(userSess.rawToken, {
        now: new Date(t10m.getTime() + USER_IDLE_TIMEOUT_MS + 1_000),
      }),
    ).toBeNull();
    expect(
      await authenticateSession(adminSess.rawToken, {
        now: new Date(t0.getTime() + ADMIN_IDLE_TIMEOUT_MS + 1_000),
      }),
    ).toBeNull();

    // 绝对超时后失效（即使频繁活跃）
    expect(
      await authenticateSession(adminSess.rawToken, {
        now: new Date(t0.getTime() + ADMIN_ABSOLUTE_TIMEOUT_MS + 1_000),
      }),
    ).toBeNull();

    // 模拟外部改密/递增 auth_epoch -> 旧会话立即被拒绝
    await migrationPool.query(
      `UPDATE "users" SET "auth_epoch" = "auth_epoch" + 1 WHERE "id" = $1`,
      [userId],
    );
    expect(await authenticateSession(userSess.rawToken, { now: t10m })).toBeNull();

    // 轮转（含提权短超时）与单设备撤销
    const sA = await createSession({ userId: adminId, agentLabel: "Device A", now: t0 });
    const sB = await createSession({ userId: adminId, agentLabel: "Device B", now: t0 });
    const rotated = await rotateSession({
      sessionId: sA.session.id,
      userId: adminId,
      elevate: true,
      now: t0,
    });
    expect(await authenticateSession(sA.rawToken, { now: t0 })).toBeNull();
    const authRotated = await authenticateSession(rotated.rawToken, { now: t0 });
    expect(authRotated).not.toBeNull();
    expect(authRotated!.recentlyElevated).toBe(true);
    expect(await authenticateSession(sB.rawToken, { now: t0 })).not.toBeNull();

    expect(await revokeSession(rotated.session.id, adminId, { now: t0 })).toBe(true);
    expect(await authenticateSession(rotated.rawToken, { now: t0 })).toBeNull();
    expect(await authenticateSession(sB.rawToken, { now: t0 })).not.toBeNull();

    // revokeAllSessions 同事务递增 epoch 并撤销全部设备
    const revokedAll = await revokeAllSessions(adminId, { now: t0 });
    expect(revokedAll.authEpoch).toBeGreaterThanOrEqual(1);
    expect(revokedAll.revokedCount).toBeGreaterThanOrEqual(1);
    expect(await authenticateSession(sB.rawToken, { now: t0 })).toBeNull();
  });

  it("Q014: TOTP 绑定、相邻步允许、同时间步并发重放仅一次成功、超 5 次限流", async () => {
    const userId = await createTestUser("totp", "user");
    const setup = await prepareMfaEnrollment({
      userId,
      accountLabel: "totp@example.test",
    });

    // DB 中必须是密文且 AAD 绑定 mfa:${userId}
    const factorRow = await appPool.query<{ sealed_secret: string }>(
      `SELECT "sealed_secret" FROM "mfa_factors" WHERE "user_id" = $1`,
      [userId],
    );
    expect(factorRow.rows[0]!.sealed_secret).not.toContain(setup.secret);
    expect(
      decryptEnvelope(
        factorRow.rows[0]!.sealed_secret,
        mfaAadForUser(userId),
        loadKeyRingFromEnv(),
      ),
    ).toBe(setup.secret);

    const baseEpoch = 1_780_000_020;
    const baseNow = new Date(baseEpoch * 1000);
    const enrollCode = await generate({ secret: setup.secret, epoch: baseEpoch });
    const confirmed = await confirmMfaEnrollment({
      userId,
      token: enrollCode,
      now: baseNow,
    });
    expect(confirmed.recoveryCodes.length).toBe(RECOVERY_CODE_COUNT);

    // 同一时间步立即重放拒绝
    await expect(
      verifyAndConsumeTotp({ userId, token: enrollCode, now: baseNow }),
    ).rejects.toMatchObject({ code: "MFA_REQUIRED" });

    // 相邻步（+30s 的验证码在 +60s 提交，delta = -1）允许并原子消费
    const nextStepEpoch = baseEpoch + 30;
    const nextStepCode = await generate({ secret: setup.secret, epoch: nextStepEpoch });
    const concurrentNow = new Date((nextStepEpoch + 30) * 1000);

    const [r1, r2] = await Promise.allSettled([
      verifyAndConsumeTotp({ userId, token: nextStepCode, now: concurrentNow }),
      verifyAndConsumeTotp({ userId, token: nextStepCode, now: concurrentNow }),
    ]);
    const successes = [r1, r2].filter((r) => r.status === "fulfilled");
    const failures = [r1, r2].filter((r) => r.status === "rejected");
    expect(successes.length).toBe(1);
    expect(failures.length).toBe(1);

    // 同挑战最多尝试 5 次，第 6 次返回 429 RATE_LIMITED
    const challengeId = `ch_${crypto.randomBytes(8).toString("hex")}`;
    createdChallengeHashes.push(hashSessionToken(`mfa_attempt:${challengeId}`));
    for (let i = 0; i < MAX_TOTP_ATTEMPTS; i += 1) {
      await expect(
        verifyAndConsumeTotp({
          userId,
          token: "000000",
          challengeId,
          now: concurrentNow,
        }),
      ).rejects.toMatchObject({ code: "MFA_REQUIRED" });
    }
    await expect(
      verifyAndConsumeTotp({
        userId,
        token: "000000",
        challengeId,
        now: concurrentNow,
      }),
    ).rejects.toMatchObject({ code: "RATE_LIMITED", status: 429 });
  });

  it("Q014: 10 枚恢复码仅存摘要、并发消费仅一次成功且自动撤销全部旧会话", async () => {
    const userId = await createTestUser("rc", "user");
    const setup = await prepareMfaEnrollment({
      userId,
      accountLabel: "rc@example.test",
    });
    const baseEpoch = 1_780_000_050;
    const baseNow = new Date(baseEpoch * 1000);
    const code = await generate({ secret: setup.secret, epoch: baseEpoch });
    const { recoveryCodes } = await confirmMfaEnrollment({
      userId,
      token: code,
      now: baseNow,
    });
    expect(recoveryCodes.length).toBe(10);

    // DB 仅存 SHA-256 摘要，无明文恢复码
    const rcRows = await appPool.query<{ digest: string }>(
      `SELECT "digest" FROM "recovery_codes" WHERE "user_id" = $1`,
      [userId],
    );
    expect(rcRows.rows.length).toBe(10);
    const digests = new Set(rcRows.rows.map((r) => r.digest));
    for (const plain of recoveryCodes) {
      expect(digests.has(plain)).toBe(false);
      expect(digests.has(hashRecoveryCode(plain))).toBe(true);
    }

    // 创建两个活跃会话
    const s1 = await createSession({ userId, agentLabel: "Phone", now: baseNow });
    const s2 = await createSession({ userId, agentLabel: "Laptop", now: baseNow });

    // 并发消费同一枚恢复码 -> 严格仅 1 次成功
    const targetCode = recoveryCodes[0]!;
    const [c1, c2] = await Promise.allSettled([
      consumeRecoveryCode({ userId, code: targetCode, now: baseNow }),
      consumeRecoveryCode({ userId, code: targetCode, now: baseNow }),
    ]);
    const ok = [c1, c2].filter((r) => r.status === "fulfilled");
    const fail = [c1, c2].filter((r) => r.status === "rejected");
    expect(ok.length).toBe(1);
    expect(fail.length).toBe(1);

    const successResult = (ok[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof consumeRecoveryCode>>>).value;
    expect(successResult.requiresRebindNotice).toBe(true);
    expect(successResult.revokedSessions).toBeGreaterThanOrEqual(2);

    // 旧会话全部立即失效
    expect(await authenticateSession(s1.rawToken, { now: baseNow })).toBeNull();
    expect(await authenticateSession(s2.rawToken, { now: baseNow })).toBeNull();
  });

  it("Q014: PG 实时 authorize 校验版主任期、跨区拒绝、MFA 强制与利益冲突回避", async () => {
    const ownerId = await createTestUser("own", "owner");
    const modId = await createTestUser("mod", "moderator");
    const now = new Date("2026-06-01T12:00:00.000Z");

    // 给版主与所有者启用 MFA
    for (const uid of [ownerId, modId]) {
      const s = await prepareMfaEnrollment({ userId: uid, accountLabel: `${uid}@example.test` });
      const token = await generate({ secret: s.secret, epoch: Math.floor(now.getTime() / 1000) });
      await confirmMfaEnrollment({ userId: uid, token, now });
    }

    // 写入 categoryA 有效版主任期
    await migrationPool.query(
      `INSERT INTO "moderator_scopes"
         ("user_id", "category_id", "state", "permissions", "starts_at", "ends_at",
          "accept_until", "assigned_by", "accepted_at", "reason")
       VALUES ($1, $2, 'active', '["review","lock","report"]'::jsonb, $3, $4, $4, $5, $3, '集成测试任命')`,
      [
        modId,
        categoryAId,
        new Date(now.getTime() - 60_000),
        new Date(now.getTime() + 3600_000),
        ownerId,
      ],
    );

    // 有效辖区通过，跨区拒绝，本人帖强制回避
    expect(
      (await authorize({ id: modId, role: "moderator" }, "mod:review", { categoryId: categoryAId, authorId: ownerId }, { now })).allowed,
    ).toBe(true);
    expect(
      (await authorize({ id: modId, role: "moderator" }, "mod:review", { categoryId: categoryBId, authorId: ownerId }, { now })).code,
    ).toBe("SCOPE_DENIED");
    expect(
      (await authorize({ id: modId, role: "moderator" }, "mod:review", { categoryId: categoryAId, authorId: modId }, { now })).code,
    ).toBe("RECUSAL_REQUIRED");

    // 即便客户端伪造 role=owner，PG 实时核验仍按真实角色拒绝
    expect(
      (await authorize({ id: modId, role: "owner", mfaEnabled: true, recentlyElevated: true }, "moderator:manage", {}, { now })).code,
    ).toBe("FORBIDDEN");

    // 任期到期立即返回 SCOPE_EXPIRED
    expect(
      (
        await authorize(
          { id: modId, role: "moderator" },
          "mod:review",
          { categoryId: categoryAId, authorId: ownerId },
          { now: new Date(now.getTime() + 3600_000) },
        )
      ).code,
    ).toBe("SCOPE_EXPIRED");
  });
});
