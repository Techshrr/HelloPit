// 域: growth（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { sql } from "drizzle-orm";
import { boolean, date, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const levelRules = pgTable(
  "level_rules",
  {
    ...baseColumns(),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
    level: integer("level").notNull(),
    name: text("name").notNull(),
    minXp: bigintString("min_xp").notNull(),
    benefits: jsonb("benefits").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    icon: text("icon").notNull(),
    color: text("color").notNull(),
  },
  (table) => [
    uniqueIndex("level_rules_revision_level_uq").on(table.revision, table.level),
    uniqueIndex("level_rules_revision_min_xp_uq").on(table.revision, table.minXp),
  ],
);

export const growthAccounts = pgTable(
  "growth_accounts",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    xp: bigintString("xp").notNull().default(sql`'0'::bigint`),
    level: integer("level").notNull(),
    rulesRevision: bigintString("rules_revision").notNull().default(sql`'1'::bigint`),
    actualTotal: bigintString("actual_total").notNull().default(sql`'0'::bigint`),
    actualStreak: integer("actual_streak").notNull().default(0),
    displayStreak: integer("display_streak").notNull().default(0),
    longest: integer("longest").notNull().default(0),
    lastDay: date("last_day", { mode: "string" }),
    showLevel: boolean("show_level").notNull().default(false),
    joinRanking: boolean("join_ranking").notNull().default(false),
    signature: text("signature"),
    pins: jsonb("pins").$type<unknown>().notNull().default(sql`'[]'::jsonb`),
    frame: text("frame"),
  },
  (table) => [
    uniqueIndex("growth_accounts_user_id_uq").on(table.userId),
  ],
);

export const xpEntries = pgTable(
  "xp_entries",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    sourceKey: text("source_key").notNull(),
    kind: text("kind").notNull(),
    delta: integer("delta").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
    previousId: bigintString("previous_id"),
    caseId: bigintString("case_id"),
  },
  (table) => [
    uniqueIndex("xp_entries_user_id_source_key_uq").on(table.userId, table.sourceKey),
  ],
);

export const checkins = pgTable(
  "checkins",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    kind: text("kind").notNull(),
    actionMonth: text("action_month").notNull(),
    outcome: jsonb("outcome").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    rulesRevision: bigintString("rules_revision").notNull().default(sql`'1'::bigint`),
  },
  (table) => [
    uniqueIndex("checkins_user_id_day_uq").on(table.userId, table.day),
  ],
);

export const taskDefinitions = pgTable(
  "task_definitions",
  {
    ...baseColumns(),
    slug: text("slug").notNull(),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
    title: text("title").notNull(),
    periodType: text("period_type").notNull(),
    event: text("event").notNull(),
    target: integer("target").notNull(),
    xp: integer("xp").notNull().default(0),
    badgeId: bigintString("badge_id"),
    startsAt: timestamp("starts_at", { withTimezone: true, mode: "date" }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true, mode: "date" }),
    state: text("state").notNull(),
  },
  (table) => [
    uniqueIndex("task_definitions_slug_revision_uq").on(table.slug, table.revision),
  ],
);

export const taskInstances = pgTable(
  "task_instances",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    definitionId: bigintString("definition_id").notNull(),
    taskKey: text("task_key").notNull(),
    period: text("period").notNull(),
    progress: integer("progress").notNull().default(0),
    snapshot: jsonb("snapshot").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    state: text("state").notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" }),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("task_instances_user_id_task_key_period_uq").on(table.userId, table.taskKey, table.period),
  ],
);

export const progressEvents = pgTable(
  "progress_events",
  {
    ...baseColumns(),
    instanceId: bigintString("instance_id").notNull(),
    eventKey: text("event_key").notNull(),
    delta: integer("delta").notNull(),
  },
  (table) => [
    uniqueIndex("progress_events_instance_id_event_key_uq").on(table.instanceId, table.eventKey),
  ],
);

export const badgeSources = pgTable(
  "badge_sources",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    badgeId: bigintString("badge_id").notNull(),
    sourceKey: text("source_key").notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("badge_sources_user_id_badge_id_source_key_uq").on(table.userId, table.badgeId, table.sourceKey),
  ],
);

export const rankRows = pgTable(
  "rank_rows",
  {
    ...baseColumns(),
    board: text("board").notNull(),
    period: text("period").notNull(),
    startDay: date("start_day", { mode: "string" }).notNull(),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
    userId: bigintString("user_id").notNull(),
    score: bigintString("score").notNull(),
    reachedAt: timestamp("reached_at", { withTimezone: true, mode: "date" }).notNull(),
    rank: integer("rank").notNull(),
  },
  (table) => [
    uniqueIndex("rank_rows_board_period_start_day_revision_user_id_uq").on(table.board, table.period, table.startDay, table.revision, table.userId),
  ],
);

