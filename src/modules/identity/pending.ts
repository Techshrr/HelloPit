import { domainToASCII } from "node:url";
import type { Pool, PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import {
  decryptEnvelope,
  encryptEnvelope,
  generateToken,
  hashToken,
} from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import type { DbQueryable } from "./session";

export const PENDING_TTL_MS = 15 * 60 * 1000;
export const VERIFY_EMAIL_TTL_MS = 24 * 60 * 60 * 1000;
export const RESET_PASSWORD_TTL_MS = 30 * 60 * 1000;
export const SETUP_PASSWORD_TTL_MS = 30 * 60 * 1000;
export const CHANGE_EMAIL_TTL_MS = 30 * 60 * 1000;
export const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const INVITE_HINT_TTL_MS = 15 * 60 * 1000;

export const CHALLENGE_KINDS = [
  "verify_email",
  "waitlist_verify",
  "reset_password",
  "setup_password",
  "change_email",
  "mfa_login",
  "reauth_proof",
  "invite_hint",
  "pending_email",
] as const;

export type ChallengeKind = (typeof CHALLENGE_KINDS)[number];

/**
 * 邮箱规范化（docs/03-auth.md）：
 * - trim
 * - 本版仅接受 ASCII 本地部分（产品约定本地部分也忽略大小写）
 * - 域名经 IDNA 转 ASCII
 * - 禁止去点或去加号
 * 返回 original（trim 后保留原大小写用于投递）与 key（全小写规范化用于唯一索引与比较）
 */
export function normalizeEmailAddress(raw: string): {
  original: string;
  key: string;
  emailHash: string;
} {
  const original = raw.trim();
  if (original.length < 3 || original.length > 254) {
    throw new AppError("VALIDATION_ERROR", {
      message: "邮箱格式不正确",
      details: { field: "email" },
    });
  }
  const atIdx = original.indexOf("@");
  if (atIdx <= 0 || atIdx !== original.lastIndexOf("@") || atIdx === original.length - 1) {
    throw new AppError("VALIDATION_ERROR", {
      message: "邮箱格式不正确",
      details: { field: "email" },
    });
  }
  const local = original.slice(0, atIdx);
  const rawDomain = original.slice(atIdx + 1);
  // 本版仅接受 ASCII 本地部分，且不得包含空白或控制字符
  if (!/^[\x21-\x7e]+$/.test(local) || /[\s<>(),:;\\[\]"]/.test(local)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "邮箱本地部分仅支持 ASCII 合法字符",
      details: { field: "email" },
    });
  }
  const asciiDomain = domainToASCII(rawDomain).toLowerCase();
  if (!asciiDomain || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(asciiDomain)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "邮箱域名格式不正确",
      details: { field: "email" },
    });
  }
  const key = `${local.toLowerCase()}@${asciiDomain}`;
  const emailHash = hashToken(`email:${key}`);
  return { original, key, emailHash };
}

export function maskEmailForDisplay(email: string): string {
  const trimmed = email.trim();
  const at = trimmed.indexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return "***";
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (local.length <= 2) return `${local[0] ?? "*"}***@${domain}`;
  return `${local.slice(0, 2)}***@${domain}`;
}

export function challengeAad(kind: ChallengeKind, digest: string): string {
  return `auth_challenge:${kind}:${digest}`;
}

export interface CreateChallengeInput {
  kind: ChallengeKind;
  userId?: string | null;
  browserHash?: string | null;
  stateHash?: string | null;
  nonceHash?: string | null;
  epoch?: number | null;
  payload?: Record<string, unknown>;
  ttlMs: number;
  now?: Date;
  client?: DbQueryable;
}

export interface CreateChallengeResult {
  id: string;
  rawToken: string;
  digest: string;
  expiresAt: Date;
}

export async function createAuthChallenge(
  input: CreateChallengeInput,
): Promise<CreateChallengeResult> {
  const db = input.client ?? getAppPool();
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + input.ttlMs);
  const rawToken = generateToken(32);
  const digest = hashToken(rawToken);
  const sealedPayload = input.payload
    ? encryptEnvelope(
        JSON.stringify(input.payload),
        challengeAad(input.kind, digest),
      ).envelope
    : null;

  const res = await db.query<{ id: string }>(
    `INSERT INTO "auth_challenges"
       ("digest", "kind", "user_id", "browser_hash", "state_hash", "nonce_hash",
        "sealed_payload", "epoch", "expires_at", "consumed_at", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10, $10)
     RETURNING "id"::text`,
    [
      digest,
      input.kind,
      input.userId ?? null,
      input.browserHash ?? null,
      input.stateHash ?? null,
      input.nonceHash ?? null,
      sealedPayload,
      input.epoch ?? null,
      expiresAt,
      now,
    ],
  );
  return {
    id: res.rows[0]!.id,
    rawToken,
    digest,
    expiresAt,
  };
}

export interface LoadedChallenge<TPayload = Record<string, unknown>> {
  id: string;
  digest: string;
  kind: ChallengeKind;
  userId: string | null;
  browserHash: string | null;
  stateHash: string | null;
  nonceHash: string | null;
  epoch: number | null;
  expiresAt: Date;
  consumedAt: Date | null;
  payload: TPayload | null;
}

function decodeChallengePayload<TPayload>(
  kind: ChallengeKind,
  digest: string,
  sealed: string | null,
): TPayload | null {
  if (!sealed) return null;
  try {
    const plain = decryptEnvelope(sealed, challengeAad(kind, digest));
    return JSON.parse(plain) as TPayload;
  } catch {
    return null;
  }
}

/**
 * 只读查询挑战（GET 预览绝不消费）。
 */
export async function findAuthChallengeByToken<TPayload = Record<string, unknown>>(
  rawToken: string,
  kind?: ChallengeKind,
  options: { client?: DbQueryable } = {},
): Promise<LoadedChallenge<TPayload> | null> {
  if (!rawToken || !/^[A-Za-z0-9_-]{24,256}$/.test(rawToken.trim())) {
    return null;
  }
  const db = options.client ?? getAppPool();
  const digest = hashToken(rawToken.trim());
  const params: unknown[] = [digest];
  const whereKind = kind ? ` AND "kind" = $2` : "";
  if (kind) params.push(kind);

  const res = await db.query<{
    id: string;
    digest: string;
    kind: ChallengeKind;
    user_id: string | null;
    browser_hash: string | null;
    state_hash: string | null;
    nonce_hash: string | null;
    sealed_payload: string | null;
    epoch: number | null;
    expires_at: Date;
    consumed_at: Date | null;
  }>(
    `SELECT "id"::text, "digest", "kind", "user_id"::text, "browser_hash", "state_hash",
            "nonce_hash", "sealed_payload", "epoch", "expires_at", "consumed_at"
     FROM "auth_challenges"
     WHERE "digest" = $1${whereKind}`,
    params,
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    digest: row.digest,
    kind: row.kind,
    userId: row.user_id,
    browserHash: row.browser_hash,
    stateHash: row.state_hash,
    nonceHash: row.nonce_hash,
    epoch: row.epoch,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
    payload: decodeChallengePayload<TPayload>(row.kind, row.digest, row.sealed_payload),
  };
}

/**
 * 原子单次消费挑战（防双击/并发重放）。
 */
export async function consumeAuthChallengeByToken<TPayload = Record<string, unknown>>(
  rawToken: string,
  kind: ChallengeKind | ChallengeKind[],
  options: { now?: Date; client?: DbQueryable } = {},
): Promise<LoadedChallenge<TPayload>> {
  const trimmed = rawToken.trim();
  if (!trimmed || !/^[A-Za-z0-9_-]{24,256}$/.test(trimmed)) {
    throw new AppError("TOKEN_EXPIRED", { message: "验证链接无效或已过期" });
  }
  const db = options.client ?? getAppPool();
  const now = options.now ?? new Date();
  const digest = hashToken(trimmed);
  const kinds = Array.isArray(kind) ? kind : [kind];

  const res = await db.query<{
    id: string;
    digest: string;
    kind: ChallengeKind;
    user_id: string | null;
    browser_hash: string | null;
    state_hash: string | null;
    nonce_hash: string | null;
    sealed_payload: string | null;
    epoch: number | null;
    expires_at: Date;
    consumed_at: Date | null;
  }>(
    `UPDATE "auth_challenges"
     SET "consumed_at" = $3, "updated_at" = $3
     WHERE "digest" = $1
       AND "kind" = ANY($2::text[])
       AND "consumed_at" IS NULL
       AND "expires_at" > $3
     RETURNING "id"::text, "digest", "kind", "user_id"::text, "browser_hash", "state_hash",
               "nonce_hash", "sealed_payload", "epoch", "expires_at", "consumed_at"`,
    [digest, kinds, now],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError("TOKEN_EXPIRED", { message: "验证链接无效、已使用或已过期" });
  }
  return {
    id: row.id,
    digest: row.digest,
    kind: row.kind,
    userId: row.user_id,
    browserHash: row.browser_hash,
    stateHash: row.state_hash,
    nonceHash: row.nonce_hash,
    epoch: row.epoch,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
    payload: decodeChallengePayload<TPayload>(row.kind, row.digest, row.sealed_payload),
  };
}

/**
 * 作废同一邮箱（或用户）同用途尚未消费的旧挑战（重发只保留最新有效挑战）。
 */
export async function invalidateOpenChallengesForUser(params: {
  kind: ChallengeKind;
  userId: string;
  now?: Date;
  client?: DbQueryable;
}): Promise<void> {
  const db = params.client ?? getAppPool();
  const now = params.now ?? new Date();
  await db.query(
    `UPDATE "auth_challenges"
     SET "consumed_at" = $3, "updated_at" = $3
     WHERE "kind" = $1
       AND "user_id" = $2
       AND "consumed_at" IS NULL`,
    [params.kind, params.userId, now],
  );
}

/**
 * 作废同一邮箱 hash（无 user_id 的注册/候补挑战）未消费的旧挑战。
 * 使用 state_hash 存放 `emailHash` 以支持 O(1) 精确失效旧挑战。
 */
export async function invalidateOpenChallengesByEmailHash(params: {
  kind: ChallengeKind;
  emailHash: string;
  now?: Date;
  client?: DbQueryable;
}): Promise<void> {
  const db = params.client ?? getAppPool();
  const now = params.now ?? new Date();
  await db.query(
    `UPDATE "auth_challenges"
     SET "consumed_at" = $3, "updated_at" = $3
     WHERE "kind" = $1
       AND "state_hash" = $2
       AND "consumed_at" IS NULL`,
    [params.kind, params.emailHash, now],
  );
}

export interface PendingSignupRecord {
  id: string;
  digest: string;
  emailKey: string;
  verifiedAt: Date | null;
  provider: string | null;
  subject: string | null;
  browserHash: string;
  inviteId: string | null;
  bypassEvidence: Record<string, unknown>;
  expiresAt: Date;
  consumedAt: Date | null;
}

export interface CreatePendingSignupInput {
  emailKey: string;
  verifiedAt?: Date | null;
  provider?: "google" | "github" | null;
  subject?: string | null;
  browserHash: string;
  inviteId?: string | null;
  bypassEvidence?: Record<string, unknown>;
  ttlMs?: number;
  now?: Date;
  client?: DbQueryable;
}

export async function createPendingSignup(
  input: CreatePendingSignupInput,
): Promise<{ rawToken: string; pending: PendingSignupRecord }> {
  const db = input.client ?? getAppPool();
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + (input.ttlMs ?? PENDING_TTL_MS));
  const rawToken = generateToken(32);
  const digest = hashToken(rawToken);
  const bypass = input.bypassEvidence ?? {};

  const res = await db.query<{
    id: string;
    digest: string;
    email_key: string;
    verified_at: Date | null;
    provider: string | null;
    subject: string | null;
    browser_hash: string;
    invite_id: string | null;
    bypass_evidence: Record<string, unknown>;
    expires_at: Date;
    consumed_at: Date | null;
  }>(
    `INSERT INTO "pending_signups"
       ("digest", "email_key", "verified_at", "provider", "subject",
        "browser_hash", "invite_id", "bypass_evidence", "expires_at", "consumed_at",
        "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, NULL, $10, $10)
     RETURNING
       "id"::text, "digest", "email_key", "verified_at", "provider", "subject",
       "browser_hash", "invite_id"::text, "bypass_evidence", "expires_at", "consumed_at"`,
    [
      digest,
      input.emailKey,
      input.verifiedAt ?? null,
      input.provider ?? null,
      input.subject ?? null,
      input.browserHash,
      input.inviteId ?? null,
      JSON.stringify(bypass),
      expiresAt,
      now,
    ],
  );
  const row = res.rows[0]!;
  return {
    rawToken,
    pending: {
      id: row.id,
      digest: row.digest,
      emailKey: row.email_key,
      verifiedAt: row.verified_at,
      provider: row.provider,
      subject: row.subject,
      browserHash: row.browser_hash,
      inviteId: row.invite_id,
      bypassEvidence: row.bypass_evidence ?? {},
      expiresAt: row.expires_at,
      consumedAt: row.consumed_at,
    },
  };
}

export async function findActivePendingSignup(
  rawToken: string | null | undefined,
  options: { now?: Date; client?: DbQueryable } = {},
): Promise<PendingSignupRecord | null> {
  if (!rawToken || !/^[A-Za-z0-9_-]{24,256}$/.test(rawToken.trim())) {
    return null;
  }
  const db = options.client ?? getAppPool();
  const now = options.now ?? new Date();
  const digest = hashToken(rawToken.trim());

  const res = await db.query<{
    id: string;
    digest: string;
    email_key: string;
    verified_at: Date | null;
    provider: string | null;
    subject: string | null;
    browser_hash: string;
    invite_id: string | null;
    bypass_evidence: Record<string, unknown>;
    expires_at: Date;
    consumed_at: Date | null;
  }>(
    `SELECT
       "id"::text, "digest", "email_key", "verified_at", "provider", "subject",
       "browser_hash", "invite_id"::text, "bypass_evidence", "expires_at", "consumed_at"
     FROM "pending_signups"
     WHERE "digest" = $1
       AND "consumed_at" IS NULL
       AND "expires_at" > $2`,
    [digest, now],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    digest: row.digest,
    emailKey: row.email_key,
    verifiedAt: row.verified_at,
    provider: row.provider,
    subject: row.subject,
    browserHash: row.browser_hash,
    inviteId: row.invite_id,
    bypassEvidence: row.bypass_evidence ?? {},
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
  };
}

/**
 * 为尚未绑定邮箱的待注册会话（例如 GitHub 隐藏邮箱）更新并发送补邮验证挑战。
 */
export async function updatePendingEmailForVerification(
  pool: Pool,
  clientOrNull: PoolClient | null,
  params: {
    pendingToken: string;
    emailKey: string;
    emailOriginal: string;
    browserHash: string;
    now?: Date;
  },
): Promise<{ pendingId: string; rawVerifyToken: string; expiresAt: Date }> {
  const db = clientOrNull ?? pool;
  const now = params.now ?? new Date();
  const pending = await findActivePendingSignup(params.pendingToken, { now, client: db });
  if (!pending) {
    throw new AppError("TOKEN_EXPIRED", { message: "待注册会话已失效，请重新登录" });
  }
  const challenge = await createAuthChallenge({
    kind: "pending_email",
    browserHash: params.browserHash,
    stateHash: hashToken(`email:${params.emailKey}`),
    payload: {
      pendingId: pending.id,
      email: params.emailOriginal,
      emailKey: params.emailKey,
    },
    ttlMs: VERIFY_EMAIL_TTL_MS,
    now,
    client: db,
  });
  return {
    pendingId: pending.id,
    rawVerifyToken: challenge.rawToken,
    expiresAt: challenge.expiresAt,
  };
}
