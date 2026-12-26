import { sql } from "drizzle-orm";
import { bigint, customType, timestamp } from "drizzle-orm/pg-core";

/**
 * 64 位整数十进制字符串列映射（PostgreSQL 类型仍为 bigint）。
 * 在 TypeScript 与 JSON 序列化中统一使用十进制字符串，避免 JS Number 精度丢失。
 */
export const bigintString = (name: string) =>
  customType<{ data: string; driverData: string }>({
    dataType() {
      return "bigint";
    },
    toDriver(value: string): string {
      return String(value);
    },
    fromDriver(value: string): string {
      return String(value);
    },
  })(name);

/**
 * OpenForum 全表公共列（docs/12-data.md）：
 * - id: bigint generated always as identity primary key
 * - version: bigint not null default 1（乐观锁版本号）
 * - created_at: timestamptz not null default now()
 * - updated_at: timestamptz not null default now()
 */
export function baseColumns() {
  return {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    version: bigintString("version")
      .notNull()
      .default(sql`'1'::bigint`),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  };
}
