import { ValidateInviteRequestSchema } from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  BROWSER_COOKIE_MAX_AGE_SECONDS,
  INVITE_COOKIE_MAX_AGE_SECONDS,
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
import { buildHashKeyForRateLimit } from "@/modules/identity/local-auth";
import { validateAndCreateInviteHint } from "@/modules/invites";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

    const parsed = ValidateInviteRequestSchema.parse(data);

    const limiter = getAuthRateLimiter();
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("invite_val:ip", getClientIpAddress(request)),
      limit: 30,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const { browserId, browserHash, isNew } = ensureBrowserId(request, names);
    const hint = await validateAndCreateInviteHint({
      rawCode: parsed.code,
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
    cookies.push(
      buildNamedSetCookieHeader({
        name: names.invite,
        value: hint.hintToken,
        maxAgeSeconds: INVITE_COOKIE_MAX_AGE_SECONDS,
        secure: names.secure,
        httpOnly: true,
        sameSite: "lax",
      }),
    );
    appendSetCookies(headers, cookies);

    return apiOk(
      {
        next: "verify_email" as const,
        redirect: "/register",
      },
      requestId,
      { status: 200, noStore: true, headers },
    );
  },
  { routeName: "invites.validate", noStore: true },
);
