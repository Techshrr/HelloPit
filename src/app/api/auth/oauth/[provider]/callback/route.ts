import { NextResponse } from "next/server";
import { OAuthCallbackQuerySchema, OAuthStartParamsSchema } from "@/contracts/auth";
import { getAppPool } from "@/db/client";
import { hashToken } from "@/lib/crypto";
import { isAppError } from "@/lib/http/errors";
import { getRequestId } from "@/lib/http/response";
import { sanitizeReturnTo } from "@/lib/http/security";
import { logger } from "@/lib/logger";
import {
  authenticateSession,
  buildSessionSetCookieHeader,
  readSessionCookie,
  resolveSessionCookiePolicy,
  rotateSession,
} from "@/modules/identity";
import { handleGitHubCallback } from "@/modules/identity/github";
import { handleGoogleCallback } from "@/modules/identity/google";
import {
  CSRF_COOKIE_TTL_SECONDS,
  DEFAULT_PENDING_MINUTES,
  LINK_CONFIRM_TTL_MS,
  MFA_CHALLENGE_TTL_MS,
  REAUTH_PROOF_TTL_MS,
  buildOpaqueCookieHeader,
  csrfSubjectForSession,
  getAppUrl,
  hashBrowserId,
  issueBoundCsrfToken,
  readAuxCookie,
} from "@/modules/identity/oauth-common";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function redirectWithNoStore(
  targetUrl: string,
  requestId: string,
  cookies: string[] = [],
): NextResponse {
  const headers = new Headers({
    Location: targetUrl,
    "Cache-Control": "private, no-store",
    "X-Request-Id": requestId,
    "Referrer-Policy": "no-referrer",
  });
  for (const cookie of cookies) {
    headers.append("Set-Cookie", cookie);
  }
  return new NextResponse(null, { status: 303, headers });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  const appUrl = getAppUrl(request);
  const cookiePolicy = resolveSessionCookiePolicy({ appUrl });

  let provider: "google" | "github";
  try {
    provider = OAuthStartParamsSchema.parse(await context.params).provider;
  } catch {
    return redirectWithNoStore(`${appUrl}/login?error=oauth_failed`, requestId);
  }

  const reqUrl = new URL(request.url);
  const queryParsed = OAuthCallbackQuerySchema.safeParse({
    state: reqUrl.searchParams.get("state") ?? undefined,
    code: reqUrl.searchParams.get("code") ?? undefined,
    error: reqUrl.searchParams.get("error") ?? undefined,
  });

  // 严禁在日志中记录查询串、code 或 state
  if (!queryParsed.success) {
    logger.warn("auth.oauth.callback_invalid_query", { requestId, provider });
    return redirectWithNoStore(`${appUrl}/login?error=oauth_state_invalid`, requestId);
  }

  const browserId = readAuxCookie(request, "browser", cookiePolicy);
  if (!browserId) {
    logger.warn("auth.oauth.callback_missing_browser", { requestId, provider });
    return redirectWithNoStore(`${appUrl}/login?error=oauth_state_invalid`, requestId);
  }
  const browserHash = hashBrowserId(browserId);

  const rawSession = readSessionCookie(request, cookiePolicy);
  const auth = await authenticateSession(rawSession);

  try {
    const callbackInput = {
      state: queryParsed.data.state,
      code: queryParsed.data.code,
      error: queryParsed.data.error,
      browserHash,
      currentUserId: auth?.user.id ?? null,
      sessionId: auth?.session.id ?? null,
      sessionRecentlyElevated: auth?.recentlyElevated ?? false,
      agentLabel: request.headers.get("user-agent"),
    };

    const outcome =
      provider === "google"
        ? await handleGoogleCallback(callbackInput)
        : await handleGitHubCallback(callbackInput);

    if (outcome.cancelled) {
      const dest =
        outcome.intent === "link"
          ? `${appUrl}/settings/security?error=oauth_cancelled`
          : `${appUrl}/login?error=oauth_cancelled`;
      return redirectWithNoStore(dest, requestId);
    }

    const res = outcome.result;
    if (res.next === "done" && res.intent === "login") {
      const sessionCookie = buildSessionSetCookieHeader(res.session.rawToken, {
        policy: cookiePolicy,
        expiresAt: res.session.session.expiresAt,
      });
      return redirectWithNoStore(
        `${appUrl}${sanitizeReturnTo(res.redirect, "/")}`,
        requestId,
        [sessionCookie],
      );
    }

    if (res.next === "done" && res.intent === "link") {
      return redirectWithNoStore(
        `${appUrl}/settings/security?linked=${provider}`,
        requestId,
      );
    }

    if (res.next === "login" && res.conflict === "email_exists") {
      return redirectWithNoStore(
        `${appUrl}/login?error=email_conflict&provider=${provider}`,
        requestId,
      );
    }

    if (res.next === "registration_unavailable") {
      const reason = encodeURIComponent(res.reason);
      return redirectWithNoStore(
        `${appUrl}/register?error=registration_unavailable&reason=${reason}`,
        requestId,
      );
    }

    if (res.next === "mfa") {
      const mfaCookie = buildOpaqueCookieHeader({
        kind: "mfa",
        value: res.mfaToken,
        maxAgeSeconds: Math.floor(MFA_CHALLENGE_TTL_MS / 1000),
        policy: cookiePolicy,
      });
      return redirectWithNoStore(`${appUrl}/auth/challenge`, requestId, [mfaCookie]);
    }

    if (res.next === "link") {
      const linkCookie = buildOpaqueCookieHeader({
        kind: "link",
        value: res.challengeId,
        maxAgeSeconds: Math.floor(LINK_CONFIRM_TTL_MS / 1000),
        policy: cookiePolicy,
      });
      return redirectWithNoStore(`${appUrl}/auth/link`, requestId, [linkCookie]);
    }

    if (res.next === "reauth") {
      // proof 绝不放入 URL 查询串：
      // - 若当前会话用户未开 MFA：直接在回调原子消费 proof 并 rotateSession(elevate:true)，立即下发新会话 + 新 CSRF Cookie
      // - 若已开 MFA：写入短期 HttpOnly of_reauth Cookie 并跳转安全设置补验 TOTP（交由 POST /api/auth/reauth 消费）
      if (auth && auth.user.id === res.userId && !auth.user.mfaEnabled) {
        const proofDigest = hashToken(res.proof);
        const consumed = await getAppPool().query<{ id: string }>(
          `UPDATE "auth_challenges"
           SET "consumed_at" = now(), "updated_at" = now()
           WHERE "digest" = $1
             AND "kind" = 'reauth_proof'
             AND "user_id" = $2
             AND "browser_hash" = $3
             AND "consumed_at" IS NULL
             AND "expires_at" > now()
           RETURNING "id"::text`,
          [proofDigest, auth.user.id, browserHash],
        );
        if (consumed.rows[0]) {
          const rotated = await rotateSession({
            sessionId: auth.session.id,
            userId: auth.user.id,
            agentLabel: request.headers.get("user-agent"),
            elevate: true,
          });
          const sessionCookie = buildSessionSetCookieHeader(rotated.rawToken, {
            policy: cookiePolicy,
            expiresAt: rotated.session.expiresAt,
          });
          const freshCsrf = issueBoundCsrfToken(csrfSubjectForSession(rotated.session.id));
          const csrfCookie = buildOpaqueCookieHeader({
            kind: "csrf",
            value: freshCsrf,
            maxAgeSeconds: CSRF_COOKIE_TTL_SECONDS,
            policy: cookiePolicy,
          });
          return redirectWithNoStore(
            `${appUrl}/settings/security?reauth=verified`,
            requestId,
            [sessionCookie, csrfCookie],
          );
        }
      }

      const reauthCookie = buildOpaqueCookieHeader({
        kind: "reauth",
        value: res.proof,
        maxAgeSeconds: Math.floor(REAUTH_PROOF_TTL_MS / 1000),
        policy: cookiePolicy,
      });
      return redirectWithNoStore(
        `${appUrl}/settings/security?reauth=${auth?.user.mfaEnabled ? "mfa" : "verified"}`,
        requestId,
        [reauthCookie],
      );
    }

    if (res.next === "complete_signup") {
      const pendingCookie = buildOpaqueCookieHeader({
        kind: "pending",
        value: res.pendingToken,
        maxAgeSeconds: DEFAULT_PENDING_MINUTES * 60,
        policy: cookiePolicy,
      });
      return redirectWithNoStore(`${appUrl}/complete-signup`, requestId, [pendingCookie]);
    }

    if (res.next === "verify_email") {
      // verify_email（邮箱缺失或未验证）
      const pendingCookie = buildOpaqueCookieHeader({
        kind: "pending",
        value: res.pendingToken,
        maxAgeSeconds: DEFAULT_PENDING_MINUTES * 60,
        policy: cookiePolicy,
      });
      return redirectWithNoStore(`${appUrl}/verify-email`, requestId, [pendingCookie]);
    }

    return redirectWithNoStore(`${appUrl}/login?error=oauth_failed`, requestId);
  } catch (err) {
    logger.warn("auth.oauth.callback_failed", {
      requestId,
      provider,
      code: isAppError(err) ? err.code : "INTERNAL_ERROR",
    });
    if (isAppError(err) && err.code === "IDENTITY_CONFLICT") {
      return redirectWithNoStore(
        `${appUrl}/settings/security?error=identity_conflict`,
        requestId,
      );
    }
    if (isAppError(err) && err.code === "ACCOUNT_RESTRICTED") {
      return redirectWithNoStore(`${appUrl}/login?error=account_restricted`, requestId);
    }
    return redirectWithNoStore(`${appUrl}/login?error=oauth_failed`, requestId);
  }
}
