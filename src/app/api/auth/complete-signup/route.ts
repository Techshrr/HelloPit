import { CompleteSignupRequestSchema } from "@/contracts/auth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { buildSessionSetCookieHeader } from "@/modules/identity/cookies";
import {
  CSRF_COOKIE_MAX_AGE_SECONDS,
  appendSetCookies,
  assertWriteRequestSecurity,
  buildNamedClearCookieHeader,
  buildNamedSetCookieHeader,
  ensureBrowserId,
  getAuthRateLimiter,
  getBrowserHash,
  getClientIpAddress,
  getCurrentSessionFromRequest,
  issueCsrfToken,
  parseRequestBody,
  readInviteCookie,
  readPendingCookie,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { buildHashKeyForRateLimit } from "@/modules/identity/local-auth";
import {
  findActivePendingSignup,
  maskEmailForDisplay,
} from "@/modules/identity/pending";
import {
  finalizeRegistration,
  readPublicRegistrationContext,
} from "@/modules/identity/registration";
import {
  evaluateRegistrationAvailability,
  toRegistrationUnavailableError,
} from "@/modules/identity/registration-availability";
import { assertTurnstileIfEnabled } from "@/modules/identity/turnstile-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET 只读读取当前 pending 注册上下文（脱敏邮箱、是否第三方、当前策略版本与必选条款）。
 */
export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const pendingToken = readPendingCookie(request, names);
    const [pending, regCtx, availability] = await Promise.all([
      findActivePendingSignup(pendingToken),
      readPublicRegistrationContext().catch(() => null),
      evaluateRegistrationAvailability(),
    ]);

    const effectiveMode = availability.available ? availability.effectiveMode : "closed";
    const registrationEnabled = availability.available && Boolean(regCtx?.enabled);
    const policyRevision = regCtx?.policyRevision ?? 1;
    const mandatoryLegalDocs = regCtx?.mandatoryLegalDocs ?? [];

    if (!pending) {
      return apiOk(
        {
          active: false,
          registrationMode: effectiveMode,
          registrationEnabled,
          registrationAvailable: availability.available,
          registrationUnavailableReason: availability.reason,
          registrationUnavailableMessage: availability.message || null,
          missingLegalSlugs: availability.missingLegalSlugs,
          policyRevision,
          mandatoryLegalDocs,
        },
        requestId,
        { status: 200, noStore: true },
      );
    }

    const evidence = (pending.bypassEvidence ?? {}) as Record<string, unknown>;
    const inviteBypassed =
      effectiveMode === "hybrid" &&
      Boolean(regCtx?.githubVeteran) &&
      evidence.rule === "github_veteran" &&
      evidence.passed === true;

    return apiOk(
      {
        active: true,
        maskedEmail: maskEmailForDisplay(pending.emailKey),
        isOauth: Boolean(pending.provider),
        provider: pending.provider,
        emailVerified: Boolean(pending.verifiedAt),
        registrationMode: effectiveMode,
        registrationEnabled,
        registrationAvailable: availability.available,
        registrationUnavailableReason: availability.reason,
        registrationUnavailableMessage: availability.message || null,
        missingLegalSlugs: availability.missingLegalSlugs,
        policyRevision,
        mandatoryLegalDocs,
        hasInviteHint: Boolean(pending.inviteId || readInviteCookie(request, names)),
        inviteBypassed,
      },
      requestId,
      { status: 200, noStore: true },
    );
  },
  { routeName: "auth.complete_signup.context", noStore: true },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const existingSession = await getCurrentSessionFromRequest(request, appUrl);
    const { data } = await parseRequestBody(request);
    const formCsrf = typeof data.csrf === "string" ? data.csrf : null;
    if ("csrf" in data) delete data.csrf;

    assertWriteRequestSecurity({
      request,
      names,
      session: existingSession,
      formCsrfToken: formCsrf,
      appUrl,
    });

    const pendingToken = readPendingCookie(request, names);
    if (!pendingToken) {
      throw new AppError("TOKEN_EXPIRED", {
        message: "注册会话已失效，请重新验证邮箱或第三方账号",
      });
    }

    const parsed = CompleteSignupRequestSchema.parse(data);

    const limiter = getAuthRateLimiter();
    const ip = getClientIpAddress(request);
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("complete:ip", ip),
      limit: 20,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const availability = await evaluateRegistrationAvailability();
    if (!availability.available) {
      throw toRegistrationUnavailableError(availability);
    }

    const regCtx = await readPublicRegistrationContext();
    await assertTurnstileIfEnabled({
      enabled: regCtx.features.turnstile,
      token: parsed.turnstile,
      appUrl,
      action: "complete_signup",
      remoteIp: ip,
    });

    const inviteHintToken = readInviteCookie(request, names);
    const result = await finalizeRegistration({
      pendingToken,
      browserHash: getBrowserHash(request, names),
      username: parsed.username,
      password: parsed.password,
      inviteCode: parsed.invite ?? null,
      inviteHintToken,
      policyIds: parsed.policyIds,
      policyRevision: parsed.policyRevision,
      accept: parsed.accept,
      privacyRead: parsed.privacyRead,
      agentLabel: request.headers.get("user-agent"),
      appUrl,
    });

    const { browserHash } = ensureBrowserId(request, names);
    const newCsrf = issueCsrfToken(
      {
        session: result.session.session,
        user: {
          id: result.user.id,
          username: result.user.username,
          displayName: result.user.displayName,
          role: result.user.role,
          status: result.user.status,
          authEpoch: result.session.session.epoch,
          mfaEnabled: false,
        },
        recentlyElevated: false,
      },
      browserHash,
    );

    const headers = new Headers();
    appendSetCookies(headers, [
      buildSessionSetCookieHeader(result.session.rawToken, {
        policy: names.session,
        expiresAt: result.session.session.expiresAt,
      }),
      buildNamedSetCookieHeader({
        name: names.csrf,
        value: newCsrf,
        maxAgeSeconds: CSRF_COOKIE_MAX_AGE_SECONDS,
        secure: names.secure,
        httpOnly: true,
        sameSite: "lax",
      }),
      buildNamedClearCookieHeader({ name: names.pending, secure: names.secure }),
      buildNamedClearCookieHeader({ name: names.invite, secure: names.secure }),
    ]);

    return apiOk(
      {
        next: "done" as const,
        redirect: "/",
      },
      requestId,
      { status: 200, noStore: true, headers },
    );
  },
  { routeName: "auth.complete_signup", noStore: true },
);
