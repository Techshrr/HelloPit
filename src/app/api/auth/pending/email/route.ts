import { PendingEmailRequestSchema } from "@/contracts/auth";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  ensureBrowserId,
  getAuthRateLimiter,
  getClientIpAddress,
  getCurrentSessionFromRequest,
  parseRequestBody,
  readPendingCookie,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { buildHashKeyForRateLimit } from "@/modules/identity/local-auth";
import {
  normalizeEmailAddress,
  updatePendingEmailForVerification,
} from "@/modules/identity/pending";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { enqueueMailJob } from "@/modules/mail";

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

    const pendingToken = readPendingCookie(request, names);
    if (!pendingToken) {
      throw new AppError("TOKEN_EXPIRED", { message: "待注册会话已失效，请重新登录" });
    }

    const parsed = PendingEmailRequestSchema.parse(data);
    const normalized = normalizeEmailAddress(parsed.email);

    const limiter = getAuthRateLimiter();
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("pending_email:ip", getClientIpAddress(request)),
      limit: 10,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const { browserHash } = ensureBrowserId(request, names);
    const pool = getAppPool();
    const regCtx = await readPublicRegistrationContext(pool);

    // 防枚举与防撞邮：若邮箱已存在账号，仅发送 existing_login 并返回相同 202，不生成 pending_email 挑战
    const existingUser = await pool.query<{ id: string }>(
      `SELECT "id"::text FROM "users" WHERE "email_key" = $1`,
      [normalized.key],
    );
    if (existingUser.rows[0]) {
      const eventKey = `existing_login:${existingUser.rows[0].id}:${Math.floor(Date.now() / (15 * 60 * 1000))}`;
      await enqueueMailJob(pool, {
        eventKey,
        template: "existing_login",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        payload: {
          userId: existingUser.rows[0].id,
          to: normalized.original,
          template: "existing_login",
          siteName: regCtx.siteName,
          contactEmail: regCtx.contactEmail,
          appUrl,
          timezone: regCtx.timezone,
        },
      });
      return apiOk(
        {
          accepted: true,
          message: "若该地址可用，我们会发送验证邮件，请查收收件箱。",
        },
        requestId,
        { status: 202, noStore: true },
      );
    }

    const updated = await updatePendingEmailForVerification(pool, null, {
      pendingToken,
      emailKey: normalized.key,
      emailOriginal: normalized.original,
      browserHash,
    });

    await enqueueMailJob(pool, {
      eventKey: `pending_email:${updated.pendingId}:${Date.now()}`,
      template: "verify_email",
      expiresAt: updated.expiresAt,
      payload: {
        to: normalized.original,
        template: "verify_email",
        siteName: regCtx.siteName,
        contactEmail: regCtx.contactEmail,
        appUrl,
        timezone: regCtx.timezone,
        variables: {
          token: updated.rawVerifyToken,
        },
      },
    });

    return apiOk(
      {
        accepted: true,
        message: "若该地址可用，我们会发送验证邮件，请查收收件箱。",
      },
      requestId,
      { status: 202, noStore: true },
    );
  },
  { routeName: "auth.pending.email", noStore: true },
);
