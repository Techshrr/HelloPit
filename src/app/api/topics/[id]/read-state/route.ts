import { z } from "zod";
import { IdParamSchema } from "@/contracts/common";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ReadStateBodySchema = z.strictObject({
  lastReadFloor: z.number().int().min(1).max(10_000_000),
});

/**
 * 上报登录成员在指定主题内实际滚动看过的最大楼层。
 * - 仅向上推进 GREATEST(last_read_floor, $floor)，绝不回退
 * - 严格禁止进入公共缓存（Cache-Control: private, no-store）
 */
export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = ReadStateBodySchema.parse(data);

    const pool = getAppPool();
    const topicRes = await pool.query<{
      id: string;
      author_id: string;
      status: string;
      last_visible_floor: string | null;
      last_floor: string;
    }>(
      `SELECT "id"::text, "author_id"::text, "status", "last_visible_floor"::text, "last_floor"::text
       FROM "topics"
       WHERE "id" = $1`,
      [id],
    );

    const topic = topicRes.rows[0];
    if (!topic) {
      throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
    }

    const isPublic = topic.status === "published" || topic.status === "locked";
    const isAuthorPreview =
      topic.status === "pending_review" && topic.author_id === session.user.id;
    if (!isPublic && !isAuthorPreview) {
      throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
    }

    const maxVisible = Number(topic.last_visible_floor ?? 0);
    if (maxVisible < 1) {
      return apiOk(
        { topicId: id, lastReadFloor: 0 },
        requestId,
        { status: 200, noStore: true },
      );
    }

    const clampedFloor = Math.min(parsed.lastReadFloor, maxVisible);
    const upsertRes = await pool.query<{ last_read_floor: string }>(
      `INSERT INTO "topic_read_states"
         ("user_id", "topic_id", "last_read_floor", "last_read_at", "updated_at")
       VALUES ($1, $2, $3, now(), now())
       ON CONFLICT ("user_id", "topic_id")
       DO UPDATE SET
         "last_read_floor" = GREATEST("topic_read_states"."last_read_floor", EXCLUDED."last_read_floor"),
         "last_read_at" = now(),
         "updated_at" = now(),
         "version" = "topic_read_states"."version" + 1
       RETURNING "last_read_floor"::text`,
      [session.user.id, id, String(clampedFloor)],
    );

    const nextFloor = Number(upsertRes.rows[0]?.last_read_floor ?? clampedFloor);
    return apiOk(
      { topicId: id, lastReadFloor: nextFloor },
      requestId,
      { status: 200, noStore: true },
    );
  },
  { routeName: "topics.read_state.upsert", noStore: true },
);
