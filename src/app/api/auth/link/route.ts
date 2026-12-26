import { LinkIdentityRequestSchema } from "@/contracts/auth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  authenticateSession,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import { confirmIdentityLink } from "@/modules/identity/account-security";
import {
  CSRF_COOKIE_TTL_SECONDS,
  buildClearOpaqueCookieHeader,
  buildOpaqueCookieHeader,
  consumeLinkChallengePreview,
  csrfSubjectForSession,
  getAppUrl,
  hashBrowserId,
  issueBoundCsrfToken,
  readAuxCookie,
  validateOriginAndCsrf,
} from "@/modules/identity/oauth-common";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = getAppUrl(request);
    const cookiePolicy = resolveSessionCookiePolicy({ appUrl });
    const rawSession = readSessionCookie(request, cookiePolicy);
    const auth = await authenticateSession(rawSession);
    if (!auth) {
      throw new AppError("UNAUTHORIZED", { message: "请先登录当前账号" });
    }

    const challengeId = readAuxCookie(request, "link", cookiePolicy);
    const browserId = readAuxCookie(request, "browser", cookiePolicy);
    if (!challengeId) {
      throw new AppError("TOKEN_EXPIRED", { message: "没有待确认的账号绑定请求" });
    }

    const preview = await consumeLinkChallengePreview({
      challengeId,
      userId: auth.user.id,
      browserHash: browserId ? hashBrowserId(browserId) : null,
    });
    if (!preview) {
      throw new AppError("TOKEN_EXPIRED", { message: "绑定确认请求已失效，请重新发起" });
    }

    const csrf = issueBoundCsrfToken(csrfSubjectForSession(auth.session.id));
    const headers = new Headers({
      "X-CSRF-Token": csrf,
    });
    headers.append(
      "Set-Cookie",
      buildOpaqueCookieHeader({
        kind: "csrf",
        value: csrf,
        maxAgeSeconds: CSRF_COOKIE_TTL_SECONDS,
        policy: cookiePolicy,
      }),
    );

    return apiOk(
      {
        challengeId,
        provider: preview.provider,
        maskedEmail: preview.maskedEmail,
        expiresAt: preview.expiresAt.toISOString(),
        csrf,
      },
      requestId,
      { status: 200, noStore: true, headers },
    );
  },
  { routeName: "auth.link.preview", noStore: true },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = getAppUrl(request);
    const cookiePolicy = resolveSessionCookiePolicy({ appUrl });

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

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError("BAD_REQUEST", { message: "请求体必须是合法 JSON" });
    }
    const parsed = LinkIdentityRequestSchema.parse(body);
    const browserId = readAuxCookie(request, "browser", cookiePolicy);

    const result = await confirmIdentityLink({
      userId: auth.user.id,
      challengeId: parsed.challengeId,
      recentlyElevated: auth.recentlyElevated,
      browserHash: browserId ? hashBrowserId(browserId) : null,
      requestId,
    });

    const headers = new Headers();
    headers.append("Set-Cookie", buildClearOpaqueCookieHeader("link", cookiePolicy));

    return apiOk({ ok: result.ok, provider: result.provider }, requestId, {
      status: 200,
      noStore: true,
      headers,
    });
  },
  { routeName: "auth.link.confirm", noStore: true },
);
