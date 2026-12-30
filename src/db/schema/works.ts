// 域: works & reading（RC.4.2 R5 新增，严格对齐 drizzle/0003_rc42_play_and_reading.sql）
import { sql } from "drizzle-orm";
import { boolean, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const topicReadStates = pgTable(
  "topic_read_states",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    topicId: bigintString("topic_id").notNull(),
    lastReadFloor: bigintString("last_read_floor").notNull().default(sql`'0'::bigint`),
    lastReadAt: timestamp("last_read_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("topic_read_states_user_topic_uq").on(table.userId, table.topicId)],
);

export const works = pgTable(
  "works",
  {
    ...baseColumns(),
    topicId: bigintString("topic_id").notNull(),
    kind: text("kind").notNull(),
    currentVersionId: bigintString("current_version_id"),
    displayStatus: text("display_status").notNull().default("draft"),
    featured: boolean("featured").notNull().default(false),
    featuredUntil: timestamp("featured_until", { withTimezone: true, mode: "date" }),
    featuredNote: text("featured_note"),
    disabledReason: text("disabled_reason"),
    disabledAt: timestamp("disabled_at", { withTimezone: true, mode: "date" }),
    disabledBy: bigintString("disabled_by"),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
  },
  (table) => [uniqueIndex("works_topic_id_uq").on(table.topicId)],
);

export const workVersions = pgTable(
  "work_versions",
  {
    ...baseColumns(),
    workId: bigintString("work_id").notNull(),
    label: text("label").notNull(),
    tagline: text("tagline").notNull(),
    changeNote: text("change_note").notNull().default(""),
    ask: text("ask").notNull().default(""),
    privacyNote: text("privacy_note").notNull().default(""),
    runtimeNote: text("runtime_note").notNull().default(""),
    delivery: text("delivery").notNull(),
    moduleKey: text("module_key"),
    externalUrl: text("external_url"),
    externalHostAscii: text("external_host_ascii"),
    externalRequiresLogin: boolean("external_requires_login").notNull().default(false),
    externalVerifiedAt: timestamp("external_verified_at", { withTimezone: true, mode: "date" }),
    externalExpiresAt: timestamp("external_expires_at", { withTimezone: true, mode: "date" }),
    externalReputationStatus: text("external_reputation_status").notNull().default("unverified_local_only"),
    manifest: jsonb("manifest").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    mediaAssetIds: jsonb("media_asset_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    coverAssetId: bigintString("cover_asset_id"),
    coverAlt: text("cover_alt").notNull().default(""),
    reviewState: text("review_state").notNull().default("draft"),
    reviewReason: text("review_reason"),
    reviewerId: bigintString("reviewer_id"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "date" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    revokedReason: text("revoked_reason"),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
    createdBy: bigintString("created_by").notNull(),
    rightsConfirmed: boolean("rights_confirmed").notNull().default(false),
  },
  (table) => [
    uniqueIndex("work_versions_work_label_uq").on(table.workId, table.label),
    uniqueIndex("work_versions_work_id_id_uq").on(table.workId, table.id),
  ],
);

export const workMediaAssets = pgTable(
  "work_media_assets",
  {
    ...baseColumns(),
    ownerId: bigintString("owner_id").notNull(),
    workId: bigintString("work_id"),
    purpose: text("purpose").notNull().default("cover"),
    originalFilename: text("original_filename").notNull(),
    declaredMime: text("declared_mime").notNull(),
    detectedMime: text("detected_mime"),
    quarantineKey: text("quarantine_key").notNull(),
    derivedKey: text("derived_key"),
    bytes: bigintString("bytes").notNull(),
    derivedBytes: bigintString("derived_bytes"),
    width: integer("width"),
    height: integer("height"),
    digest: text("digest").notNull(),
    derivedDigest: text("derived_digest"),
    alt: text("alt").notNull().default(""),
    status: text("status").notNull().default("pending_scan"),
    scanEngine: text("scan_engine"),
    scanDbUpdatedAt: timestamp("scan_db_updated_at", { withTimezone: true, mode: "date" }),
    scannedAt: timestamp("scanned_at", { withTimezone: true, mode: "date" }),
    scanResult: text("scan_result"),
    failureCategory: text("failure_category"),
    failureReason: text("failure_reason"),
    retryCount: integer("retry_count").notNull().default(0),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true, mode: "date" }),
    reviewState: text("review_state").notNull().default("pending"),
    reviewerId: bigintString("reviewer_id"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "date" }),
    blockedDigest: boolean("blocked_digest").notNull().default(false),
  },
  (table) => [uniqueIndex("work_media_quarantine_key_uq").on(table.quarantineKey)],
);

export const commentExperiences = pgTable(
  "comment_experiences",
  {
    ...baseColumns(),
    commentId: bigintString("comment_id").notNull(),
    workId: bigintString("work_id").notNull(),
    workVersionId: bigintString("work_version_id").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    kind: text("kind").notNull(),
    summaryText: text("summary_text").notNull(),
    values: jsonb("values").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    selfReported: boolean("self_reported").notNull().default(true),
  },
  (table) => [uniqueIndex("comment_experiences_comment_id_uq").on(table.commentId)],
);

export const workFeedbacks = pgTable(
  "work_feedbacks",
  {
    ...baseColumns(),
    workId: bigintString("work_id").notNull(),
    commentId: bigintString("comment_id").notNull(),
    originVersionId: bigintString("origin_version_id"),
    authorState: text("author_state").notNull(),
    authorNote: text("author_note").notNull().default(""),
    decidedBy: bigintString("decided_by").notNull(),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
  },
  (table) => [uniqueIndex("work_feedbacks_work_comment_uq").on(table.workId, table.commentId)],
);

export const feedbackReleases = pgTable(
  "feedback_releases",
  {
    ...baseColumns(),
    feedbackId: bigintString("feedback_id").notNull(),
    workVersionId: bigintString("work_version_id").notNull(),
    releaseNote: text("release_note").notNull().default(""),
    reviewerResult: text("reviewer_result"),
    reviewerNote: text("reviewer_note"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "date" }),
    reviewedBy: bigintString("reviewed_by"),
  },
  (table) => [uniqueIndex("feedback_releases_feedback_version_uq").on(table.feedbackId, table.workVersionId)],
);

export const workModuleControls = pgTable(
  "work_module_controls",
  {
    ...baseColumns(),
    scope: text("scope").notNull(),
    targetKey: text("target_key").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    reason: text("reason").notNull().default(""),
    updatedBy: bigintString("updated_by"),
  },
  (table) => [uniqueIndex("work_module_controls_scope_key_uq").on(table.scope, table.targetKey)],
);
