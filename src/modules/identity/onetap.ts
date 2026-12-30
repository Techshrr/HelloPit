import type { JSONWebKeySet, JWTVerifyGetKey } from "jose";
import { getAppPool } from "@/db/client";
import { generateToken, hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { sanitizeReturnTo } from "@/lib/http/security";
import {
  loadGoogleConfigFromEnv,
  verifyGoogleIdToken,
  type GoogleOAuthConfig,
} from "./google";
import {
  ONETAP_CHALLENGE_TTL_MS,
  constantTimeEqualHexString,
  loadEffectiveRegistrationPolicy,
  resolveOAuthIdentity,
  type ResolveOAuthIdentityResult,
} from "./oauth-common";
import type { DbQueryable } from "./session";

export interface OneTapChallengeResult {
  challengeId: string;
  nonce: string;
  expiresAt: Date;
}

/**
 * 签发绑定浏览器的 5 分钟一次性 Google One Tap 挑战（docs/03-auth.md）。
 * 数据库仅存 challengeId 与 nonce 的 SHA-256 摘要，不存明文。
 */
export async function issueOneTapChallenge(params: {
  browserHash: string;
  now?: Date;
  db?: DbQueryable;
}): Promise<OneTapChallengeResult> {
  const db = params.db ?? getAppPool();
  const now = params.now ?? new Date();
  const challengeId = generateToken(24);
  const nonce = generateToken(32);
  const expiresAt = new Date(now.getTime() + ONETAP_CHALLENGE_TTL_MS);

  await db.query(
    `INSERT INTO "auth_challenges"
       ("digest", "kind", "user_id", "browser_hash", "nonce_hash",
        "expires_at", "consumed_at", "created_at", "updated_at")
     VALUES ($1, 'google_onetap', NULL, $2, $3, $4, NULL, $5, $5)`,
    [hashToken(challengeId), params.browserHash, hashToken(nonce), expiresAt, now],
  );

  return { challengeId, nonce, expiresAt };
}

export interface VerifyOneTapDeps {
  config?: GoogleOAuthConfig;
  jwks?: JSONWebKeySet;
  getKey?: JWTVerifyGetKey;
  now?: Date;
  db?: DbQueryable;
}

/**
 * 校验并原子消费 Google One Tap 凭据：
 * 1. 先查验挑战存在、未过期、未消费且绑定当前浏览器；
 * 2. 使用 JWKS 验证 RS256 签名、iss、aud/azp、exp、iat、sub、nonce；
 * 3. 条件 UPDATE 原子消费挑战防重放（并发仅一次成功）；
 * 4. 复用 resolveOAuthIdentity 统一解析身份（严禁按同邮箱自动合并）。
 */
export async function verifyAndConsumeOneTap(
  params: {
    challengeId: string;
    credential: string;
    browserHash: string;
    agentLabel?: string | null;
    returnTo?: string;
  },
  deps: VerifyOneTapDeps = {},
): Promise<ResolveOAuthIdentityResult> {
  const config = deps.config ?? loadGoogleConfigFromEnv();
  if (!config) {
    throw new AppError("DEPENDENCY_UNAVAILABLE", {
      message: "Google One Tap 尚未配置",
    });
  }

  const db = deps.db ?? getAppPool();
  const now = deps.now ?? new Date();
  const digest = hashToken(params.challengeId);

  // 读取未消费挑战以获取 nonce_hash
  const rowRes = await db.query<{
    id: string;
    nonce_hash: string | null;
    browser_hash: string | null;
    expires_at: Date;
    consumed_at: Date | null;
  }>(
    `SELECT "id"::text, "nonce_hash", "browser_hash", "expires_at", "consumed_at"
     FROM "auth_challenges"
     WHERE "digest" = $1 AND "kind" = 'google_onetap'`,
    [digest],
  );
  const row = rowRes.rows[0];
  if (
    !row ||
    !row.nonce_hash ||
    row.consumed_at !== null ||
    row.expires_at.getTime() <= now.getTime() ||
    row.browser_hash !== params.browserHash
  ) {
    throw new AppError("TOKEN_EXPIRED", {
      message: "登录挑战无效、已过期或已被使用，请重试",
    });
  }

  // 严格校验 Google ID token 签名与声明
  const claims = await verifyGoogleIdToken(params.credential, {
    clientId: config.clientId,
    trustedHostedDomains: config.trustedHostedDomains,
    jwks: deps.jwks,
    getKey: deps.getKey,
    now,
  });

  // 校验 nonce 摘要匹配（常量时间）
  const claimNonceHash = hashToken(claims.nonce);
  if (!constantTimeEqualHexString(claimNonceHash, row.nonce_hash)) {
    throw new AppError("UNAUTHORIZED", {
      message: "Google 登录挑战 nonce 校验失败",
    });
  }

  // 原子条件消费，并发重放严格仅一次成功
  const consumed = await db.query<{ id: string }>(
    `UPDATE "auth_challenges"
     SET "consumed_at" = $3, "updated_at" = $3
     WHERE "id" = $1
       AND "kind" = 'google_onetap'
       AND "browser_hash" = $2
       AND "nonce_hash" = $4
       AND "consumed_at" IS NULL
       AND "expires_at" > $3
     RETURNING "id"::text`,
    [row.id, params.browserHash, now, row.nonce_hash],
  );
  if (!consumed.rows[0]) {
    throw new AppError("TOKEN_EXPIRED", {
      message: "登录挑战已被使用，请重新发起",
    });
  }

  const regPolicy = await loadEffectiveRegistrationPolicy(db);
  const safeReturnTo = sanitizeReturnTo(params.returnTo, "/");
  return resolveOAuthIdentity({
    provider: "google",
    intent: "login",
    subject: claims.sub,
    email: claims.email,
    emailVerified: claims.emailVerified && !claims.requiresSiteEmailVerification,
    displayNameHint: claims.name,
    browserHash: params.browserHash,
    agentLabel: params.agentLabel,
    returnTo: safeReturnTo,
    pendingMinutes: regPolicy.pendingMinutes,
    now,
    db,
  });
}
