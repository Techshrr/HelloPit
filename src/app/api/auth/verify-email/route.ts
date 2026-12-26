import { VerifyEmailRequestSchema } from "@/contracts/auth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  BROWSER_COOKIE_MAX_AGE_SECONDS,
  PENDING_COOKIE_MAX_AGE_SECONDS,
  appendSetCookies,
  assertWriteRequestSecurity,
  buildNamedSetCookieHeader,
  ensureBrowserId,
  getAuthRateLimiter,
  getClientIpAddress,
  getCurrentSessionFromRequest,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  buildHashKeyForRateLimit,
  confirmEmailVerificationToken,
  previewEmailVerificationToken,
} from "@/modules/identity/local-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET 只读预览验证链接有效性（邮件安全网关扫描绝不消费令牌）。
 */
export const GET = withApiHandler(
  async (request, { requestId }) => {
    const url = new URL(request.url);
    const token = url.searchParams.get("token")?.trim() ?? "";
    if (!token) {
      throw new AppError("VALIDATION_ERROR", { message: "缺少验证令牌" });
    }
    const preview = await previewEmailVerificationToken(token);
    return apiOk(preview, requestId, { status: 200, noStore: true });
  },
  { routeName: "auth.verify_email.preview", noStore: true },
);

/**
 * POST 显式消费邮箱验证令牌，签发 15 分钟 HttpOnly pending Cookie。
 */
export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await getCurrentSessionFromRequest(request, appUrl);
    const { data } = await parseRequestBody(request);
    const formCsrf = typeof data.csrf === "string" ? data.csrf : null;
    if ("csrf" in data) delete data.csrf;

    assertWriteRequestSecurity({
      request,
      names,
      session,
      formCsrfToken: formCsrf,
      appUrl,
    });

    const parsed = VerifyEmailRequestSchema.parse({ token: data.token });

    const limiter = getAuthRateLimiter();
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("verify:ip", getClientIpAddress(request)),
      limit: 30,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const { browserId, browserHash, isNew } = ensureBrowserId(request, names);
    const result = await confirmEmailVerificationToken({
      rawToken: parsed.token,
      browserHash,
    });

    const headers = new Headers();
    const cookies: string[] = [];
    if (isNew) {
      cookies.push(
        buildNamedSetCookieHeader({
          name: names.browser,
          value: browserId,
          maxAgeSeconds: BROWSER_COOKIE_MAX_AGE_SECONDS,
          secure: names.secure,
          httpOnly: true,
          sameSite: "lax",
        }),
      );
    }

    if (result.next === "complete_signup") {
      cookies.push(
        buildNamedSetCookieHeader({
          name: names.pending,
          value: result.pendingToken,
          maxAgeSeconds: PENDING_COOKIE_MAX_AGE_SECONDS,
          secure: names.secure,
          httpOnly: true,
          sameSite: "lax",
        }),
      );
      appendSetCookies(headers, cookies);
      return apiOk(
        {
          next: "complete_signup" as const,
          redirect: "/complete-signup",
        },
        requestId,
        { status: 200, noStore: true, headers },
      );
    }

    appendSetCookies(headers, cookies);
    return apiOk(
      {
        next: "waitlist" as const,
        redirect: "/waitlist",
      },
      requestId,
      { status: 200, noStore: true, headers },
    );
  },
  { routeName: "auth.verify_email", noStore: true },
);
