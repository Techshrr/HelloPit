// 域: reply_entries（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { sql } from "drizzle-orm";
import { pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const topicPermissions = pgTable(
  "topic_permissions",
  {
    ...baseColumns(),
    giveawayId: bigintString("giveaway_id").notNull(),
    topicId: bigintString("topic_id").notNull(),
    authorId: bigintString("author_id").notNull(),
    rulesRevision: bigintString("rules_revision").notNull().default(sql`'1'::bigint`),
    decision: text("decision").notNull(),
    respondedAt: timestamp("responded_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("topic_permissions_giveaway_id_rules_revision_uq").on(table.giveawayId, table.rulesRevision),
  ],
);

export const entryIntents = pgTable(
  "entry_intents",
  {
    ...baseColumns(),
    giveawayId: bigintString("giveaway_id").notNull(),
    commentId: bigintString("comment_id").notNull(),
    userId: bigintString("user_id").notNull(),
    rulesRevision: bigintString("rules_revision").notNull().default(sql`'1'::bigint`),
    status: text("status").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true, mode: "date" }).notNull(),
    eligibleAt: timestamp("eligible_at", { withTimezone: true, mode: "date" }),
    reason: text("reason"),
  },
  (table) => [
    uniqueIndex("entry_intents_giveaway_id_comment_id_uq").on(table.giveawayId, table.commentId),
  ],
);

export const entryEvents = pgTable(
  "entry_events",
  {
    ...baseColumns(),
    giveawayId: bigintString("giveaway_id").notNull(),
    userId: bigintString("user_id").notNull(),
    commentId: bigintString("comment_id"),
    commentVersion: bigintString("comment_version"),
    eventKey: text("event_key").notNull(),
    state: text("state").notNull(),
    reason: text("reason"),
    occurredAt: timestamp("occurred_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("entry_events_event_key_uq").on(table.eventKey),
  ],
);

export const giveawaySnapshots = pgTable(
  "giveaway_snapshots",
  {
    ...baseColumns(),
    giveawayId: bigintString("giveaway_id").notNull(),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
    cutoffAt: timestamp("cutoff_at", { withTimezone: true, mode: "date" }).notNull(),
    status: text("status").notNull(),
    reason: text("reason"),
  },
  (table) => [
    uniqueIndex("giveaway_snapshots_giveaway_id_revision_uq").on(table.giveawayId, table.revision),
  ],
);

export const giveawayCandidates = pgTable(
  "giveaway_candidates",
  {
    ...baseColumns(),
    snapshotId: bigintString("snapshot_id").notNull(),
    entryId: bigintString("entry_id").notNull(),
    commentId: bigintString("comment_id"),
    commentVersion: bigintString("comment_version"),
    floor: bigintString("floor"),
  },
  (table) => [
    uniqueIndex("giveaway_candidates_snapshot_id_entry_id_uq").on(table.snapshotId, table.entryId),
  ],
);

