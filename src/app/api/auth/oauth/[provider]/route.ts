import {
  OAuthStartParamsSchema,
  OAuthStartRequestSchema,
} from "@/contracts/auth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  sanitizeReturnTo,
  validateOriginAndFetchMetadata,
} from "@/lib/http/security";
import {
  authenticateSession,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import { startGitHubOAuth } from "@/modules/identity/github";
import { startGoogleOAuth } from "@/modules/identity/google";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import {
  evaluateRegistrationAvailability,
  toRegistrationUnavailableError,
} from "@/modules/identity/registration-availability";
import {
  BROWSER_COOKIE_TTL_SECONDS,
  CSRF_COOKIE_TTL_SECONDS,
  buildOpaqueCookieHeader,
  csrfSubjectForBrowser,
  csrfSubjectForSession,
  getAppUrl,
  issueBoundCsrfToken,
  resolveBrowserBinding,
  validateOriginAndCsrf,
} from "@/modules/identity/oauth-common";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler<{ provider: string }>(
  async (request, { requestId, params }) => {
    const appUrl = getAppUrl(request);
    validateOriginAndFetchMetadata(request, appUrl);

    const { provider } = OAuthStartParamsSchema.parse(params);

    const regCtx = await readPublicRegistrationContext();
    if (provider === "google" && !regCtx.features.google) {
      throw new AppError("FORBIDDEN", { message: "当前站点未启用 Google 登录" });
    }
    if (provider === "github" && !regCtx.features.github) {
      throw new AppError("FORBIDDEN", { message: "当前站点未启用 GitHub 登录" });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError("BAD_REQUEST", { message: "请求体必须是合法 JSON" });
    }
    const parsed = OAuthStartRequestSchema.parse(body);
    const returnTo = sanitizeReturnTo(parsed.returnTo, "/");

    // 若明确从注册入口发起 OAuth，注册不可用时提前 fail-closed 拦截（不阻断已有账号登录）
    const flowParam = new URL(request.url).searchParams.get("flow");
    if (parsed.intent === "login" && flowParam === "register") {
      const availability = await evaluateRegistrationAvailability();
      if (!availability.available) {
        throw toRegistrationUnavailableError(availability);
      }
    }

    const cookiePolicy = resolveSessionCookiePolicy({ appUrl });
    const browser = resolveBrowserBinding(request, cookiePolicy);

    let userId: string | null = null;
    if (parsed.intent === "link" || parsed.intent === "reauth") {
      const rawSession = readSessionCookie(request, cookiePolicy);
      const auth = await authenticateSession(rawSession);
      if (!auth) {
        throw new AppError("UNAUTHORIZED", { message: "请先登录当前账号" });
      }
      validateOriginAndCsrf(request, {
        subject: csrfSubjectForSession(auth.session.id),
        appUrl,
        policy: cookiePolicy,
      });
      if (parsed.intent === "link" && !auth.recentlyElevated) {
        throw new AppError("REAUTH_REQUIRED", {
          message: "绑定第三方账号需要 5 分钟内完成近期认证",
        });
      }
      userId = auth.user.id;
    } else {
      // 登录发起按匿名浏览器绑定校验双提交 CSRF（对齐 src/contracts/registry.ts）
      if (browser.created) {
        throw new AppError("CSRF_INVALID", {
          message: "缺少匿名安全上下文，请刷新页面后重试",
        });
      }
      validateOriginAndCsrf(request, {
        subject: csrfSubjectForBrowser(browser.browserHash),
        appUrl,
        policy: cookiePolicy,
      });
    }

    const result =
      provider === "google"
        ? await startGoogleOAuth({
            intent: parsed.intent,
            returnTo,
            browserHash: browser.browserHash,
            userId,
            appUrl,
          })
        : await startGitHubOAuth({
            intent: parsed.intent,
            returnTo,
            browserHash: browser.browserHash,
            userId,
            appUrl,
          });

    const headers = new Headers();
    if (browser.created) {
      headers.append(
        "Set-Cookie",
        buildOpaqueCookieHeader({
          kind: "browser",
          value: browser.browserId,
          maxAgeSeconds: BROWSER_COOKIE_TTL_SECONDS,
          policy: cookiePolicy,
        }),
      );
      const csrf = issueBoundCsrfToken(csrfSubjectForBrowser(browser.browserHash));
      headers.append(
        "Set-Cookie",
        buildOpaqueCookieHeader({
          kind: "csrf",
          value: csrf,
          maxAgeSeconds: CSRF_COOKIE_TTL_SECONDS,
          policy: cookiePolicy,
        }),
      );
    }

    return apiOk(
      { url: result.url },
      requestId,
      { status: 200, noStore: true, headers },
    );
  },
  { routeName: "auth.oauth.start", noStore: true },
);
