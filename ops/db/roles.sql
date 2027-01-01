-- OpenForum v1.2 迁移后角色权限边界脚本（幂等，可由 openforum_migrator 或管理员在每次迁移后重复执行）
-- 原则（docs/12-data.md, docs/20-contracts.md, docs/23-role-contracts.md）：
--   1. openforum_app 仅拥有业务 DML 权限，严禁 DDL（CREATE/ALTER/DROP/TRUNCATE）。
--   2. 不可变审计/账本/同意/抽取/履历/事件/擦除回执/快照候选表对 openforum_app 禁止 UPDATE/DELETE/TRUNCATE。
--   3. openforum_cleaner 仅拥有受限只读 + 显式可清理表的 DELETE 权限，严禁触碰账本与审计表。

-- 收紧 schema 与对象默认权限
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM openforum_app, openforum_cleaner;
GRANT USAGE ON SCHEMA public TO openforum_app, openforum_cleaner;

-- 应用角色：先授予全部现有表的基础 DML 与序列使用权
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO openforum_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO openforum_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM openforum_app;

-- 迁移元表对应用角色只读（防止应用篡改迁移记录）
DO $$
BEGIN
  IF to_regclass('public._openforum_migrations') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public."_openforum_migrations" FROM openforum_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public."_openforum_migrations" FROM openforum_cleaner;
  END IF;
END
$$;

-- 不可变表清单：禁止 openforum_app 执行 UPDATE / DELETE / TRUNCATE
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE
  public."audit",
  public."entries",
  public."transfers",
  public."consents",
  public."xp_entries",
  public."draw_order",
  public."moderator_history",
  public."entry_events",
  public."erasure_receipts",
  public."giveaway_candidates"
FROM openforum_app;

-- 确保上述不可变表仍允许 SELECT 与 INSERT（只增不改）
GRANT SELECT, INSERT ON TABLE
  public."audit",
  public."entries",
  public."transfers",
  public."consents",
  public."xp_entries",
  public."draw_order",
  public."moderator_history",
  public."entry_events",
  public."erasure_receipts",
  public."giveaway_candidates"
TO openforum_app;

-- 清理角色：默认全表只读，严禁 INSERT/UPDATE/TRUNCATE
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM openforum_cleaner;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM openforum_cleaner;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO openforum_cleaner;

-- 仅对允许周期清理的临时/过期表授予 DELETE（严禁授予任何不可变表/账本/审计表）
GRANT DELETE ON TABLE
  public."user_sessions",
  public."auth_challenges",
  public."pending_signups",
  public."rate_windows",
  public."drafts",
  public."outbound_links",
  public."idempotency",
  public."risk_signals",
  public."link_totals"
TO openforum_cleaner;

-- RC.4.2 R5 新增表权限（幂等补充，确保全量重跑 roles.sql 时维持最小权限）
DO $$
BEGIN
  IF to_regclass('public.works') IS NOT NULL THEN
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
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE
      public."topic_read_states",
      public."works",
      public."work_versions",
      public."work_media_assets",
      public."comment_experiences",
      public."work_feedbacks",
      public."feedback_releases",
      public."work_module_controls"
    FROM openforum_cleaner;
  END IF;
END
$$;
