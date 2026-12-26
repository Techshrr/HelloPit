// 域: topic_roles（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { sql } from "drizzle-orm";
import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const moderatorHistory = pgTable(
  "moderator_history",
  {
    ...baseColumns(),
    scopeId: bigintString("scope_id").notNull(),
    action: text("action").notNull(),
    actorId: bigintString("actor_id").notNull(),
    prior: jsonb("prior").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    current: jsonb("current").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    reason: text("reason").notNull(),
  },
);

export const topicUpdates = pgTable(
  "topic_updates",
  {
    ...baseColumns(),
    topicId: bigintString("topic_id").notNull(),
    authorId: bigintString("author_id").notNull(),
    bodyMd: text("body_md").notNull(),
    bodyHtml: text("body_html").notNull(),
    status: text("status").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
  },
);

export const topicRequests = pgTable(
  "topic_requests",
  {
    ...baseColumns(),
    topicId: bigintString("topic_id").notNull(),
    authorId: bigintString("author_id").notNull(),
    kind: text("kind").notNull(),
    targetCategoryId: bigintString("target_category_id"),
    status: text("status").notNull(),
    reason: text("reason").notNull(),
    caseId: bigintString("case_id"),
    reviewerId: bigintString("reviewer_id"),
    decisionReason: text("decision_reason"),
  },
);

