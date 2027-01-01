-- OpenForum v1.2 RC.4.2 R5 增量向后兼容迁移
-- 原则：仅新增可空/带默认值的列与新表，不删除或改写既有列，支持旧构建回滚且保留数据。
-- 包含：
--   1. topics / comments / topic_updates.render_version
--   2. topic_read_states（登录成员跨设备阅读进度）
--   3. works / work_versions / work_media_assets / comment_experiences /
--      work_feedbacks / feedback_releases / work_module_controls

ALTER TABLE "topics"
  ADD COLUMN IF NOT EXISTS "render_version" integer NOT NULL DEFAULT 1;

ALTER TABLE "comments"
  ADD COLUMN IF NOT EXISTS "render_version" integer NOT NULL DEFAULT 1;

ALTER TABLE "topic_updates"
  ADD COLUMN IF NOT EXISTS "render_version" integer NOT NULL DEFAULT 1;

-- 登录成员跨设备最近实际阅读楼层（禁止进入公共缓存）
CREATE TABLE IF NOT EXISTS "topic_read_states" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "user_id" bigint NOT NULL,
  "topic_id" bigint NOT NULL,
  "last_read_floor" bigint NOT NULL DEFAULT 0,
  "last_read_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "topic_read_states_floor_nonneg_chk" CHECK ("last_read_floor" >= 0),
  CONSTRAINT "topic_read_states_user_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE,
  CONSTRAINT "topic_read_states_topic_fk" FOREIGN KEY ("topic_id") REFERENCES "topics" ("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "topic_read_states_user_topic_uq"
  ON "topic_read_states" ("user_id", "topic_id");
CREATE INDEX IF NOT EXISTS "topic_read_states_topic_idx"
  ON "topic_read_states" ("topic_id");

-- 互动作品主表（主题的可选 1:1 扩展）
CREATE TABLE IF NOT EXISTS "works" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "topic_id" bigint NOT NULL,
  "kind" text NOT NULL,
  "current_version_id" bigint,
  "display_status" text NOT NULL DEFAULT 'draft',
  "featured" boolean NOT NULL DEFAULT false,
  "featured_until" timestamptz,
  "featured_note" text,
  "disabled_reason" text,
  "disabled_at" timestamptz,
  "disabled_by" bigint,
  "revision" bigint NOT NULL DEFAULT 1,
  CONSTRAINT "works_kind_chk" CHECK ("kind" IN ('tool', 'agent', 'game', 'simulator', 'miniprogram', 'app')),
  CONSTRAINT "works_display_status_chk" CHECK ("display_status" IN ('draft', 'published', 'paused', 'disabled', 'hidden')),
  CONSTRAINT "works_revision_pos_chk" CHECK ("revision" >= 1),
  CONSTRAINT "works_topic_fk" FOREIGN KEY ("topic_id") REFERENCES "topics" ("id") ON DELETE CASCADE,
  CONSTRAINT "works_disabled_by_fk" FOREIGN KEY ("disabled_by") REFERENCES "users" ("id") ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "works_topic_id_uq" ON "works" ("topic_id");
CREATE INDEX IF NOT EXISTS "works_status_featured_idx" ON "works" ("display_status", "featured", "featured_until");

-- 作品版本表（已发布内容不可原地改写，新版本待审不覆盖 current_version_id）
CREATE TABLE IF NOT EXISTS "work_versions" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "work_id" bigint NOT NULL,
  "label" text NOT NULL,
  "tagline" text NOT NULL,
  "change_note" text NOT NULL DEFAULT '',
  "ask" text NOT NULL DEFAULT '',
  "privacy_note" text NOT NULL DEFAULT '',
  "runtime_note" text NOT NULL DEFAULT '',
  "delivery" text NOT NULL,
  "module_key" text,
  "external_url" text,
  "external_host_ascii" text,
  "external_requires_login" boolean NOT NULL DEFAULT false,
  "external_verified_at" timestamptz,
  "external_expires_at" timestamptz,
  "external_reputation_status" text NOT NULL DEFAULT 'unverified_local_only',
  "manifest" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "media_asset_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "cover_asset_id" bigint,
  "cover_alt" text NOT NULL DEFAULT '',
  "review_state" text NOT NULL DEFAULT 'draft',
  "review_reason" text,
  "reviewer_id" bigint,
  "reviewed_at" timestamptz,
  "revoked_at" timestamptz,
  "revoked_reason" text,
  "published_at" timestamptz,
  "created_by" bigint NOT NULL,
  "rights_confirmed" boolean NOT NULL DEFAULT false,
  CONSTRAINT "work_versions_delivery_chk" CHECK ("delivery" IN ('local_module', 'interactive_demo', 'prerecorded', 'rule_demo', 'external_web', 'intro_only')),
  CONSTRAINT "work_versions_review_state_chk" CHECK ("review_state" IN ('draft', 'submitted', 'approved', 'rejected', 'paused', 'revoked')),
  CONSTRAINT "work_versions_ext_rep_chk" CHECK ("external_reputation_status" IN ('unverified_local_only', 'clean', 'flagged', 'expired', 'error')),
  CONSTRAINT "work_versions_work_fk" FOREIGN KEY ("work_id") REFERENCES "works" ("id") ON DELETE CASCADE,
  CONSTRAINT "work_versions_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE RESTRICT,
  CONSTRAINT "work_versions_reviewer_fk" FOREIGN KEY ("reviewer_id") REFERENCES "users" ("id") ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "work_versions_work_label_uq" ON "work_versions" ("work_id", "label");
CREATE UNIQUE INDEX IF NOT EXISTS "work_versions_work_id_id_uq" ON "work_versions" ("work_id", "id");
CREATE INDEX IF NOT EXISTS "work_versions_review_state_idx" ON "work_versions" ("review_state", "updated_at" DESC);

-- 延迟补齐 works.current_version_id 复合外键，保证当前版本必属本作品
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'works_current_version_same_work_fk'
  ) THEN
    ALTER TABLE "works"
      ADD CONSTRAINT "works_current_version_same_work_fk"
      FOREIGN KEY ("id", "current_version_id")
      REFERENCES "work_versions" ("work_id", "id")
      DEFERRABLE INITIALLY DEFERRED;
  END IF;
END
$$;

-- 作品私有图片隔离资产表（严格与普通 assets 隔离）
CREATE TABLE IF NOT EXISTS "work_media_assets" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "owner_id" bigint NOT NULL,
  "work_id" bigint,
  "purpose" text NOT NULL DEFAULT 'cover',
  "original_filename" text NOT NULL,
  "declared_mime" text NOT NULL,
  "detected_mime" text,
  "quarantine_key" text NOT NULL,
  "derived_key" text,
  "bytes" bigint NOT NULL,
  "derived_bytes" bigint,
  "width" integer,
  "height" integer,
  "digest" text NOT NULL,
  "derived_digest" text,
  "alt" text NOT NULL DEFAULT '',
  "status" text NOT NULL DEFAULT 'pending_scan',
  "scan_engine" text,
  "scan_db_updated_at" timestamptz,
  "scanned_at" timestamptz,
  "scan_result" text,
  "failure_category" text,
  "failure_reason" text,
  "retry_count" integer NOT NULL DEFAULT 0,
  "next_retry_at" timestamptz,
  "review_state" text NOT NULL DEFAULT 'pending',
  "reviewer_id" bigint,
  "reviewed_at" timestamptz,
  "blocked_digest" boolean NOT NULL DEFAULT false,
  CONSTRAINT "work_media_purpose_chk" CHECK ("purpose" IN ('cover', 'step')),
  CONSTRAINT "work_media_bytes_chk" CHECK ("bytes" >= 1 AND "bytes" <= 5242880),
  CONSTRAINT "work_media_status_chk" CHECK ("status" IN ('pending_scan', 'scanning', 'scan_unavailable', 'scan_failed', 'rejected_format', 'infected', 'pending_review', 'ready', 'disabled', 'deleted')),
  CONSTRAINT "work_media_review_state_chk" CHECK ("review_state" IN ('pending', 'approved', 'rejected', 'disabled')),
  CONSTRAINT "work_media_failure_cat_chk" CHECK ("failure_category" IS NULL OR "failure_category" IN ('replace_file', 'scanner_unavailable', 'awaiting_review', 'policy_rejected')),
  CONSTRAINT "work_media_owner_fk" FOREIGN KEY ("owner_id") REFERENCES "users" ("id") ON DELETE RESTRICT,
  CONSTRAINT "work_media_work_fk" FOREIGN KEY ("work_id") REFERENCES "works" ("id") ON DELETE SET NULL,
  CONSTRAINT "work_media_reviewer_fk" FOREIGN KEY ("reviewer_id") REFERENCES "users" ("id") ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "work_media_quarantine_key_uq" ON "work_media_assets" ("quarantine_key");
CREATE INDEX IF NOT EXISTS "work_media_digest_idx" ON "work_media_assets" ("digest");
CREATE INDEX IF NOT EXISTS "work_media_owner_status_idx" ON "work_media_assets" ("owner_id", "status");

-- 评论附带的最小结构化体验摘要（严格标记为用户自报，不含原始笔记/隐私文本）
CREATE TABLE IF NOT EXISTS "comment_experiences" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "comment_id" bigint NOT NULL,
  "work_id" bigint NOT NULL,
  "work_version_id" bigint NOT NULL,
  "schema_version" integer NOT NULL DEFAULT 1,
  "kind" text NOT NULL,
  "summary_text" text NOT NULL,
  "values" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "self_reported" boolean NOT NULL DEFAULT true,
  CONSTRAINT "comment_experiences_kind_chk" CHECK ("kind" IN ('paper_wing', 'wave', 'agent_rule', 'palette', 'interactive_demo')),
  CONSTRAINT "comment_experiences_comment_fk" FOREIGN KEY ("comment_id") REFERENCES "comments" ("id") ON DELETE CASCADE,
  CONSTRAINT "comment_experiences_work_fk" FOREIGN KEY ("work_id") REFERENCES "works" ("id") ON DELETE CASCADE,
  CONSTRAINT "comment_experiences_version_fk" FOREIGN KEY ("work_version_id") REFERENCES "work_versions" ("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS "comment_experiences_comment_id_uq" ON "comment_experiences" ("comment_id");
CREATE INDEX IF NOT EXISTS "comment_experiences_work_ver_idx" ON "comment_experiences" ("work_id", "work_version_id");

-- 作者对评论建议的采纳/计划/暂缓状态
CREATE TABLE IF NOT EXISTS "work_feedbacks" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "work_id" bigint NOT NULL,
  "comment_id" bigint NOT NULL,
  "origin_version_id" bigint,
  "author_state" text NOT NULL,
  "author_note" text NOT NULL DEFAULT '',
  "decided_by" bigint NOT NULL,
  "revision" bigint NOT NULL DEFAULT 1,
  CONSTRAINT "work_feedbacks_state_chk" CHECK ("author_state" IN ('adopted', 'planned', 'deferred')),
  CONSTRAINT "work_feedbacks_work_fk" FOREIGN KEY ("work_id") REFERENCES "works" ("id") ON DELETE CASCADE,
  CONSTRAINT "work_feedbacks_comment_fk" FOREIGN KEY ("comment_id") REFERENCES "comments" ("id") ON DELETE CASCADE,
  CONSTRAINT "work_feedbacks_origin_ver_fk" FOREIGN KEY ("origin_version_id") REFERENCES "work_versions" ("id") ON DELETE SET NULL,
  CONSTRAINT "work_feedbacks_decided_by_fk" FOREIGN KEY ("decided_by") REFERENCES "users" ("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS "work_feedbacks_work_comment_uq" ON "work_feedbacks" ("work_id", "comment_id");

-- 版本发布与被回应建议的关联及原反馈者复测结果
CREATE TABLE IF NOT EXISTS "feedback_releases" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "feedback_id" bigint NOT NULL,
  "work_version_id" bigint NOT NULL,
  "release_note" text NOT NULL DEFAULT '',
  "reviewer_result" text,
  "reviewer_note" text,
  "reviewed_at" timestamptz,
  "reviewed_by" bigint,
  CONSTRAINT "feedback_releases_result_chk" CHECK ("reviewer_result" IS NULL OR "reviewer_result" IN ('improved', 'still_broken')),
  CONSTRAINT "feedback_releases_feedback_fk" FOREIGN KEY ("feedback_id") REFERENCES "work_feedbacks" ("id") ON DELETE CASCADE,
  CONSTRAINT "feedback_releases_version_fk" FOREIGN KEY ("work_version_id") REFERENCES "work_versions" ("id") ON DELETE CASCADE,
  CONSTRAINT "feedback_releases_reviewer_fk" FOREIGN KEY ("reviewed_by") REFERENCES "users" ("id") ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "feedback_releases_feedback_version_uq" ON "feedback_releases" ("feedback_id", "work_version_id");

-- 受控平台模块 / 域名 / 摘要 应急停用表（管理员无需发版即时停用）
CREATE TABLE IF NOT EXISTS "work_module_controls" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "scope" text NOT NULL,
  "target_key" text NOT NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "reason" text NOT NULL DEFAULT '',
  "updated_by" bigint,
  CONSTRAINT "work_module_controls_scope_chk" CHECK ("scope" IN ('module', 'domain', 'digest')),
  CONSTRAINT "work_module_controls_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "users" ("id") ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "work_module_controls_scope_key_uq" ON "work_module_controls" ("scope", "target_key");

-- 为应用角色与清理角色精确授权（幂等，若角色存在才执行）
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openforum_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      public."topic_read_states",
      public."works",
      public."work_versions",
      public."work_media_assets",
      public."comment_experiences",
      public."work_feedbacks",
      public."feedback_releases",
      public."work_module_controls"
    TO openforum_app;
    GRANT USAGE, SELECT ON SEQUENCE
      public."topic_read_states_id_seq",
      public."works_id_seq",
      public."work_versions_id_seq",
      public."work_media_assets_id_seq",
      public."comment_experiences_id_seq",
      public."work_feedbacks_id_seq",
      public."feedback_releases_id_seq",
      public."work_module_controls_id_seq"
    TO openforum_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openforum_cleaner') THEN
    GRANT SELECT ON TABLE
      public."topic_read_states",
      public."works",
      public."work_versions",
      public."work_media_assets",
      public."comment_experiences",
      public."work_feedbacks",
      public."feedback_releases",
      public."work_module_controls"
    TO openforum_cleaner;
  END IF;
END
$$;
