import { GoogleOneTapRequestSchema } from "@/contracts/auth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { sanitizeReturnTo } from "@/lib/http/security";
import {
  buildSessionSetCookieHeader,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import { verifyAndConsumeOneTap } from "@/modules/identity/onetap";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import {
  DEFAULT_PENDING_MINUTES,
  MFA_CHALLENGE_TTL_MS,
  buildOpaqueCookieHeader,
  csrfSubjectForBrowser,
  getAppUrl,
  hashBrowserId,
  readAuxCookie,
  validateOriginAndCsrf,
} from "@/modules/identity/oauth-common";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withReturnTo(path: string, returnTo: string): string {
  if (returnTo === "/") return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}returnTo=${encodeURIComponent(returnTo)}`;
}

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = getAppUrl(request);
    const cookiePolicy = resolveSessionCookiePolicy({ appUrl });

    const browserId = readAuxCookie(request, "browser", cookiePolicy);
    if (!browserId) {
      throw new AppError("CSRF_INVALID", {
        message: "缺少浏览器绑定标识，请刷新页面后重试",
      });
    }
    const browserHash = hashBrowserId(browserId);

    // 校验精确 Origin、Fetch Metadata 与绑定预会话的 CSRF 令牌
    validateOriginAndCsrf(request, {
      subject: csrfSubjectForBrowser(browserHash),
      appUrl,
      policy: cookiePolicy,
    });

    const regCtx = await readPublicRegistrationContext();
    if (!regCtx.features.google || !regCtx.features.oneTap) {
      throw new AppError("FORBIDDEN", { message: "当前站点未启用 Google One Tap 登录" });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError("BAD_REQUEST", { message: "请求体必须是合法 JSON" });
    }
    const parsed = GoogleOneTapRequestSchema.parse(body);

    // 不修改 strictObject 契约：从查询参数 ?returnTo= 或安全头 x-return-to 读取并严格校验
    const reqUrl = new URL(request.url);
    const rawReturnTo =
      reqUrl.searchParams.get("returnTo") ?? request.headers.get("x-return-to");
    const safeReturnTo = sanitizeReturnTo(rawReturnTo, "/");

    const res = await verifyAndConsumeOneTap({
      challengeId: parsed.challengeId,
      credential: parsed.credential,
      browserHash,
      agentLabel: request.headers.get("user-agent"),
      returnTo: safeReturnTo,
    });

    if (res.next === "login" && res.conflict === "email_exists") {
      throw new AppError("IDENTITY_CONFLICT", {
        message: res.message,
        details: { provider: res.provider },
      });
    }

    if (res.next === "registration_unavailable") {
      const code =
        res.reason === "maintenance_mode"
          ? "MAINTENANCE_MODE"
          : res.reason === "registration_closed" || res.reason === "legal_incomplete"
            ? "POLICY_CHANGED"
            : "DEPENDENCY_UNAVAILABLE";
      throw new AppError(code, {
        message: res.message,
        details: { reason: res.reason, provider: res.provider },
      });
    }

    const headers = new Headers();
    if (res.next === "done" && res.intent === "login") {
      headers.append(
        "Set-Cookie",
        buildSessionSetCookieHeader(res.session.rawToken, {
          policy: cookiePolicy,
          expiresAt: res.session.session.expiresAt,
        }),
      );
      return apiOk(
        { next: "done" as const, redirect: sanitizeReturnTo(res.redirect, safeReturnTo) },
        requestId,
        { status: 200, noStore: true, headers },
      );
    }

    if (res.next === "mfa") {
      headers.append(
        "Set-Cookie",
        buildOpaqueCookieHeader({
          kind: "mfa",
          value: res.mfaToken,
          maxAgeSeconds: Math.floor(MFA_CHALLENGE_TTL_MS / 1000),
          policy: cookiePolicy,
        }),
      );
      return apiOk(
        {
          next: "mfa" as const,
          challengeId: res.challengeId,
          redirect: withReturnTo("/auth/challenge", safeReturnTo),
        },
        requestId,
        { status: 200, noStore: true, headers },
      );
    }

    if (res.next === "complete_signup") {
      headers.append(
        "Set-Cookie",
        buildOpaqueCookieHeader({
          kind: "pending",
          value: res.pendingToken,
          maxAgeSeconds: DEFAULT_PENDING_MINUTES * 60,
          policy: cookiePolicy,
        }),
      );
      return apiOk(
        {
          next: "complete_signup" as const,
          redirect: withReturnTo("/complete-signup", safeReturnTo),
        },
        requestId,
        { status: 200, noStore: true, headers },
      );
    }

    if (res.next === "verify_email") {
      headers.append(
        "Set-Cookie",
        buildOpaqueCookieHeader({
          kind: "pending",
          value: res.pendingToken,
          maxAgeSeconds: DEFAULT_PENDING_MINUTES * 60,
          policy: cookiePolicy,
        }),
      );
      return apiOk(
        {
          next: "verify_email" as const,
          redirect: withReturnTo("/verify-email", safeReturnTo),
        },
        requestId,
        { status: 200, noStore: true, headers },
      );
    }

    return apiOk(
      { next: "login" as const, redirect: withReturnTo("/login", safeReturnTo) },
      requestId,
      { status: 200, noStore: true },
    );
  },
  { routeName: "auth.google.onetap", noStore: true },
);
