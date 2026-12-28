import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { resolveSessionCookiePolicy } from "@/modules/identity";
import { issueOneTapChallenge } from "@/modules/identity/onetap";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import {
  csrfSubjectForBrowser,
  getAppUrl,
  hashBrowserId,
  readAuxCookie,
  validateOriginAndCsrf,
} from "@/modules/identity/oauth-common";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = getAppUrl(request);
    const cookiePolicy = resolveSessionCookiePolicy({ appUrl });

    const browserId = readAuxCookie(request, "browser", cookiePolicy);
    if (!browserId) {
      throw new AppError("CSRF_INVALID", {
        message: "缺少匿名安全上下文，请刷新页面后重试",
      });
    }
    const browserHash = hashBrowserId(browserId);

    // 校验精确 Origin、Fetch Metadata 与绑定匿名浏览器的 CSRF 令牌（对齐 src/contracts/registry.ts）
    validateOriginAndCsrf(request, {
      subject: csrfSubjectForBrowser(browserHash),
      appUrl,
      policy: cookiePolicy,
    });

    const regCtx = await readPublicRegistrationContext();
    if (!regCtx.features.google || !regCtx.features.oneTap) {
      throw new AppError("FORBIDDEN", { message: "当前站点未启用 Google One Tap 登录" });
    }

    const challenge = await issueOneTapChallenge({
      browserHash,
    });

    // 严格对齐 ChallengeSchema：{ challengeId, nonce }，不夹带未声明字段
    return apiOk(
      {
        challengeId: challenge.challengeId,
        nonce: challenge.nonce,
      },
      requestId,
      { status: 200, noStore: true },
    );
  },
  { routeName: "auth.google.challenge", noStore: true },
);
