// 域: identity（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { sql } from "drizzle-orm";
import { integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const users = pgTable(
  "users",
  {
    ...baseColumns(),
    username: text("username").notNull(),
    email: text("email").notNull(),
    emailKey: text("email_key").notNull(),
    passwordHash: text("password_hash"),
    verifiedAt: timestamp("verified_at", { withTimezone: true, mode: "date" }),
    displayName: text("display_name").notNull(),
    bio: text("bio"),
    avatarId: bigintString("avatar_id"),
    role: text("role").notNull(),
    status: text("status").notNull(),
    authEpoch: integer("auth_epoch").notNull().default(0),
    sandboxUntil: timestamp("sandbox_until", { withTimezone: true, mode: "date" }).notNull(),
    reputation: integer("reputation").notNull().default(0),
    receivedLikes: integer("received_likes").notNull().default(0),
    mailPrefs: jsonb("mail_prefs").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("users_username_uq").on(table.username),
    uniqueIndex("users_email_uq").on(table.email),
    uniqueIndex("users_email_key_uq").on(table.emailKey),
  ],
);

export const identities = pgTable(
  "identities",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    provider: text("provider").notNull(),
    subject: text("subject").notNull(),
    linkedAt: timestamp("linked_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("identities_user_id_provider_uq").on(table.userId, table.provider),
    uniqueIndex("identities_provider_subject_uq").on(table.provider, table.subject),
  ],
);

export const userSessions = pgTable(
  "user_sessions",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    digest: text("digest").notNull(),
    epoch: integer("epoch").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    absoluteAt: timestamp("absolute_at", { withTimezone: true, mode: "date" }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    agentLabel: text("agent_label").notNull(),
    elevatedAt: timestamp("elevated_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("user_sessions_digest_uq").on(table.digest),
  ],
);

export const authChallenges = pgTable(
  "auth_challenges",
  {
    ...baseColumns(),
    digest: text("digest").notNull(),
    kind: text("kind").notNull(),
    userId: bigintString("user_id"),
    browserHash: text("browser_hash"),
    stateHash: text("state_hash"),
    nonceHash: text("nonce_hash"),
    sealedPayload: text("sealed_payload"),
    epoch: integer("epoch"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("auth_challenges_digest_uq").on(table.digest),
  ],
);

export const pendingSignups = pgTable(
  "pending_signups",
  {
    ...baseColumns(),
    digest: text("digest").notNull(),
    emailKey: text("email_key").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true, mode: "date" }),
    provider: text("provider"),
    subject: text("subject"),
    browserHash: text("browser_hash").notNull(),
    inviteId: bigintString("invite_id"),
    bypassEvidence: jsonb("bypass_evidence").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("pending_signups_digest_uq").on(table.digest),
  ],
);

export const mfaFactors = pgTable(
  "mfa_factors",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    sealedSecret: text("sealed_secret").notNull(),
    lastStep: bigintString("last_step").notNull().default(sql`'0'::bigint`),
    enabledAt: timestamp("enabled_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("mfa_factors_user_id_uq").on(table.userId),
  ],
);

export const recoveryCodes = pgTable(
  "recovery_codes",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    digest: text("digest").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("recovery_codes_digest_uq").on(table.digest),
  ],
);

export const moderatorScopes = pgTable(
  "moderator_scopes",
  {
    ...baseColumns(),
    userId: bigintString("user_id").notNull(),
    categoryId: bigintString("category_id").notNull(),
    state: text("state").notNull(),
    permissions: jsonb("permissions").$type<unknown>().notNull().default(sql`'[]'::jsonb`),
    startsAt: timestamp("starts_at", { withTimezone: true, mode: "date" }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true, mode: "date" }).notNull(),
    acceptUntil: timestamp("accept_until", { withTimezone: true, mode: "date" }).notNull(),
    assignedBy: bigintString("assigned_by").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true, mode: "date" }),
    publicNote: text("public_note"),
    reason: text("reason").notNull(),
  },
  (table) => [
    uniqueIndex("moderator_scopes_user_id_category_id_uq").on(table.userId, table.categoryId),
  ],
);

export const rateWindows = pgTable(
  "rate_windows",
  {
    ...baseColumns(),
    bucketHash: text("bucket_hash").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true, mode: "date" }).notNull(),
    count: integer("count").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("rate_windows_bucket_hash_window_start_uq").on(table.bucketHash, table.windowStart),
  ],
);

