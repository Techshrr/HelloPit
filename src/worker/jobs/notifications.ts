import type { Pool } from "pg";

export interface NotificationInput {
  recipientId: string;
  eventKey: string;
  kind: string;
  target: Record<string, unknown>;
  now?: Date;
}

/**
 * 幂等写入站内通知（依赖 notifications_recipient_id_event_key_uq 唯一约束）。
 * 返回 true 表示新建，false 表示已存在被幂等跳过。
 */
export async function insertNotificationIdempotent(
  pool: Pool,
  input: NotificationInput,
): Promise<boolean> {
  if (!/^[1-9][0-9]*$/.test(input.recipientId)) {
    return false;
  }
  const now = input.now ?? new Date();
  const res = await pool.query(
    `INSERT INTO "notifications"
       ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4::jsonb, $5, $5)
     ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
    [input.recipientId, input.eventKey, input.kind, JSON.stringify(input.target), now],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * 查询全站活跃管理员（admin / owner）用户 ID。
 */
export async function findActiveAdminUserIds(pool: Pool): Promise<string[]> {
  const res = await pool.query<{ id: string }>(
    `SELECT "id"::text
     FROM "users"
     WHERE "role" IN ('admin', 'owner')
       AND "status" = 'active'
       AND "deleted_at" IS NULL
     ORDER BY "id" ASC
     LIMIT 50`,
  );
  return res.rows.map((r) => r.id);
}

/**
 * 查询某版块当前在任版主与全站管理员（去重，排除可选 excludeUserId）。
 */
export async function findCategoryReviewerIds(
  pool: Pool,
  categoryId: string | null | undefined,
  excludeUserId?: string | null,
): Promise<string[]> {
  const ids = new Set<string>(await findActiveAdminUserIds(pool));
  if (categoryId && /^[1-9][0-9]*$/.test(categoryId)) {
    const modRes = await pool.query<{ user_id: string }>(
      `SELECT DISTINCT "user_id"::text
       FROM "moderator_scopes"
       WHERE "category_id" = $1
         AND "state" = 'active'
         AND "ends_at" > now()`,
      [categoryId],
    );
    for (const row of modRes.rows) {
      ids.add(row.user_id);
    }
  }
  if (excludeUserId) {
    ids.delete(excludeUserId);
  }
  return [...ids];
}
