import { UpdatePreferencesRequestSchema } from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { validateOriginAndFetchMetadata } from "@/lib/http/security";
import {
  BROWSER_COOKIE_MAX_AGE_SECONDS,
  buildNamedSetCookieHeader,
  ensureBrowserId,
  getCurrentSessionFromRequest,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  getPreferencesForSubject,
  subjectHashForPreference,
  updatePreferencesForSubject,
} from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await getCurrentSessionFromRequest(request, appUrl);
    const browser = ensureBrowserId(request, names);
    const subjectHash = subjectHashForPreference({
      userId: session?.user.id ?? null,
      browserHash: browser.browserHash,
    });
    const prefs = await getPreferencesForSubject(subjectHash);
    const res = apiOk(prefs, requestId, { status: 200, noStore: true });
    if (browser.isNew) {
      res.headers.append(
        "Set-Cookie",
        buildNamedSetCookieHeader({
          name: names.browser,
          value: browser.browserId,
          maxAgeSeconds: BROWSER_COOKIE_MAX_AGE_SECONDS,
          secure: names.secure,
          httpOnly: true,
        }),
      );
    }
    return res;
  },
  { routeName: "preferences.get", noStore: true },
);

export const PUT = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    validateOriginAndFetchMetadata(request, appUrl);

    const session = await getCurrentSessionFromRequest(request, appUrl);
    const browser = ensureBrowserId(request, names);
    const { data } = await parseRequestBody(request);
    const parsed = UpdatePreferencesRequestSchema.parse(data);

    const subjectHash = subjectHashForPreference({
      userId: session?.user.id ?? null,
      browserHash: browser.browserHash,
    });
    const updated = await updatePreferencesForSubject({
      subjectHash,
      choices: parsed.choices,
      revision: parsed.revision,
    });

    const res = apiOk(updated, requestId, { status: 200, noStore: true });
    if (browser.isNew) {
      res.headers.append(
        "Set-Cookie",
        buildNamedSetCookieHeader({
          name: names.browser,
          value: browser.browserId,
          maxAgeSeconds: BROWSER_COOKIE_MAX_AGE_SECONDS,
          secure: names.secure,
          httpOnly: true,
        }),
      );
    }
    return res;
  },
  { routeName: "preferences.update", noStore: true },
);
