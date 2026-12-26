-- OpenForum v1.2 — 0000_init.sql
-- 全量 11 域 / 85 张逻辑表 / 909 字段定义（严格对照 contracts/model.def 与 contracts/data-dictionary.csv）
-- 所有跨表外键、循环延迟外键、CHECK、部分唯一索引、高频索引与触发器见 0001_constraints_and_triggers.sql。

-- ============================================================================
-- domain: identity
-- ============================================================================

CREATE TABLE "users" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "username" text NOT NULL,
  "email" text NOT NULL,
  "email_key" text NOT NULL,
  "password_hash" text,
  "verified_at" timestamptz,
  "display_name" text NOT NULL,
  "bio" text,
  "avatar_id" bigint,
  "role" text NOT NULL,
  "status" text NOT NULL,
  "auth_epoch" integer NOT NULL DEFAULT 0,
  "sandbox_until" timestamptz NOT NULL,
  "reputation" integer NOT NULL DEFAULT 0,
  "received_likes" integer NOT NULL DEFAULT 0,
  "mail_prefs" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "deleted_at" timestamptz,
  CONSTRAINT "users_username_uq" UNIQUE ("username"),
  CONSTRAINT "users_email_uq" UNIQUE ("email"),
  CONSTRAINT "users_email_key_uq" UNIQUE ("email_key")
);

CREATE TABLE "identities" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "provider" text NOT NULL,
  "subject" text NOT NULL,
  "linked_at" timestamptz NOT NULL,
  CONSTRAINT "identities_user_id_provider_uq" UNIQUE ("user_id", "provider"),
  CONSTRAINT "identities_provider_subject_uq" UNIQUE ("provider", "subject")
);

CREATE TABLE "user_sessions" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "digest" text NOT NULL,
  "epoch" integer NOT NULL,
  "seen_at" timestamptz NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "absolute_at" timestamptz NOT NULL,
  "revoked_at" timestamptz,
  "agent_label" text NOT NULL,
  "elevated_at" timestamptz,
  CONSTRAINT "user_sessions_digest_uq" UNIQUE ("digest")
);

CREATE TABLE "auth_challenges" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "digest" text NOT NULL,
  "kind" text NOT NULL,
  "user_id" bigint,
  "browser_hash" text,
  "state_hash" text,
  "nonce_hash" text,
  "sealed_payload" text,
  "epoch" integer,
  "expires_at" timestamptz NOT NULL,
  "consumed_at" timestamptz,
  CONSTRAINT "auth_challenges_digest_uq" UNIQUE ("digest")
);

CREATE TABLE "pending_signups" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "digest" text NOT NULL,
  "email_key" text NOT NULL,
  "verified_at" timestamptz,
  "provider" text,
  "subject" text,
  "browser_hash" text NOT NULL,
  "invite_id" bigint,
  "bypass_evidence" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "expires_at" timestamptz NOT NULL,
  "consumed_at" timestamptz,
  CONSTRAINT "pending_signups_digest_uq" UNIQUE ("digest")
);

CREATE TABLE "mfa_factors" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "sealed_secret" text NOT NULL,
  "last_step" bigint NOT NULL DEFAULT 0,
  "enabled_at" timestamptz,
  CONSTRAINT "mfa_factors_user_id_uq" UNIQUE ("user_id")
);

CREATE TABLE "recovery_codes" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "digest" text NOT NULL,
  "used_at" timestamptz,
  CONSTRAINT "recovery_codes_digest_uq" UNIQUE ("digest")
);

CREATE TABLE "moderator_scopes" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "category_id" bigint NOT NULL,
  "state" text NOT NULL,
  "permissions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "starts_at" timestamptz NOT NULL,
  "ends_at" timestamptz NOT NULL,
  "accept_until" timestamptz NOT NULL,
  "assigned_by" bigint NOT NULL,
  "accepted_at" timestamptz,
  "public_note" text,
  "reason" text NOT NULL,
  CONSTRAINT "moderator_scopes_user_id_category_id_uq" UNIQUE ("user_id", "category_id")
);

CREATE TABLE "rate_windows" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "bucket_hash" text NOT NULL,
  "window_start" timestamptz NOT NULL,
  "count" integer NOT NULL DEFAULT 0,
  "expires_at" timestamptz NOT NULL,
  CONSTRAINT "rate_windows_bucket_hash_window_start_uq" UNIQUE ("bucket_hash", "window_start")
);

-- ============================================================================
-- domain: onboarding
-- ============================================================================

CREATE TABLE "invites" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "code_hash" text NOT NULL,
  "creator_id" bigint NOT NULL,
  "status" text NOT NULL,
  "max_uses" integer NOT NULL DEFAULT 1,
  "used_count" integer NOT NULL DEFAULT 0,
  "email_hash" text,
  "expires_at" timestamptz NOT NULL,
  "batch_id" text,
  CONSTRAINT "invites_code_hash_uq" UNIQUE ("code_hash")
);

CREATE TABLE "redemptions" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "invite_id" bigint NOT NULL,
  "user_id" bigint NOT NULL,
  "inviter_id" bigint NOT NULL,
  "redeemed_at" timestamptz NOT NULL,
  CONSTRAINT "redemptions_user_id_uq" UNIQUE ("user_id")
);

CREATE TABLE "invite_quotas" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "month_key" text NOT NULL,
  "issued" integer NOT NULL DEFAULT 0,
  CONSTRAINT "invite_quotas_user_id_month_key_uq" UNIQUE ("user_id", "month_key")
);

CREATE TABLE "waitlist" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "email_key" text NOT NULL,
  "reason" text NOT NULL,
  "status" text NOT NULL,
  "verified_at" timestamptz,
  "reviewer_id" bigint,
  "reviewed_at" timestamptz,
  "invite_id" bigint,
  CONSTRAINT "waitlist_email_key_uq" UNIQUE ("email_key")
);

CREATE TABLE "badges" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "icon" text NOT NULL,
  "color" text NOT NULL,
  "priority" integer NOT NULL DEFAULT 0,
  "system" boolean NOT NULL DEFAULT false,
  CONSTRAINT "badges_slug_uq" UNIQUE ("slug")
);

CREATE TABLE "user_badges" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "badge_id" bigint NOT NULL,
  "reason" text NOT NULL,
  "granted_at" timestamptz NOT NULL,
  "revoked_at" timestamptz,
  CONSTRAINT "user_badges_user_id_badge_id_uq" UNIQUE ("user_id", "badge_id")
);

-- ============================================================================
-- domain: content
-- ============================================================================

CREATE TABLE "categories" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "description" text NOT NULL,
  "icon" text NOT NULL,
  "color" text NOT NULL,
  "position" integer NOT NULL DEFAULT 0,
  "is_qa" boolean NOT NULL DEFAULT false,
  "status" text NOT NULL,
  CONSTRAINT "categories_slug_uq" UNIQUE ("slug")
);

CREATE TABLE "tags" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "usage" integer NOT NULL DEFAULT 0,
  "status" text NOT NULL,
  CONSTRAINT "tags_slug_uq" UNIQUE ("slug")
);

CREATE TABLE "aliases" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "kind" text NOT NULL,
  "slug" text NOT NULL,
  "canonical_slug" text NOT NULL,
  CONSTRAINT "aliases_kind_slug_uq" UNIQUE ("kind", "slug")
);

CREATE TABLE "tag_suggestions" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "label" text NOT NULL,
  "status" text NOT NULL
);

CREATE TABLE "topics" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "category_id" bigint NOT NULL,
  "author_id" bigint NOT NULL,
  "title" text NOT NULL,
  "body_md" text NOT NULL,
  "body_html" text NOT NULL,
  "toc" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "kind" text NOT NULL,
  "status" text NOT NULL,
  "locked" boolean NOT NULL DEFAULT false,
  "featured" boolean NOT NULL DEFAULT false,
  "pin_scope" text,
  "pin_until" timestamptz,
  "ai_assisted" boolean NOT NULL DEFAULT false,
  "accepted_id" bigint,
  "recommended_id" bigint,
  "locked_until" timestamptz,
  "last_floor" bigint NOT NULL DEFAULT 0,
  "reply_count" bigint NOT NULL DEFAULT 0,
  "last_visible_floor" bigint,
  "last_bump_at" timestamptz,
  "published_at" timestamptz,
  "views" bigint NOT NULL DEFAULT 0,
  "likes" bigint NOT NULL DEFAULT 0,
  "dislikes" bigint NOT NULL DEFAULT 0,
  "awards" bigint NOT NULL DEFAULT 0,
  "demoted" boolean NOT NULL DEFAULT false
);

CREATE TABLE "topic_tags" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "topic_id" bigint NOT NULL,
  "tag_id" bigint NOT NULL,
  CONSTRAINT "topic_tags_topic_id_tag_id_uq" UNIQUE ("topic_id", "tag_id")
);

CREATE TABLE "comments" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "topic_id" bigint NOT NULL,
  "author_id" bigint NOT NULL,
  "floor" bigint,
  "parent_id" bigint,
  "body_md" text NOT NULL,
  "body_html" text NOT NULL,
  "status" text NOT NULL,
  "collapsed" boolean NOT NULL DEFAULT false,
  "demoted" boolean NOT NULL DEFAULT false,
  "ai_assisted" boolean NOT NULL DEFAULT false,
  "likes" bigint NOT NULL DEFAULT 0,
  "dislikes" bigint NOT NULL DEFAULT 0,
  "awards" bigint NOT NULL DEFAULT 0,
  "hot_score" numeric(16,2) NOT NULL DEFAULT 0.00,
  "activity_phrase" boolean NOT NULL DEFAULT false,
  "published_at" timestamptz,
  CONSTRAINT "comments_topic_id_floor_uq" UNIQUE ("topic_id", "floor"),
  CONSTRAINT "comments_topic_id_id_uq" UNIQUE ("topic_id", "id")
);

CREATE TABLE "revisions" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "topic_id" bigint,
  "comment_id" bigint,
  "author_id" bigint NOT NULL,
  "base_version" bigint NOT NULL,
  "snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "status" text NOT NULL,
  "reviewed_by" bigint
);

CREATE TABLE "drafts" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "context" text NOT NULL,
  "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "expires_at" timestamptz NOT NULL,
  CONSTRAINT "drafts_user_id_context_uq" UNIQUE ("user_id", "context")
);

CREATE TABLE "assets" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "owner_id" bigint NOT NULL,
  "object_key" text NOT NULL,
  "mime" text NOT NULL,
  "bytes" bigint NOT NULL,
  "width" integer NOT NULL,
  "height" integer NOT NULL,
  "digest" text NOT NULL,
  "status" text NOT NULL,
  "alt" text,
  CONSTRAINT "assets_object_key_uq" UNIQUE ("object_key")
);

CREATE TABLE "asset_links" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "asset_id" bigint NOT NULL,
  "kind" text NOT NULL,
  "resource_id" bigint NOT NULL,
  "slot" text NOT NULL,
  CONSTRAINT "asset_links_asset_id_kind_resource_id_slot_uq" UNIQUE ("asset_id", "kind", "resource_id", "slot")
);

CREATE TABLE "votes" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "kind" text NOT NULL,
  "resource_id" bigint NOT NULL,
  "value" text NOT NULL,
  CONSTRAINT "votes_user_id_kind_resource_id_uq" UNIQUE ("user_id", "kind", "resource_id")
);

CREATE TABLE "bookmarks" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "kind" text NOT NULL,
  "resource_id" bigint NOT NULL,
  CONSTRAINT "bookmarks_user_id_kind_resource_id_uq" UNIQUE ("user_id", "kind", "resource_id")
);

CREATE TABLE "follows" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "kind" text NOT NULL,
  "resource_id" bigint NOT NULL,
  CONSTRAINT "follows_user_id_kind_resource_id_uq" UNIQUE ("user_id", "kind", "resource_id")
);

CREATE TABLE "blocks" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "blocked_id" bigint NOT NULL,
  CONSTRAINT "blocks_user_id_blocked_id_uq" UNIQUE ("user_id", "blocked_id")
);

CREATE TABLE "wallets" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint,
  "balance" bigint NOT NULL DEFAULT 0,
  "frozen" bigint NOT NULL DEFAULT 0,
  "kind" text NOT NULL
);

CREATE TABLE "transfers" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "idem_key" text NOT NULL,
  "from_id" bigint NOT NULL,
  "to_id" bigint NOT NULL,
  "amount" bigint NOT NULL,
  "kind" text NOT NULL,
  "resource_id" bigint,
  "reverses_id" bigint,
  CONSTRAINT "transfers_idem_key_uq" UNIQUE ("idem_key")
);

CREATE TABLE "entries" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "transfer_id" bigint NOT NULL,
  "wallet_id" bigint NOT NULL,
  "delta" bigint NOT NULL,
  CONSTRAINT "entries_transfer_id_wallet_id_uq" UNIQUE ("transfer_id", "wallet_id")
);

CREATE TABLE "reputation_events" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "source_key" text NOT NULL,
  "delta" integer NOT NULL,
  "reason" text NOT NULL,
  CONSTRAINT "reputation_events_source_key_uq" UNIQUE ("source_key")
);

CREATE TABLE "notifications" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "recipient_id" bigint NOT NULL,
  "event_key" text NOT NULL,
  "kind" text NOT NULL,
  "target" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "read_at" timestamptz,
  CONSTRAINT "notifications_recipient_id_event_key_uq" UNIQUE ("recipient_id", "event_key")
);

CREATE TABLE "announcements" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "title" text NOT NULL,
  "body_md" text NOT NULL,
  "starts_at" timestamptz NOT NULL,
  "ends_at" timestamptz NOT NULL,
  "category_id" bigint,
  "status" text NOT NULL
);

-- ============================================================================
-- domain: moderation
-- ============================================================================

CREATE TABLE "risk_signals" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "kind" text NOT NULL,
  "resource_id" bigint NOT NULL,
  "rule_version" text NOT NULL,
  "scores" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "reasons" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "fingerprint" text,
  "expires_at" timestamptz NOT NULL,
  "decision" text NOT NULL
);

CREATE TABLE "cases" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "kind" text NOT NULL,
  "resource_id" bigint NOT NULL,
  "category_id" bigint,
  "assignee_id" bigint,
  "lease_until" timestamptz,
  "status" text NOT NULL,
  "priority" integer NOT NULL DEFAULT 0,
  "decision" text,
  "reason" text,
  "decided_at" timestamptz
);

CREATE TABLE "reports" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "case_id" bigint NOT NULL,
  "reporter_id" bigint NOT NULL,
  "reason" text NOT NULL,
  "detail" text,
  "eligible" boolean NOT NULL DEFAULT false,
  CONSTRAINT "reports_case_id_reporter_id_uq" UNIQUE ("case_id", "reporter_id")
);

CREATE TABLE "appeals" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "case_id" bigint NOT NULL,
  "appellant_id" bigint NOT NULL,
  "statement" text NOT NULL,
  "status" text NOT NULL,
  "reviewer_id" bigint,
  "result" text,
  CONSTRAINT "appeals_case_id_uq" UNIQUE ("case_id")
);

CREATE TABLE "restrictions" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "case_id" bigint NOT NULL,
  "category_id" bigint,
  "kind" text NOT NULL,
  "starts_at" timestamptz NOT NULL,
  "ends_at" timestamptz,
  "revoked_at" timestamptz
);

CREATE TABLE "rulings" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "case_id" bigint NOT NULL,
  "public_summary" text NOT NULL,
  "status" text NOT NULL,
  "published_at" timestamptz,
  CONSTRAINT "rulings_case_id_uq" UNIQUE ("case_id")
);

-- ============================================================================
-- domain: site
-- ============================================================================

CREATE TABLE "settings" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "config_key" text NOT NULL,
  "value" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "state" text NOT NULL,
  "editor_id" bigint,
  "revision" bigint NOT NULL DEFAULT 1,
  CONSTRAINT "settings_config_key_revision_uq" UNIQUE ("config_key", "revision")
);

CREATE TABLE "secrets" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "config_key" text NOT NULL,
  "key_id" text NOT NULL,
  "envelope" text NOT NULL,
  CONSTRAINT "secrets_config_key_uq" UNIQUE ("config_key")
);

CREATE TABLE "legal_documents" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "slug" text NOT NULL,
  "locale" text NOT NULL,
  "revision" bigint NOT NULL DEFAULT 1,
  "snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "checksum" text NOT NULL,
  "status" text NOT NULL,
  "effective_at" timestamptz,
  "published_at" timestamptz,
  "mandatory" boolean NOT NULL DEFAULT false,
  CONSTRAINT "legal_documents_slug_locale_revision_uq" UNIQUE ("slug", "locale", "revision")
);

CREATE TABLE "consents" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "document_id" bigint NOT NULL,
  "action" text NOT NULL,
  "occurred_at" timestamptz NOT NULL,
  CONSTRAINT "consents_user_id_document_id_action_uq" UNIQUE ("user_id", "document_id", "action")
);

CREATE TABLE "preferences" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "subject_hash" text NOT NULL,
  "purpose" text NOT NULL,
  "allowed" boolean NOT NULL DEFAULT false,
  "policy_version" text NOT NULL,
  "changed_at" timestamptz NOT NULL,
  CONSTRAINT "preferences_subject_hash_purpose_uq" UNIQUE ("subject_hash", "purpose")
);

CREATE TABLE "privacy_jobs" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "kind" text NOT NULL,
  "status" text NOT NULL,
  "due_at" timestamptz,
  "object_key" text,
  "expires_at" timestamptz,
  "completed_at" timestamptz
);

CREATE TABLE "erasure_receipts" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "subject_hash" text NOT NULL,
  "erased_at" timestamptz NOT NULL,
  "steps" jsonb NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT "erasure_receipts_subject_hash_uq" UNIQUE ("subject_hash")
);

CREATE TABLE "mail_jobs" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "event_key" text NOT NULL,
  "template" text NOT NULL,
  "recipient_hash" text NOT NULL,
  "sealed_payload" text,
  "message_id" text NOT NULL,
  "status" text NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "next_at" timestamptz,
  "expires_at" timestamptz,
  "lease_until" timestamptz,
  CONSTRAINT "mail_jobs_event_key_uq" UNIQUE ("event_key"),
  CONSTRAINT "mail_jobs_message_id_uq" UNIQUE ("message_id")
);

CREATE TABLE "mail_logs" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "job_id" bigint NOT NULL,
  "attempt" integer NOT NULL,
  "masked_recipient" text NOT NULL,
  "result" text NOT NULL,
  "error_class" text,
  "sent_at" timestamptz
);

CREATE TABLE "suppressions" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "recipient_hash" text NOT NULL,
  "reason" text NOT NULL,
  "until_at" timestamptz,
  CONSTRAINT "suppressions_recipient_hash_uq" UNIQUE ("recipient_hash")
);

-- ============================================================================
-- domain: platform
-- ============================================================================

CREATE TABLE "idempotency" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "scope" text NOT NULL,
  "idem_key" text NOT NULL,
  "request_hash" text NOT NULL,
  "result_ref" text NOT NULL,
  "status" text NOT NULL,
  "expires_at" timestamptz NOT NULL,
  CONSTRAINT "idempotency_scope_idem_key_uq" UNIQUE ("scope", "idem_key")
);

CREATE TABLE "outbox" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "event_key" text NOT NULL,
  "kind" text NOT NULL,
  "aggregate_id" bigint NOT NULL,
  "revision" bigint NOT NULL DEFAULT 1,
  "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "state" text NOT NULL,
  "lease_until" timestamptz,
  "attempts" integer NOT NULL DEFAULT 0,
  "next_at" timestamptz NOT NULL,
  CONSTRAINT "outbox_event_key_uq" UNIQUE ("event_key")
);

CREATE TABLE "deliveries" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "event_id" bigint NOT NULL,
  "consumer" text NOT NULL,
  "finished_at" timestamptz NOT NULL,
  CONSTRAINT "deliveries_event_id_consumer_uq" UNIQUE ("event_id", "consumer")
);

CREATE TABLE "audit" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "actor_id" bigint,
  "action" text NOT NULL,
  "target" text NOT NULL,
  "reason" text,
  "masked_diff" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "request_id" text NOT NULL,
  "result" text NOT NULL
);

CREATE TABLE "releases" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "version_tag" text NOT NULL,
  "digest" text NOT NULL,
  "manifest" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "state" text NOT NULL,
  "initiated_by" bigint NOT NULL,
  "backup_ref" text,
  "started_at" timestamptz,
  "finished_at" timestamptz
);

CREATE TABLE "release_events" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "release_id" bigint NOT NULL,
  "seq" bigint NOT NULL,
  "stage" text NOT NULL,
  "percent" integer NOT NULL DEFAULT 0,
  "message" text NOT NULL,
  CONSTRAINT "release_events_release_id_seq_uq" UNIQUE ("release_id", "seq")
);

-- ============================================================================
-- domain: growth
-- ============================================================================

CREATE TABLE "level_rules" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "revision" bigint NOT NULL DEFAULT 1,
  "level" integer NOT NULL,
  "name" text NOT NULL,
  "min_xp" bigint NOT NULL,
  "benefits" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "icon" text NOT NULL,
  "color" text NOT NULL,
  CONSTRAINT "level_rules_revision_level_uq" UNIQUE ("revision", "level"),
  CONSTRAINT "level_rules_revision_min_xp_uq" UNIQUE ("revision", "min_xp")
);

CREATE TABLE "growth_accounts" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "xp" bigint NOT NULL DEFAULT 0,
  "level" integer NOT NULL,
  "rules_revision" bigint NOT NULL DEFAULT 1,
  "actual_total" bigint NOT NULL DEFAULT 0,
  "actual_streak" integer NOT NULL DEFAULT 0,
  "display_streak" integer NOT NULL DEFAULT 0,
  "longest" integer NOT NULL DEFAULT 0,
  "last_day" date,
  "show_level" boolean NOT NULL DEFAULT false,
  "join_ranking" boolean NOT NULL DEFAULT false,
  "signature" text,
  "pins" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "frame" text,
  CONSTRAINT "growth_accounts_user_id_uq" UNIQUE ("user_id")
);

CREATE TABLE "xp_entries" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "source_key" text NOT NULL,
  "kind" text NOT NULL,
  "delta" integer NOT NULL,
  "day" date NOT NULL,
  "reason" text NOT NULL,
  "revision" bigint NOT NULL DEFAULT 1,
  "previous_id" bigint,
  "case_id" bigint,
  CONSTRAINT "xp_entries_user_id_source_key_uq" UNIQUE ("user_id", "source_key")
);

CREATE TABLE "checkins" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "day" date NOT NULL,
  "kind" text NOT NULL,
  "action_month" text NOT NULL,
  "outcome" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "rules_revision" bigint NOT NULL DEFAULT 1,
  CONSTRAINT "checkins_user_id_day_uq" UNIQUE ("user_id", "day")
);

CREATE TABLE "task_definitions" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "slug" text NOT NULL,
  "revision" bigint NOT NULL DEFAULT 1,
  "title" text NOT NULL,
  "period_type" text NOT NULL,
  "event" text NOT NULL,
  "target" integer NOT NULL,
  "xp" integer NOT NULL DEFAULT 0,
  "badge_id" bigint,
  "starts_at" timestamptz NOT NULL,
  "ends_at" timestamptz,
  "state" text NOT NULL,
  CONSTRAINT "task_definitions_slug_revision_uq" UNIQUE ("slug", "revision")
);

CREATE TABLE "task_instances" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "definition_id" bigint NOT NULL,
  "task_key" text NOT NULL,
  "period" text NOT NULL,
  "progress" integer NOT NULL DEFAULT 0,
  "snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "state" text NOT NULL,
  "claimed_at" timestamptz,
  "expires_at" timestamptz,
  CONSTRAINT "task_instances_user_id_task_key_period_uq" UNIQUE ("user_id", "task_key", "period")
);

CREATE TABLE "progress_events" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "instance_id" bigint NOT NULL,
  "event_key" text NOT NULL,
  "delta" integer NOT NULL,
  CONSTRAINT "progress_events_instance_id_event_key_uq" UNIQUE ("instance_id", "event_key")
);

CREATE TABLE "badge_sources" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "badge_id" bigint NOT NULL,
  "source_key" text NOT NULL,
  "revoked_at" timestamptz,
  CONSTRAINT "badge_sources_user_id_badge_id_source_key_uq" UNIQUE ("user_id", "badge_id", "source_key")
);

CREATE TABLE "rank_rows" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "board" text NOT NULL,
  "period" text NOT NULL,
  "start_day" date NOT NULL,
  "revision" bigint NOT NULL DEFAULT 1,
  "user_id" bigint NOT NULL,
  "score" bigint NOT NULL,
  "reached_at" timestamptz NOT NULL,
  "rank" integer NOT NULL,
  CONSTRAINT "rank_rows_board_period_start_day_revision_user_id_uq" UNIQUE ("board", "period", "start_day", "revision", "user_id")
);

-- ============================================================================
-- domain: giveaways
-- ============================================================================

CREATE TABLE "giveaways" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "owner_id" bigint NOT NULL,
  "reviewer_id" bigint,
  "topic_id" bigint,
  "official" boolean NOT NULL DEFAULT false,
  "entry_mode" text NOT NULL,
  "allow_op" boolean NOT NULL DEFAULT false,
  "result_visibility" text NOT NULL,
  "title" text NOT NULL,
  "description" text NOT NULL,
  "starts_at" timestamptz NOT NULL,
  "closes_at" timestamptz NOT NULL,
  "draw_at" timestamptz NOT NULL,
  "rules_revision" bigint NOT NULL DEFAULT 1,
  "rules_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "max_entries" integer NOT NULL,
  "minimum" integer NOT NULL DEFAULT 0,
  "state" text NOT NULL,
  "reason" text
);

CREATE TABLE "giveaway_entries" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "giveaway_id" bigint NOT NULL,
  "user_id" bigint NOT NULL,
  "ticket" text NOT NULL,
  "source_comment_id" bigint,
  "source_version" bigint,
  "entered_at" timestamptz NOT NULL,
  "rules_revision" bigint NOT NULL DEFAULT 1,
  "accepted_at" timestamptz NOT NULL,
  "state" text NOT NULL,
  "eligible" boolean NOT NULL DEFAULT false,
  "reason" text,
  CONSTRAINT "giveaway_entries_ticket_uq" UNIQUE ("ticket"),
  CONSTRAINT "giveaway_entries_giveaway_id_user_id_uq" UNIQUE ("giveaway_id", "user_id"),
  CONSTRAINT "giveaway_entries_giveaway_id_id_uq" UNIQUE ("giveaway_id", "id")
);

CREATE TABLE "prize_units" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "giveaway_id" bigint NOT NULL,
  "ordinal" integer NOT NULL,
  "kind" text NOT NULL,
  "label" text NOT NULL,
  "badge_id" bigint,
  "digital_digest" text,
  "sealed_code" text,
  "state" text NOT NULL,
  CONSTRAINT "prize_units_giveaway_id_ordinal_uq" UNIQUE ("giveaway_id", "ordinal"),
  CONSTRAINT "prize_units_giveaway_id_id_uq" UNIQUE ("giveaway_id", "id")
);

CREATE TABLE "draws" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "giveaway_id" bigint NOT NULL,
  "snapshot_id" bigint NOT NULL,
  "rules_revision" bigint NOT NULL DEFAULT 1,
  "frozen_at" timestamptz NOT NULL,
  "eligible_count" integer NOT NULL DEFAULT 0,
  "state" text NOT NULL,
  "committed_at" timestamptz,
  "next_position" integer NOT NULL DEFAULT 0,
  CONSTRAINT "draws_giveaway_id_uq" UNIQUE ("giveaway_id"),
  CONSTRAINT "draws_snapshot_id_uq" UNIQUE ("snapshot_id")
);

CREATE TABLE "draw_order" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "giveaway_id" bigint NOT NULL,
  "entry_id" bigint NOT NULL,
  "position" integer NOT NULL DEFAULT 0,
  CONSTRAINT "draw_order_giveaway_id_entry_id_uq" UNIQUE ("giveaway_id", "entry_id"),
  CONSTRAINT "draw_order_giveaway_id_position_uq" UNIQUE ("giveaway_id", "position")
);

CREATE TABLE "awards" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "giveaway_id" bigint NOT NULL,
  "unit_id" bigint NOT NULL,
  "entry_id" bigint NOT NULL,
  "round" integer NOT NULL,
  "status" text NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "claimed_at" timestamptz,
  "delivered_at" timestamptz,
  CONSTRAINT "awards_giveaway_id_entry_id_uq" UNIQUE ("giveaway_id", "entry_id"),
  CONSTRAINT "awards_unit_id_round_uq" UNIQUE ("unit_id", "round")
);

CREATE TABLE "fulfilments" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "award_id" bigint NOT NULL,
  "sealed_contact" text,
  "sealed_tracking" text,
  "handled_by" bigint,
  "purge_at" timestamptz,
  "status" text NOT NULL,
  CONSTRAINT "fulfilments_award_id_uq" UNIQUE ("award_id")
);

-- ============================================================================
-- domain: outbound
-- ============================================================================

CREATE TABLE "outbound_links" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "ref" text NOT NULL,
  "source_type" text NOT NULL,
  "source_id" bigint,
  "source_version" bigint,
  "sealed_url" text NOT NULL,
  "host_ascii" text NOT NULL,
  "expires_at" timestamptz,
  "state" text NOT NULL,
  CONSTRAINT "outbound_links_ref_uq" UNIQUE ("ref")
);

CREATE TABLE "domain_rules" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "host_ascii" text NOT NULL,
  "include_subdomains" boolean NOT NULL DEFAULT false,
  "revision" bigint NOT NULL DEFAULT 1,
  "action" text NOT NULL,
  "reason" text NOT NULL,
  "expires_at" timestamptz,
  "status" text NOT NULL,
  "editor_id" bigint NOT NULL,
  CONSTRAINT "domain_rules_host_ascii_include_subdomains_revision_uq" UNIQUE ("host_ascii", "include_subdomains", "revision")
);

CREATE TABLE "link_totals" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "day" date NOT NULL,
  "decision" text NOT NULL,
  "total" bigint NOT NULL DEFAULT 0,
  CONSTRAINT "link_totals_day_decision_uq" UNIQUE ("day", "decision")
);

-- ============================================================================
-- domain: topic_roles
-- ============================================================================

CREATE TABLE "moderator_history" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "scope_id" bigint NOT NULL,
  "action" text NOT NULL,
  "actor_id" bigint NOT NULL,
  "prior" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "current" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "reason" text NOT NULL
);

CREATE TABLE "topic_updates" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "topic_id" bigint NOT NULL,
  "author_id" bigint NOT NULL,
  "body_md" text NOT NULL,
  "body_html" text NOT NULL,
  "status" text NOT NULL,
  "published_at" timestamptz
);

CREATE TABLE "topic_requests" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "topic_id" bigint NOT NULL,
  "author_id" bigint NOT NULL,
  "kind" text NOT NULL,
  "target_category_id" bigint,
  "status" text NOT NULL,
  "reason" text NOT NULL,
  "case_id" bigint,
  "reviewer_id" bigint,
  "decision_reason" text
);

-- ============================================================================
-- domain: reply_entries
-- ============================================================================

CREATE TABLE "topic_permissions" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "giveaway_id" bigint NOT NULL,
  "topic_id" bigint NOT NULL,
  "author_id" bigint NOT NULL,
  "rules_revision" bigint NOT NULL DEFAULT 1,
  "decision" text NOT NULL,
  "responded_at" timestamptz,
  CONSTRAINT "topic_permissions_giveaway_id_rules_revision_uq" UNIQUE ("giveaway_id", "rules_revision")
);

CREATE TABLE "entry_intents" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "giveaway_id" bigint NOT NULL,
  "comment_id" bigint NOT NULL,
  "user_id" bigint NOT NULL,
  "rules_revision" bigint NOT NULL DEFAULT 1,
  "status" text NOT NULL,
  "accepted_at" timestamptz NOT NULL,
  "eligible_at" timestamptz,
  "reason" text,
  CONSTRAINT "entry_intents_giveaway_id_comment_id_uq" UNIQUE ("giveaway_id", "comment_id")
);

CREATE TABLE "entry_events" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "giveaway_id" bigint NOT NULL,
  "user_id" bigint NOT NULL,
  "comment_id" bigint,
  "comment_version" bigint,
  "event_key" text NOT NULL,
  "state" text NOT NULL,
  "reason" text,
  "occurred_at" timestamptz NOT NULL,
  CONSTRAINT "entry_events_event_key_uq" UNIQUE ("event_key")
);

CREATE TABLE "giveaway_snapshots" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "giveaway_id" bigint NOT NULL,
  "revision" bigint NOT NULL DEFAULT 1,
  "cutoff_at" timestamptz NOT NULL,
  "status" text NOT NULL,
  "reason" text,
  CONSTRAINT "giveaway_snapshots_giveaway_id_revision_uq" UNIQUE ("giveaway_id", "revision")
);

CREATE TABLE "giveaway_candidates" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "snapshot_id" bigint NOT NULL,
  "entry_id" bigint NOT NULL,
  "comment_id" bigint,
  "comment_version" bigint,
  "floor" bigint,
  CONSTRAINT "giveaway_candidates_snapshot_id_entry_id_uq" UNIQUE ("snapshot_id", "entry_id")
);

