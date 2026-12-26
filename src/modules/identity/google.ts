import {
  createLocalJWKSet,
  createRemoteJWKSet,
  jwtVerify,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
} from "jose";
import { getAppPool } from "@/db/client";
import { generateToken, hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import {
  OAUTH_CHALLENGE_TTL_MS,
  decryptChallengeJson,
  encryptChallengeJson,
  generatePkcePair,
  loadEffectiveRegistrationPolicy,
  resolveOAuthIdentity,
  type ResolveOAuthIdentityResult,
} from "./oauth-common";
import type { DbQueryable } from "./session";

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export const GOOGLE_ISSUERS = ["accounts.google.com", "https://accounts.google.com"] as const;
export const GOOGLE_ALLOWED_ALGS = ["RS256"] as const;
export const GOOGLE_SCOPE = "openid email profile";

const MAX_ACTIVE_OAUTH_CHALLENGES_PER_BROWSER = 10;

let cachedRemoteJwks: JWTVerifyGetKey | null = null;

function getDefaultRemoteJwks(): JWTVerifyGetKey {
  if (!cachedRemoteJwks) {
    cachedRemoteJwks = createRemoteJWKSet(new URL(GOOGLE_JWKS_URL), {
      cooldownDuration: 30_000,
      cacheMaxAge: 60 * 60 * 1000,
    });
  }
  return cachedRemoteJwks;
}

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  trustedHostedDomains?: readonly string[];
}

export function loadGoogleConfigFromEnv(): GoogleOAuthConfig | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const rawHd = process.env.GOOGLE_TRUSTED_HD?.trim();
  const trustedHostedDomains = rawHd
    ? rawHd
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : [];
  return { clientId, clientSecret, trustedHostedDomains };
}

export function getGoogleCallbackUrl(appUrl: string): string {
  return `${appUrl.replace(/\/+$/, "")}/api/auth/oauth/google/callback`;
}

export interface BuildGoogleAuthUrlInput {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  nonce: string;
  intent: "login" | "link" | "reauth";
}

export function buildGoogleAuthorizationUrl(input: BuildGoogleAuthUrlInput): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPE);
  url.searchParams.set("state", input.state);
  url.searchParams.set("nonce", input.nonce);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  // reauth 要求强制交互确认；普通登录/绑定用 select_account
  url.searchParams.set(
    "prompt",
    input.intent === "reauth" ? "login" : "select_account",
  );
  return url.toString();
}

export interface GoogleIdTokenClaims {
  sub: string;
  email: string | null;
  emailVerified: boolean;
  hostedDomain: string | null;
  requiresSiteEmailVerification: boolean;
  name: string | null;
  nonce: string;
  iss: string;
  aud: string | string[];
  azp: string | null;
  iat: number;
  exp: number;
}

export interface VerifyGoogleIdTokenOptions {
  clientId: string;
  expectedNonce?: string;
  trustedHostedDomains?: readonly string[];
  jwks?: JSONWebKeySet;
  getKey?: JWTVerifyGetKey;
  now?: Date;
}

function isGmailDomain(email: string): boolean {
  const at = email.lastIndexOf("@");
  if (at < 0) return false;
  const domain = email.slice(at + 1).toLowerCase();
  return domain === "gmail.com" || domain === "googlemail.com";
}

/**
 * 严格校验 Google OIDC ID Token（docs/03-auth.md）：
 * - 限定 RS256 签名算法，使用 JWKS（支持注入本地测试 JWKS，严禁使用 tokeninfo）
 * - 验证 iss、aud、多受众 azp、exp、iat、nonce、非空 sub
 * - 验证 email_verified；非 Gmail 且无受信 hd 标记 requiresSiteEmailVerification=true
 */
export async function verifyGoogleIdToken(
  idToken: string,
  options: VerifyGoogleIdTokenOptions,
): Promise<GoogleIdTokenClaims> {
  if (!idToken || idToken.split(".").length !== 3) {
    throw new AppError("UNAUTHORIZED", { message: "Google ID 令牌格式无效" });
  }

  const keyResolver: JWTVerifyGetKey =
    options.getKey ??
    (options.jwks ? createLocalJWKSet(options.jwks) : getDefaultRemoteJwks());

  const now = options.now ?? new Date();
  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(idToken, keyResolver, {
      algorithms: [...GOOGLE_ALLOWED_ALGS],
      issuer: [...GOOGLE_ISSUERS],
      audience: options.clientId,
      clockTolerance: 30,
      currentDate: now,
    });
    payload = verified.payload as Record<string, unknown>;
  } catch {
    throw new AppError("UNAUTHORIZED", {
      message: "Google 身份凭据校验失败或已过期",
    });
  }

  // 验证 sub
  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!sub) {
    throw new AppError("UNAUTHORIZED", { message: "Google 凭据缺少有效用户标识" });
  }

  // 验证 iat（必须存在且不能大幅超前于当前时间）
  const iat = payload.iat;
  const exp = payload.exp;
  const nowSec = Math.floor(now.getTime() / 1000);
  if (typeof iat !== "number" || !Number.isFinite(iat) || iat > nowSec + 60) {
    throw new AppError("UNAUTHORIZED", { message: "Google 凭据签发时间无效" });
  }
  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    throw new AppError("UNAUTHORIZED", { message: "Google 凭据缺少到期时间" });
  }

  // 多受众或存在 azp 时必须精确等于本站 client_id
  const aud = payload.aud as string | string[];
  const azp = typeof payload.azp === "string" ? payload.azp.trim() : null;
  if (Array.isArray(aud) && aud.length > 1) {
    if (!azp || azp !== options.clientId) {
      throw new AppError("UNAUTHORIZED", { message: "Google 凭据授权方 azp 不匹配" });
    }
  } else if (azp && azp !== options.clientId) {
    throw new AppError("UNAUTHORIZED", { message: "Google 凭据授权方 azp 不匹配" });
  }

  // 验证 nonce（必须非空；若提供期望值则精确匹配）
  const nonce = typeof payload.nonce === "string" ? payload.nonce : "";
  if (!nonce) {
    throw new AppError("UNAUTHORIZED", { message: "Google 凭据缺少 nonce 防重放字段" });
  }
  if (options.expectedNonce !== undefined && nonce !== options.expectedNonce) {
    throw new AppError("UNAUTHORIZED", { message: "Google 凭据 nonce 不匹配" });
  }

  const email =
    typeof payload.email === "string" && payload.email.trim().length > 0
      ? payload.email.trim()
      : null;
  const emailVerified = payload.email_verified === true;
  const hostedDomain =
    typeof payload.hd === "string" && payload.hd.trim().length > 0
      ? payload.hd.trim().toLowerCase()
      : null;

  const trustedHdSet = new Set(
    (options.trustedHostedDomains ?? []).map((h) => h.trim().toLowerCase()),
  );
  const isTrustedGoogleEmail =
    Boolean(email) &&
    emailVerified &&
    (isGmailDomain(email!) || (hostedDomain !== null && trustedHdSet.has(hostedDomain)));

  const requiresSiteEmailVerification = !isTrustedGoogleEmail;

  return {
    sub,
    email,
    emailVerified,
    hostedDomain,
    requiresSiteEmailVerification,
    name: typeof payload.name === "string" ? payload.name.trim().slice(0, 40) : null,
    nonce,
    iss: String(payload.iss),
    aud,
    azp,
    iat,
    exp,
  };
}

interface StoredOAuthStatePayload {
  provider: "google";
  intent: "login" | "link" | "reauth";
  codeVerifier: string;
  nonce: string;
  redirectUri: string;
  returnTo: string;
  [key: string]: unknown;
}

export async function startGoogleOAuth(params: {
  intent: "login" | "link" | "reauth";
  returnTo: string;
  browserHash: string;
  userId?: string | null;
  appUrl: string;
  config?: GoogleOAuthConfig;
  now?: Date;
  db?: DbQueryable;
}): Promise<{ url: string; state: string; expiresAt: Date }> {
  const config = params.config ?? loadGoogleConfigFromEnv();
  if (!config) {
    throw new AppError("DEPENDENCY_UNAVAILABLE", {
      message: "Google 登录尚未配置",
    });
  }

  const db = params.db ?? getAppPool();
  const now = params.now ?? new Date();

  // 限制单浏览器并发未完成授权挑战数（防挑战洪水）
  const activeRes = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM "auth_challenges"
     WHERE "kind" = 'oauth_google'
       AND "browser_hash" = $1
       AND "consumed_at" IS NULL
       AND "expires_at" > $2`,
    [params.browserHash, now],
  );
  if (Number(activeRes.rows[0]?.count ?? 0) >= MAX_ACTIVE_OAUTH_CHALLENGES_PER_BROWSER) {
    throw new AppError("RATE_LIMITED", {
      message: "未完成的授权请求过多，请稍后重试",
      retryAfter: 60,
    });
  }

  const state = generateToken(24);
  const nonce = generateToken(24);
  const pkce = generatePkcePair();
  const redirectUri = getGoogleCallbackUrl(params.appUrl);
  const expiresAt = new Date(now.getTime() + OAUTH_CHALLENGE_TTL_MS);

  const stateHash = hashToken(state);
  const nonceHash = hashToken(nonce);
  const sealed = encryptChallengeJson(
    {
      provider: "google",
      intent: params.intent,
      codeVerifier: pkce.codeVerifier,
      nonce,
      redirectUri,
      returnTo: params.returnTo,
    },
    `auth_challenge:oauth_google:${stateHash}`,
  );

  await db.query(
    `INSERT INTO "auth_challenges"
       ("digest", "kind", "user_id", "browser_hash", "state_hash", "nonce_hash",
        "sealed_payload", "expires_at", "consumed_at", "created_at", "updated_at")
     VALUES ($1, 'oauth_google', $2, $3, $1, $4, $5, $6, NULL, $7, $7)`,
    [stateHash, params.userId ?? null, params.browserHash, nonceHash, sealed, expiresAt, now],
  );

  const url = buildGoogleAuthorizationUrl({
    clientId: config.clientId,
    redirectUri,
    state,
    codeChallenge: pkce.codeChallenge,
    nonce,
    intent: params.intent,
  });

  return { url, state, expiresAt };
}

export interface GoogleCallbackDeps {
  config?: GoogleOAuthConfig;
  fetchImpl?: typeof fetch;
  jwks?: JSONWebKeySet;
  getKey?: JWTVerifyGetKey;
  tokenUrl?: string;
  now?: Date;
  db?: DbQueryable;
}

/**
 * 交换授权码获取 ID Token，验证结束后立即丢弃 access_token（不落库、不记录日志）。
 */
export async function exchangeGoogleAuthorizationCode(params: {
  code: string;
  redirectUri: string;
  codeVerifier: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
  tokenUrl?: string;
}): Promise<{ idToken: string }> {
  const fetcher = params.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    code_verifier: params.codeVerifier,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetcher(params.tokenUrl ?? GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new AppError("UNAUTHORIZED", {
        message: "Google 授权码交换失败，请重新发起登录",
      });
    }
    const json = (await res.json()) as { id_token?: unknown; access_token?: unknown };
    const idToken = typeof json.id_token === "string" ? json.id_token : "";
    // access_token 绝不返回、不保存、不打印
    if (!idToken) {
      throw new AppError("UNAUTHORIZED", {
        message: "Google 响应缺少身份令牌",
      });
    }
    return { idToken };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("DEPENDENCY_UNAVAILABLE", {
      message: "连接 Google 授权服务失败，请重新尝试",
    });
  } finally {
    clearTimeout(timer);
  }
}

export type OAuthCallbackOutcome =
  | { cancelled: true; returnTo: string; intent: "login" | "link" | "reauth" }
  | { cancelled: false; result: ResolveOAuthIdentityResult; returnTo: string; intent: "login" | "link" | "reauth" };

export async function handleGoogleCallback(
  params: {
    state: string;
    code?: string | null;
    error?: string | null;
    browserHash: string;
    currentUserId?: string | null;
    sessionId?: string | null;
    sessionRecentlyElevated?: boolean;
    agentLabel?: string | null;
  },
  deps: GoogleCallbackDeps = {},
): Promise<OAuthCallbackOutcome> {
  const config = deps.config ?? loadGoogleConfigFromEnv();
  if (!config) {
    throw new AppError("DEPENDENCY_UNAVAILABLE", {
      message: "Google 登录尚未配置",
    });
  }

  const db = deps.db ?? getAppPool();
  const now = deps.now ?? new Date();
  const stateHash = hashToken(params.state);

  // 原子单次消费挑战：绑定 browser_hash 与 state_hash
  const consumedRes = await db.query<{
    id: string;
    user_id: string | null;
    nonce_hash: string | null;
    sealed_payload: string | null;
  }>(
    `UPDATE "auth_challenges"
     SET "consumed_at" = $3, "updated_at" = $3
     WHERE "digest" = $1
       AND "kind" = 'oauth_google'
       AND "browser_hash" = $2
       AND "consumed_at" IS NULL
       AND "expires_at" > $3
     RETURNING "id"::text, "user_id"::text, "nonce_hash", "sealed_payload"`,
    [stateHash, params.browserHash, now],
  );
  const challenge = consumedRes.rows[0];
  if (!challenge || !challenge.sealed_payload) {
    throw new AppError("TOKEN_EXPIRED", {
      message: "授权状态无效、已过期或已使用，请重新发起",
    });
  }

  const stored = decryptChallengeJson<StoredOAuthStatePayload>(
    challenge.sealed_payload,
    `auth_challenge:oauth_google:${stateHash}`,
  );

  // 若用户在授权屏取消或返回错误，已消费挑战并引导返回
  if (params.error || !params.code) {
    return {
      cancelled: true,
      returnTo: stored.returnTo || "/",
      intent: stored.intent,
    };
  }

  // link / reauth 必须校验发起人与当前会话用户完全一致
  if (
    (stored.intent === "link" || stored.intent === "reauth") &&
    (!challenge.user_id || challenge.user_id !== params.currentUserId)
  ) {
    throw new AppError("FORBIDDEN", {
      message: "当前登录账号与发起授权的账号不一致，请重新操作",
    });
  }

  const { idToken } = await exchangeGoogleAuthorizationCode({
    code: params.code,
    redirectUri: stored.redirectUri,
    codeVerifier: stored.codeVerifier,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    fetchImpl: deps.fetchImpl,
    tokenUrl: deps.tokenUrl,
  });

  const claims = await verifyGoogleIdToken(idToken, {
    clientId: config.clientId,
    expectedNonce: stored.nonce,
    trustedHostedDomains: config.trustedHostedDomains,
    jwks: deps.jwks,
    getKey: deps.getKey,
    now,
  });

  const regPolicy = await loadEffectiveRegistrationPolicy(db);
  const resolved = await resolveOAuthIdentity({
    provider: "google",
    intent: stored.intent,
    subject: claims.sub,
    email: claims.email,
    emailVerified: claims.emailVerified && !claims.requiresSiteEmailVerification,
    displayNameHint: claims.name,
    browserHash: params.browserHash,
    expectedUserId: challenge.user_id,
    sessionId: params.sessionId,
    sessionRecentlyElevated: params.sessionRecentlyElevated,
    agentLabel: params.agentLabel,
    returnTo: stored.returnTo || "/",
    pendingMinutes: regPolicy.pendingMinutes,
    now,
    db,
  });

  return {
    cancelled: false,
    result: resolved,
    returnTo: stored.returnTo || "/",
    intent: stored.intent,
  };
}
