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
  type EffectiveRegistrationPolicy,
} from "./oauth-common";
import type { OAuthCallbackOutcome } from "./google";
import type { DbQueryable } from "./session";

export const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
export const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
export const GITHUB_USER_URL = "https://api.github.com/user";
export const GITHUB_EMAILS_URL = "https://api.github.com/user/emails";
export const GITHUB_SCOPE = "read:user user:email";

const MAX_ACTIVE_OAUTH_CHALLENGES_PER_BROWSER = 10;
const MAX_EMAIL_PAGES = 5;
const MS_PER_DAY = 86_400_000;

export interface GitHubOAuthConfig {
  clientId: string;
  clientSecret: string;
}

export function loadGitHubConfigFromEnv(): GitHubOAuthConfig | null {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function getGitHubCallbackUrl(appUrl: string): string {
  return `${appUrl.replace(/\/+$/, "")}/api/auth/oauth/github/callback`;
}

export function buildGitHubAuthorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(GITHUB_AUTHORIZE_URL);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", GITHUB_SCOPE);
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export interface GitHubEmailEntry {
  email: string;
  primary: boolean;
  verified: boolean;
  visibility?: string | null;
}

export interface GitHubVeteranEvaluation {
  evaluated: boolean;
  eligible: boolean;
  bypassEvidence: Record<string, unknown>;
}

/**
 * 核验 GitHub 老号豁免规则（docs/04-onboarding.md）：
 * 仅在 registration.mode === 'hybrid' 且 githubVeteran === true 时核验；
 * 需满足 created_at >= minDays (默认 365 天) 且 public_repos >= minPublicRepos (默认 1)。
 * 数据缺失一律不豁免。
 */
export function evaluateGitHubVeteran(params: {
  createdAt: string | null | undefined;
  publicRepos: number | null | undefined;
  registrationPolicy: Pick<
    EffectiveRegistrationPolicy,
    "mode" | "githubVeteran" | "minDays" | "minPublicRepos"
  >;
  now?: Date;
}): GitHubVeteranEvaluation {
  const { registrationPolicy } = params;
  const shouldEvaluate =
    registrationPolicy.mode === "hybrid" && registrationPolicy.githubVeteran === true;

  if (!shouldEvaluate) {
    return {
      evaluated: false,
      eligible: false,
      bypassEvidence: {},
    };
  }

  const now = params.now ?? new Date();
  const minDays = Math.max(0, registrationPolicy.minDays ?? 365);
  const minPublicRepos = Math.max(0, registrationPolicy.minPublicRepos ?? 1);

  const createdMs = params.createdAt ? Date.parse(params.createdAt) : Number.NaN;
  const hasValidCreatedAt = Number.isFinite(createdMs) && createdMs <= now.getTime();
  const accountAgeDays = hasValidCreatedAt
    ? Math.floor((now.getTime() - createdMs) / MS_PER_DAY)
    : null;
  const publicRepos =
    typeof params.publicRepos === "number" && Number.isFinite(params.publicRepos) && params.publicRepos >= 0
      ? Math.floor(params.publicRepos)
      : null;

  const passedAge = hasValidCreatedAt && now.getTime() - createdMs >= minDays * MS_PER_DAY;
  const passedRepos = publicRepos !== null && publicRepos >= minPublicRepos;
  const eligible = passedAge && passedRepos;

  return {
    evaluated: true,
    eligible,
    bypassEvidence: {
      rule: "github_veteran",
      checkedAt: now.toISOString(),
      accountAgeDays,
      minDays,
      publicRepos,
      minPublicRepos,
      passed: eligible,
      reason: eligible
        ? "满足 GitHub 老号豁免条件"
        : !hasValidCreatedAt
          ? "缺少有效的账号创建时间"
          : !passedAge
            ? `账号注册时长不足 ${minDays} 天`
            : `公开仓库数不足 ${minPublicRepos}`,
    },
  };
}

function parseNextLinkUrl(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/i.exec(part.trim());
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

/**
 * 分页读取 GitHub `/user/emails`，查找 `verified === true && primary === true` 的邮箱。
 * 处理权限拒绝（401/403）与分页上限。
 */
export async function fetchGitHubVerifiedPrimaryEmail(
  accessToken: string,
  options: { fetchImpl?: typeof fetch; emailsUrl?: string } = {},
): Promise<{ email: string | null; permissionDenied: boolean }> {
  const fetcher = options.fetchImpl ?? fetch;
  let nextUrl: string | null = `${options.emailsUrl ?? GITHUB_EMAILS_URL}?per_page=100&page=1`;

  for (let page = 0; page < MAX_EMAIL_PAGES && nextUrl; page += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    let res: Response;
    try {
      res = await fetcher(nextUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "OpenForum",
        },
        signal: controller.signal,
      });
    } catch {
      return { email: null, permissionDenied: false };
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 401 || res.status === 403) {
      return { email: null, permissionDenied: true };
    }
    if (!res.ok) {
      return { email: null, permissionDenied: false };
    }

    const body = (await res.json()) as unknown;
    if (!Array.isArray(body)) {
      return { email: null, permissionDenied: false };
    }

    for (const item of body) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Partial<GitHubEmailEntry>;
      if (
        entry.verified === true &&
        entry.primary === true &&
        typeof entry.email === "string" &&
        entry.email.trim().length > 0
      ) {
        return { email: entry.email.trim(), permissionDenied: false };
      }
    }

    const linkNext = parseNextLinkUrl(res.headers.get("link"));
    if (linkNext) {
      nextUrl = linkNext;
    } else if (body.length >= 100) {
      nextUrl = `${options.emailsUrl ?? GITHUB_EMAILS_URL}?per_page=100&page=${page + 2}`;
    } else {
      nextUrl = null;
    }
  }

  return { email: null, permissionDenied: false };
}

interface StoredGitHubStatePayload {
  provider: "github";
  intent: "login" | "link" | "reauth";
  codeVerifier: string;
  redirectUri: string;
  returnTo: string;
  [key: string]: unknown;
}

export async function startGitHubOAuth(params: {
  intent: "login" | "link" | "reauth";
  returnTo: string;
  browserHash: string;
  userId?: string | null;
  appUrl: string;
  config?: GitHubOAuthConfig;
  now?: Date;
  db?: DbQueryable;
}): Promise<{ url: string; state: string; expiresAt: Date }> {
  const config = params.config ?? loadGitHubConfigFromEnv();
  if (!config) {
    throw new AppError("DEPENDENCY_UNAVAILABLE", {
      message: "GitHub 登录尚未配置",
    });
  }

  const db = params.db ?? getAppPool();
  const now = params.now ?? new Date();

  const activeRes = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM "auth_challenges"
     WHERE "kind" = 'oauth_github'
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
  const pkce = generatePkcePair();
  const redirectUri = getGitHubCallbackUrl(params.appUrl);
  const expiresAt = new Date(now.getTime() + OAUTH_CHALLENGE_TTL_MS);

  const stateHash = hashToken(state);
  const sealed = encryptChallengeJson(
    {
      provider: "github",
      intent: params.intent,
      codeVerifier: pkce.codeVerifier,
      redirectUri,
      returnTo: params.returnTo,
    },
    `auth_challenge:oauth_github:${stateHash}`,
  );

  await db.query(
    `INSERT INTO "auth_challenges"
       ("digest", "kind", "user_id", "browser_hash", "state_hash",
        "sealed_payload", "expires_at", "consumed_at", "created_at", "updated_at")
     VALUES ($1, 'oauth_github', $2, $3, $1, $4, $5, NULL, $6, $6)`,
    [stateHash, params.userId ?? null, params.browserHash, sealed, expiresAt, now],
  );

  const url = buildGitHubAuthorizationUrl({
    clientId: config.clientId,
    redirectUri,
    state,
    codeChallenge: pkce.codeChallenge,
  });

  return { url, state, expiresAt };
}

export interface GitHubCallbackDeps {
  config?: GitHubOAuthConfig;
  fetchImpl?: typeof fetch;
  tokenUrl?: string;
  userUrl?: string;
  emailsUrl?: string;
  registrationPolicy?: EffectiveRegistrationPolicy;
  now?: Date;
  db?: DbQueryable;
}

/**
 * 内部函数：交换授权码、读 /user 和分页 /user/emails，结束即丢弃 access_token（不落库、不返回、不打印）。
 */
async function fetchGitHubProfileAndEmail(params: {
  code: string;
  redirectUri: string;
  codeVerifier: string;
  clientId: string;
  clientSecret: string;
  deps: GitHubCallbackDeps;
}): Promise<{
  subject: string;
  login: string | null;
  email: string | null;
  createdAt: string | null;
  publicRepos: number | null;
}> {
  const fetcher = params.deps.fetchImpl ?? fetch;

  const tokenController = new AbortController();
  const tokenTimer = setTimeout(() => tokenController.abort(), 10_000);
  let accessToken = "";
  try {
    const tokenRes = await fetcher(params.deps.tokenUrl ?? GITHUB_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        client_id: params.clientId,
        client_secret: params.clientSecret,
        code: params.code,
        redirect_uri: params.redirectUri,
        code_verifier: params.codeVerifier,
      }),
      signal: tokenController.signal,
    });
    if (!tokenRes.ok) {
      throw new AppError("UNAUTHORIZED", {
        message: "GitHub 授权码交换失败，请重新发起登录",
      });
    }
    const tokenJson = (await tokenRes.json()) as { access_token?: unknown };
    accessToken = typeof tokenJson.access_token === "string" ? tokenJson.access_token : "";
    if (!accessToken) {
      throw new AppError("UNAUTHORIZED", {
        message: "GitHub 未返回有效访问凭据",
      });
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("DEPENDENCY_UNAVAILABLE", {
      message: "连接 GitHub 授权服务失败，请重试",
    });
  } finally {
    clearTimeout(tokenTimer);
  }

  // 读取 /user
  const userController = new AbortController();
  const userTimer = setTimeout(() => userController.abort(), 10_000);
  let userJson: {
    id?: unknown;
    login?: unknown;
    created_at?: unknown;
    public_repos?: unknown;
  };
  try {
    const userRes = await fetcher(params.deps.userUrl ?? GITHUB_USER_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "OpenForum",
      },
      signal: userController.signal,
    });
    if (!userRes.ok) {
      throw new AppError("UNAUTHORIZED", {
        message: "读取 GitHub 用户信息失败，请重新授权",
      });
    }
    userJson = (await userRes.json()) as typeof userJson;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("DEPENDENCY_UNAVAILABLE", {
      message: "连接 GitHub API 失败，请重试",
    });
  } finally {
    clearTimeout(userTimer);
  }

  if (typeof userJson.id !== "number" && typeof userJson.id !== "string") {
    throw new AppError("UNAUTHORIZED", {
      message: "GitHub 用户标识缺失",
    });
  }
  const subject = String(userJson.id).trim();
  if (!/^[0-9]+$/.test(subject)) {
    throw new AppError("UNAUTHORIZED", {
      message: "GitHub 用户标识格式异常",
    });
  }

  // 始终读取分页 /user/emails 查找 verified && primary
  const emailResult = await fetchGitHubVerifiedPrimaryEmail(accessToken, {
    fetchImpl: fetcher,
    emailsUrl: params.deps.emailsUrl,
  });

  // 在此立即丢弃 accessToken（不返回、不写入任何表或日志）
  accessToken = "";

  return {
    subject,
    login: typeof userJson.login === "string" ? userJson.login.trim() : null,
    email: emailResult.email,
    createdAt: typeof userJson.created_at === "string" ? userJson.created_at : null,
    publicRepos: typeof userJson.public_repos === "number" ? userJson.public_repos : null,
  };
}

export async function handleGitHubCallback(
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
  deps: GitHubCallbackDeps = {},
): Promise<OAuthCallbackOutcome> {
  const config = deps.config ?? loadGitHubConfigFromEnv();
  if (!config) {
    throw new AppError("DEPENDENCY_UNAVAILABLE", {
      message: "GitHub 登录尚未配置",
    });
  }

  const db = deps.db ?? getAppPool();
  const now = deps.now ?? new Date();
  const stateHash = hashToken(params.state);

  // 原子单次消费挑战
  const consumedRes = await db.query<{
    id: string;
    user_id: string | null;
    sealed_payload: string | null;
  }>(
    `UPDATE "auth_challenges"
     SET "consumed_at" = $3, "updated_at" = $3
     WHERE "digest" = $1
       AND "kind" = 'oauth_github'
       AND "browser_hash" = $2
       AND "consumed_at" IS NULL
       AND "expires_at" > $3
     RETURNING "id"::text, "user_id"::text, "sealed_payload"`,
    [stateHash, params.browserHash, now],
  );
  const challenge = consumedRes.rows[0];
  if (!challenge || !challenge.sealed_payload) {
    throw new AppError("TOKEN_EXPIRED", {
      message: "授权状态无效、已过期或已使用，请重新发起",
    });
  }

  const stored = decryptChallengeJson<StoredGitHubStatePayload>(
    challenge.sealed_payload,
    `auth_challenge:oauth_github:${stateHash}`,
  );

  if (params.error || !params.code) {
    return {
      cancelled: true,
      returnTo: stored.returnTo || "/",
      intent: stored.intent,
    };
  }

  if (
    (stored.intent === "link" || stored.intent === "reauth") &&
    (!challenge.user_id || challenge.user_id !== params.currentUserId)
  ) {
    throw new AppError("FORBIDDEN", {
      message: "当前登录账号与发起授权的账号不一致，请重新操作",
    });
  }

  const profile = await fetchGitHubProfileAndEmail({
    code: params.code,
    redirectUri: stored.redirectUri,
    codeVerifier: stored.codeVerifier,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    deps,
  });

  const regPolicy =
    deps.registrationPolicy ?? (await loadEffectiveRegistrationPolicy(db));

  const veteran = evaluateGitHubVeteran({
    createdAt: profile.createdAt,
    publicRepos: profile.publicRepos,
    registrationPolicy: regPolicy,
    now,
  });

  const resolved = await resolveOAuthIdentity({
    provider: "github",
    intent: stored.intent,
    subject: profile.subject,
    email: profile.email,
    emailVerified: Boolean(profile.email),
    displayNameHint: profile.login,
    browserHash: params.browserHash,
    expectedUserId: challenge.user_id,
    sessionId: params.sessionId,
    sessionRecentlyElevated: params.sessionRecentlyElevated,
    agentLabel: params.agentLabel,
    returnTo: stored.returnTo || "/",
    bypassEvidence: veteran.bypassEvidence,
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
