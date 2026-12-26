// 域: site（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { sql } from "drizzle-orm";
import { boolean, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const settings = pgTable(
  "settings",
  {
    ...baseColumns(),
    configKey: text("config_key").notNull(),
    value: jsonb("value").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    state: text("state").notNull(),
    editorId: bigintString("editor_id"),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
  },
  (table) => [
    uniqueIndex("settings_config_key_revision_uq").on(table.configKey, table.revision),
  ],
);

export const secrets = pgTable(
  "secrets",
  {
    ...baseColumns(),
    configKey: text("config_key").notNull(),
    keyId: text("key_id").notNull(),
    envelope: text("envelope").notNull(),
  },
  (table) => [
    uniqueIndex("secrets_config_key_uq").on(table.configKey),
  ],
);

export const legalDocuments = pgTable(
  "legal_documents",
  {
    ...baseColumns(),
    slug: text("slug").notNull(),
    locale: text("locale").notNull(),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
    snapshot: jsonb("snapshot").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    checksum: text("checksum").notNull(),
    status: text("status").notNull(),
    effectiveAt: timestamp("effective_at", { withTimezone: true, mode: "date" }),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
    mandatory: boolean("mandatory").notNull().default(false),
  },
  (table) => [
    uniqueIndex("legal_documents_slug_locale_revision_uq").on(table.slug, table.locale, table.revision),
  ],
);

export const consents = pgTable(
  "consents",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    documentId: bigintString("document_id").notNull(),
    action: text("action").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("consents_user_id_document_id_action_uq").on(table.userId, table.documentId, table.action),
  ],
);

export const preferences = pgTable(
  "preferences",
  {
    ...baseColumns(),
    subjectHash: text("subject_hash").notNull(),
    purpose: text("purpose").notNull(),
    allowed: boolean("allowed").notNull().default(false),
    policyVersion: text("policy_version").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("preferences_subject_hash_purpose_uq").on(table.subjectHash, table.purpose),
  ],
);

export const privacyJobs = pgTable(
  "privacy_jobs",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true, mode: "date" }),
    objectKey: text("object_key"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    completedAt: timestamp("completed_at", { withTimezone: true, mode: "date" }),
  },
);

export const erasureReceipts = pgTable(
  "erasure_receipts",
  {
    ...baseColumns(),
    subjectHash: text("subject_hash").notNull(),
    erasedAt: timestamp("erased_at", { withTimezone: true, mode: "date" }).notNull(),
    steps: jsonb("steps").$type<unknown>().notNull().default(sql`'[]'::jsonb`),
  },
  (table) => [
    uniqueIndex("erasure_receipts_subject_hash_uq").on(table.subjectHash),
  ],
);

export const mailJobs = pgTable(
  "mail_jobs",
  {
    ...baseColumns(),
    eventKey: text("event_key").notNull(),
    template: text("template").notNull(),
    recipientHash: text("recipient_hash").notNull(),
    sealedPayload: text("sealed_payload"),
    messageId: text("message_id").notNull(),
    status: text("status").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAt: timestamp("next_at", { withTimezone: true, mode: "date" }),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    leaseUntil: timestamp("lease_until", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("mail_jobs_event_key_uq").on(table.eventKey),
    uniqueIndex("mail_jobs_message_id_uq").on(table.messageId),
  ],
);

export const mailLogs = pgTable(
  "mail_logs",
  {
    ...baseColumns(),
    jobId: bigintString("job_id").notNull(),
    attempt: integer("attempt").notNull(),
    maskedRecipient: text("masked_recipient").notNull(),
    result: text("result").notNull(),
    errorClass: text("error_class"),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
  },
);

export const suppressions = pgTable(
  "suppressions",
  {
    ...baseColumns(),
    recipientHash: text("recipient_hash").notNull(),
    reason: text("reason").notNull(),
    untilAt: timestamp("until_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("suppressions_recipient_hash_uq").on(table.recipientHash),
  ],
);

