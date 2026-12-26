import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { validateIdempotencyKey } from "@/lib/http/security";

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface IdempotencyRecord<T> {
  replayed: boolean;
  data: T;
  statusCode: number;
}

export function computeRequestHash(payload: unknown): string {
  const canonical = stableStringify(payload);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function requireIdempotencyKey(request: Request): string {
  return validateIdempotencyKey(request.headers);
}

/**
 * 原子幂等执行器：按 (scope, idem_key) 在 PG idempotency 表中锁行去重。
 * - 同键同参数：直接返回原保存结果（replayed: true）
 * - 同键不同参数：抛 409 IDEMPOTENCY_CONFLICT
 * - 过期记录：清理后按新请求执行
 */
export async function executeIdempotent<T>(params: {
  scope: string;
  idemKey: string;
  requestPayload: unknown;
  statusCode?: number;
  now?: Date;
  handler: () => Promise<T>;
  client?: PoolClient;
}): Promise<IdempotencyRecord<T>> {
  const now = params.now ?? new Date();
  const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_MS);
  const requestHash = computeRequestHash(params.requestPayload);
  const statusCode = params.statusCode ?? 200;
  const db = params.client ?? getAppPool();

  // 先检查是否已存在未过期记录
  const existing = await db.query<{
    request_hash: string;
    result_ref: string;
    status: string;
    expires_at: Date;
  }>(
    `SELECT "request_hash", "result_ref", "status", "expires_at"
     FROM "idempotency"
     WHERE "scope" = $1 AND "idem_key" = $2`,
    [params.scope, params.idemKey],
  );

  const row = existing.rows[0];
  if (row && row.expires_at.getTime() > now.getTime()) {
    if (row.request_hash !== requestHash) {
      throw new AppError("IDEMPOTENCY_CONFLICT", {
        message: "相同幂等键被用于不同的请求参数",
      });
    }
    try {
      const parsed = JSON.parse(row.result_ref) as { statusCode?: number; data: T };
      return {
        replayed: true,
        data: parsed.data,
        statusCode: parsed.statusCode ?? statusCode,
      };
    } catch {
      throw new AppError("IDEMPOTENCY_CONFLICT", {
        message: "幂等记录状态损坏，请更换幂等键重试",
      });
    }
  }

  // 若存在已过期记录，先删除再占位
  if (row && row.expires_at.getTime() <= now.getTime()) {
    await db.query(
      `DELETE FROM "idempotency" WHERE "scope" = $1 AND "idem_key" = $2 AND "expires_at" <= $3`,
      [params.scope, params.idemKey, now],
    );
  }

  // 先占位（利用 unique index (scope, idem_key) 处理并发竞态）
  const claim = await db.query(
    `INSERT INTO "idempotency" ("scope", "idem_key", "request_hash", "result_ref", "status", "expires_at", "created_at", "updated_at")
     VALUES ($1, $2, $3, '', 'pending', $4, $5, $5)
     ON CONFLICT ("scope", "idem_key") DO NOTHING
     RETURNING "id"`,
    [params.scope, params.idemKey, requestHash, expiresAt, now],
  );

  if ((claim.rowCount ?? 0) === 0) {
    // 并发下已有另一请求占位：复读结果
    const concurrent = await db.query<{
      request_hash: string;
      result_ref: string;
      status: string;
    }>(
      `SELECT "request_hash", "result_ref", "status"
       FROM "idempotency"
       WHERE "scope" = $1 AND "idem_key" = $2`,
      [params.scope, params.idemKey],
    );
    const cRow = concurrent.rows[0];
    if (!cRow) {
      throw new AppError("IDEMPOTENCY_CONFLICT", {
        message: "并发幂等冲突，请稍后重试",
      });
    }
    if (cRow.request_hash !== requestHash) {
      throw new AppError("IDEMPOTENCY_CONFLICT", {
        message: "相同幂等键被用于不同的请求参数",
      });
    }
    if (cRow.status === "completed" && cRow.result_ref) {
      const parsed = JSON.parse(cRow.result_ref) as { statusCode?: number; data: T };
      return {
        replayed: true,
        data: parsed.data,
        statusCode: parsed.statusCode ?? statusCode,
      };
    }
    throw new AppError("VERSION_CONFLICT", {
      message: "相同请求正在处理中，请稍后重试",
    });
  }

  try {
    const data = await params.handler();
    const serialized = JSON.stringify({ statusCode, data });
    await db.query(
      `UPDATE "idempotency"
       SET "result_ref" = $3, "status" = 'completed', "updated_at" = $4
       WHERE "scope" = $1 AND "idem_key" = $2`,
      [params.scope, params.idemKey, serialized, now],
    );
    return { replayed: false, data, statusCode };
  } catch (err) {
    // 执行失败时释放占位，允许客户端修正或使用同一幂等键安全重试
    await db
      .query(
        `DELETE FROM "idempotency" WHERE "scope" = $1 AND "idem_key" = $2 AND "status" = 'pending'`,
        [params.scope, params.idemKey],
      )
      .catch(() => {});
    throw err;
  }
}
