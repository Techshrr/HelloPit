// 域: giveaways（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { sql } from "drizzle-orm";
import { boolean, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const giveaways = pgTable(
  "giveaways",
  {
    ...baseColumns(),
    ownerId: bigintString("owner_id").notNull(),
    reviewerId: bigintString("reviewer_id"),
    topicId: bigintString("topic_id"),
    official: boolean("official").notNull().default(false),
    entryMode: text("entry_mode").notNull(),
    allowOp: boolean("allow_op").notNull().default(false),
    resultVisibility: text("result_visibility").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true, mode: "date" }).notNull(),
    closesAt: timestamp("closes_at", { withTimezone: true, mode: "date" }).notNull(),
    drawAt: timestamp("draw_at", { withTimezone: true, mode: "date" }).notNull(),
    rulesRevision: bigintString("rules_revision").notNull().default(sql`'1'::bigint`),
    rulesSnapshot: jsonb("rules_snapshot").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    maxEntries: integer("max_entries").notNull(),
    minimum: integer("minimum").notNull().default(0),
    state: text("state").notNull(),
    reason: text("reason"),
  },
);

export const giveawayEntries = pgTable(
  "giveaway_entries",
  {
    ...baseColumns(),
    giveawayId: bigintString("giveaway_id").notNull(),
    userId: bigintString("user_id").notNull(),
    ticket: text("ticket").notNull(),
    sourceCommentId: bigintString("source_comment_id"),
    sourceVersion: bigintString("source_version"),
    enteredAt: timestamp("entered_at", { withTimezone: true, mode: "date" }).notNull(),
    rulesRevision: bigintString("rules_revision").notNull().default(sql`'1'::bigint`),
    acceptedAt: timestamp("accepted_at", { withTimezone: true, mode: "date" }).notNull(),
    state: text("state").notNull(),
    eligible: boolean("eligible").notNull().default(false),
    reason: text("reason"),
  },
  (table) => [
    uniqueIndex("giveaway_entries_ticket_uq").on(table.ticket),
    uniqueIndex("giveaway_entries_giveaway_id_user_id_uq").on(table.giveawayId, table.userId),
    uniqueIndex("giveaway_entries_giveaway_id_id_uq").on(table.giveawayId, table.id),
  ],
);

export const prizeUnits = pgTable(
  "prize_units",
  {
    ...baseColumns(),
    giveawayId: bigintString("giveaway_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    badgeId: bigintString("badge_id"),
    digitalDigest: text("digital_digest"),
    sealedCode: text("sealed_code"),
    state: text("state").notNull(),
  },
  (table) => [
    uniqueIndex("prize_units_giveaway_id_ordinal_uq").on(table.giveawayId, table.ordinal),
    uniqueIndex("prize_units_giveaway_id_id_uq").on(table.giveawayId, table.id),
  ],
);

export const draws = pgTable(
  "draws",
  {
    ...baseColumns(),
    giveawayId: bigintString("giveaway_id").notNull(),
    snapshotId: bigintString("snapshot_id").notNull(),
    rulesRevision: bigintString("rules_revision").notNull().default(sql`'1'::bigint`),
    frozenAt: timestamp("frozen_at", { withTimezone: true, mode: "date" }).notNull(),
    eligibleCount: integer("eligible_count").notNull().default(0),
    state: text("state").notNull(),
    committedAt: timestamp("committed_at", { withTimezone: true, mode: "date" }),
    nextPosition: integer("next_position").notNull().default(0),
  },
  (table) => [
    uniqueIndex("draws_giveaway_id_uq").on(table.giveawayId),
    uniqueIndex("draws_snapshot_id_uq").on(table.snapshotId),
  ],
);

export const drawOrder = pgTable(
  "draw_order",
  {
    ...baseColumns(),
    giveawayId: bigintString("giveaway_id").notNull(),
    entryId: bigintString("entry_id").notNull(),
    position: integer("position").notNull().default(0),
  },
  (table) => [
    uniqueIndex("draw_order_giveaway_id_entry_id_uq").on(table.giveawayId, table.entryId),
    uniqueIndex("draw_order_giveaway_id_position_uq").on(table.giveawayId, table.position),
  ],
);

export const awards = pgTable(
  "awards",
  {
    ...baseColumns(),
    giveawayId: bigintString("giveaway_id").notNull(),
    unitId: bigintString("unit_id").notNull(),
    entryId: bigintString("entry_id").notNull(),
    round: integer("round").notNull(),
    status: text("status").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("awards_giveaway_id_entry_id_uq").on(table.giveawayId, table.entryId),
    uniqueIndex("awards_unit_id_round_uq").on(table.unitId, table.round),
  ],
);

export const fulfilments = pgTable(
  "fulfilments",
  {
    ...baseColumns(),
    awardId: bigintString("award_id").notNull(),
    sealedContact: text("sealed_contact"),
    sealedTracking: text("sealed_tracking"),
    handledBy: bigintString("handled_by"),
    purgeAt: timestamp("purge_at", { withTimezone: true, mode: "date" }),
    status: text("status").notNull(),
  },
  (table) => [
    uniqueIndex("fulfilments_award_id_uq").on(table.awardId),
  ],
);

