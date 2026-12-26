-- OpenForum v1.2 — 0002_tighten_polymorphic_checks.sql
-- 按 docs/13-http.md 收紧互动表 votes / bookmarks 的多态目标类型，仅允许 topic / comment。

ALTER TABLE "votes"
  ADD CONSTRAINT "votes_kind_chk" CHECK ("kind" IN ('topic', 'comment'));

ALTER TABLE "bookmarks"
  ADD CONSTRAINT "bookmarks_kind_chk" CHECK ("kind" IN ('topic', 'comment'));
