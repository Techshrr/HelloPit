import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  BROWSER_COOKIE_MAX_AGE_SECONDS,
  CSRF_COOKIE_MAX_AGE_SECONDS,
  appendSetCookies,
  buildNamedSetCookieHeader,
  csrfSubjectForContext,
  ensureBrowserId,
  getCurrentSessionFromRequest,
  issueCsrfToken,
  readCsrfCookie,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { verifyCsrfToken } from "@/lib/http/security";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import {
  evaluatePasswordResetAvailability,
  evaluateRegistrationAvailability,
} from "@/modules/identity/registration-availability";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await getCurrentSessionFromRequest(request, appUrl);
    const { browserId, browserHash, isNew } = ensureBrowserId(request, names);
    const existingCsrf = readCsrfCookie(request, names);
    const csrfSecret =
      process.env.CSRF_SECRET?.trim() ||
      process.env.SESSION_PEPPER?.trim() ||
      process.env.APP_ENCRYPTION_KEY?.trim() ||
      "";
    const subject = csrfSubjectForContext(session, browserHash);
    let canReuseExisting = false;
    if (existingCsrf && csrfSecret) {
      try {
        verifyCsrfToken({
          secret: csrfSecret,
          headerToken: existingCsrf,
          cookieToken: existingCsrf,
          subject,
        });
        canReuseExisting = true;
      } catch {
        canReuseExisting = false;
      }
    }
    const csrf = canReuseExisting ? existingCsrf! : issueCsrfToken(session, browserHash);

    const [regCtx, availability, passwordResetAvailability] = await Promise.all([
      readPublicRegistrationContext().catch(() => null),
      evaluateRegistrationAvailability(),
      evaluatePasswordResetAvailability(),
    ]);
    const methods: Array<"password" | "google" | "github" | "onetap"> = ["password"];
    if (regCtx?.features.google) methods.push("google");
    if (regCtx?.features.github) methods.push("github");
    if (regCtx?.features.oneTap && regCtx?.features.google) methods.push("onetap");

    const registrationMode: "open" | "hybrid" | "invite_only" | "closed" =
      !availability.available ? "closed" : availability.effectiveMode;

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
    if (!canReuseExisting) {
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
    }

    const headers = new Headers();
    appendSetCookies(headers, cookies);

    return apiOk(
      {
        csrf,
        methods,
        registrationMode,
        registrationAvailable: availability.available,
        registrationUnavailableReason: availability.reason,
        registrationUnavailableMessage: availability.message || null,
        missingLegalSlugs: availability.missingLegalSlugs,
        mailDelivery: {
          kind: availability.mailDelivery.kind,
          canSendPublicSelfService: availability.mailDelivery.canSendPublicSelfService,
          message: availability.mailDelivery.message,
        },
        passwordResetAvailable: passwordResetAvailability.available,
        passwordResetUnavailableMessage: passwordResetAvailability.message || null,
      },
      requestId,
      { status: 200, noStore: true, headers },
    );
  },
  { routeName: "auth.context", noStore: true },
);
