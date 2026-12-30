import fs from "node:fs";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSeedWithClient } from "../../src/db/seed";
import { BadgeChipSchema } from "../../src/contracts/account";
import { AdminBadgeFieldsSchema } from "../../src/contracts/console";
import { CategorySummarySchema } from "../../src/contracts/forum";
import { LevelRuleSchema } from "../../src/contracts/settings";

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (process.env[key] !== undefined) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

function parseCsvLine(line: string): string[] {
  const res: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQ = !inQ;
      }
    } else if (ch === "," && !inQ) {
      res.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  res.push(cur);
  return res;
}

async function withRollback<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
}

async function insertUser(client: PoolClient, suffix: string): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO "users"
       ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until")
     VALUES ($1, $2, $3, $4, 'user', 'active', now() + interval '7 days')
     RETURNING "id"::text`,
    [
      `u_${suffix}`,
      `u_${suffix}@example.test`,
      `u_${suffix}@example.test`,
      `User ${suffix}`,
    ],
  );
  return res.rows[0]!.id;
}

async function insertTopic(
  client: PoolClient,
  categoryId: string,
  authorId: string,
  title: string,
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO "topics"
       ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status")
     VALUES ($1, $2, $3, 'hello world', '<p>hello world</p>', 'discussion', 'published')
     RETURNING "id"::text`,
    [categoryId, authorId, title],
  );
  return res.rows[0]!.id;
}

async function insertComment(
  client: PoolClient,
  topicId: string,
  authorId: string,
  floor: number | null,
  status: string = "published",
  parentId: string | null = null,
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO "comments"
       ("topic_id", "author_id", "floor", "parent_id", "body_md", "body_html", "status")
     VALUES ($1, $2, $3, $4, 'reply body', '<p>reply body</p>', $5)
     RETURNING "id"::text`,
    [topicId, authorId, floor, parentId, status],
  );
  return res.rows[0]!.id;
}

describe("M1-02 / M1-03 PostgreSQL Schema, Constraints, Roles & Seed", () => {
  const repoRoot = process.cwd();
  let migrationPool: Pool;
  let appPool: Pool;
  let defaultCategoryId: string;
  let systemWalletId: string;

  beforeAll(async () => {
    loadDotEnvIfPresent(repoRoot);
    const migUrl = process.env.MIGRATION_DATABASE_URL;
    const appUrl = process.env.DATABASE_URL;
    if (!migUrl || !appUrl) {
      throw new Error("缺少 MIGRATION_DATABASE_URL 或 DATABASE_URL");
    }
    migrationPool = new Pool({ connectionString: migUrl, max: 4 });
    appPool = new Pool({ connectionString: appUrl, max: 4 });
    migrationPool.on("error", () => {});
    appPool.on("error", () => {});

    const cat = await migrationPool.query<{ id: string }>(
      `SELECT "id"::text FROM "categories" WHERE "slug" = 'general'`,
    );
    defaultCategoryId = cat.rows[0]!.id;

    const sysW = await migrationPool.query<{ id: string }>(
      `SELECT "id"::text FROM "wallets" WHERE "kind" = 'system'`,
    );
    systemWalletId = sysW.rows[0]!.id;
  });

  afterAll(async () => {
    await migrationPool.end().catch(() => {});
    await appPool.end().catch(() => {});
  });

  it("Q006: 精确对齐 85 张基线表与 909 个基线字段，并包含 R5 增量 8 张表与 3 个 render_version 列", async () => {
    const csvLines = fs
      .readFileSync(path.join(repoRoot, "contracts", "data-dictionary.csv"), "utf8")
      .trim()
      .split(/\r?\n/)
      .slice(1);

    const expected = new Map<string, { type: string; nullable: boolean }>();
    const expectedTables = new Set<string>();
    for (const line of csvLines) {
      const [, table, col, type, nullable] = parseCsvLine(line);
      expectedTables.add(table!.trim());
      expected.set(`${table!.trim()}.${col!.trim()}`, {
        type: type!.trim(),
        nullable: nullable!.trim() === "Y",
      });
    }
    expect(expectedTables.size).toBe(85);
    expect(expected.size).toBe(909);

    const r5AddedTables = new Set([
      "topic_read_states",
      "works",
      "work_versions",
      "work_media_assets",
      "comment_experiences",
      "work_feedbacks",
      "feedback_releases",
      "work_module_controls",
    ]);
    const r5AddedColumns = new Set([
      "topics.render_version",
      "comments.render_version",
      "topic_updates.render_version",
    ]);

    const actualRes = await migrationPool.query<{
      table_name: string;
      column_name: string;
      udt_name: string;
      is_nullable: string;
      numeric_precision: number | null;
      numeric_scale: number | null;
    }>(`
      SELECT c.table_name, c.column_name, c.udt_name, c.is_nullable, c.numeric_precision, c.numeric_scale
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND t.table_type = 'BASE TABLE'
        AND c.table_name <> '_openforum_migrations'
      ORDER BY c.table_name, c.ordinal_position
    `);

    const actualTables = new Set(actualRes.rows.map((r) => r.table_name));
    expect(actualTables.size).toBe(expectedTables.size + r5AddedTables.size);
    for (const tbl of expectedTables) {
      expect(actualTables.has(tbl), `缺少基线表: ${tbl}`).toBe(true);
    }
    for (const tbl of r5AddedTables) {
      expect(actualTables.has(tbl), `缺少 R5 新增表: ${tbl}`).toBe(true);
    }

    const udtMap = (r: (typeof actualRes.rows)[number]): string => {
      if (r.udt_name === "int8") return "bigint";
      if (r.udt_name === "int4") return "integer";
      if (r.udt_name === "bool") return "boolean";
      if (r.udt_name === "timestamptz") return "timestamptz";
      if (r.udt_name === "numeric") return `numeric(${r.numeric_precision},${r.numeric_scale})`;
      return r.udt_name;
    };

    let matchedBaselineCols = 0;
    let matchedR5RenderCols = 0;
    for (const r of actualRes.rows) {
      const key = `${r.table_name}.${r.column_name}`;
      if (r5AddedTables.has(r.table_name)) {
        continue;
      }
      if (r5AddedColumns.has(key)) {
        expect(udtMap(r), `R5 新增字段类型不匹配: ${key}`).toBe("integer");
        expect(r.is_nullable === "YES", `R5 新增字段应非空: ${key}`).toBe(false);
        matchedR5RenderCols += 1;
        continue;
      }
      const exp = expected.get(key);
      expect(exp, `未在数据字典或 R5 迁移中定义: ${key}`).toBeDefined();
      expect(udtMap(r), `字段类型不匹配: ${key}`).toBe(exp!.type);
      expect(r.is_nullable === "YES", `可空性不匹配: ${key}`).toBe(exp!.nullable);
      matchedBaselineCols += 1;
    }
    expect(matchedBaselineCols).toBe(909);
    expect(matchedR5RenderCols).toBe(3);
  });

  it("Q006: 跨帖引用 comments.parent_id、topics.accepted_id 与 topics.recommended_id 均被拒绝", async () => {
    const suffix = `${Date.now()}_cross`;
    await withRollback(migrationPool, async (client) => {
      const u = await insertUser(client, suffix);
      const t1 = await insertTopic(client, defaultCategoryId, u, "Topic 1");
      const t2 = await insertTopic(client, defaultCategoryId, u, "Topic 2");
      const c2 = await insertComment(client, t2, u, 1);

      // 1) comments.parent_id 跨帖
      await client.query("SAVEPOINT sp_parent");
      await expect(
        insertComment(client, t1, u, 1, "published", c2),
      ).rejects.toMatchObject({ code: "23503" });
      await client.query("ROLLBACK TO SAVEPOINT sp_parent");

      // 2) topics.accepted_id 跨帖（延迟外键，用 SET CONSTRAINTS IMMEDIATE 触发验证）
      await client.query("SAVEPOINT sp_accepted");
      await client.query(`UPDATE "topics" SET "accepted_id" = $1 WHERE "id" = $2`, [c2, t1]);
      await expect(
        client.query(`SET CONSTRAINTS "topics_accepted_same_topic_fk" IMMEDIATE`),
      ).rejects.toMatchObject({ code: "23503" });
      await client.query("ROLLBACK TO SAVEPOINT sp_accepted");

      // 3) topics.recommended_id 跨帖
      await client.query("SAVEPOINT sp_rec");
      await client.query(`UPDATE "topics" SET "recommended_id" = $1 WHERE "id" = $2`, [c2, t1]);
      await expect(
        client.query(`SET CONSTRAINTS "topics_recommended_same_topic_fk" IMMEDIATE`),
      ).rejects.toMatchObject({ code: "23503" });
      await client.query("ROLLBACK TO SAVEPOINT sp_rec");

      // 同帖采纳与推荐成功
      const c1 = await insertComment(client, t1, u, 1);
      await client.query(
        `UPDATE "topics" SET "accepted_id" = $1, "recommended_id" = $1 WHERE "id" = $2`,
        [c1, t1],
      );
      await client.query(`SET CONSTRAINTS ALL IMMEDIATE`);
    });
  });

  it("Q006: 重复 (provider, subject) 与重复 (topic_id, floor) 均被拒绝", async () => {
    const suffix = `${Date.now()}_dup`;
    await withRollback(migrationPool, async (client) => {
      const u1 = await insertUser(client, `${suffix}_1`);
      const u2 = await insertUser(client, `${suffix}_2`);

      await client.query(
        `INSERT INTO "identities" ("user_id", "provider", "subject", "linked_at")
         VALUES ($1, 'github', $2, now())`,
        [u1, `sub_${suffix}`],
      );
      await client.query("SAVEPOINT sp_id");
      await expect(
        client.query(
          `INSERT INTO "identities" ("user_id", "provider", "subject", "linked_at")
           VALUES ($1, 'github', $2, now())`,
          [u2, `sub_${suffix}`],
        ),
      ).rejects.toMatchObject({ code: "23505" });
      await client.query("ROLLBACK TO SAVEPOINT sp_id");

      const t = await insertTopic(client, defaultCategoryId, u1, "Dup floor topic");
      await insertComment(client, t, u1, 1);
      await client.query("SAVEPOINT sp_floor");
      await expect(insertComment(client, t, u2, 1)).rejects.toMatchObject({ code: "23505" });
      await client.query("ROLLBACK TO SAVEPOINT sp_floor");

      // 多个 pending_review（floor 为 NULL）不冲突
      await insertComment(client, t, u1, null, "pending_review");
      await insertComment(client, t, u2, null, "pending_review");
    });
  });

  it("Q006: floor 分配后不可改，且首次公开必须有正整数 floor", async () => {
    const suffix = `${Date.now()}_floor`;
    await withRollback(migrationPool, async (client) => {
      const u = await insertUser(client, suffix);
      const t = await insertTopic(client, defaultCategoryId, u, "Floor immutability");

      // 公开无 floor 被拒
      await client.query("SAVEPOINT sp_pub_null");
      await expect(insertComment(client, t, u, null, "published")).rejects.toMatchObject({
        code: "23514",
      });
      await client.query("ROLLBACK TO SAVEPOINT sp_pub_null");

      // 分配后修改 floor 被拒
      const c = await insertComment(client, t, u, 1);
      await client.query("SAVEPOINT sp_mod_floor");
      await expect(
        client.query(`UPDATE "comments" SET "floor" = 2 WHERE "id" = $1`, [c]),
      ).rejects.toMatchObject({ code: "23514" });
      await client.query("ROLLBACK TO SAVEPOINT sp_mod_floor");
    });
  });

  it("Q006: 单帖第 4 个标签被触发器拒绝", async () => {
    const suffix = `${Date.now()}_tags`;
    await withRollback(migrationPool, async (client) => {
      const u = await insertUser(client, suffix);
      const t = await insertTopic(client, defaultCategoryId, u, "Tag limit topic");
      const tagIds: string[] = [];
      for (let i = 1; i <= 4; i++) {
        const res = await client.query<{ id: string }>(
          `INSERT INTO "tags" ("slug", "name", "status") VALUES ($1, $2, 'active') RETURNING "id"::text`,
          [`tag_${suffix}_${i}`, `Tag ${i}`],
        );
        tagIds.push(res.rows[0]!.id);
      }
      for (let i = 0; i < 3; i++) {
        await client.query(
          `INSERT INTO "topic_tags" ("topic_id", "tag_id") VALUES ($1, $2)`,
          [t, tagIds[i]],
        );
      }
      await client.query("SAVEPOINT sp_tag4");
      await expect(
        client.query(`INSERT INTO "topic_tags" ("topic_id", "tag_id") VALUES ($1, $2)`, [
          t,
          tagIds[3],
        ]),
      ).rejects.toMatchObject({ code: "23514" });
      await client.query("ROLLBACK TO SAVEPOINT sp_tag4");
    });
  });

  it("Q006: 双分录 transfer 缺少第 2 条或合计不为 0 在 COMMIT 时失败", async () => {
    const suffix = `${Date.now()}_ledger`;
    // 创建临时用户与钱包，测试完用 migrationPool 在 COMMIT 失败后清理（或用 ROLLBACK）
    const setupClient = await migrationPool.connect();
    let userId = "";
    let userWalletId = "";
    try {
      await setupClient.query("BEGIN");
      userId = await insertUser(setupClient, suffix);
      const wRes = await setupClient.query<{ id: string }>(
        `INSERT INTO "wallets" ("user_id", "balance", "frozen", "kind")
         VALUES ($1, 100, 0, 'member') RETURNING "id"::text`,
        [userId],
      );
      userWalletId = wRes.rows[0]!.id;
      await setupClient.query("COMMIT");

      // 场景 1: 只有 1 条分录 -> COMMIT 失败
      const c1 = await migrationPool.connect();
      try {
        await c1.query("BEGIN");
        const tr = await c1.query<{ id: string }>(
          `INSERT INTO "transfers" ("idem_key", "from_id", "to_id", "amount", "kind")
           VALUES ($1, $2, $3, 10, 'grant') RETURNING "id"::text`,
          [`idem_one_${suffix}`, systemWalletId, userWalletId],
        );
        await c1.query(
          `INSERT INTO "entries" ("transfer_id", "wallet_id", "delta") VALUES ($1, $2, -10)`,
          [tr.rows[0]!.id, systemWalletId],
        );
        await expect(c1.query("COMMIT")).rejects.toMatchObject({ code: "23514" });
      } finally {
        await c1.query("ROLLBACK").catch(() => {});
        c1.release();
      }

      // 场景 2: 有 2 条分录但合计不为 0 -> COMMIT 失败
      const c2 = await migrationPool.connect();
      try {
        await c2.query("BEGIN");
        const tr = await c2.query<{ id: string }>(
          `INSERT INTO "transfers" ("idem_key", "from_id", "to_id", "amount", "kind")
           VALUES ($1, $2, $3, 10, 'grant') RETURNING "id"::text`,
          [`idem_unbal_${suffix}`, systemWalletId, userWalletId],
        );
        await c2.query(
          `INSERT INTO "entries" ("transfer_id", "wallet_id", "delta") VALUES ($1, $2, -10), ($1, $3, 9)`,
          [tr.rows[0]!.id, systemWalletId, userWalletId],
        );
        await expect(c2.query("COMMIT")).rejects.toMatchObject({ code: "23514" });
      } finally {
        await c2.query("ROLLBACK").catch(() => {});
        c2.release();
      }

      // 场景 3: 平衡双分录 -> 在同一事务内 SET CONSTRAINTS ALL IMMEDIATE 通过后回滚
      await withRollback(migrationPool, async (c3) => {
        const tr = await c3.query<{ id: string }>(
          `INSERT INTO "transfers" ("idem_key", "from_id", "to_id", "amount", "kind")
           VALUES ($1, $2, $3, 10, 'grant') RETURNING "id"::text`,
          [`idem_ok_${suffix}`, systemWalletId, userWalletId],
        );
        await c3.query(
          `INSERT INTO "entries" ("transfer_id", "wallet_id", "delta") VALUES ($1, $2, -10), ($1, $3, 10)`,
          [tr.rows[0]!.id, systemWalletId, userWalletId],
        );
        await c3.query("SET CONSTRAINTS ALL IMMEDIATE");
      });
    } finally {
      if (userWalletId) {
        await setupClient.query(`DELETE FROM "wallets" WHERE "id" = $1`, [userWalletId]).catch(() => {});
      }
      if (userId) {
        await setupClient.query(`DELETE FROM "users" WHERE "id" = $1`, [userId]).catch(() => {});
      }
      setupClient.release();
    }
  });

  it("Q006: 活跃评论活动同主题唯一约束生效", async () => {
    const suffix = `${Date.now()}_ga`;
    await withRollback(migrationPool, async (client) => {
      const u = await insertUser(client, suffix);
      const t = await insertTopic(client, defaultCategoryId, u, "Giveaway topic");
      await client.query(
        `INSERT INTO "giveaways"
           ("owner_id", "topic_id", "official", "entry_mode", "allow_op", "result_visibility",
            "title", "description", "starts_at", "closes_at", "draw_at", "rules_revision",
            "rules_snapshot", "max_entries", "minimum", "state")
         VALUES ($1, $2, false, 'comment', false, 'masked',
                 'Test Giveaway 1', 'Description for test giveaway 1',
                 now(), now() + interval '1 day', now() + interval '2 days', 1,
                 '{}'::jsonb, 100, 1, 'open')`,
        [u, t],
      );
      await client.query("SAVEPOINT sp_ga");
      await expect(
        client.query(
          `INSERT INTO "giveaways"
             ("owner_id", "topic_id", "official", "entry_mode", "allow_op", "result_visibility",
              "title", "description", "starts_at", "closes_at", "draw_at", "rules_revision",
              "rules_snapshot", "max_entries", "minimum", "state")
           VALUES ($1, $2, false, 'phrase', false, 'masked',
                   'Test Giveaway 2', 'Description for test giveaway 2',
                   now(), now() + interval '1 day', now() + interval '2 days', 1,
                   '{}'::jsonb, 100, 1, 'submitted')`,
          [u, t],
        ),
      ).rejects.toMatchObject({ code: "23505" });
      await client.query("ROLLBACK TO SAVEPOINT sp_ga");
    });
  });

  it("Q007: openforum_app 禁止 DDL 且对不可变表禁止 UPDATE/DELETE", async () => {
    await expect(
      appPool.query(`CREATE TABLE "_should_fail_app_ddl" ("id" int)`),
    ).rejects.toMatchObject({ code: "42501" });

    const immutableTables = [
      "audit",
      "entries",
      "transfers",
      "consents",
      "xp_entries",
      "draw_order",
      "moderator_history",
      "entry_events",
      "erasure_receipts",
      "giveaway_candidates",
    ];
    for (const table of immutableTables) {
      await expect(
        appPool.query(`UPDATE "${table}" SET "version" = "version" + 1 WHERE false`),
        `openforum_app 不应能 UPDATE ${table}`,
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        appPool.query(`DELETE FROM "${table}" WHERE false`),
        `openforum_app 不应能 DELETE ${table}`,
      ).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("Q007: 幂等种子数量精确、不含假用户/假帖，且修改站名后再 Seed 不覆盖无重复", async () => {
    const counts = await migrationPool.query<{
      categories: string;
      badges: string;
      sys_wallets: string;
      levels: string;
      tasks: string;
      legal: string;
      users: string;
      topics: string;
    }>(`
      SELECT
        (SELECT count(*)::text FROM "categories") AS categories,
        (SELECT count(*)::text FROM "badges") AS badges,
        (SELECT count(*)::text FROM "wallets" WHERE "kind" = 'system') AS sys_wallets,
        (SELECT count(*)::text FROM "level_rules" WHERE "revision" = 1) AS levels,
        (SELECT count(*)::text FROM "task_definitions" WHERE "revision" = 1) AS tasks,
        (SELECT count(*)::text FROM "legal_documents" WHERE "revision" = 1 AND "status" = 'draft') AS legal,
        (SELECT count(*)::text FROM "users") AS users,
        (SELECT count(*)::text FROM "topics") AS topics
    `);
    const c = counts.rows[0]!;
    expect(Number(c.categories)).toBe(5);
    expect(Number(c.badges)).toBe(5);
    expect(Number(c.sys_wallets)).toBe(1);
    expect(Number(c.levels)).toBe(10);
    expect(Number(c.tasks)).toBe(6);
    expect(Number(c.legal)).toBe(14);
    expect(Number(c.users)).toBe(0);
    expect(Number(c.topics)).toBe(0);

    await withRollback(migrationPool, async (client) => {
      // 修改站名后再次执行 Seed，确认无重复且站名未被覆盖
      await client.query(
        `UPDATE "settings"
         SET "value" = jsonb_set("value", '{name}', '"MyCustomForum"'::jsonb)
         WHERE "config_key" = 'site' AND "state" = 'published'`,
      );
      const summary = await runSeedWithClient(client, repoRoot);
      expect(summary).toEqual({
        categories: 0,
        badges: 0,
        systemWallet: 0,
        levelRules: 0,
        taskDefinitions: 0,
        settings: 0,
        legalDocuments: 0,
      });
      const siteAfter = await client.query<{ name: string }>(
        `SELECT "value"->>'name' AS name FROM "settings" WHERE "config_key" = 'site' AND "state" = 'published'`,
      );
      expect(siteAfter.rows.length).toBe(1);
      expect(siteAfter.rows[0]!.name).toBe("MyCustomForum");
    });
  });

  it("Q006: votes/bookmarks 多态目标仅允许 topic/comment", async () => {
    const suffix = `${Date.now()}_poly`;
    await withRollback(migrationPool, async (client) => {
      const u = await insertUser(client, suffix);

      const tagRes = await client.query<{ id: string }>(
        `INSERT INTO "tags" ("slug", "name", "status") VALUES ($1, 'Bad Tag', 'active') RETURNING "id"::text`,
        [`tag_${suffix}`],
      );
      const badTargets: Array<readonly ["user" | "category" | "tag", string]> = [
        ["user", u],
        ["category", defaultCategoryId],
        ["tag", tagRes.rows[0]!.id],
      ];

      for (const [badKind, targetId] of badTargets) {
        await client.query("SAVEPOINT sp_vote_bad");
        await expect(
          client.query(
            `INSERT INTO "votes" ("user_id", "kind", "resource_id", "value")
             VALUES ($1, $2, $3, 'like')`,
            [u, badKind, targetId],
          ),
        ).rejects.toMatchObject({ code: "23514" });
        await client.query("ROLLBACK TO SAVEPOINT sp_vote_bad");

        await client.query("SAVEPOINT sp_bm_bad");
        await expect(
          client.query(
            `INSERT INTO "bookmarks" ("user_id", "kind", "resource_id")
             VALUES ($1, $2, $3)`,
            [u, badKind, targetId],
          ),
        ).rejects.toMatchObject({ code: "23514" });
        await client.query("ROLLBACK TO SAVEPOINT sp_bm_bad");
      }

      // 合法 topic 目标可通过
      const t = await insertTopic(client, defaultCategoryId, u, "Poly valid topic");
      await client.query(
        `INSERT INTO "votes" ("user_id", "kind", "resource_id", "value") VALUES ($1, 'topic', $2, 'like')`,
        [u, t],
      );
      await client.query(
        `INSERT INTO "bookmarks" ("user_id", "kind", "resource_id") VALUES ($1, 'topic', $2)`,
        [u, t],
      );
    });
  });

  it("Q007: 真实 PG 种子行 100% 通过 src/contracts 校验且 settings 覆盖全部 16 分区", async () => {
    const catRows = await migrationPool.query<{
      id: string;
      slug: string;
      name: string;
      description: string;
      icon: string;
      color: string;
      position: number;
      is_qa: boolean;
    }>(`SELECT "id"::text, "slug", "name", "description", "icon", "color", "position", "is_qa" FROM "categories"`);
    expect(catRows.rows.length).toBe(5);
    for (const r of catRows.rows) {
      expect(
        CategorySummarySchema.safeParse({
          id: r.id,
          slug: r.slug,
          name: r.name,
          description: r.description,
          icon: r.icon,
          color: r.color,
          position: r.position,
          isQa: r.is_qa,
        }).success,
        `分类种子校验失败: ${r.slug} (${r.icon}/${r.color})`,
      ).toBe(true);
    }

    const badgeRows = await migrationPool.query<{
      slug: string;
      name: string;
      icon: string;
      color: string;
      priority: number;
    }>(`SELECT "slug", "name", "icon", "color", "priority" FROM "badges"`);
    expect(badgeRows.rows.length).toBe(5);
    for (const r of badgeRows.rows) {
      expect(
        BadgeChipSchema.safeParse({
          slug: r.slug,
          name: r.name,
          icon: r.icon,
          color: r.color,
        }).success,
        `徽章种子 BadgeChip 校验失败: ${r.slug}`,
      ).toBe(true);
      expect(
        AdminBadgeFieldsSchema.safeParse({
          slug: r.slug,
          name: r.name,
          icon: r.icon,
          color: r.color,
          priority: r.priority,
        }).success,
        `徽章种子 AdminBadgeFields 校验失败: ${r.slug}`,
      ).toBe(true);
    }

    const levelRows = await migrationPool.query<{
      level: number;
      name: string;
      min_xp: string;
      benefits: unknown;
      icon: string;
      color: string;
    }>(`SELECT "level", "name", "min_xp"::text, "benefits", "icon", "color" FROM "level_rules" WHERE "revision" = 1 ORDER BY "level"`);
    expect(levelRows.rows.length).toBe(10);
    for (const r of levelRows.rows) {
      expect(
        LevelRuleSchema.safeParse({
          level: r.level,
          name: r.name,
          minXp: Number(r.min_xp),
          benefits: r.benefits,
          icon: r.icon,
          color: r.color,
        }).success,
        `等级种子校验失败: Lv.${r.level} (${r.icon}/${r.color})`,
      ).toBe(true);
    }

    const settingsKeys = await migrationPool.query<{ config_key: string }>(
      `SELECT "config_key" FROM "settings" WHERE "state" = 'published' ORDER BY "config_key"`,
    );
    expect(settingsKeys.rows.length).toBe(16);
    expect(settingsKeys.rows.map((r) => r.config_key)).toContain("taskSeeds");
  });
});
