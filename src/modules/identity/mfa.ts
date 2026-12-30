import crypto from "node:crypto";
import { generateSecret, generateURI, verify as verifyOtp } from "otplib";
import QRCode from "qrcode";
import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import {
  decryptEnvelope,
  encryptEnvelope,
  hashToken,
  type KeyRing,
} from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { type DbQueryable, isPrivilegedRole, revokeAllSessions } from "./session";

export const TOTP_DIGITS = 6 as const;
export const TOTP_PERIOD_SECONDS = 30;
/** 允许相邻 ±1 个时间步（30s） */
export const TOTP_TOLERANCE_SECONDS = 30;
/** 同一挑战最多允许尝试 5 次 */
export const MAX_TOTP_ATTEMPTS = 5;
/** 恢复码生成数量 */
export const RECOVERY_CODE_COUNT = 10;

// 无歧义字符集（去掉 0/O/1/I），每码 20 字符 = 100 位熵，按 4-4-4-4-4 分组可读。
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const RECOVERY_CODE_LENGTH = 20;

export function mfaAadForUser(userId: string): string {
  return `mfa:${userId}`;
}

export function normalizeTotpToken(raw: string): string {
  return raw.replace(/\s+/g, "").trim();
}

export function normalizeRecoveryCode(raw: string): string {
  return raw.replace(/[\s-]+/g, "").trim().toUpperCase();
}

export function hashRecoveryCode(rawCode: string): string {
  return hashToken(normalizeRecoveryCode(rawCode));
}

/**
 * 生成 10 枚高熵单次可读恢复码（明文仅返回一次，入库仅存 SHA-256 摘要）。
 */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    let raw = "";
    for (let i = 0; i < RECOVERY_CODE_LENGTH; i += 1) {
      raw += RECOVERY_ALPHABET[crypto.randomInt(0, RECOVERY_ALPHABET.length)];
    }
    const grouped = raw.match(/.{1,4}/g)!.join("-");
    codes.add(grouped);
  }
  return Array.from(codes);
}

export interface TotpSetupBundle {
  secret: string;
  otpauthUrl: string;
  qrCodeDataUrl: string;
  sealedSecret: string;
}

/**
 * 生成 TOTP 密钥、otpauth URI、QR Code Data URL 及 AES-256-GCM 密文信封（AAD=mfa:${userId}）。
 */
export async function generateTotpSetup(params: {
  userId: string;
  accountLabel: string;
  issuer?: string;
  keyRing?: KeyRing;
}): Promise<TotpSetupBundle> {
  const issuer = params.issuer?.trim() || "OpenForum";
  const secret = generateSecret();
  const otpauthUrl = generateURI({
    issuer,
    label: params.accountLabel,
    secret,
    algorithm: "sha1",
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
  });
  const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl, {
    errorCorrectionLevel: "M",
    margin: 2,
    width: 240,
  });
  const { envelope } = encryptEnvelope(
    secret,
    mfaAadForUser(params.userId),
    params.keyRing,
  );
  return { secret, otpauthUrl, qrCodeDataUrl, sealedSecret: envelope };
}

export interface VerifyTotpCodeResult {
  valid: boolean;
  timeStep?: number;
  delta?: number;
}

/**
 * 纯逻辑校验 6 位 / 30 秒 TOTP，允许相邻 ±1 步，拒绝时间步 <= lastStep。
 */
export async function verifyTotpCode(params: {
  secret: string;
  token: string;
  now?: Date;
  lastStep?: number | bigint | string | null;
}): Promise<VerifyTotpCodeResult> {
  const normalized = normalizeTotpToken(params.token);
  if (!/^\d{6}$/.test(normalized)) {
    return { valid: false };
  }

  const epoch = Math.floor((params.now ?? new Date()).getTime() / 1000);
  const afterTimeStep =
    params.lastStep !== undefined && params.lastStep !== null
      ? Number(params.lastStep)
      : undefined;

  const result = await verifyOtp({
    secret: params.secret,
    token: normalized,
    epoch,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    epochTolerance: TOTP_TOLERANCE_SECONDS,
    ...(afterTimeStep !== undefined && Number.isFinite(afterTimeStep) && afterTimeStep > 0
      ? { afterTimeStep }
      : {}),
  });

  if (!result.valid) {
    return { valid: false };
  }
  const timeStep =
    "timeStep" in result && typeof result.timeStep === "number"
      ? result.timeStep
      : Math.floor(epoch / TOTP_PERIOD_SECONDS) + result.delta;
  return {
    valid: true,
    timeStep,
    delta: result.delta,
  };
}

/**
 * 为尚未启用 MFA 的用户准备 TOTP 配对信息并暂存密文（enabled_at = NULL）。
 * 已有启用记录时拒绝静默覆盖。
 */
export async function prepareMfaEnrollment(params: {
  userId: string;
  accountLabel: string;
  issuer?: string;
  keyRing?: KeyRing;
  client?: DbQueryable;
}): Promise<Omit<TotpSetupBundle, "sealedSecret">> {
  const db = params.client ?? getAppPool();

  const existing = await db.query<{ enabled_at: Date | null }>(
    `SELECT "enabled_at" FROM "mfa_factors" WHERE "user_id" = $1`,
    [params.userId],
  );
  if (existing.rows[0]?.enabled_at) {
    throw new AppError("IDENTITY_CONFLICT", {
      message: "已启用二步验证，请先完成核验后再重新绑定",
    });
  }

  const bundle = await generateTotpSetup({
    userId: params.userId,
    accountLabel: params.accountLabel,
    issuer: params.issuer,
    keyRing: params.keyRing,
  });

  await db.query(
    `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at", "updated_at")
     VALUES ($1, $2, 0, NULL, now())
     ON CONFLICT ("user_id") DO UPDATE
       SET "sealed_secret" = EXCLUDED."sealed_secret",
           "last_step" = 0,
           "enabled_at" = NULL,
           "updated_at" = now()
     WHERE "mfa_factors"."enabled_at" IS NULL`,
    [params.userId, bundle.sealedSecret],
  );

  return {
    secret: bundle.secret,
    otpauthUrl: bundle.otpauthUrl,
    qrCodeDataUrl: bundle.qrCodeDataUrl,
  };
}

/**
 * 首次校验 TOTP 成功后启用 MFA，同事务写入 10 枚单次恢复码摘要并仅返回一次明文。
 */
export async function confirmMfaEnrollment(params: {
  userId: string;
  token: string;
  now?: Date;
  keyRing?: KeyRing;
  client?: PoolClient;
}): Promise<{ recoveryCodes: string[]; timeStep: number }> {
  const ownClient = !params.client;
  const client = params.client ?? (await getAppPool().connect());
  const now = params.now ?? new Date();

  try {
    if (ownClient) await client.query("BEGIN");

    const factorRes = await client.query<{
      sealed_secret: string;
      enabled_at: Date | null;
    }>(
      `SELECT "sealed_secret", "enabled_at"
       FROM "mfa_factors"
       WHERE "user_id" = $1
       FOR UPDATE`,
      [params.userId],
    );
    const factor = factorRes.rows[0];
    if (!factor) {
      throw new AppError("NOT_FOUND", { message: "请先发起二步验证配对" });
    }
    if (factor.enabled_at) {
      throw new AppError("IDENTITY_CONFLICT", { message: "二步验证已处于启用状态" });
    }

    const secret = decryptEnvelope(
      factor.sealed_secret,
      mfaAadForUser(params.userId),
      params.keyRing,
    );
    const verified = await verifyTotpCode({ secret, token: params.token, now });
    if (!verified.valid || verified.timeStep === undefined) {
      throw new AppError("MFA_REQUIRED", { message: "验证码不正确或已过期" });
    }

    await client.query(
      `UPDATE "mfa_factors"
       SET "enabled_at" = $2,
           "last_step" = $3,
           "updated_at" = $2
       WHERE "user_id" = $1`,
      [params.userId, now, String(verified.timeStep)],
    );

    const recoveryCodes = await replaceRecoveryCodesInTx(client, params.userId, now);
    if (ownClient) await client.query("COMMIT");
    return { recoveryCodes, timeStep: verified.timeStep };
  } catch (err) {
    if (ownClient) await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (ownClient) client.release();
  }
}

async function replaceRecoveryCodesInTx(
  client: PoolClient,
  userId: string,
  now: Date,
): Promise<string[]> {
  const plainCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
  await client.query(`DELETE FROM "recovery_codes" WHERE "user_id" = $1`, [userId]);
  for (const code of plainCodes) {
    await client.query(
      `INSERT INTO "recovery_codes" ("user_id", "digest", "used_at", "created_at", "updated_at")
       VALUES ($1, $2, NULL, $3, $3)`,
      [userId, hashRecoveryCode(code), now],
    );
  }
  return plainCodes;
}

/**
 * 重新生成 10 枚单次恢复码（覆盖旧码，仅返回一次明文）。
 */
export async function issueRecoveryCodes(
  userId: string,
  options: { now?: Date; client?: PoolClient } = {},
): Promise<string[]> {
  const ownClient = !options.client;
  const client = options.client ?? (await getAppPool().connect());
  const now = options.now ?? new Date();

  try {
    if (ownClient) await client.query("BEGIN");
    const codes = await replaceRecoveryCodesInTx(client, userId, now);
    if (ownClient) await client.query("COMMIT");
    return codes;
  } catch (err) {
    if (ownClient) await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (ownClient) client.release();
  }
}

/**
 * 同事务内原子替换已启用 MFA 用户的 TOTP 密钥、更新 last_step、重生成 10 枚新恢复码，
 * 并撤销全部旧设备会话（递增 auth_epoch）。
 * 校验失败不修改现有 mfa_factors，确保中途取消零风险。
 */
export async function replaceMfaFactorWithRotation(params: {
  userId: string;
  newSealedSecret: string;
  totp: string;
  challengeId?: string;
  now?: Date;
  keyRing?: KeyRing;
  client: PoolClient;
}): Promise<{
  recoveryCodes: string[];
  timeStep: number;
  authEpoch: number;
  revokedSessions: number;
}> {
  const now = params.now ?? new Date();

  // 尝试次数计数落在主 pool 上，确保校验失败回滚事务后计数依然持久化防暴力枚举
  if (params.challengeId) {
    await assertAndIncrementTotpAttempt(getAppPool(), params.challengeId, now);
  }

  const factorRes = await params.client.query<{
    enabled_at: Date | null;
  }>(
    `SELECT "enabled_at"
     FROM "mfa_factors"
     WHERE "user_id" = $1
     FOR UPDATE`,
    [params.userId],
  );
  const existing = factorRes.rows[0];
  if (!existing || !existing.enabled_at) {
    throw new AppError("MFA_REQUIRED", {
      message: "当前尚未启用二步验证，请先完成首次绑定",
    });
  }

  const newSecret = decryptEnvelope(
    params.newSealedSecret,
    mfaAadForUser(params.userId),
    params.keyRing,
  );
  const verified = await verifyTotpCode({
    secret: newSecret,
    token: params.totp,
    now,
  });
  if (!verified.valid || verified.timeStep === undefined) {
    throw new AppError("MFA_REQUIRED", {
      message: "新验证器 6 位动态验证码不正确或已过期，原二步验证未变更",
    });
  }

  await params.client.query(
    `UPDATE "mfa_factors"
     SET "sealed_secret" = $2,
         "last_step" = $3,
         "updated_at" = $4
     WHERE "user_id" = $1 AND "enabled_at" IS NOT NULL`,
    [params.userId, params.newSealedSecret, String(verified.timeStep), now],
  );

  const recoveryCodes = await replaceRecoveryCodesInTx(params.client, params.userId, now);
  const revoked = await revokeAllSessions(params.userId, { now, client: params.client });

  return {
    recoveryCodes,
    timeStep: verified.timeStep,
    authEpoch: revoked.authEpoch,
    revokedSessions: revoked.revokedCount,
  };
}

/**
 * 同事务校验当前有效 TOTP 后原子替换 10 枚单次恢复码（仅返回一次明文）。
 */
export async function regenerateRecoveryCodesInTx(params: {
  userId: string;
  totp: string;
  challengeId?: string;
  now?: Date;
  keyRing?: KeyRing;
  client: PoolClient;
}): Promise<{ recoveryCodes: string[]; timeStep: number }> {
  const now = params.now ?? new Date();
  if (params.challengeId) {
    await assertAndIncrementTotpAttempt(getAppPool(), params.challengeId, now);
  }

  const verified = await verifyAndConsumeTotp({
    userId: params.userId,
    token: params.totp,
    now,
    keyRing: params.keyRing,
    client: params.client,
  });

  const recoveryCodes = await replaceRecoveryCodesInTx(params.client, params.userId, now);
  return {
    recoveryCodes,
    timeStep: verified.timeStep,
  };
}

/**
 * 同挑战 TOTP 尝试计数（最多 5 次），基于 PG rate_windows 原子递增，不修改 schema。
 */
async function assertAndIncrementTotpAttempt(
  db: DbQueryable,
  challengeId: string,
  now: Date,
): Promise<number> {
  const bucketHash = hashToken(`mfa_attempt:${challengeId}`);
  // 挑战最长 5 分钟，使用固定纪元窗口避免跨分钟重置尝试次数。
  const windowStart = new Date(0);
  const expiresAt = new Date(now.getTime() + 15 * 60 * 1000);

  const res = await db.query<{ count: number }>(
    `INSERT INTO "rate_windows" ("bucket_hash", "window_start", "count", "expires_at", "created_at", "updated_at")
     VALUES ($1, $2, 1, $3, $4, $4)
     ON CONFLICT ("bucket_hash", "window_start") DO UPDATE
       SET "count" = "rate_windows"."count" + 1,
           "expires_at" = GREATEST("rate_windows"."expires_at", EXCLUDED."expires_at"),
           "updated_at" = $4
     RETURNING "count"`,
    [bucketHash, windowStart, expiresAt, now],
  );
  const count = res.rows[0]?.count ?? 1;
  if (count > MAX_TOTP_ATTEMPTS) {
    throw new AppError("RATE_LIMITED", {
      message: "二步验证尝试次数已达上限，请重新发起验证",
      retryAfter: 300,
    });
  }
  return count;
}

export interface VerifyAndConsumeTotpResult {
  ok: true;
  timeStep: number;
  delta: number;
}

/**
 * 校验并原子消费 TOTP 时间步：
 * - 通过条件 UPDATE `last_step < $step` 严格保证同一时间步绝不能用两次（含并发请求）。
 * - 若传入 challengeId，严格限制同挑战最多尝试 5 次。
 */
export async function verifyAndConsumeTotp(params: {
  userId: string;
  token: string;
  challengeId?: string;
  now?: Date;
  keyRing?: KeyRing;
  client?: DbQueryable;
}): Promise<VerifyAndConsumeTotpResult> {
  const db = params.client ?? getAppPool();
  const now = params.now ?? new Date();

  if (params.challengeId) {
    await assertAndIncrementTotpAttempt(db, params.challengeId, now);
  }

  const factorRes = await db.query<{
    sealed_secret: string;
    last_step: string;
    enabled_at: Date | null;
  }>(
    `SELECT "sealed_secret", "last_step"::text, "enabled_at"
     FROM "mfa_factors"
     WHERE "user_id" = $1`,
    [params.userId],
  );
  const factor = factorRes.rows[0];
  if (!factor || !factor.enabled_at) {
    throw new AppError("MFA_REQUIRED", { message: "尚未启用二步验证" });
  }

  const secret = decryptEnvelope(
    factor.sealed_secret,
    mfaAadForUser(params.userId),
    params.keyRing,
  );
  const verified = await verifyTotpCode({
    secret,
    token: params.token,
    now,
    lastStep: factor.last_step,
  });

  if (!verified.valid || verified.timeStep === undefined) {
    throw new AppError("MFA_REQUIRED", {
      message: "验证码不正确、已过期或已被使用",
    });
  }

  // 原子防重放条件更新：同一时间步绝不能消费两次。
  const upd = await db.query<{ last_step: string }>(
    `UPDATE "mfa_factors"
     SET "last_step" = $2,
         "updated_at" = $3
     WHERE "user_id" = $1
       AND "enabled_at" IS NOT NULL
       AND ("last_step" IS NULL OR "last_step" < $2)
     RETURNING "last_step"::text`,
    [params.userId, String(verified.timeStep), now],
  );
  if ((upd.rowCount ?? 0) === 0) {
    throw new AppError("MFA_REQUIRED", {
      message: "该动态验证码已被使用，请等待下一组验证码",
      details: { reason: "TOTP_REPLAYED" },
    });
  }

  return {
    ok: true,
    timeStep: verified.timeStep,
    delta: verified.delta ?? 0,
  };
}

export interface ConsumeRecoveryCodeResult {
  ok: true;
  recoveryCodeId: string;
  authEpoch: number;
  revokedSessions: number;
  requiresRebindNotice: true;
}

/**
 * 原子消费单次恢复码，并同事务自动撤销该用户所有旧会话（递增 auth_epoch），
 * 返回需重绑提示标志（docs/03-auth.md）。
 */
export async function consumeRecoveryCode(params: {
  userId: string;
  code: string;
  now?: Date;
  client?: PoolClient;
}): Promise<ConsumeRecoveryCodeResult> {
  const normalized = normalizeRecoveryCode(params.code);
  if (normalized.length < 8) {
    throw new AppError("MFA_REQUIRED", { message: "恢复码格式不正确" });
  }

  const ownClient = !params.client;
  const client = params.client ?? (await getAppPool().connect());
  const now = params.now ?? new Date();
  const digest = hashRecoveryCode(normalized);

  try {
    if (ownClient) await client.query("BEGIN");

    const upd = await client.query<{ id: string }>(
      `UPDATE "recovery_codes"
       SET "used_at" = $3, "updated_at" = $3
       WHERE "user_id" = $1
         AND "digest" = $2
         AND "used_at" IS NULL
       RETURNING "id"::text`,
      [params.userId, digest, now],
    );

    const row = upd.rows[0];
    if (!row) {
      throw new AppError("MFA_REQUIRED", {
        message: "恢复码无效或已被使用",
      });
    }

    // 恢复码替代二步后自动撤销所有旧会话并递增 auth_epoch。
    const revoked = await revokeAllSessions(params.userId, { now, client });

    if (ownClient) await client.query("COMMIT");
    return {
      ok: true,
      recoveryCodeId: row.id,
      authEpoch: revoked.authEpoch,
      revokedSessions: revoked.revokedCount,
      requiresRebindNotice: true,
    };
  } catch (err) {
    if (ownClient) await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (ownClient) client.release();
  }
}

/**
 * 后台业务访问强制要求管理角色已启用 MFA（docs/03-auth.md, docs/07-admin.md）。
 */
export function requireAdminMfa(actor: {
  role: string;
  mfaEnabled?: boolean;
}): void {
  if (isPrivilegedRole(actor.role) && !actor.mfaEnabled) {
    throw new AppError("MFA_REQUIRED", {
      message: "管理员与版主访问后台业务前必须先启用二步验证",
    });
  }
}
