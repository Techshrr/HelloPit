// 域: content（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { sql } from "drizzle-orm";
import { boolean, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const categories = pgTable(
  "categories",
  {
    ...baseColumns(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    icon: text("icon").notNull(),
    color: text("color").notNull(),
    position: integer("position").notNull().default(0),
    isQa: boolean("is_qa").notNull().default(false),
    status: text("status").notNull(),
  },
  (table) => [
    uniqueIndex("categories_slug_uq").on(table.slug),
  ],
);

export const tags = pgTable(
  "tags",
  {
    ...baseColumns(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    usage: integer("usage").notNull().default(0),
    status: text("status").notNull(),
  },
  (table) => [
    uniqueIndex("tags_slug_uq").on(table.slug),
  ],
);

export const aliases = pgTable(
  "aliases",
  {
    ...baseColumns(),
    kind: text("kind").notNull(),
    slug: text("slug").notNull(),
    canonicalSlug: text("canonical_slug").notNull(),
  },
  (table) => [
    uniqueIndex("aliases_kind_slug_uq").on(table.kind, table.slug),
  ],
);

export const tagSuggestions = pgTable(
  "tag_suggestions",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    label: text("label").notNull(),
    status: text("status").notNull(),
  },
);

export const topics = pgTable(
  "topics",
  {
    ...baseColumns(),
    categoryId: bigintString("category_id").notNull(),
    authorId: bigintString("author_id").notNull(),
    title: text("title").notNull(),
    bodyMd: text("body_md").notNull(),
    bodyHtml: text("body_html").notNull(),
    toc: jsonb("toc").$type<unknown>().notNull().default(sql`'[]'::jsonb`),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    locked: boolean("locked").notNull().default(false),
    featured: boolean("featured").notNull().default(false),
    pinScope: text("pin_scope"),
    pinUntil: timestamp("pin_until", { withTimezone: true, mode: "date" }),
    aiAssisted: boolean("ai_assisted").notNull().default(false),
    acceptedId: bigintString("accepted_id"),
    recommendedId: bigintString("recommended_id"),
    lockedUntil: timestamp("locked_until", { withTimezone: true, mode: "date" }),
    lastFloor: bigintString("last_floor").notNull().default(sql`'0'::bigint`),
    replyCount: bigintString("reply_count").notNull().default(sql`'0'::bigint`),
    lastVisibleFloor: bigintString("last_visible_floor"),
    lastBumpAt: timestamp("last_bump_at", { withTimezone: true, mode: "date" }),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
    views: bigintString("views").notNull().default(sql`'0'::bigint`),
    likes: bigintString("likes").notNull().default(sql`'0'::bigint`),
    dislikes: bigintString("dislikes").notNull().default(sql`'0'::bigint`),
    awards: bigintString("awards").notNull().default(sql`'0'::bigint`),
    demoted: boolean("demoted").notNull().default(false),
  },
);

export const topicTags = pgTable(
  "topic_tags",
  {
    ...baseColumns(),
    topicId: bigintString("topic_id").notNull(),
    tagId: bigintString("tag_id").notNull(),
  },
  (table) => [
    uniqueIndex("topic_tags_topic_id_tag_id_uq").on(table.topicId, table.tagId),
  ],
);

export const comments = pgTable(
  "comments",
  {
    ...baseColumns(),
    topicId: bigintString("topic_id").notNull(),
    authorId: bigintString("author_id").notNull(),
    floor: bigintString("floor"),
    parentId: bigintString("parent_id"),
    bodyMd: text("body_md").notNull(),
    bodyHtml: text("body_html").notNull(),
    status: text("status").notNull(),
    collapsed: boolean("collapsed").notNull().default(false),
    demoted: boolean("demoted").notNull().default(false),
    aiAssisted: boolean("ai_assisted").notNull().default(false),
    likes: bigintString("likes").notNull().default(sql`'0'::bigint`),
    dislikes: bigintString("dislikes").notNull().default(sql`'0'::bigint`),
    awards: bigintString("awards").notNull().default(sql`'0'::bigint`),
    hotScore: numeric("hot_score", { precision: 16, scale: 2 }).notNull().default("0.00"),
    activityPhrase: boolean("activity_phrase").notNull().default(false),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("comments_topic_id_floor_uq").on(table.topicId, table.floor),
    uniqueIndex("comments_topic_id_id_uq").on(table.topicId, table.id),
  ],
);

export const revisions = pgTable(
  "revisions",
  {
    ...baseColumns(),
    topicId: bigintString("topic_id"),
    commentId: bigintString("comment_id"),
    authorId: bigintString("author_id").notNull(),
    baseVersion: bigintString("base_version").notNull(),
    snapshot: jsonb("snapshot").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    status: text("status").notNull(),
    reviewedBy: bigintString("reviewed_by"),
  },
);

export const drafts = pgTable(
  "drafts",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    context: text("context").notNull(),
    payload: jsonb("payload").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("drafts_user_id_context_uq").on(table.userId, table.context),
  ],
);

export const assets = pgTable(
  "assets",
  {
    ...baseColumns(),
    ownerId: bigintString("owner_id").notNull(),
    objectKey: text("object_key").notNull(),
    mime: text("mime").notNull(),
    bytes: bigintString("bytes").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    digest: text("digest").notNull(),
    status: text("status").notNull(),
    alt: text("alt"),
  },
  (table) => [
    uniqueIndex("assets_object_key_uq").on(table.objectKey),
  ],
);

export const assetLinks = pgTable(
  "asset_links",
  {
    ...baseColumns(),
    assetId: bigintString("asset_id").notNull(),
    kind: text("kind").notNull(),
    resourceId: bigintString("resource_id").notNull(),
    slot: text("slot").notNull(),
  },
  (table) => [
    uniqueIndex("asset_links_asset_id_kind_resource_id_slot_uq").on(table.assetId, table.kind, table.resourceId, table.slot),
  ],
);

export const votes = pgTable(
  "votes",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    kind: text("kind").notNull(),
    resourceId: bigintString("resource_id").notNull(),
    value: text("value").notNull(),
  },
  (table) => [
    uniqueIndex("votes_user_id_kind_resource_id_uq").on(table.userId, table.kind, table.resourceId),
  ],
);

export const bookmarks = pgTable(
  "bookmarks",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    kind: text("kind").notNull(),
    resourceId: bigintString("resource_id").notNull(),
  },
  (table) => [
    uniqueIndex("bookmarks_user_id_kind_resource_id_uq").on(table.userId, table.kind, table.resourceId),
  ],
);

export const follows = pgTable(
  "follows",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    kind: text("kind").notNull(),
    resourceId: bigintString("resource_id").notNull(),
  },
  (table) => [
    uniqueIndex("follows_user_id_kind_resource_id_uq").on(table.userId, table.kind, table.resourceId),
  ],
);

export const blocks = pgTable(
  "blocks",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    blockedId: bigintString("blocked_id").notNull(),
  },
  (table) => [
    uniqueIndex("blocks_user_id_blocked_id_uq").on(table.userId, table.blockedId),
  ],
);

export const wallets = pgTable(
  "wallets",
  {
    ...baseColumns(),
    userId: bigintString("user_id"),
    balance: bigintString("balance").notNull().default(sql`'0'::bigint`),
    frozen: bigintString("frozen").notNull().default(sql`'0'::bigint`),
    kind: text("kind").notNull(),
  },
);

export const transfers = pgTable(
  "transfers",
  {
    ...baseColumns(),
    idemKey: text("idem_key").notNull(),
    fromId: bigintString("from_id").notNull(),
    toId: bigintString("to_id").notNull(),
    amount: bigintString("amount").notNull(),
    kind: text("kind").notNull(),
    resourceId: bigintString("resource_id"),
    reversesId: bigintString("reverses_id"),
  },
  (table) => [
    uniqueIndex("transfers_idem_key_uq").on(table.idemKey),
  ],
);

export const entries = pgTable(
  "entries",
  {
    ...baseColumns(),
    transferId: bigintString("transfer_id").notNull(),
    walletId: bigintString("wallet_id").notNull(),
    delta: bigintString("delta").notNull(),
  },
  (table) => [
    uniqueIndex("entries_transfer_id_wallet_id_uq").on(table.transferId, table.walletId),
  ],
);

export const reputationEvents = pgTable(
  "reputation_events",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    sourceKey: text("source_key").notNull(),
    delta: integer("delta").notNull(),
    reason: text("reason").notNull(),
  },
  (table) => [
    uniqueIndex("reputation_events_source_key_uq").on(table.sourceKey),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    ...baseColumns(),
    recipientId: bigintString("recipient_id").notNull(),
    eventKey: text("event_key").notNull(),
    kind: text("kind").notNull(),
    target: jsonb("target").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    readAt: timestamp("read_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("notifications_recipient_id_event_key_uq").on(table.recipientId, table.eventKey),
  ],
);

export const announcements = pgTable(
  "announcements",
  {
    ...baseColumns(),
    title: text("title").notNull(),
    bodyMd: text("body_md").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true, mode: "date" }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true, mode: "date" }).notNull(),
    categoryId: bigintString("category_id"),
    status: text("status").notNull(),
  },
);

