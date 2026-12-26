// 域: onboarding（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { boolean, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const invites = pgTable(
  "invites",
  {
    ...baseColumns(),
    codeHash: text("code_hash").notNull(),
    creatorId: bigintString("creator_id").notNull(),
    status: text("status").notNull(),
    maxUses: integer("max_uses").notNull().default(1),
    usedCount: integer("used_count").notNull().default(0),
    emailHash: text("email_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    batchId: text("batch_id"),
  },
  (table) => [
    uniqueIndex("invites_code_hash_uq").on(table.codeHash),
  ],
);

export const redemptions = pgTable(
  "redemptions",
  {
    ...baseColumns(),
    inviteId: bigintString("invite_id").notNull(),
    userId: bigintString("user_id").notNull(),
    inviterId: bigintString("inviter_id").notNull(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("redemptions_user_id_uq").on(table.userId),
  ],
);

export const inviteQuotas = pgTable(
  "invite_quotas",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    monthKey: text("month_key").notNull(),
    issued: integer("issued").notNull().default(0),
  },
  (table) => [
    uniqueIndex("invite_quotas_user_id_month_key_uq").on(table.userId, table.monthKey),
  ],
);

export const waitlist = pgTable(
  "waitlist",
  {
    ...baseColumns(),
    emailKey: text("email_key").notNull(),
    reason: text("reason").notNull(),
    status: text("status").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true, mode: "date" }),
    reviewerId: bigintString("reviewer_id"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "date" }),
    inviteId: bigintString("invite_id"),
  },
  (table) => [
    uniqueIndex("waitlist_email_key_uq").on(table.emailKey),
  ],
);

export const badges = pgTable(
  "badges",
  {
    ...baseColumns(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    icon: text("icon").notNull(),
    color: text("color").notNull(),
    priority: integer("priority").notNull().default(0),
    system: boolean("system").notNull().default(false),
  },
  (table) => [
    uniqueIndex("badges_slug_uq").on(table.slug),
  ],
);

export const userBadges = pgTable(
  "user_badges",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    badgeId: bigintString("badge_id").notNull(),
    reason: text("reason").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true, mode: "date" }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("user_badges_user_id_badge_id_uq").on(table.userId, table.badgeId),
  ],
);

