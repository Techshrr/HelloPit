-- OpenForum v1.2 — 0001_constraints_and_triggers.sql
-- 包含：pg_trgm 扩展检查、全量外键（含复合外键与循环延迟外键）、CHECK 约束、部分唯一索引、高频索引与 GIN 索引、触发器与延迟双分录约束触发器。

-- ============================================================================
-- 1. 扩展检查（pg_trgm 用于公开检索标题/标签/用户展示名模糊检索）
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE EXTENSION pg_trgm;
  END IF;
END
$$;

-- ============================================================================
-- 2. 复合唯一辅助约束（供复合外键引用）
-- ============================================================================
ALTER TABLE "giveaway_snapshots"
  ADD CONSTRAINT "giveaway_snapshots_giveaway_id_id_uq" UNIQUE ("giveaway_id", "id");

-- ============================================================================
-- 3. 单列外键（业务/案件/账本默认 RESTRICT；仅纯关联表 CASCADE）
-- ============================================================================
ALTER TABLE "users" ADD CONSTRAINT "users_avatar_id_fk" FOREIGN KEY ("avatar_id") REFERENCES "assets" ("id") ON DELETE RESTRICT;
ALTER TABLE "identities" ADD CONSTRAINT "identities_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "auth_challenges" ADD CONSTRAINT "auth_challenges_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "pending_signups" ADD CONSTRAINT "pending_signups_invite_id_fk" FOREIGN KEY ("invite_id") REFERENCES "invites" ("id") ON DELETE RESTRICT;
ALTER TABLE "mfa_factors" ADD CONSTRAINT "mfa_factors_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "moderator_scopes" ADD CONSTRAINT "moderator_scopes_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "moderator_scopes" ADD CONSTRAINT "moderator_scopes_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "categories" ("id") ON DELETE RESTRICT;
ALTER TABLE "moderator_scopes" ADD CONSTRAINT "moderator_scopes_assigned_by_fk" FOREIGN KEY ("assigned_by") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "invites" ADD CONSTRAINT "invites_creator_id_fk" FOREIGN KEY ("creator_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_invite_id_fk" FOREIGN KEY ("invite_id") REFERENCES "invites" ("id") ON DELETE RESTRICT;
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_inviter_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "invite_quotas" ADD CONSTRAINT "invite_quotas_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "waitlist" ADD CONSTRAINT "waitlist_reviewer_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "waitlist" ADD CONSTRAINT "waitlist_invite_id_fk" FOREIGN KEY ("invite_id") REFERENCES "invites" ("id") ON DELETE RESTRICT;
ALTER TABLE "user_badges" ADD CONSTRAINT "user_badges_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE;
ALTER TABLE "user_badges" ADD CONSTRAINT "user_badges_badge_id_fk" FOREIGN KEY ("badge_id") REFERENCES "badges" ("id") ON DELETE CASCADE;
ALTER TABLE "tag_suggestions" ADD CONSTRAINT "tag_suggestions_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "topics" ADD CONSTRAINT "topics_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "categories" ("id") ON DELETE RESTRICT;
ALTER TABLE "topics" ADD CONSTRAINT "topics_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_tags" ADD CONSTRAINT "topic_tags_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "topics" ("id") ON DELETE CASCADE;
ALTER TABLE "topic_tags" ADD CONSTRAINT "topic_tags_tag_id_fk" FOREIGN KEY ("tag_id") REFERENCES "tags" ("id") ON DELETE CASCADE;
ALTER TABLE "comments" ADD CONSTRAINT "comments_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "topics" ("id") ON DELETE RESTRICT;
ALTER TABLE "comments" ADD CONSTRAINT "comments_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "revisions" ADD CONSTRAINT "revisions_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "topics" ("id") ON DELETE RESTRICT;
ALTER TABLE "revisions" ADD CONSTRAINT "revisions_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "comments" ("id") ON DELETE RESTRICT;
ALTER TABLE "revisions" ADD CONSTRAINT "revisions_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "revisions" ADD CONSTRAINT "revisions_reviewed_by_fk" FOREIGN KEY ("reviewed_by") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "assets" ADD CONSTRAINT "assets_owner_id_fk" FOREIGN KEY ("owner_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "asset_links" ADD CONSTRAINT "asset_links_asset_id_fk" FOREIGN KEY ("asset_id") REFERENCES "assets" ("id") ON DELETE CASCADE;
ALTER TABLE "votes" ADD CONSTRAINT "votes_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "bookmarks" ADD CONSTRAINT "bookmarks_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "follows" ADD CONSTRAINT "follows_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_blocked_id_fk" FOREIGN KEY ("blocked_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_from_id_fk" FOREIGN KEY ("from_id") REFERENCES "wallets" ("id") ON DELETE RESTRICT;
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_to_id_fk" FOREIGN KEY ("to_id") REFERENCES "wallets" ("id") ON DELETE RESTRICT;
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_reverses_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "transfers" ("id") ON DELETE RESTRICT;
ALTER TABLE "entries" ADD CONSTRAINT "entries_transfer_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "transfers" ("id") ON DELETE RESTRICT;
ALTER TABLE "entries" ADD CONSTRAINT "entries_wallet_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "wallets" ("id") ON DELETE RESTRICT;
ALTER TABLE "reputation_events" ADD CONSTRAINT "reputation_events_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "categories" ("id") ON DELETE RESTRICT;
ALTER TABLE "cases" ADD CONSTRAINT "cases_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "categories" ("id") ON DELETE RESTRICT;
ALTER TABLE "cases" ADD CONSTRAINT "cases_assignee_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "reports" ADD CONSTRAINT "reports_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "cases" ("id") ON DELETE RESTRICT;
ALTER TABLE "reports" ADD CONSTRAINT "reports_reporter_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "appeals" ADD CONSTRAINT "appeals_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "cases" ("id") ON DELETE RESTRICT;
ALTER TABLE "appeals" ADD CONSTRAINT "appeals_appellant_id_fk" FOREIGN KEY ("appellant_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "appeals" ADD CONSTRAINT "appeals_reviewer_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "restrictions" ADD CONSTRAINT "restrictions_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "restrictions" ADD CONSTRAINT "restrictions_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "cases" ("id") ON DELETE RESTRICT;
ALTER TABLE "restrictions" ADD CONSTRAINT "restrictions_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "categories" ("id") ON DELETE RESTRICT;
ALTER TABLE "rulings" ADD CONSTRAINT "rulings_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "cases" ("id") ON DELETE RESTRICT;
ALTER TABLE "settings" ADD CONSTRAINT "settings_editor_id_fk" FOREIGN KEY ("editor_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "consents" ADD CONSTRAINT "consents_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "consents" ADD CONSTRAINT "consents_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "legal_documents" ("id") ON DELETE RESTRICT;
ALTER TABLE "privacy_jobs" ADD CONSTRAINT "privacy_jobs_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "mail_logs" ADD CONSTRAINT "mail_logs_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "mail_jobs" ("id") ON DELETE RESTRICT;
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "outbox" ("id") ON DELETE CASCADE;
ALTER TABLE "audit" ADD CONSTRAINT "audit_actor_id_fk" FOREIGN KEY ("actor_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "releases" ADD CONSTRAINT "releases_initiated_by_fk" FOREIGN KEY ("initiated_by") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "release_events" ADD CONSTRAINT "release_events_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "releases" ("id") ON DELETE CASCADE;
ALTER TABLE "growth_accounts" ADD CONSTRAINT "growth_accounts_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "xp_entries" ADD CONSTRAINT "xp_entries_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "xp_entries" ADD CONSTRAINT "xp_entries_previous_id_fk" FOREIGN KEY ("previous_id") REFERENCES "xp_entries" ("id") ON DELETE RESTRICT;
ALTER TABLE "xp_entries" ADD CONSTRAINT "xp_entries_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "cases" ("id") ON DELETE RESTRICT;
ALTER TABLE "checkins" ADD CONSTRAINT "checkins_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "task_definitions" ADD CONSTRAINT "task_definitions_badge_id_fk" FOREIGN KEY ("badge_id") REFERENCES "badges" ("id") ON DELETE RESTRICT;
ALTER TABLE "task_instances" ADD CONSTRAINT "task_instances_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "task_instances" ADD CONSTRAINT "task_instances_definition_id_fk" FOREIGN KEY ("definition_id") REFERENCES "task_definitions" ("id") ON DELETE RESTRICT;
ALTER TABLE "progress_events" ADD CONSTRAINT "progress_events_instance_id_fk" FOREIGN KEY ("instance_id") REFERENCES "task_instances" ("id") ON DELETE CASCADE;
ALTER TABLE "badge_sources" ADD CONSTRAINT "badge_sources_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "badge_sources" ADD CONSTRAINT "badge_sources_badge_id_fk" FOREIGN KEY ("badge_id") REFERENCES "badges" ("id") ON DELETE RESTRICT;
ALTER TABLE "rank_rows" ADD CONSTRAINT "rank_rows_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "giveaways" ADD CONSTRAINT "giveaways_owner_id_fk" FOREIGN KEY ("owner_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "giveaways" ADD CONSTRAINT "giveaways_reviewer_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "giveaways" ADD CONSTRAINT "giveaways_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "topics" ("id") ON DELETE RESTRICT;
ALTER TABLE "giveaway_entries" ADD CONSTRAINT "giveaway_entries_giveaway_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "giveaways" ("id") ON DELETE RESTRICT;
ALTER TABLE "giveaway_entries" ADD CONSTRAINT "giveaway_entries_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "giveaway_entries" ADD CONSTRAINT "giveaway_entries_source_comment_id_fk" FOREIGN KEY ("source_comment_id") REFERENCES "comments" ("id") ON DELETE RESTRICT;
ALTER TABLE "prize_units" ADD CONSTRAINT "prize_units_giveaway_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "giveaways" ("id") ON DELETE RESTRICT;
ALTER TABLE "prize_units" ADD CONSTRAINT "prize_units_badge_id_fk" FOREIGN KEY ("badge_id") REFERENCES "badges" ("id") ON DELETE RESTRICT;
ALTER TABLE "draws" ADD CONSTRAINT "draws_giveaway_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "giveaways" ("id") ON DELETE RESTRICT;
ALTER TABLE "draw_order" ADD CONSTRAINT "draw_order_giveaway_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "giveaways" ("id") ON DELETE RESTRICT;
ALTER TABLE "awards" ADD CONSTRAINT "awards_giveaway_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "giveaways" ("id") ON DELETE RESTRICT;
ALTER TABLE "fulfilments" ADD CONSTRAINT "fulfilments_award_id_fk" FOREIGN KEY ("award_id") REFERENCES "awards" ("id") ON DELETE RESTRICT;
ALTER TABLE "fulfilments" ADD CONSTRAINT "fulfilments_handled_by_fk" FOREIGN KEY ("handled_by") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "domain_rules" ADD CONSTRAINT "domain_rules_editor_id_fk" FOREIGN KEY ("editor_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "moderator_history" ADD CONSTRAINT "moderator_history_scope_id_fk" FOREIGN KEY ("scope_id") REFERENCES "moderator_scopes" ("id") ON DELETE RESTRICT;
ALTER TABLE "moderator_history" ADD CONSTRAINT "moderator_history_actor_id_fk" FOREIGN KEY ("actor_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_updates" ADD CONSTRAINT "topic_updates_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "topics" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_updates" ADD CONSTRAINT "topic_updates_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_requests" ADD CONSTRAINT "topic_requests_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "topics" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_requests" ADD CONSTRAINT "topic_requests_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_requests" ADD CONSTRAINT "topic_requests_target_category_id_fk" FOREIGN KEY ("target_category_id") REFERENCES "categories" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_requests" ADD CONSTRAINT "topic_requests_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "cases" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_requests" ADD CONSTRAINT "topic_requests_reviewer_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_permissions" ADD CONSTRAINT "topic_permissions_giveaway_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "giveaways" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_permissions" ADD CONSTRAINT "topic_permissions_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "topics" ("id") ON DELETE RESTRICT;
ALTER TABLE "topic_permissions" ADD CONSTRAINT "topic_permissions_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "entry_intents" ADD CONSTRAINT "entry_intents_giveaway_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "giveaways" ("id") ON DELETE RESTRICT;
ALTER TABLE "entry_intents" ADD CONSTRAINT "entry_intents_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "comments" ("id") ON DELETE RESTRICT;
ALTER TABLE "entry_intents" ADD CONSTRAINT "entry_intents_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "entry_events" ADD CONSTRAINT "entry_events_giveaway_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "giveaways" ("id") ON DELETE RESTRICT;
ALTER TABLE "entry_events" ADD CONSTRAINT "entry_events_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE RESTRICT;
ALTER TABLE "entry_events" ADD CONSTRAINT "entry_events_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "comments" ("id") ON DELETE RESTRICT;
ALTER TABLE "giveaway_snapshots" ADD CONSTRAINT "giveaway_snapshots_giveaway_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "giveaways" ("id") ON DELETE RESTRICT;
ALTER TABLE "giveaway_candidates" ADD CONSTRAINT "giveaway_candidates_snapshot_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "giveaway_snapshots" ("id") ON DELETE RESTRICT;
ALTER TABLE "giveaway_candidates" ADD CONSTRAINT "giveaway_candidates_entry_id_fk" FOREIGN KEY ("entry_id") REFERENCES "giveaway_entries" ("id") ON DELETE RESTRICT;
ALTER TABLE "giveaway_candidates" ADD CONSTRAINT "giveaway_candidates_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "comments" ("id") ON DELETE RESTRICT;

-- ============================================================================
-- 4. 复合外键与循环延迟外键（docs/12, docs/20, docs/23）
-- ============================================================================
-- 同帖父子回复复合外键
ALTER TABLE "comments"
  ADD CONSTRAINT "comments_topic_parent_fk"
  FOREIGN KEY ("topic_id", "parent_id")
  REFERENCES "comments" ("topic_id", "id")
  ON DELETE RESTRICT;

-- 循环延迟外键：主题采纳答案 / 楼主推荐回复必须属于同一主题
ALTER TABLE "topics"
  ADD CONSTRAINT "topics_accepted_same_topic_fk"
  FOREIGN KEY ("id", "accepted_id")
  REFERENCES "comments" ("topic_id", "id")
  ON DELETE RESTRICT
  DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "topics"
  ADD CONSTRAINT "topics_recommended_same_topic_fk"
  FOREIGN KEY ("id", "recommended_id")
  REFERENCES "comments" ("topic_id", "id")
  ON DELETE RESTRICT
  DEFERRABLE INITIALLY DEFERRED;

-- 抽奖同场一致性复合外键
ALTER TABLE "draws"
  ADD CONSTRAINT "draws_giveaway_snapshot_fk"
  FOREIGN KEY ("giveaway_id", "snapshot_id")
  REFERENCES "giveaway_snapshots" ("giveaway_id", "id")
  ON DELETE RESTRICT;

ALTER TABLE "draw_order"
  ADD CONSTRAINT "draw_order_giveaway_entry_fk"
  FOREIGN KEY ("giveaway_id", "entry_id")
  REFERENCES "giveaway_entries" ("giveaway_id", "id")
  ON DELETE RESTRICT;

ALTER TABLE "awards"
  ADD CONSTRAINT "awards_giveaway_unit_fk"
  FOREIGN KEY ("giveaway_id", "unit_id")
  REFERENCES "prize_units" ("giveaway_id", "id")
  ON DELETE RESTRICT;

ALTER TABLE "awards"
  ADD CONSTRAINT "awards_giveaway_entry_fk"
  FOREIGN KEY ("giveaway_id", "entry_id")
  REFERENCES "giveaway_entries" ("giveaway_id", "id")
  ON DELETE RESTRICT;

-- ============================================================================
-- 5. CHECK 约束（枚举、区间、非负、互斥目标、防自引用）
-- ============================================================================
ALTER TABLE "users"
  ADD CONSTRAINT "users_role_chk" CHECK ("role" IN ('user', 'moderator', 'admin', 'owner')),
  ADD CONSTRAINT "users_status_chk" CHECK ("status" IN ('active', 'restricted', 'banned', 'closing', 'erased')),
  ADD CONSTRAINT "users_received_likes_chk" CHECK ("received_likes" >= 0);

ALTER TABLE "identities"
  ADD CONSTRAINT "identities_provider_chk" CHECK ("provider" IN ('google', 'github'));

ALTER TABLE "moderator_scopes"
  ADD CONSTRAINT "moderator_scopes_state_chk" CHECK ("state" IN ('invited', 'active', 'suspended', 'expired', 'revoked', 'declined')),
  ADD CONSTRAINT "moderator_scopes_term_chk" CHECK ("ends_at" > "starts_at");

ALTER TABLE "invites"
  ADD CONSTRAINT "invites_max_uses_chk" CHECK ("max_uses" >= 1),
  ADD CONSTRAINT "invites_used_count_chk" CHECK ("used_count" >= 0 AND "used_count" <= "max_uses");

ALTER TABLE "topics"
  ADD CONSTRAINT "topics_status_chk" CHECK ("status" IN ('draft', 'pending_review', 'published', 'hidden', 'locked', 'removed', 'deleted'));

ALTER TABLE "comments"
  ADD CONSTRAINT "comments_status_chk" CHECK ("status" IN ('pending_review', 'published', 'hidden', 'removed', 'deleted', 'withdrawn')),
  ADD CONSTRAINT "comments_floor_pos_chk" CHECK ("floor" IS NULL OR "floor" > 0);

ALTER TABLE "revisions"
  ADD CONSTRAINT "revisions_exactly_one_target_chk" CHECK (((("topic_id" IS NOT NULL)::int) + (("comment_id" IS NOT NULL)::int)) = 1);

ALTER TABLE "blocks"
  ADD CONSTRAINT "blocks_no_self_chk" CHECK ("user_id" <> "blocked_id");

ALTER TABLE "wallets"
  ADD CONSTRAINT "wallets_kind_balance_chk" CHECK (
    ("kind" = 'system' AND "user_id" IS NULL)
    OR ("kind" <> 'system' AND "user_id" IS NOT NULL AND "frozen" >= 0 AND "balance" >= "frozen")
  );

ALTER TABLE "transfers"
  ADD CONSTRAINT "transfers_amount_pos_chk" CHECK ("amount" > 0),
  ADD CONSTRAINT "transfers_distinct_wallets_chk" CHECK ("from_id" <> "to_id");

ALTER TABLE "cases"
  ADD CONSTRAINT "cases_status_chk" CHECK ("status" IN ('open', 'claimed', 'appealed', 'resolved', 'dismissed', 'closed'));

ALTER TABLE "settings"
  ADD CONSTRAINT "settings_state_chk" CHECK ("state" IN ('draft', 'published', 'archived'));

ALTER TABLE "legal_documents"
  ADD CONSTRAINT "legal_documents_status_chk" CHECK ("status" IN ('draft', 'published', 'archived'));

ALTER TABLE "outbox"
  ADD CONSTRAINT "outbox_attempts_nonneg_chk" CHECK ("attempts" >= 0);

ALTER TABLE "mail_logs"
  ADD CONSTRAINT "mail_logs_attempt_pos_chk" CHECK ("attempt" >= 1);

ALTER TABLE "release_events"
  ADD CONSTRAINT "release_events_percent_chk" CHECK ("percent" BETWEEN 0 AND 100);

ALTER TABLE "level_rules"
  ADD CONSTRAINT "level_rules_level_pos_chk" CHECK ("level" >= 1),
  ADD CONSTRAINT "level_rules_min_xp_nonneg_chk" CHECK ("min_xp" >= 0);

ALTER TABLE "checkins"
  ADD CONSTRAINT "checkins_kind_chk" CHECK ("kind" IN ('actual', 'repair'));

ALTER TABLE "task_definitions"
  ADD CONSTRAINT "task_definitions_period_type_chk" CHECK ("period_type" IN ('once', 'day', 'lifetime')),
  ADD CONSTRAINT "task_definitions_target_chk" CHECK ("target" BETWEEN 1 AND 365),
  ADD CONSTRAINT "task_definitions_xp_chk" CHECK ("xp" BETWEEN 0 AND 100);

ALTER TABLE "task_instances"
  ADD CONSTRAINT "task_instances_state_chk" CHECK ("state" IN ('active', 'claimable', 'claimed', 'expired', 'reversed')),
  ADD CONSTRAINT "task_instances_progress_nonneg_chk" CHECK ("progress" >= 0);

ALTER TABLE "giveaways"
  ADD CONSTRAINT "giveaways_entry_mode_chk" CHECK ("entry_mode" IN ('button', 'comment', 'phrase', 'keyword')),
  ADD CONSTRAINT "giveaways_result_visibility_chk" CHECK ("result_visibility" IN ('masked', 'public_floor')),
  ADD CONSTRAINT "giveaways_state_chk" CHECK ("state" IN ('draft', 'submitted', 'rejected', 'scheduled', 'open', 'paused', 'frozen', 'drawn', 'fulfilling', 'closed', 'cancelled')),
  ADD CONSTRAINT "giveaways_time_order_chk" CHECK ("starts_at" < "closes_at" AND "closes_at" <= "draw_at"),
  ADD CONSTRAINT "giveaways_bounds_chk" CHECK ("max_entries" >= 1 AND "minimum" >= 1),
  ADD CONSTRAINT "giveaways_comment_topic_required_chk" CHECK ("state" = 'draft' OR "entry_mode" = 'button' OR "topic_id" IS NOT NULL),
  ADD CONSTRAINT "giveaways_allow_op_chk" CHECK (NOT "allow_op" OR "official" = true);

ALTER TABLE "prize_units"
  ADD CONSTRAINT "prize_units_ordinal_pos_chk" CHECK ("ordinal" >= 1),
  ADD CONSTRAINT "prize_units_kind_chk" CHECK ("kind" IN ('badge', 'code', 'physical'));

ALTER TABLE "draws"
  ADD CONSTRAINT "draws_counts_nonneg_chk" CHECK ("eligible_count" >= 0 AND "next_position" >= 0);

ALTER TABLE "draw_order"
  ADD CONSTRAINT "draw_order_position_pos_chk" CHECK ("position" >= 1);

ALTER TABLE "awards"
  ADD CONSTRAINT "awards_round_pos_chk" CHECK ("round" >= 1),
  ADD CONSTRAINT "awards_status_chk" CHECK ("status" IN ('offered', 'claimed', 'delivered', 'declined', 'expired', 'unclaimed'));

ALTER TABLE "domain_rules"
  ADD CONSTRAINT "domain_rules_action_chk" CHECK ("action" IN ('deny', 'warn', 'confirm'));

ALTER TABLE "topic_requests"
  ADD CONSTRAINT "topic_requests_kind_chk" CHECK ("kind" IN ('lock', 'unlock', 'remove', 'move', 'pin', 'feature')),
  ADD CONSTRAINT "topic_requests_status_chk" CHECK ("status" IN ('submitted', 'accepted', 'rejected', 'withdrawn')),
  ADD CONSTRAINT "topic_requests_move_target_chk" CHECK ("kind" <> 'move' OR "target_category_id" IS NOT NULL);

ALTER TABLE "giveaway_snapshots"
  ADD CONSTRAINT "giveaway_snapshots_status_chk" CHECK ("status" IN ('active', 'superseded', 'frozen', 'invalidated'));

-- ============================================================================
-- 6. 部分唯一索引（docs/12, docs/20, docs/22, docs/23）
-- ============================================================================
-- 普通用户钱包唯一；系统发行钱包单行唯一
CREATE UNIQUE INDEX "wallets_user_id_uq"
  ON "wallets" ("user_id")
  WHERE "user_id" IS NOT NULL;

CREATE UNIQUE INDEX "wallets_system_single_uq"
  ON "wallets" ("kind")
  WHERE "kind" = 'system';

-- 打赏去重 & 冲正单次唯一
CREATE UNIQUE INDEX "transfers_tip_uq"
  ON "transfers" ("from_id", "kind", "resource_id")
  WHERE "kind" = 'tip';

CREATE UNIQUE INDEX "transfers_reverses_id_uq"
  ON "transfers" ("reverses_id")
  WHERE "reverses_id" IS NOT NULL;

-- 未决案件唯一
CREATE UNIQUE INDEX "cases_open_resource_uq"
  ON "cases" ("kind", "resource_id")
  WHERE "status" IN ('open', 'claimed', 'appealed');

-- 设置当前已发布版唯一
CREATE UNIQUE INDEX "settings_published_key_uq"
  ON "settings" ("config_key")
  WHERE "state" = 'published';

-- 法律文档同 slug + locale 仅一份已发布正文
CREATE UNIQUE INDEX "legal_documents_published_uq"
  ON "legal_documents" ("slug", "locale")
  WHERE "status" = 'published';

-- 楼主未决管理申请同主题同类型唯一
CREATE UNIQUE INDEX "topic_requests_submitted_uq"
  ON "topic_requests" ("topic_id", "kind")
  WHERE "status" = 'submitted';

-- 同一主题仅允许一场活跃评论抽奖活动
CREATE UNIQUE INDEX "giveaways_active_comment_topic_uq"
  ON "giveaways" ("topic_id")
  WHERE "topic_id" IS NOT NULL
    AND "entry_mode" IN ('comment', 'phrase', 'keyword')
    AND "state" IN ('submitted', 'scheduled', 'open', 'paused', 'frozen');

-- 数字码摘要非空时全站唯一
CREATE UNIQUE INDEX "prize_units_digital_digest_uq"
  ON "prize_units" ("digital_digest")
  WHERE "digital_digest" IS NOT NULL;

-- 每份奖品单位的 offered/claimed/delivered 合计最多一行
CREATE UNIQUE INDEX "awards_unit_active_uq"
  ON "awards" ("unit_id")
  WHERE "status" IN ('offered', 'claimed', 'delivered');

-- 同一任务 slug 最多一个当前已发布版本
CREATE UNIQUE INDEX "task_definitions_published_slug_uq"
  ON "task_definitions" ("slug")
  WHERE "state" = 'published';

-- 同一主机范围仅保留一个当前有效规则版本
CREATE UNIQUE INDEX "domain_rules_current_uq"
  ON "domain_rules" ("host_ascii", "include_subdomains")
  WHERE "status" = 'published';

-- 每场活动仅允许一个待抽有效快照版本
CREATE UNIQUE INDEX "giveaway_snapshots_active_uq"
  ON "giveaway_snapshots" ("giveaway_id")
  WHERE "status" = 'active';

-- ============================================================================
-- 7. 高频查询索引与 pg_trgm GIN 索引（docs/12, docs/20, docs/23）
-- ============================================================================
CREATE INDEX "topics_status_bump_idx" ON "topics" ("status", "last_bump_at" DESC, "id" DESC);
CREATE INDEX "topics_category_status_pub_idx" ON "topics" ("category_id", "status", "published_at" DESC, "id" DESC);
CREATE INDEX "topics_author_created_idx" ON "topics" ("author_id", "created_at" DESC);
CREATE INDEX "topics_title_trgm_idx" ON "topics" USING gin ("title" gin_trgm_ops);
CREATE INDEX "tags_name_trgm_idx" ON "tags" USING gin ("name" gin_trgm_ops);
CREATE INDEX "users_display_name_trgm_idx" ON "users" USING gin ("display_name" gin_trgm_ops);

CREATE INDEX "topic_tags_tag_topic_idx" ON "topic_tags" ("tag_id", "topic_id");
CREATE INDEX "comments_topic_hot_idx" ON "comments" ("topic_id", "hot_score" DESC, "floor") WHERE "status" = 'published' AND NOT "collapsed";
CREATE INDEX "comments_author_created_idx" ON "comments" ("author_id", "created_at" DESC);
CREATE INDEX "comments_parent_idx" ON "comments" ("topic_id", "parent_id") WHERE "parent_id" IS NOT NULL;

CREATE INDEX "user_sessions_user_revoked_idx" ON "user_sessions" ("user_id", "revoked_at");
CREATE INDEX "notifications_recipient_read_idx" ON "notifications" ("recipient_id", "read_at", "created_at" DESC);
CREATE INDEX "cases_status_priority_idx" ON "cases" ("status", "priority", "created_at");
CREATE INDEX "audit_target_created_idx" ON "audit" ("target", "created_at");
CREATE INDEX "mail_jobs_status_next_idx" ON "mail_jobs" ("status", "next_at");
CREATE INDEX "outbox_state_next_idx" ON "outbox" ("state", "next_at");
CREATE INDEX "moderator_scopes_cat_state_ends_idx" ON "moderator_scopes" ("category_id", "state", "ends_at");

CREATE INDEX "xp_entries_user_day_idx" ON "xp_entries" ("user_id", "day", "created_at", "id");
CREATE INDEX "checkins_user_month_kind_idx" ON "checkins" ("user_id", "action_month", "kind");
CREATE INDEX "rank_rows_board_query_idx" ON "rank_rows" ("board", "period", "start_day", "revision", "score" DESC, "reached_at", "user_id");
CREATE INDEX "giveaways_state_draw_idx" ON "giveaways" ("state", "draw_at");
CREATE INDEX "awards_status_expires_idx" ON "awards" ("status", "expires_at");
CREATE INDEX "entry_events_giveaway_user_idx" ON "entry_events" ("giveaway_id", "user_id", "occurred_at", "id");

-- 高频外键与多态查询索引
CREATE INDEX "revisions_topic_idx" ON "revisions" ("topic_id") WHERE "topic_id" IS NOT NULL;
CREATE INDEX "revisions_comment_idx" ON "revisions" ("comment_id") WHERE "comment_id" IS NOT NULL;
CREATE INDEX "asset_links_target_idx" ON "asset_links" ("kind", "resource_id");
CREATE INDEX "votes_target_idx" ON "votes" ("kind", "resource_id");
CREATE INDEX "bookmarks_target_idx" ON "bookmarks" ("kind", "resource_id");
CREATE INDEX "follows_target_idx" ON "follows" ("kind", "resource_id");
CREATE INDEX "risk_signals_target_idx" ON "risk_signals" ("kind", "resource_id");
CREATE INDEX "reports_case_idx" ON "reports" ("case_id");
CREATE INDEX "restrictions_user_idx" ON "restrictions" ("user_id", "ends_at");
CREATE INDEX "entries_wallet_idx" ON "entries" ("wallet_id");
CREATE INDEX "transfers_from_idx" ON "transfers" ("from_id");
CREATE INDEX "transfers_to_idx" ON "transfers" ("to_id");
CREATE INDEX "giveaway_entries_user_idx" ON "giveaway_entries" ("user_id");
CREATE INDEX "giveaway_entries_comment_idx" ON "giveaway_entries" ("source_comment_id") WHERE "source_comment_id" IS NOT NULL;
CREATE INDEX "awards_unit_idx" ON "awards" ("unit_id");
CREATE INDEX "entry_intents_comment_idx" ON "entry_intents" ("comment_id");
CREATE INDEX "entry_intents_user_idx" ON "entry_intents" ("user_id");
CREATE INDEX "giveaway_candidates_entry_idx" ON "giveaway_candidates" ("entry_id");
CREATE INDEX "moderator_history_scope_idx" ON "moderator_history" ("scope_id", "created_at");
CREATE INDEX "topic_updates_topic_idx" ON "topic_updates" ("topic_id", "created_at");
CREATE INDEX "topic_requests_topic_idx" ON "topic_requests" ("topic_id", "status");
CREATE INDEX "topic_permissions_topic_idx" ON "topic_permissions" ("topic_id");
CREATE INDEX "mail_logs_job_idx" ON "mail_logs" ("job_id");

-- 到期清理索引
CREATE INDEX "user_sessions_expires_idx" ON "user_sessions" ("expires_at");
CREATE INDEX "auth_challenges_expires_idx" ON "auth_challenges" ("expires_at");
CREATE INDEX "pending_signups_expires_idx" ON "pending_signups" ("expires_at");
CREATE INDEX "rate_windows_expires_idx" ON "rate_windows" ("expires_at");
CREATE INDEX "drafts_expires_idx" ON "drafts" ("expires_at");
CREATE INDEX "invites_expires_idx" ON "invites" ("expires_at");
CREATE INDEX "outbound_links_expires_idx" ON "outbound_links" ("expires_at") WHERE "expires_at" IS NOT NULL;
CREATE INDEX "idempotency_expires_idx" ON "idempotency" ("expires_at");
CREATE INDEX "risk_signals_expires_idx" ON "risk_signals" ("expires_at");
CREATE INDEX "mail_jobs_expires_idx" ON "mail_jobs" ("expires_at") WHERE "expires_at" IS NOT NULL;
CREATE INDEX "privacy_jobs_expires_idx" ON "privacy_jobs" ("expires_at") WHERE "expires_at" IS NOT NULL;
CREATE INDEX "task_instances_expires_idx" ON "task_instances" ("expires_at") WHERE "expires_at" IS NOT NULL;
CREATE INDEX "fulfilments_purge_idx" ON "fulfilments" ("purge_at") WHERE "purge_at" IS NOT NULL;

-- ============================================================================
-- 8. 触发器与延迟约束触发器（docs/12, docs/20, docs/23）
-- ============================================================================

-- 8.1 comments.floor 分配后不可改，首次公开必须有正整数楼层号
CREATE OR REPLACE FUNCTION fn_comments_floor_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.floor IS NOT NULL AND NEW.floor IS DISTINCT FROM OLD.floor THEN
    RAISE EXCEPTION 'comment floor is immutable once assigned (comment_id=%, old=%, new=%)',
      OLD.id, OLD.floor, NEW.floor
      USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'published' AND (NEW.floor IS NULL OR NEW.floor <= 0) THEN
    RAISE EXCEPTION 'published comment must have a positive floor number'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_comments_floor_guard
  BEFORE INSERT OR UPDATE OF floor, status ON "comments"
  FOR EACH ROW
  EXECUTE FUNCTION fn_comments_floor_guard();

-- 8.2 topic_tags 每主题最多 3 个标签（先锁主题行再计数，防并发穿透）
CREATE OR REPLACE FUNCTION fn_topic_tags_limit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_count integer;
BEGIN
  PERFORM 1 FROM "topics" WHERE "id" = NEW.topic_id FOR UPDATE;
  SELECT count(*)::integer INTO v_count
  FROM "topic_tags"
  WHERE "topic_id" = NEW.topic_id;

  IF v_count > 3 THEN
    RAISE EXCEPTION 'topic % exceeds maximum of 3 tags (count=%)', NEW.topic_id, v_count
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_topic_tags_limit
  AFTER INSERT OR UPDATE ON "topic_tags"
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION fn_topic_tags_limit();

-- 8.3 双分录延迟约束触发器：COMMIT 时确保每笔 transfer 恰有 2 条 entries 且合计 = 0
CREATE OR REPLACE FUNCTION fn_check_transfer_double_entry(p_transfer_id bigint)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_from_id bigint;
  v_to_id bigint;
  v_amount bigint;
  v_count integer;
  v_sum numeric;
  v_from_delta bigint;
  v_to_delta bigint;
BEGIN
  SELECT "from_id", "to_id", "amount"
    INTO v_from_id, v_to_id, v_amount
  FROM "transfers"
  WHERE "id" = p_transfer_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT count(*)::integer, COALESCE(sum("delta"), 0)
    INTO v_count, v_sum
  FROM "entries"
  WHERE "transfer_id" = p_transfer_id;

  IF v_count <> 2 OR v_sum <> 0 THEN
    RAISE EXCEPTION 'transfer % violates double-entry invariant (entry_count=%, sum_delta=%)',
      p_transfer_id, v_count, v_sum
      USING ERRCODE = '23514';
  END IF;

  SELECT "delta" INTO v_from_delta
  FROM "entries"
  WHERE "transfer_id" = p_transfer_id AND "wallet_id" = v_from_id;

  SELECT "delta" INTO v_to_delta
  FROM "entries"
  WHERE "transfer_id" = p_transfer_id AND "wallet_id" = v_to_id;

  IF v_from_delta IS DISTINCT FROM (-v_amount) OR v_to_delta IS DISTINCT FROM v_amount THEN
    RAISE EXCEPTION 'transfer % entries do not match from/to wallets and amount', p_transfer_id
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION fn_transfers_double_entry_trigger()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM fn_check_transfer_double_entry(NEW.id);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION fn_entries_double_entry_trigger()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM fn_check_transfer_double_entry(OLD.transfer_id);
  ELSE
    PERFORM fn_check_transfer_double_entry(NEW.transfer_id);
    IF TG_OP = 'UPDATE' AND OLD.transfer_id IS DISTINCT FROM NEW.transfer_id THEN
      PERFORM fn_check_transfer_double_entry(OLD.transfer_id);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_transfers_double_entry
  AFTER INSERT ON "transfers"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION fn_transfers_double_entry_trigger();

CREATE CONSTRAINT TRIGGER trg_entries_double_entry
  AFTER INSERT OR UPDATE OR DELETE ON "entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION fn_entries_double_entry_trigger();

-- 8.4 邀请核销禁止自邀自用
CREATE OR REPLACE FUNCTION fn_redemptions_no_self()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.inviter_id = NEW.user_id THEN
    RAISE EXCEPTION 'inviter and invitee must be different users (user_id=%)', NEW.user_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_redemptions_no_self
  BEFORE INSERT OR UPDATE ON "redemptions"
  FOR EACH ROW
  EXECUTE FUNCTION fn_redemptions_no_self();

-- 8.5 giveaway_entries 一致性：button 模式禁填 source_comment_id；评论模式校验作者与主题一致
CREATE OR REPLACE FUNCTION fn_giveaway_entries_consistency()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_mode text;
  v_topic_id bigint;
  v_comment_topic_id bigint;
  v_comment_author_id bigint;
BEGIN
  SELECT "entry_mode", "topic_id" INTO v_mode, v_topic_id
  FROM "giveaways"
  WHERE "id" = NEW.giveaway_id;

  IF v_mode = 'button' AND NEW.source_comment_id IS NOT NULL THEN
    RAISE EXCEPTION 'button giveaway % must have null source_comment_id', NEW.giveaway_id
      USING ERRCODE = '23514';
  END IF;

  IF v_mode IN ('comment', 'phrase', 'keyword') THEN
    IF NEW.source_comment_id IS NULL AND NEW.state <> 'withdrawn' THEN
      RAISE EXCEPTION 'comment giveaway % requires source_comment_id', NEW.giveaway_id
        USING ERRCODE = '23514';
    END IF;
    IF NEW.source_comment_id IS NOT NULL THEN
      SELECT "topic_id", "author_id" INTO v_comment_topic_id, v_comment_author_id
      FROM "comments"
      WHERE "id" = NEW.source_comment_id;

      IF v_comment_topic_id IS DISTINCT FROM v_topic_id THEN
        RAISE EXCEPTION 'source comment % does not belong to giveaway topic %', NEW.source_comment_id, v_topic_id
          USING ERRCODE = '23514';
      END IF;
      IF v_comment_author_id IS DISTINCT FROM NEW.user_id THEN
        RAISE EXCEPTION 'source comment % author does not match entry user %', NEW.source_comment_id, NEW.user_id
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_giveaway_entries_consistency
  BEFORE INSERT OR UPDATE ON "giveaway_entries"
  FOR EACH ROW
  EXECUTE FUNCTION fn_giveaway_entries_consistency();

-- 8.6 entry_intents 一致性：评论所属主题与作者必须匹配活动与用户
CREATE OR REPLACE FUNCTION fn_entry_intents_consistency()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_topic_id bigint;
  v_comment_topic_id bigint;
  v_comment_author_id bigint;
BEGIN
  SELECT "topic_id" INTO v_topic_id FROM "giveaways" WHERE "id" = NEW.giveaway_id;
  SELECT "topic_id", "author_id" INTO v_comment_topic_id, v_comment_author_id
  FROM "comments" WHERE "id" = NEW.comment_id;

  IF v_topic_id IS NULL OR v_comment_topic_id IS DISTINCT FROM v_topic_id THEN
    RAISE EXCEPTION 'intent comment % does not belong to giveaway topic %', NEW.comment_id, v_topic_id
      USING ERRCODE = '23514';
  END IF;
  IF v_comment_author_id IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'intent comment % author does not match user %', NEW.comment_id, NEW.user_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_entry_intents_consistency
  BEFORE INSERT OR UPDATE ON "entry_intents"
  FOR EACH ROW
  EXECUTE FUNCTION fn_entry_intents_consistency();

-- 8.7 giveaway_candidates 同活动一致性
CREATE OR REPLACE FUNCTION fn_giveaway_candidates_consistency()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_snap_giveaway_id bigint;
  v_entry_giveaway_id bigint;
BEGIN
  SELECT "giveaway_id" INTO v_snap_giveaway_id FROM "giveaway_snapshots" WHERE "id" = NEW.snapshot_id;
  SELECT "giveaway_id" INTO v_entry_giveaway_id FROM "giveaway_entries" WHERE "id" = NEW.entry_id;

  IF v_snap_giveaway_id IS DISTINCT FROM v_entry_giveaway_id THEN
    RAISE EXCEPTION 'candidate snapshot (%) and entry (%) belong to different giveaways',
      NEW.snapshot_id, NEW.entry_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_giveaway_candidates_consistency
  BEFORE INSERT OR UPDATE ON "giveaway_candidates"
  FOR EACH ROW
  EXECUTE FUNCTION fn_giveaway_candidates_consistency();

-- 8.8 多态互动目标核验（votes / bookmarks / follows）
CREATE OR REPLACE FUNCTION fn_polymorphic_target_check()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_exists boolean;
BEGIN
  CASE NEW.kind
    WHEN 'topic' THEN
      SELECT EXISTS(SELECT 1 FROM "topics" WHERE "id" = NEW.resource_id) INTO v_exists;
    WHEN 'comment' THEN
      SELECT EXISTS(SELECT 1 FROM "comments" WHERE "id" = NEW.resource_id) INTO v_exists;
    WHEN 'category' THEN
      SELECT EXISTS(SELECT 1 FROM "categories" WHERE "id" = NEW.resource_id) INTO v_exists;
    WHEN 'tag' THEN
      SELECT EXISTS(SELECT 1 FROM "tags" WHERE "id" = NEW.resource_id) INTO v_exists;
    WHEN 'user' THEN
      SELECT EXISTS(SELECT 1 FROM "users" WHERE "id" = NEW.resource_id) INTO v_exists;
    ELSE
      RAISE EXCEPTION 'unsupported polymorphic target kind: %', NEW.kind
        USING ERRCODE = '23514';
  END CASE;

  IF NOT v_exists THEN
    RAISE EXCEPTION 'polymorphic target not found: kind=%, resource_id=%', NEW.kind, NEW.resource_id
      USING ERRCODE = '23503';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_votes_target_check
  BEFORE INSERT OR UPDATE ON "votes"
  FOR EACH ROW
  EXECUTE FUNCTION fn_polymorphic_target_check();

CREATE TRIGGER trg_bookmarks_target_check
  BEFORE INSERT OR UPDATE ON "bookmarks"
  FOR EACH ROW
  EXECUTE FUNCTION fn_polymorphic_target_check();

CREATE TRIGGER trg_follows_target_check
  BEFORE INSERT OR UPDATE ON "follows"
  FOR EACH ROW
  EXECUTE FUNCTION fn_polymorphic_target_check();
