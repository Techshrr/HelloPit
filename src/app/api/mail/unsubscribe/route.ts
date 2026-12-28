import { MailUnsubscribeRequestSchema } from "@/contracts/account";
import { getAppPool } from "@/db/client";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { parseRequestBody } from "@/modules/identity/http-helpers";
import {
  applyUnsubscribePreference,
  verifyUnsubscribeToken,
} from "@/modules/mail/unsubscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 一步邮件退订接口（HMAC 签名验证，幂等写入，RFC 8058 POST 友好）。
 */
export const POST = withApiHandler(
  async (request, { requestId }) => {
    const { data } = await parseRequestBody(request);
    const parsed = MailUnsubscribeRequestSchema.parse(data);
    const payload = verifyUnsubscribeToken(parsed.token);

    const db = getAppPool();
    const userRes = await db.query<{ mail_prefs: Record<string, unknown> | null }>(
      `SELECT "mail_prefs" FROM "users" WHERE "id" = $1 LIMIT 1`,
      [payload.userId],
    );
    if (userRes.rows[0]) {
      const nextPrefs = applyUnsubscribePreference(
        userRes.rows[0].mail_prefs,
        payload.category,
      );
      await db.query(
        `UPDATE "users" SET "mail_prefs" = $2::jsonb, "updated_at" = now() WHERE "id" = $1`,
        [payload.userId, JSON.stringify(nextPrefs)],
      );
    }

    return apiOk(
      {
        unsubscribed: true,
        category: payload.category,
      },
      requestId,
      { status: 200, noStore: true },
    );
  },
  { routeName: "mail.unsubscribe", noStore: true },
);
