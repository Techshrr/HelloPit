import { UpdateProfileRequestSchema } from "@/contracts/account";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getOwnProfile, updateOwnProfile } from "@/modules/account";
import {
  authenticateSession,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import {
  CSRF_COOKIE_TTL_SECONDS,
  buildOpaqueCookieHeader,
  csrfSubjectForSession,
  getAppUrl,
  issueBoundCsrfToken,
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
      throw new AppError("UNAUTHORIZED", { message: "请先登录" });
    }

    const profile = await getOwnProfile(auth.user.id);
    const csrf = issueBoundCsrfToken(csrfSubjectForSession(auth.session.id));

    const headers = new Headers({
      ETag: `"${profile.version}"`,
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

    return apiOk(profile, requestId, { status: 200, noStore: true, headers });
  },
  { routeName: "account.profile.get", noStore: true },
);

export const PATCH = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = getAppUrl(request);
    const cookiePolicy = resolveSessionCookiePolicy({ appUrl });

    const rawSession = readSessionCookie(request, cookiePolicy);
    const auth = await authenticateSession(rawSession);
    if (!auth) {
      throw new AppError("UNAUTHORIZED", { message: "请先登录" });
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
    const parsed = UpdateProfileRequestSchema.parse(body);

    const updated = await updateOwnProfile({
      userId: auth.user.id,
      input: parsed,
      ifMatchHeader: request.headers.get("if-match"),
    });

    return apiOk(updated, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${updated.version}"` },
    });
  },
  { routeName: "account.profile.patch", noStore: true },
);
