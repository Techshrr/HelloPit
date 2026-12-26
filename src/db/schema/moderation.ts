// 域: moderation（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { sql } from "drizzle-orm";
import { boolean, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const riskSignals = pgTable(
  "risk_signals",
  {
    ...baseColumns(),
    kind: text("kind").notNull(),
    resourceId: bigintString("resource_id").notNull(),
    ruleVersion: text("rule_version").notNull(),
    scores: jsonb("scores").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    reasons: jsonb("reasons").$type<unknown>().notNull().default(sql`'[]'::jsonb`),
    fingerprint: text("fingerprint"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    decision: text("decision").notNull(),
  },
);

export const cases = pgTable(
  "cases",
  {
    ...baseColumns(),
    kind: text("kind").notNull(),
    resourceId: bigintString("resource_id").notNull(),
    categoryId: bigintString("category_id"),
    assigneeId: bigintString("assignee_id"),
    leaseUntil: timestamp("lease_until", { withTimezone: true, mode: "date" }),
    status: text("status").notNull(),
    priority: integer("priority").notNull().default(0),
    decision: text("decision"),
    reason: text("reason"),
    decidedAt: timestamp("decided_at", { withTimezone: true, mode: "date" }),
  },
);

export const reports = pgTable(
  "reports",
  {
    ...baseColumns(),
    caseId: bigintString("case_id").notNull(),
    reporterId: bigintString("reporter_id").notNull(),
    reason: text("reason").notNull(),
    detail: text("detail"),
    eligible: boolean("eligible").notNull().default(false),
  },
  (table) => [
    uniqueIndex("reports_case_id_reporter_id_uq").on(table.caseId, table.reporterId),
  ],
);

export const appeals = pgTable(
  "appeals",
  {
    ...baseColumns(),
    caseId: bigintString("case_id").notNull(),
    appellantId: bigintString("appellant_id").notNull(),
    statement: text("statement").notNull(),
    status: text("status").notNull(),
    reviewerId: bigintString("reviewer_id"),
    result: text("result"),
  },
  (table) => [
    uniqueIndex("appeals_case_id_uq").on(table.caseId),
  ],
);

export const restrictions = pgTable(
  "restrictions",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    caseId: bigintString("case_id").notNull(),
    categoryId: bigintString("category_id"),
    kind: text("kind").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true, mode: "date" }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true, mode: "date" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
  },
);

export const rulings = pgTable(
  "rulings",
  {
    ...baseColumns(),
    caseId: bigintString("case_id").notNull(),
    publicSummary: text("public_summary").notNull(),
    status: text("status").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("rulings_case_id_uq").on(table.caseId),
  ],
);

