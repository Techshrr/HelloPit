import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  BROWSER_COOKIE_MAX_AGE_SECONDS,
  CSRF_COOKIE_MAX_AGE_SECONDS,
  appendSetCookies,
  buildNamedSetCookieHeader,
  ensureBrowserId,
  getCurrentSessionFromRequest,
  issueCsrfToken,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { readPublicRegistrationContext } from "@/modules/identity/registration";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await getCurrentSessionFromRequest(request, appUrl);
    const { browserId, browserHash, isNew } = ensureBrowserId(request, names);
    const csrf = issueCsrfToken(session, browserHash);

    const regCtx = await readPublicRegistrationContext();
    const methods: Array<"password" | "google" | "github" | "onetap"> = ["password"];
    if (regCtx.features.google) methods.push("google");
    if (regCtx.features.github) methods.push("github");
    if (regCtx.features.oneTap && regCtx.features.google) methods.push("onetap");

    const registrationMode: "open" | "hybrid" | "invite_only" | "closed" =
      !regCtx.enabled || regCtx.mode === "closed"
        ? "closed"
        : regCtx.mode === "hybrid"
          ? "hybrid"
          : regCtx.mode === "open"
            ? "open"
            : "invite_only";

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
        name: names.csrf,
        value: csrf,
        maxAgeSeconds: CSRF_COOKIE_MAX_AGE_SECONDS,
        secure: names.secure,
        httpOnly: true,
        sameSite: "lax",
      }),
    );

    const headers = new Headers();
    appendSetCookies(headers, cookies);

    return apiOk(
      {
        csrf,
        methods,
        registrationMode,
      },
      requestId,
      { status: 200, noStore: true, headers },
    );
  },
  { routeName: "auth.context", noStore: true },
);
