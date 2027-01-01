/**
 * HelloPit · OpenForum v1.2 RC.4.2 R5.1 登录态真实浏览器业务闭环 E2E 测试
 *
 * 严格约束：
 * - 严禁直接注入登录 Cookie（不使用 context.addCookies）
 * - 严禁直连数据库写入最终业务状态替代真实用户界面操作
 * - 仅在 beforeAll 中准备隔离 RUN_ID 测试账号（真实 scrypt 哈希 + 加密 TOTP）、隔离分类与开关
 * - 全部登录走 /login 表单 + 真实 TOTP，核心流程 01–08 与 09.2 均走真实界面
 * - afterAll 精确恢复原 settings.features 并清理本次 RUN_ID 数据
 *
 * 环境变量：
 * - E2E_BASE_URL       默认 http://127.0.0.1:3000
 * - R51_ARTIFACTS_DIR  可选，若设置则保存关键登录态脱敏截图
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { generateSecret, generateSync } from "otplib";
import { Pool } from "pg";
import { encryptEnvelope, hashPassword } from "../../src/lib/crypto";
import { attachErrorCollector } from "./helpers/guards";

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const ARTIFACTS_DIR = process.env.R51_ARTIFACTS_DIR
  ? path.resolve(process.env.R51_ARTIFACTS_DIR)
  : null;
const RUN_ID = crypto.randomBytes(3).toString("hex");
const COMMENT_PAGE_SIZE = 30;

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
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

interface TestUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
  password: string;
  role: "user" | "moderator" | "admin";
  totpSecret?: string;
}

const lastTotpStep = new Map<string, number>();

async function getFreshTotp(secret: string): Promise<string> {
  const norm = secret.replace(/\s+/g, "").toUpperCase();
  const prev = lastTotpStep.get(norm) ?? -1;
  let now = Date.now();
  let step = Math.floor(now / 30_000);
  if (step <= prev) {
    await new Promise((r) => setTimeout(r, Math.max(250, (prev + 1) * 30_000 + 350 - now)));
    now = Date.now();
    step = Math.floor(now / 30_000);
  }
  lastTotpStep.set(norm, step);
  return generateSync({ secret: norm });
}

function generateBase32Secret(): string {
  return generateSecret();
}

async function dismissCookieBanner(page: Page): Promise<void> {
  const btn = page.getByRole("button", { name: "全部拒绝" });
  if (await btn.isVisible({ timeout: 500 }).catch(() => false)) {
    await btn.click();
  }
}

async function loginViaUi(page: Page, user: TestUser): Promise<void> {
  await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle" });
  await dismissCookieBanner(page);
  await page.locator("#login-email").fill(user.email);
  await page.locator("#login-password").fill(user.password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  if (user.totpSecret) {
    await page.waitForURL(/\/auth\/challenge/, { timeout: 20_000 });
    await page.locator("#challenge-code").fill(await getFreshTotp(user.totpSecret));
    await page.getByRole("button", { name: /完成验证并登录/ }).click();
    await page.waitForURL(
      (u) => !u.pathname.startsWith("/auth/challenge") && !u.pathname.startsWith("/login"),
      { timeout: 20_000 },
    );
  } else {
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20_000 });
  }
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(300);
}

async function logoutViaApi(page: Page): Promise<void> {
  // 先离开含 TopicReadTracker 的主题详情页，确保离页 keepalive 在撤销会话前完成，避免注销后上报 401
  if (page.url().includes("/t/")) {
    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
  }
  await page.evaluate(async () => {
    const csrfRes = await fetch("/api/auth/context", {
      credentials: "same-origin",
      cache: "no-store",
    });
    const csrfJson = (await csrfRes.json().catch(() => null)) as {
      data?: { csrf?: string };
    } | null;
    const token = csrfJson?.data?.csrf ?? "";
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: token ? { "X-CSRF-Token": token } : {},
    });
  });
  await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
}

async function fetchCsrfFromPage(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const res = await fetch("/api/auth/context", {
      credentials: "same-origin",
      cache: "no-store",
    });
    const json = (await res.json()) as { data?: { csrf?: string } };
    return json.data?.csrf ?? "";
  });
}

async function maybeShot(page: Page, filename: string): Promise<void> {
  if (!ARTIFACTS_DIR) return;
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, filename), fullPage: false });
}

test.describe.serial("R5.1 登录态真实浏览器业务闭环（01–08 & 09.2）", () => {
  let pool: Pool;
  let prevFeaturesRow: { id: string; revision: string; state: string; value: Record<string, unknown> } | null = null;
  let insertedFeaturesSettingsId: string | null = null;
  let originalSiteFeatures: Record<string, unknown> = {};

  let catAId = "";
  let catASlug = "";
  let catBId = "";

  let author!: TestUser;
  let workAuthor!: TestUser;
  let member!: TestUser;
  let member2!: TestUser;
  let modA!: TestUser;
  let modB!: TestUser;
  let admin1!: TestUser;
  let admin2!: TestUser;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdWorkIds: string[] = [];
  const createdDomainControls: string[] = [];

  // 跨用例共享状态
  let citeTopicId = "";
  let citeComment30Id = "";
  let citeComment31Id = "";
  let paperWingTopicId = "";
  let paperWingWorkId = "";
  let paperWingV12Id = "";
  let paperWingV13Id = "";
  let paperWingV14Id = "";
  let paperWingFeedbackId = "";
  let externalWorkTopicId = "";
  let externalWorkId = "";
  let externalWorkVersionId = "";
  let externalJumpHref = "";
  let reportV12CaseId = "";

  async function seedUser(
    suffix: string,
    role: "user" | "moderator" | "admin",
    displayName: string,
    withMfa: boolean,
  ): Promise<TestUser> {
    const username = `r51_${RUN_ID}_${suffix}`.slice(0, 24);
    const email = `r51-${RUN_ID}-${suffix}@example.invalid`;
    const password = `R51Pass!${crypto.randomBytes(6).toString("hex")} safe`;
    const passwordHash = await hashPassword(password, { username, email }, { skipPolicyCheck: true });

    const res = await pool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status",
          "reputation", "received_likes", "sandbox_until", "password_hash", "verified_at", "created_at")
       VALUES ($1, $2, $3, $4, $5, 'active', 200, 5, now() - interval '30 days', $6, now() - interval '30 days', now() - interval '30 days')
       RETURNING "id"::text`,
      [username, email, email, displayName, role, passwordHash],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);

    // 预写入已发布的强制法律同意记录，避免登录后被拦截在同意弹窗
    const pubLegal = await pool.query<{ id: string }>(
      `SELECT DISTINCT ON ("slug") "id"::text
       FROM "legal_documents"
       WHERE "locale" = 'zh-CN' AND "status" = 'published' AND "mandatory" = true
       ORDER BY "slug", "revision" DESC`,
    );
    for (const doc of pubLegal.rows) {
      await pool.query(
        `INSERT INTO "consents" ("user_id", "document_id", "action", "occurred_at")
         VALUES ($1, $2, 'accept', now())
         ON CONFLICT DO NOTHING`,
        [id, doc.id],
      );
    }

    let totpSecret: string | undefined;
    if (withMfa) {
      totpSecret = generateBase32Secret();
      const sealed = encryptEnvelope(totpSecret, `mfa:${id}`).envelope;
      await pool.query(
        `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
         VALUES ($1, $2, 0, now())`,
        [id, sealed],
      );
    }

    return { id, username, email, displayName, password, role, totpSecret };
  }

  async function waitFeaturesApplied(expectWorksEnabled: boolean): Promise<void> {
    await expect
      .poll(
        async () => {
          const r = await fetch(`${BASE_URL}/works`, { cache: "no-store" });
          const html = await r.text();
          const looksClosed = html.includes("暂未开启") || html.includes("暂未开放") || html.includes("已关闭");
          return expectWorksEnabled ? !looksClosed : looksClosed;
        },
        { timeout: 15_000, intervals: [600, 1000] },
      )
      .toBe(true);
  }

  test.beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    const conn = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!conn) {
      throw new Error("缺少 MIGRATION_DATABASE_URL 或 DATABASE_URL，无法准备 R5.1 隔离夹具");
    }
    if (!process.env.APP_ENCRYPTION_KEY) {
      throw new Error("缺少 APP_ENCRYPTION_KEY，无法生成可由服务端解密的测试 MFA 因子");
    }

    pool = new Pool({ connectionString: conn, max: 4 });
    pool.on("error", () => {});

    // 备份并开启作品相关开关（严格保持 workImageUpload=false）
    const fRes = await pool.query<{
      id: string;
      revision: string;
      state: string;
      value: Record<string, unknown>;
    }>(
      `SELECT "id"::text, "revision"::text, "state", "value"
       FROM "settings"
       WHERE "config_key" = 'features' AND "state" = 'published'
       ORDER BY "revision" DESC
       LIMIT 1`,
    );
    if (fRes.rows[0]) {
      prevFeaturesRow = fRes.rows[0];
      originalSiteFeatures = fRes.rows[0].value;
      await pool.query(`UPDATE "settings" SET "state" = 'archived' WHERE "id" = $1`, [
        fRes.rows[0].id,
      ]);
    }
    const nextRev = Number(fRes.rows[0]?.revision ?? "0") + 1;
    const mergedFeatures = {
      ...originalSiteFeatures,
      works: true,
      workSubmissions: true,
      workRuntime: true,
      workFeatured: true,
      workSampleGallery: true,
      workImageUpload: false,
    };
    const insF = await pool.query<{ id: string }>(
      `INSERT INTO "settings" ("config_key", "revision", "state", "value")
       VALUES ('features', $1, 'published', $2::jsonb)
       RETURNING "id"::text`,
      [nextRev, JSON.stringify(mergedFeatures)],
    );
    insertedFeaturesSettingsId = insF.rows[0]!.id;

    // 隔离分类 A / B
    catASlug = `r51-a-${RUN_ID}`;
    const cARes = await pool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, 'R5.1 验收分类 A', 'Code2', '#2563eb', 90, false, 'active')
       RETURNING "id"::text`,
      [catASlug, `技术讨论-${RUN_ID}`],
    );
    catAId = cARes.rows[0]!.id;
    createdCategoryIds.push(catAId);

    const cBRes = await pool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, 'R5.1 验收分类 B', 'Layers', '#0f766e', 91, false, 'active')
       RETURNING "id"::text`,
      [`r51-b-${RUN_ID}`, `其他分区-${RUN_ID}`],
    );
    catBId = cBRes.rows[0]!.id;
    createdCategoryIds.push(catBId);

    // 隔离账号（管理员与版主均配备真实 TOTP；独立 workAuthor / member2 避免同账号发帖/回复限频 429）
    author = await seedUser("au", "admin", "林知远", true);
    workAuthor = await seedUser("wa", "admin", "沈嘉木", true);
    member = await seedUser("mb", "user", "陈思语", false);
    member2 = await seedUser("mb3", "user", "顾言澈", false);
    modA = await seedUser("ma", "moderator", "周明澈", true);
    modB = await seedUser("mb2", "moderator", "吴清扬", true);
    admin1 = author;
    admin2 = await seedUser("ad2", "admin", "苏景行", true);

    await pool.query(
      `INSERT INTO "moderator_scopes"
         ("user_id", "category_id", "permissions", "state", "starts_at", "ends_at",
          "accept_until", "assigned_by", "accepted_at", "reason")
       VALUES
         ($1, $2, '["review","report","lock"]'::jsonb, 'active', now() - interval '1 day', now() + interval '30 days', now() + interval '7 days', $5, now() - interval '1 day', 'R5.1 scope A'),
         ($3, $4, '["review","report","lock"]'::jsonb, 'active', now() - interval '1 day', now() + interval '30 days', now() + interval '7 days', $5, now() - interval '1 day', 'R5.1 scope B')`,
      [modA.id, catAId, modB.id, catBId, admin2.id],
    );

    await waitFeaturesApplied(true);
  });

  test.afterAll(async () => {
    if (!pool) return;
    try {
      // 恢复原始 settings.features
      if (insertedFeaturesSettingsId) {
        await pool.query(`DELETE FROM "settings" WHERE "id" = $1`, [insertedFeaturesSettingsId]).catch(() => {});
      }
      if (prevFeaturesRow) {
        await pool.query(`UPDATE "settings" SET "state" = $2 WHERE "id" = $1`, [
          prevFeaturesRow.id,
          prevFeaturesRow.state,
        ]).catch(() => {});
      }

      if (createdDomainControls.length > 0) {
        await pool
          .query(`DELETE FROM "work_module_controls" WHERE "target_key" = ANY($1::text[])`, [
            createdDomainControls,
          ])
          .catch(() => {});
      }

      // 查出本轮创建的所有 topicId（包含 UI 新建的主题）
      if (createdUserIds.length > 0) {
        const tRes = await pool
          .query<{ id: string }>(
            `SELECT "id"::text FROM "topics" WHERE "author_id" = ANY($1::bigint[])`,
            [createdUserIds],
          )
          .catch(() => ({ rows: [] as { id: string }[] }));
        for (const r of tRes.rows) {
          if (!createdTopicIds.includes(r.id)) createdTopicIds.push(r.id);
        }
      }

      if (createdTopicIds.length > 0) {
        const wRes = await pool
          .query<{ id: string }>(
            `SELECT "id"::text FROM "works" WHERE "topic_id" = ANY($1::bigint[])`,
            [createdTopicIds],
          )
          .catch(() => ({ rows: [] as { id: string }[] }));
        for (const r of wRes.rows) {
          if (!createdWorkIds.includes(r.id)) createdWorkIds.push(r.id);
        }
      }

      if (createdWorkIds.length > 0) {
        await pool
          .query(
            `DELETE FROM "outbound_links"
             WHERE "source_type" = 'work_version'
               AND "source_id" IN (SELECT "id" FROM "work_versions" WHERE "work_id" = ANY($1::bigint[]))`,
            [createdWorkIds],
          )
          .catch(() => {});
        await pool
          .query(
            `DELETE FROM "reports"
             WHERE "case_id" IN (
               SELECT "id" FROM "cases"
               WHERE "kind" = 'report_work_version'
                 AND "resource_id" IN (SELECT "id" FROM "work_versions" WHERE "work_id" = ANY($1::bigint[]))
             )`,
            [createdWorkIds],
          )
          .catch(() => {});
        await pool
          .query(
            `DELETE FROM "cases"
             WHERE "kind" = 'report_work_version'
               AND "resource_id" IN (SELECT "id" FROM "work_versions" WHERE "work_id" = ANY($1::bigint[]))`,
            [createdWorkIds],
          )
          .catch(() => {});
        await pool
          .query(
            `DELETE FROM "feedback_releases"
             WHERE "feedback_id" IN (SELECT "id" FROM "work_feedbacks" WHERE "work_id" = ANY($1::bigint[]))`,
            [createdWorkIds],
          )
          .catch(() => {});
        await pool
          .query(`DELETE FROM "work_feedbacks" WHERE "work_id" = ANY($1::bigint[])`, [createdWorkIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "work_module_controls" WHERE "scope" = 'work' AND "target_key" = ANY($1::text[])`, [
            createdWorkIds,
          ])
          .catch(() => {});
        await pool
          .query(`UPDATE "works" SET "current_version_id" = NULL WHERE "id" = ANY($1::bigint[])`, [
            createdWorkIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "work_versions" WHERE "work_id" = ANY($1::bigint[])`, [createdWorkIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "works" WHERE "id" = ANY($1::bigint[])`, [createdWorkIds])
          .catch(() => {});
      }

      if (createdTopicIds.length > 0) {
        await pool
          .query(
            `DELETE FROM "entry_events"
             WHERE "giveaway_id" IN (SELECT "id" FROM "giveaways" WHERE "topic_id" = ANY($1::bigint[]))`,
            [createdTopicIds],
          )
          .catch(() => {});
        await pool
          .query(
            `DELETE FROM "entry_intents"
             WHERE "giveaway_id" IN (SELECT "id" FROM "giveaways" WHERE "topic_id" = ANY($1::bigint[]))
                OR "comment_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = ANY($1::bigint[]))`,
            [createdTopicIds],
          )
          .catch(() => {});
        await pool
          .query(
            `DELETE FROM "giveaway_entries"
             WHERE "giveaway_id" IN (SELECT "id" FROM "giveaways" WHERE "topic_id" = ANY($1::bigint[]))`,
            [createdTopicIds],
          )
          .catch(() => {});
        await pool
          .query(`DELETE FROM "giveaways" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "topic_read_states" WHERE "topic_id" = ANY($1::bigint[])`, [
            createdTopicIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "topic_updates" WHERE "topic_id" = ANY($1::bigint[])`, [
            createdTopicIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "comment_experiences" WHERE "work_id" = ANY($1::bigint[])`, [
            createdWorkIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "outbound_links" WHERE "source_type" = 'topic' AND "source_id" = ANY($1::bigint[])`, [
            createdTopicIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "revisions" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "revisions" WHERE "comment_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = ANY($1::bigint[]))`, [
            createdTopicIds,
          ])
          .catch(() => {});
        await pool
          .query(`UPDATE "topics" SET "accepted_id" = NULL, "recommended_id" = NULL WHERE "id" = ANY($1::bigint[])`, [
            createdTopicIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "comments" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
      }

      if (createdUserIds.length > 0) {
        await pool
          .query(`DELETE FROM "checkins" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "drafts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "auth_challenges" WHERE "user_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "task_instances" WHERE "user_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "work_module_controls" WHERE "updated_by" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "topic_read_states" WHERE "user_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "reputation_events" WHERE "user_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "recovery_codes" WHERE "user_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await pool
          .query(
            `DELETE FROM "blocks" WHERE "user_id" = ANY($1::bigint[]) OR "blocked_id" = ANY($1::bigint[])`,
            [createdUserIds],
          )
          .catch(() => {});
        await pool
          .query(`DELETE FROM "follows" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "votes" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "bookmarks" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "reports" WHERE "reporter_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "cases" WHERE "assignee_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "user_sessions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "moderator_scopes" WHERE "user_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "wallets" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "consents" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
      }

      if (createdCategoryIds.length > 0) {
        await pool
          .query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds])
          .catch(() => {});
      }
    } finally {
      await pool.end().catch(() => {});
    }
  });

  test("01 & 02 · 代码引用跨楼层/跨页/版本隔离与标题/脚注/重复脚注全局唯一 ID", async ({ browser, page }) => {
    test.setTimeout(120_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginViaUi(page, author);

    // 1) 发布主楼：含相同二级标题、[^1] 脚注与首块代码（L2/L3 为 MAIN_LINE_2/3）
    const mainBody = [
      "## 重复章节",
      "",
      "主楼正文引用了脚注[^1]，下面给出核心配置。",
      "",
      "```ts",
      "const scope = 'main';",
      "const MAIN_LINE_2 = '主楼独有第二行';",
      "const MAIN_LINE_3 = '主楼独有第三行';",
      "export { scope, MAIN_LINE_2, MAIN_LINE_3 };",
      "```",
      "",
      "[^1]: 这是主楼的脚注说明内容。",
    ].join("\n");

    await page.goto(`${BASE_URL}/new?category=${encodeURIComponent(catASlug)}`, {
      waitUntil: "networkidle",
    });
    await page.locator("#topic-title").fill(`R51 代码引用与脚注隔离 ${RUN_ID}`);
    await page.locator('[data-editor-surface="true"]').fill(mainBody);
    await page.getByRole("button", { name: "发布主题" }).click();
    await page.waitForURL(/\/t\/([1-9][0-9]*)/, { timeout: 20_000 });
    citeTopicId = new URL(page.url()).pathname.split("/")[2]!;
    createdTopicIds.push(citeTopicId);
    await page.waitForLoadState("networkidle");

    // 2) 通过楼主工具追加说明（含相同二级标题、[^1] 与代码 L2/L3）
    await page.getByRole("button", { name: "追加说明" }).click();
    const updateBody = [
      "## 重复章节",
      "",
      "追加正文引用了同名脚注[^1]。",
      "",
      "```ts",
      "const scope = 'update';",
      "const UPDATE_LINE_2 = '追加独有第二行';",
      "const UPDATE_LINE_3 = '追加独有第三行';",
      "export { scope, UPDATE_LINE_2, UPDATE_LINE_3 };",
      "```",
      "",
      "[^1]: 这是楼主追加的脚注说明内容。",
    ].join("\n");
    await page.locator('section[aria-label="管理我的主题"] textarea').fill(updateBody);
    await page.locator('section[aria-label="管理我的主题"]').getByRole("button", { name: /发布追加|提交追加|发布/ }).click();
    await expect(page.getByText(/已追加说明/)).toBeVisible({ timeout: 15_000 });

    // 3) 仅用夹具填充 #1..#29 占位短回复以触发真实第 2 页（COMMENT_PAGE_SIZE=30，时间戳前移两小时避免干扰限频）
    for (let f = 1; f <= COMMENT_PAGE_SIZE - 1; f++) {
      await pool.query(
        `INSERT INTO "comments"
           ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "render_version", "created_at", "updated_at")
         VALUES ($1, $2, $3, $4, $5, 'published', 2, now() - interval '2 hours', now() - interval '2 hours')`,
        [citeTopicId, modB.id, f, `前置讨论楼层 ${f}`, `<p>前置讨论楼层 ${f}</p>`],
      );
    }
    await pool.query(
      `UPDATE "topics" SET "reply_count" = $2, "last_floor" = $2 WHERE "id" = $1`,
      [citeTopicId, COMMENT_PAGE_SIZE - 1],
    );

    // 4) 通过真实回复编辑器发布 #30（第 1 页末尾，重复引用 [^1] 两次）
    await page.goto(`${BASE_URL}/t/${citeTopicId}`, { waitUntil: "networkidle" });
    const reply30Body = [
      "## 重复章节",
      "",
      "第 30 楼首次引用[^1]，紧接着第二次引用[^1]。",
      "",
      "```ts",
      "const scope = 'page1-floor30';",
      "const FLOOR30_LINE_2 = '三十楼独有第二行';",
      "const FLOOR30_LINE_3 = '三十楼独有第三行';",
      "export { scope, FLOOR30_LINE_2, FLOOR30_LINE_3 };",
      "```",
      "",
      "[^1]: 这是第 30 楼的脚注说明内容。",
    ].join("\n");
    await page.locator('#reply-editor [data-editor-surface="true"]').fill(reply30Body);
    const r30ResPromise = page.waitForResponse(
      (r) => r.url().includes(`/api/topics/${citeTopicId}/comments`) && r.request().method() === "POST",
    );
    await page.locator("#reply-editor").getByRole("button", { name: "发表回复" }).click();
    const r30Res = await r30ResPromise;
    expect([200, 201]).toContain(r30Res.status());
    const r30Json = (await r30Res.json()) as { data: { id: string; floor: number } };
    citeComment30Id = r30Json.data.id;
    expect(r30Json.data.floor).toBe(30);

    // 5) 由独立成员 member 在新上下文通过真实回复编辑器发布 #31（第 2 页首楼，规避同用户 15s 限频）
    const memberCtx31 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const memberPage31 = await memberCtx31.newPage();
    try {
      await loginViaUi(memberPage31, member);
      await memberPage31.goto(`${BASE_URL}/t/${citeTopicId}`, { waitUntil: "networkidle" });
      const reply31Body = [
        "## 重复章节",
        "",
        "第 31 楼引用脚注[^1]。",
        "",
        "```ts",
        "const scope = 'page2-floor31';",
        "const FLOOR31_LINE_2 = '三十一楼独有第二行';",
        "const FLOOR31_LINE_3 = '三十一楼独有第三行';",
        "export { scope, FLOOR31_LINE_2, FLOOR31_LINE_3 };",
        "```",
        "",
        "[^1]: 这是第 31 楼的脚注说明内容。",
      ].join("\n");
      await memberPage31.locator('#reply-editor [data-editor-surface="true"]').fill(reply31Body);
      const r31ResPromise = memberPage31.waitForResponse(
        (r) => r.url().includes(`/api/topics/${citeTopicId}/comments`) && r.request().method() === "POST",
      );
      await memberPage31.locator("#reply-editor").getByRole("button", { name: "发表回复" }).click();
      const r31Res = await r31ResPromise;
      expect([200, 201]).toContain(r31Res.status());
      const r31Json = (await r31Res.json()) as { data: { id: string; floor: number } };
      citeComment31Id = r31Json.data.id;
      expect(r31Json.data.floor, JSON.stringify(r31Json)).toBe(31);
    } finally {
      await memberCtx31.close();
    }

    // 6) 验证 02：第 1 页完整 DOM 内所有 [id] 严格零重复，且 #30 重复脚注回链唯一
    await page.goto(`${BASE_URL}/t/${citeTopicId}`, { waitUntil: "networkidle" });
    const idReport = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll("[id]"));
      const counts = new Map<string, number>();
      for (const el of els) {
        counts.set(el.id, (counts.get(el.id) ?? 0) + 1);
      }
      const dupes = Array.from(counts.entries())
        .filter(([, n]) => n > 1)
        .map(([id, n]) => ({ id, n }));
      return { total: els.length, dupes };
    });
    expect(idReport.dupes, `全页不得存在重复 DOM id: ${JSON.stringify(idReport.dupes)}`).toEqual([]);

    const floor30Scope = page.locator(`#floor-30 [data-cite-scope="c-${citeComment30Id}"]`);
    const backlinks = floor30Scope.locator(".fn-backref");
    await expect(backlinks).toHaveCount(2);
    const bl0 = await backlinks.nth(0).getAttribute("href");
    const bl1 = await backlinks.nth(1).getAttribute("href");
    expect(bl0).toBeTruthy();
    expect(bl1).toBeTruthy();
    expect(bl0).not.toBe(bl1);

    // 7) 验证 01：核验主楼/追加/#30 均可生成带唯一来源标识的引用，并由 member2 在 #31 引用发布 #32
    const replyEditor = page.locator('#reply-editor [data-editor-surface="true"]');
    const mainBlock = page.locator(`[data-cite-scope="t-${citeTopicId}"] .of-code-block`).first();
    await mainBlock.locator('button[data-gutter-line="2"]').click();
    await mainBlock.getByRole("button", { name: "引用 L2" }).click();
    await expect(replyEditor).toHaveValue(new RegExp(`cite=t-${citeTopicId}-`));

    const updBlock = page.locator('section[aria-label="楼主追加说明"] .of-code-block').first();
    await updBlock.locator('button[data-gutter-line="2"]').click();
    await updBlock.getByRole("button", { name: "引用 L2" }).click();
    await expect(replyEditor).toHaveValue(/cite=u-/);

    const f30Block = page.locator(`#floor-30 [data-cite-scope="c-${citeComment30Id}"] .of-code-block`).first();
    await f30Block.locator('button[data-gutter-line="2"]').click();
    await f30Block.getByRole("button", { name: "引用 L2" }).click();
    await expect(replyEditor).toHaveValue(new RegExp(`cite=c-${citeComment30Id}-`));

    let citeUrl31 = "";
    let citeComment32Id = "";
    const userNote32 = `USER_HANDWRITTEN_NOTE_R52_${RUN_ID}`;
    const member2Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const member2Page = await member2Ctx.newPage();
    try {
      await loginViaUi(member2Page, member2);
      await member2Page.goto(`${BASE_URL}/t/${citeTopicId}?page=2`, { waitUntil: "networkidle" });
      const f31Block = member2Page
        .locator(`#floor-31 [data-cite-scope="c-${citeComment31Id}"] .of-code-block`)
        .first();
      await expect(f31Block).toBeVisible();
      await f31Block.locator('button[data-gutter-line="2"]').click();
      await f31Block.locator('button[data-gutter-line="3"]').click({ modifiers: ["Shift"] });
      await f31Block.getByRole("button", { name: "引用 L2-L3" }).click();

      const m2Editor = member2Page.locator('#reply-editor [data-editor-surface="true"]');
      await expect(m2Editor).toHaveValue(new RegExp(`cite=c-${citeComment31Id}-`));
      const directiveText = await m2Editor.inputValue();
      // R5.2 02：回复 Markdown 严禁拷贝原楼代码明文，必须写入带 h: 摘要的结构化指令
      expect(directiveText).not.toContain("FLOOR31_LINE_2");
      expect(directiveText).not.toContain("FLOOR31_LINE_3");
      expect(directiveText).toMatch(/"h:[0-9a-f]{32}"/);
      const hrefMatch = /\((\/t\/[^) ]+cite=c-[^)" ]+)/.exec(directiveText);
      expect(hrefMatch, `未能从引用 Markdown 中解析实际深链: ${directiveText}`).not.toBeNull();
      citeUrl31 = hrefMatch![1]!;

      // 切换实时预览，验证编辑时预览框通过 /api/preview 实时高亮显示原楼代码
      await member2Page.locator('#reply-editor [aria-label="编辑器视图模式"]').getByRole("button", { name: "预览" }).click();
      const previewPane = member2Page.locator('#reply-editor [aria-label="正文实时预览"]').first();
      await expect(previewPane).toContainText("FLOOR31_LINE_2", { timeout: 10_000 });
      await expect(previewPane).toContainText("FLOOR31_LINE_3");
      await member2Page.locator('#reply-editor [aria-label="编辑器视图模式"]').getByRole("button", { name: "编辑" }).click();

      // 追加用户手写正文后发表 #32
      await m2Editor.fill(`${directiveText}\n\n${userNote32}`);
      const r32Promise = member2Page.waitForResponse(
        (r) => r.url().includes(`/api/topics/${citeTopicId}/comments`) && r.request().method() === "POST",
      );
      await member2Page.locator("#reply-editor").getByRole("button", { name: "发表回复" }).click();
      const r32Res = await r32Promise;
      expect([200, 201]).toContain(r32Res.status());
      const r32Json = (await r32Res.json()) as { data: { id: string; floor: number } };
      citeComment32Id = r32Json.data.id;
      expect(r32Json.data.floor).toBe(32);

      // 查库断言 #32 的持久化 body_md 与 body_html 均不含原楼明文
      const db32 = await pool.query<{ body_md: string; body_html: string }>(
        `SELECT "body_md", "body_html" FROM "comments" WHERE "id" = $1`,
        [citeComment32Id],
      );
      expect(db32.rows[0]?.body_md).not.toContain("FLOOR31_LINE_2");
      expect(db32.rows[0]?.body_md).not.toContain("FLOOR31_LINE_3");
      expect(db32.rows[0]?.body_html).not.toContain("FLOOR31_LINE_2");
      expect(db32.rows[0]?.body_html).not.toContain("FLOOR31_LINE_3");
      expect(db32.rows[0]?.body_html).toContain("of-code-cite-ref");
    } finally {
      await member2Ctx.close();
    }

    // 从第 1 页打开 #31 引用深链，断言自动跳到第 2 页且高亮 DOM 文字精确匹配 #31 L2-L3
    await page.goto(`${BASE_URL}/t/${citeTopicId}`, { waitUntil: "networkidle" });
    await page.goto(`${BASE_URL}${citeUrl31}`, { waitUntil: "networkidle" });
    expect(page.url()).toContain("page=2");
    const selectedTexts = await page
      .locator(`#floor-31 .of-code-line-row[data-selected="true"] .of-code-line-body`)
      .allInnerTexts();
    expect(selectedTexts.join("\n")).toContain("FLOOR31_LINE_2");
    expect(selectedTexts.join("\n")).toContain("FLOOR31_LINE_3");
    expect(selectedTexts.join("\n")).not.toContain("MAIN_LINE_2");
    // #32 实时解析显示引用代码且保留用户手写正文
    await expect(page.locator("#floor-32 .of-code-cite-ref")).toHaveAttribute(
      "data-code-cite-state",
      "resolved",
    );
    await expect(page.locator("#floor-32")).toContainText("FLOOR31_LINE_2");
    await expect(page.locator("#floor-32")).toContainText(userNote32);
    await maybeShot(page, "r51-01-code-cite-highlight.png");

    // 8) 编辑主楼（版本升为 r2），验证 #31 引用不受影响，主楼旧版引用提示旧版
    await page.goto(`${BASE_URL}/t/${citeTopicId}/edit`, { waitUntil: "networkidle" });
    await page
      .locator('[data-editor-surface="true"]')
      .fill(mainBody.replace("MAIN_LINE_2", "MAIN_LINE_2_EDITED"));
    await page.getByRole("button", { name: /保存修改|保存/ }).click();
    await page.waitForURL(new RegExp(`/t/${citeTopicId}$`), { timeout: 20_000 });

    await page.goto(`${BASE_URL}/t/${citeTopicId}?cite=t-${citeTopicId}-r1-b1-L2-L3`, {
      waitUntil: "networkidle",
    });
    await expect(page.getByText(/来自旧版内容（r1）/)).toBeVisible();

    await page.goto(`${BASE_URL}${citeUrl31}`, { waitUntil: "networkidle" });
    const stillSelected = await page
      .locator(`#floor-31 .of-code-line-row[data-selected="true"] .of-code-line-body`)
      .allInnerTexts();
    expect(stillSelected.join("\n")).toContain("FLOOR31_LINE_2");

    // 9) 历史旧格式歧义链接（b1 起算）禁止猜测原楼，且不自动高亮任何代码行
    await page.goto(`${BASE_URL}/t/${citeTopicId}#code-r1-b1-L2-L3`, { waitUntil: "networkidle" });
    await expect(page.getByText(/缺少来源标识，无法可靠确认归属原楼/)).toBeVisible();
    await expect(page.locator('.of-code-line-row[data-selected="true"]')).toHaveCount(0);

    // 10) 隐藏 #31（未改修订）-> 成员与未登录访客均不可见原文但保留 #32 手写正文 -> 恢复后自动重现
    await pool.query(
      `UPDATE "comments" SET "status" = 'hidden', "version" = "version" + 1 WHERE "id" = $1`,
      [citeComment31Id],
    );
    await page.goto(`${BASE_URL}/t/${citeTopicId}?page=2`, { waitUntil: "networkidle" });
    const memberFloor32Hidden = await page.locator("#floor-32").innerText();
    expect(memberFloor32Hidden).toContain(userNote32);
    expect(memberFloor32Hidden).not.toContain("FLOOR31_LINE_2");
    expect(memberFloor32Hidden).not.toContain("FLOOR31_LINE_3");
    await expect(page.locator("#floor-32 .of-code-cite-ref")).toHaveAttribute(
      "data-code-cite-state",
      "unavailable",
    );

    const guestCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const guestPage = await guestCtx.newPage();
    try {
      await guestPage.goto(`${BASE_URL}/t/${citeTopicId}?page=2`, { waitUntil: "networkidle" });
      const guestFloor32Hidden = await guestPage.locator("#floor-32").innerText();
      expect(guestFloor32Hidden).toContain(userNote32);
      expect(guestFloor32Hidden).not.toContain("FLOOR31_LINE_2");
      expect(guestFloor32Hidden).not.toContain("FLOOR31_LINE_3");
      await guestPage.goto(`${BASE_URL}${citeUrl31}`, { waitUntil: "networkidle" });
      const guestHiddenBody = await guestPage.locator("body").innerText();
      expect(guestHiddenBody).toContain("已删除、隐藏、被屏蔽或你无权查看");
      expect(guestHiddenBody).not.toContain("FLOOR31_LINE_2");
    } finally {
      await guestCtx.close();
    }

    // 恢复 #31（正文未改动，仅 version 因隐藏递增）：#32 引用须自动重现原高亮代码
    await pool.query(
      `UPDATE "comments" SET "status" = 'published', "version" = "version" + 1 WHERE "id" = $1`,
      [citeComment31Id],
    );
    await page.goto(`${BASE_URL}/t/${citeTopicId}?page=2`, { waitUntil: "networkidle" });
    await expect(page.locator("#floor-32 .of-code-cite-ref")).toHaveAttribute(
      "data-code-cite-state",
      "resolved",
    );
    await expect(page.locator("#floor-32")).toContainText("FLOOR31_LINE_2");
    await expect(page.locator("#floor-32")).toContainText(userNote32);

    // 11) 由原回复作者 member 修改 #31 代码行 -> 旧引用失效占位且不回填新版同号行
    const curVer31 = await pool.query<{ version: string }>(
      `SELECT "version"::text FROM "comments" WHERE "id" = $1`,
      [citeComment31Id],
    );
    const memberCtxEdit = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const memberPageEdit = await memberCtxEdit.newPage();
    try {
      await loginViaUi(memberPageEdit, member);
      const csrf = await fetchCsrfFromPage(memberPageEdit);
      const patchRes = await memberPageEdit.evaluate(
        async ({ cid, token, ifMatch }) => {
          const res = await fetch(`/api/comments/${cid}`, {
            method: "PATCH",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              "X-CSRF-Token": token,
              "If-Match": ifMatch,
            },
            body: JSON.stringify({
              body: "```ts\nconst scope = 'edited';\nconst SECRET_NEVER_LEAK = '已修改行';\n```",
            }),
          });
          return res.status;
        },
        {
          cid: citeComment31Id,
          token: csrf,
          ifMatch: `"${curVer31.rows[0]!.version}"`,
        },
      );
      expect([200, 204]).toContain(patchRes);
    } finally {
      await memberCtxEdit.close();
    }
    await page.goto(`${BASE_URL}/t/${citeTopicId}?page=2`, { waitUntil: "networkidle" });
    await expect(page.locator("#floor-32 .of-code-cite-ref")).toHaveAttribute(
      "data-code-cite-state",
      "stale",
    );
    const staleFloor32 = await page.locator("#floor-32").innerText();
    expect(staleFloor32).not.toContain("FLOOR31_LINE_2");
    expect(staleFloor32).not.toContain("SECRET_NEVER_LEAK");
    expect(staleFloor32).toContain(userNote32);

    await page.goto(`${BASE_URL}${citeUrl31}`, { waitUntil: "networkidle" });
    await expect(page.getByText(/来自旧版内容（r1）/)).toBeVisible();

    // 12) 再次隐藏 #31 并确认引用页与 #32 均绝不泄露新版或旧版原文
    await pool.query(`UPDATE "comments" SET "status" = 'hidden' WHERE "id" = $1`, [
      citeComment31Id,
    ]);
    await page.goto(`${BASE_URL}${citeUrl31}`, { waitUntil: "networkidle" });
    const hiddenText = await page.locator("body").innerText();
    expect(hiddenText).toContain("已删除、隐藏、被屏蔽或你无权查看");
    expect(hiddenText).not.toContain("SECRET_NEVER_LEAK");
    await page.goto(`${BASE_URL}/t/${citeTopicId}?page=2`, { waitUntil: "networkidle" });
    await expect(page.locator("#floor-32 .of-code-cite-ref")).toHaveAttribute(
      "data-code-cite-state",
      "unavailable",
    );
    expect(await page.locator("#floor-32").innerText()).toContain(userNote32);

    guard.assertClean("01-02-code-cite-scope");
  });

  test("03 · 超长回复（>4000px）自适应计读、隐藏标签不误计、桌面/手机跨上下文续读", async ({
    browser,
    page,
  }) => {
    test.setTimeout(90_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 800 });
    await loginViaUi(page, member);

    // 创建一个含超长回复（90 段，高度 >4000px）的独立讨论帖
    const longTopicRes = await pool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at", "reply_count", "last_floor", "last_visible_floor")
       VALUES ($1, $2, $3, '主楼简要说明。', '<p>主楼简要说明。</p>', 'discussion', 'published', now(), 2, 2, 2)
       RETURNING "id"::text`,
      [catAId, author.id, `R51 超长回复阅读进度 ${RUN_ID}`],
    );
    const longTopicId = longTopicRes.rows[0]!.id;
    createdTopicIds.push(longTopicId);

    const longParagraphs = Array.from(
      { length: 130 },
      (_, i) => `第 ${i + 1} 段技术分析：确保渲染高度稳定超过四千像素以验证自适应阅读进度追踪器的可见高度阈值。`,
    );
    const longHtml = longParagraphs.map((p) => `<p>${p}</p>`).join("\n");
    await pool.query(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "render_version")
       VALUES
         ($1, $2, 1, '简短第 1 楼', '<p>简短第 1 楼</p>', 'published', 2),
         ($1, $2, 2, $3, $4, 'published', 2)`,
      [longTopicId, author.id, longParagraphs.join("\n\n"), longHtml],
    );

    const readPosts: number[] = [];
    page.on("request", (req) => {
      if (req.url().includes(`/api/topics/${longTopicId}/read-state`) && req.method() === "POST") {
        const payload = req.postDataJSON() as { lastReadFloor?: number } | null;
        if (typeof payload?.lastReadFloor === "number") readPosts.push(payload.lastReadFloor);
      }
    });

    await page.goto(`${BASE_URL}/t/${longTopicId}`, { waitUntil: "networkidle" });
    const floor2Height = await page.locator("#floor-2").evaluate((el) => el.getBoundingClientRect().height);
    expect(floor2Height, "超长回复渲染高度须超过 4000px").toBeGreaterThan(4000);

    // 隐藏标签页期间滚到中段：不得计读
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      const el = document.getElementById("floor-2");
      if (el) {
        const r = el.getBoundingClientRect();
        window.scrollTo(0, r.top + window.scrollY + r.height * 0.45);
      }
    });
    await page.waitForTimeout(2300);
    expect(readPosts.filter((n) => n >= 2), "隐藏标签页时不得计读第 2 楼").toEqual([]);

    // 恢复可见并停留，等待真实 POST /api/topics/:id/read-state 上报 floor >= 2
    const readDone = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/topics/${longTopicId}/read-state`) &&
        res.request().method() === "POST" &&
        res.status() === 200,
      { timeout: 10_000 },
    );
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("scroll"));
    });
    const res = await readDone;
    const json = (await res.json()) as { data?: { lastReadFloor?: number } };
    expect(json.data?.lastReadFloor ?? 0).toBeGreaterThanOrEqual(2);

    // 独立手机上下文（390x844）以同一账号登录，确认读到 >= 2 且新回复到达不滚走
    const mobileCtx: BrowserContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const mobilePage = await mobileCtx.newPage();
    try {
      await loginViaUi(mobilePage, member);
      await mobilePage.goto(`${BASE_URL}/t/${longTopicId}`, { waitUntil: "networkidle" });
      const rsRow = await pool.query<{ last_read_floor: number }>(
        `SELECT "last_read_floor" FROM "topic_read_states" WHERE "user_id" = $1 AND "topic_id" = $2`,
        [member.id, longTopicId],
      );
      expect(Number(rsRow.rows[0]?.last_read_floor ?? 0)).toBeGreaterThanOrEqual(2);

      // 模拟新回复 #3 到达，确认不会把阅读器自动滚走也不会标记 #3 已读
      await mobilePage.evaluate(() => window.scrollTo(0, 200));
      const yBefore = await mobilePage.evaluate(() => window.scrollY);
      await pool.query(
        `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "render_version")
         VALUES ($1, $2, 3, '新到达的第 3 楼', '<p>新到达的第 3 楼</p>', 'published', 2)`,
        [longTopicId, author.id],
      );
      await pool.query(
        `UPDATE "topics" SET "reply_count" = 3, "last_floor" = 3, "last_visible_floor" = 3 WHERE "id" = $1`,
        [longTopicId],
      );
      await mobilePage.waitForTimeout(800);
      const yAfter = await mobilePage.evaluate(() => window.scrollY);
      expect(Math.abs(yAfter - yBefore)).toBeLessThanOrEqual(10);
      const rsAfter = await pool.query<{ last_read_floor: number }>(
        `SELECT "last_read_floor" FROM "topic_read_states" WHERE "user_id" = $1 AND "topic_id" = $2`,
        [member.id, longTopicId],
      );
      expect(Number(rsAfter.rows[0]?.last_read_floor ?? 0)).toBe(2);
    } finally {
      await mobileCtx.close();
    }

    guard.assertClean("03-long-reply-reading");
  });

  test("04 · 草稿刷新保真（含空 tagline）、纸翼 v1.2→v1.3(71→92)→v1.4 采纳/复测/禁自审/驳回重提", async ({
    browser,
    page,
  }) => {
    test.setTimeout(300_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginViaUi(page, workAuthor);

    // 1) 草稿刷新保真：选作品模式 + paper-wing + 暂空 tagline -> 保存草稿 -> 刷新
    await page.goto(`${BASE_URL}/new?category=${encodeURIComponent(catASlug)}&type=work`, {
      waitUntil: "networkidle",
    });
    await page.getByRole("radio", { name: /发布作品/ }).click();
    await page.locator("#work-kind").selectOption("game");
    await page.locator("#work-delivery").selectOption("local_module");
    await page.locator("#work-module-key").selectOption("paper-wing");
    await page.locator("#work-label").fill("v1.2");
    await page.locator("#work-tagline").fill("");
    await page.locator("#topic-title").fill(`纸翼飞行草稿保真 ${RUN_ID}`);
    await page.locator('[data-editor-surface="true"]').fill("草稿阶段暂不填写一句话简介，验证刷新后作品模式与模块不丢失。");
    // MarkdownEditor 自动防抖 2 秒保存草稿（无需手动点击不存在的按钮）
    await expect(page.getByText(/已保存/)).toBeVisible({ timeout: 10_000 });
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByRole("radio", { name: /发布作品/ })).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("#work-module-key")).toHaveValue("paper-wing");

    // 2) 补齐表单并真实发布纸翼 v1.2（后段光圈 71）
    await page.locator("#work-tagline").fill("海岸暮色穿越光圈小游戏，后段光圈半径 71px。");
    await page.getByLabel(/我确认有权展示/).check();
    await page.getByRole("button", { name: "发布主题" }).click();
    await page.waitForURL(/\/t\/([1-9][0-9]*)/, { timeout: 20_000 });
    paperWingTopicId = new URL(page.url()).pathname.split("/")[2]!;
    createdTopicIds.push(paperWingTopicId);

    const wRow = await pool.query<{ id: string; ver_id: string }>(
      `SELECT w."id"::text, v."id"::text AS ver_id
       FROM "works" w INNER JOIN "work_versions" v ON v."work_id" = w."id"
       WHERE w."topic_id" = $1 LIMIT 1`,
      [paperWingTopicId],
    );
    paperWingWorkId = wRow.rows[0]!.id;
    paperWingV12Id = wRow.rows[0]!.ver_id;
    createdWorkIds.push(paperWingWorkId);

    // 3) 作者在详情页提交 v1.2 草稿审核
    await page.waitForLoadState("networkidle");
    const submitDraftBtn = page.getByRole("button", { name: "提交审核" });
    if (await submitDraftBtn.isVisible().catch(() => false)) {
      await submitDraftBtn.click();
      await page.getByRole("dialog").locator('input[type="checkbox"]').check();
      const refreshRscPromise = page.waitForResponse(
        (r) =>
          r.url().includes(`/t/${paperWingTopicId}`) &&
          r.request().method() === "GET" &&
          r.request().headers()["rsc"] === "1" &&
          r.status() === 200,
        { timeout: 15_000 },
      );
      await page.getByRole("dialog").getByRole("button", { name: "确认提交审核" }).click();
      await expect(page.getByText(/已提交审核/)).toBeVisible({ timeout: 15_000 });
      await refreshRscPromise;
      await expect(submitDraftBtn).toBeHidden({ timeout: 15_000 });
    }

    // 4) 验证作者本人禁止自审：/admin/works 无「通过」按钮，且直接 API 返回 403 RECUSAL_REQUIRED
    await page.goto(`${BASE_URL}/admin/works`, { waitUntil: "networkidle" });
    const selfRow = page.locator("tr", { hasText: `纸翼飞行草稿保真 ${RUN_ID}` }).first();
    await expect(selfRow).toBeVisible({ timeout: 15_000 });
    await expect(selfRow).toContainText("禁止自审");
    await expect(selfRow.getByRole("button", { name: "通过" })).toHaveCount(0);

    guard.assertClean("04-before-self-review");
    const csrfSelf = await fetchCsrfFromPage(page);
    const selfReviewRes = await page.evaluate(
      async ({ vid, token }) => {
        const res = await fetch(`/api/work-versions/${vid}/review`, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": token,
            "Idempotency-Key": `self_rev_${Date.now()}`,
          },
          body: JSON.stringify({ action: "approve", reason: "尝试本人自审应该被严格拒绝" }),
        });
        return { status: res.status, body: await res.json().catch(() => null) };
      },
      { vid: paperWingV12Id, token: csrfSelf },
    );
    expect(selfReviewRes.status).toBe(403);
    expect(JSON.stringify(selfReviewRes.body)).toContain("RECUSAL_REQUIRED");
    // 仅剔除上述故意触发的 403 自审拒绝记录，其余异常仍严格失败
    const idx403 = guard.consoleErrors.findIndex((m) => m.includes("403"));
    if (idx403 >= 0) guard.consoleErrors.splice(idx403, 1);

    // 5) 复用独立管理员 admin2Ctx 与普通成员 memberCtx 走完多轮审核/反馈/复测（真实 UI 登录一次，避免重复登录浪费时间与触发限频）
    const admin2Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const admin2Page = await admin2Ctx.newPage();
    const memberCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const memberPage = await memberCtx.newPage();
    try {
      await loginViaUi(admin2Page, admin2);
      await admin2Page.goto(`${BASE_URL}/admin/works`, { waitUntil: "networkidle" });
      const rowV12 = admin2Page.locator("tr", { hasText: `纸翼飞行草稿保真 ${RUN_ID}` }).first();
      await expect(rowV12).toBeVisible({ timeout: 15_000 });
      await rowV12.getByRole("button", { name: "通过" }).click();
      await admin2Page.getByRole("dialog").locator("textarea").fill("受控模块核查无误，准予公开 v1.2。");
      await admin2Page.getByRole("dialog").getByRole("button", { name: "确认通过" }).click();
      await expect(rowV12).toContainText("已通过", { timeout: 15_000 });

      // 6) 成员对 v1.2 发表反馈评论
      await loginViaUi(memberPage, member);
      await memberPage.goto(`${BASE_URL}/t/${paperWingTopicId}`, { waitUntil: "networkidle" });
      await memberPage
        .locator('#reply-editor [data-editor-surface="true"]')
        .fill("第 4 个光圈之后半径 71px 稍微偏窄，建议放宽到 92px 再测试体验。");
      const replyResPromise = memberPage.waitForResponse(
        (r) =>
          r.url().includes(`/api/topics/${paperWingTopicId}/comments`) &&
          r.request().method() === "POST",
      );
      await memberPage.locator("#reply-editor").getByRole("button", { name: "发表回复" }).click();
      const replyRes = await replyResPromise;
      expect([200, 201]).toContain(replyRes.status());
      await expect(memberPage.locator("#floor-1")).toContainText("建议放宽到 92px", {
        timeout: 15_000,
      });

      // 7) 作者点击「采纳」，打开「新建版本」创建 v1.3（71→92px）并勾选 feedbackIds 提审
      await page.goto(`${BASE_URL}/t/${paperWingTopicId}`, { waitUntil: "networkidle" });
      const fbBox = page.locator('[data-testid="feedback-timeline"]').first();
      await fbBox.getByRole("button", { name: "采纳", exact: true }).click();
      await fbBox.getByLabel("作者反馈回应说明").fill("确实偏紧，将在 v1.3 放宽至 92px。");
      await fbBox.getByRole("button", { name: "保存", exact: true }).click();
      await expect(fbBox).toContainText("已采纳", { timeout: 15_000 });

      const fbRow = await pool.query<{ id: string }>(
        `SELECT "id"::text FROM "work_feedbacks" WHERE "work_id" = $1 LIMIT 1`,
        [paperWingWorkId],
      );
      paperWingFeedbackId = fbRow.rows[0]!.id;

      await page.locator('[data-testid="work-detail-panel"]').getByRole("button", { name: "新建版本" }).click();
      const verDlg = page.getByRole("dialog");
      await expect(verDlg).toBeVisible();
      await verDlg.locator("#work-label").fill("v1.3");
      await verDlg.locator("#work-tagline").fill("后段光圈已放宽至 92px，响应社区反馈。");
      await verDlg.locator('input[type="range"][min="65"][max="105"]').evaluate((el) => {
        const input = el as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, "92");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await expect(verDlg).toContainText("92px");
      await verDlg.locator('section[aria-label="关联本次回应的社区反馈"] input[type="checkbox"]').first().check();
      await verDlg.locator('section[aria-label="作品扩展信息"] input[type="checkbox"]').last().check();
      await maybeShot(page, "r51-04-work-version-dialog.png");
      await verDlg.getByRole("button", { name: "保存并提交审核" }).click();
      await expect(page.getByText(/v1\.3 已提交审核/)).toBeVisible({ timeout: 15_000 });

      const v13Row = await pool.query<{ id: string }>(
        `SELECT "id"::text FROM "work_versions" WHERE "work_id" = $1 AND "label" = 'v1.3' LIMIT 1`,
        [paperWingWorkId],
      );
      paperWingV13Id = v13Row.rows[0]!.id;

      // 8) admin2 通过 v1.3
      await admin2Page.goto(`${BASE_URL}/admin/works`, { waitUntil: "networkidle" });
      const rowV13 = admin2Page.locator("tr", { hasText: "v1.3" }).filter({ hasText: `纸翼飞行草稿保真 ${RUN_ID}` }).first();
      await expect(rowV13).toBeVisible({ timeout: 15_000 });
      await rowV13.getByRole("button", { name: "通过" }).click();
      await admin2Page.getByRole("dialog").locator("textarea").fill("参数放宽核查通过，准予发布 v1.3。");
      await admin2Page.getByRole("dialog").getByRole("button", { name: "确认通过" }).click();
      await expect(rowV13).toContainText("已通过", { timeout: 15_000 });

      // 9) 断言原反馈人通过 live Worker 收到唯一 1 条 v1.3 更新通知，并从 /notifications 真实点击打开 v1.3（禁直接 goto）
      await expect
        .poll(
          async () => {
            const r = await pool.query<{ cnt: string }>(
              `SELECT count(*)::text AS cnt FROM "notifications"
               WHERE "recipient_id" = $1
                 AND "event_key" LIKE $2`,
              [member.id, `work:version_published:${paperWingWorkId}:${paperWingV13Id}:%`],
            );
            return Number(r.rows[0]?.cnt ?? "0");
          },
          { timeout: 15_000, intervals: [400, 600, 1000] },
        )
        .toBe(1);

      await memberPage.goto(`${BASE_URL}/notifications`, { waitUntil: "networkidle" });
      const pubNotifArticle = memberPage
        .locator("article", { hasText: `纸翼飞行草稿保真 ${RUN_ID}` })
        .filter({ hasText: "v1.3" })
        .first();
      await expect(pubNotifArticle).toBeVisible({ timeout: 15_000 });
      await pubNotifArticle.getByRole("link", { name: new RegExp(`纸翼飞行草稿保真 ${RUN_ID}`) }).click();
      await memberPage.waitForURL(new RegExp(`/t/${paperWingTopicId}\\?versionId=${paperWingV13Id}`), {
        timeout: 15_000,
      });
      await expect(memberPage.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-id",
        paperWingV13Id,
      );
      await expect(memberPage.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-label",
        "v1.3",
      );
      await memberPage.getByRole("button", { name: "启动体验" }).click();
      const pw13 = memberPage.locator('[data-module="paper-wing"]');
      await expect(pw13).toBeVisible({ timeout: 10_000 });
      await expect(pw13).toHaveAttribute("data-early-gate-radius", "92");
      await expect(pw13).toHaveAttribute("data-late-gate-radius", "92");
      await expect(pw13).toHaveAttribute("data-ring4-radius", "92");
      await expect(pw13).toHaveAttribute("data-work-version-id", paperWingV13Id);

      const tl13 = memberPage.locator('[data-testid="feedback-timeline"]').first();
      await expect(tl13).toContainText("v1.3");
      await tl13.getByRole("button", { name: "仍有问题" }).click();
      await tl13.getByLabel("复测说明").fill("第 4 圈好了，但手机端判定还是略紧。");
      await tl13.getByRole("button", { name: "确认仍有问题" }).click();
      await expect(tl13).toContainText("仍有问题", { timeout: 15_000 });

      // 10) 作者创 v1.4-draft 并先被驳回一次 -> 从 /me/works 点「修订重提」创 v1.4（真实操作滑杆至 100）通过
      await page.goto(`${BASE_URL}/me/works`, { waitUntil: "networkidle" });
      const myCard = page.locator("article", { hasText: `纸翼飞行草稿保真 ${RUN_ID}` }).first();
      await myCard.getByRole("button", { name: "创建新版" }).click();
      const dlgReject = page.getByRole("dialog");
      await dlgReject.locator("#work-label").fill("v1.4-draft");
      await dlgReject.locator("#work-tagline").fill("准备测试驳回再修订重提流程。");
      await dlgReject.locator('section[aria-label="作品扩展信息"] input[type="checkbox"]').last().check();
      await dlgReject.getByRole("button", { name: "保存并提交审核" }).click();
      await expect(page.getByText(/v1\.4-draft 已提交审核/)).toBeVisible({ timeout: 15_000 });

      await admin2Page.goto(`${BASE_URL}/admin/works`, { waitUntil: "networkidle" });
      const rowRej = admin2Page.locator("tr", { hasText: "v1.4-draft" }).first();
      await expect(rowRej).toBeVisible({ timeout: 15_000 });
      await rowRej.getByRole("button", { name: "驳回" }).click();
      await admin2Page.getByRole("dialog").locator("textarea").fill("请改为正式语义版本号并补充改动说明。");
      await admin2Page.getByRole("dialog").getByRole("button", { name: "确认驳回" }).click();
      await expect(rowRej).toContainText("已驳回", { timeout: 15_000 });

      await page.goto(`${BASE_URL}/me/works`, { waitUntil: "networkidle" });
      const myCardRej = page.locator("article", { hasText: `纸翼飞行草稿保真 ${RUN_ID}` }).first();
      await expect(myCardRej).toContainText("请改为正式语义版本号并补充改动说明");
      await myCardRej.getByRole("button", { name: "修订重提" }).click();
      const dlg14 = page.getByRole("dialog");
      await expect(dlg14).toContainText("请改为正式语义版本号并补充改动说明");
      await dlg14.locator("#work-label").fill("v1.4");
      await dlg14.locator("#work-tagline").fill("正式版 v1.4 优化光圈至 100px。");
      // R5.2 06：真实操作后段光圈滑杆调至 100，而非只改说明文案
      const slider14 = dlg14.locator('input[type="range"][min="65"][max="105"]');
      await slider14.evaluate((el) => {
        const input = el as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, "100");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await expect(slider14).toHaveValue("100");
      await expect(dlg14).toContainText("100px");
      await dlg14.locator('section[aria-label="关联本次回应的社区反馈"] input[type="checkbox"]').first().check();
      await dlg14.locator('section[aria-label="作品扩展信息"] input[type="checkbox"]').last().check();
      await dlg14.getByRole("button", { name: "保存并提交审核" }).click();
      await expect(page.getByText(/v1\.4 已提交审核/)).toBeVisible({ timeout: 15_000 });

      const v14Row = await pool.query<{ id: string; manifest: { lateGateRadius?: number } }>(
        `SELECT "id"::text, "manifest" FROM "work_versions" WHERE "work_id" = $1 AND "label" = 'v1.4' LIMIT 1`,
        [paperWingWorkId],
      );
      paperWingV14Id = v14Row.rows[0]!.id;
      expect(v14Row.rows[0]?.manifest?.lateGateRadius).toBe(100);

      await admin2Page.goto(`${BASE_URL}/admin/works`, { waitUntil: "networkidle" });
      const rowV14 = admin2Page.locator("tr", { hasText: "v1.4" }).filter({ hasText: `纸翼飞行草稿保真 ${RUN_ID}` }).first();
      await expect(rowV14).toBeVisible({ timeout: 15_000 });
      await rowV14.getByRole("button", { name: "通过" }).click();
      await admin2Page.getByRole("dialog").locator("textarea").fill("修订完成，准予发布 v1.4。");
      await admin2Page.getByRole("dialog").getByRole("button", { name: "确认通过" }).click();
      await expect(rowV14).toContainText("已通过", { timeout: 15_000 });

      // 作者从 /notifications 真实点击旧版 v1.3 复测通知（验证必须打开 v1.3 而非回退当前 v1.4）
      await page.goto(`${BASE_URL}/notifications`, { waitUntil: "networkidle" });
      const retestNotifArticle = page
        .locator("article", { hasText: `纸翼飞行草稿保真 ${RUN_ID}` })
        .filter({ hasText: "复测结果" })
        .filter({ hasText: "v1.3" })
        .first();
      await expect(retestNotifArticle).toBeVisible({ timeout: 15_000 });
      await retestNotifArticle.getByRole("link", { name: new RegExp(`纸翼飞行草稿保真 ${RUN_ID}`) }).click();
      await page.waitForURL(new RegExp(`/t/${paperWingTopicId}\\?versionId=${paperWingV13Id}`), {
        timeout: 15_000,
      });
      await expect(page.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-id",
        paperWingV13Id,
      );
      await expect(page.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-label",
        "v1.3",
      );

      // 兼容旧格式链接：?version=v1.3 与 ?version=<id>、不可用版本、同页切换及浏览器前进/后退
      await page.goto(`${BASE_URL}/t/${paperWingTopicId}?version=v1.3`, { waitUntil: "networkidle" });
      await expect(page.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-id",
        paperWingV13Id,
      );
      await page.goto(`${BASE_URL}/t/${paperWingTopicId}?version=${paperWingV13Id}`, {
        waitUntil: "networkidle",
      });
      await expect(page.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-id",
        paperWingV13Id,
      );

      await page.goto(`${BASE_URL}/t/${paperWingTopicId}?versionId=999999999`, {
        waitUntil: "networkidle",
      });
      await expect(page.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-version-resolution",
        "unavailable",
      );
      await expect(page.locator('[data-testid="work-detail-panel"]').getByRole("button", { name: "启动体验" })).toHaveCount(0);
      await expect(page.locator("#replies")).toBeVisible();
      await page
        .locator('[data-testid="work-detail-panel"]')
        .getByRole("button", { name: /切换到当前最新版本/ })
        .click();
      await expect(page.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-id",
        paperWingV14Id,
      );

      // 同页切换 v1.4 -> v1.3 再 goBack / goForward
      const verSelect = page.locator(`#work-ver-${paperWingWorkId}`);
      await verSelect.selectOption(paperWingV13Id);
      await expect(page.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-id",
        paperWingV13Id,
      );
      await page.goBack();
      await expect(page.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-id",
        paperWingV14Id,
      );
      await page.goForward();
      await expect(page.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-id",
        paperWingV13Id,
      );

      // 验证 v1.4 真实运行属性（early=92, late=100, ring4=100）及成员复测「已改善」
      await memberPage.goto(`${BASE_URL}/t/${paperWingTopicId}?versionId=${paperWingV14Id}`, {
        waitUntil: "networkidle",
      });
      await expect(memberPage.locator('[data-testid="work-detail-panel"]')).toHaveAttribute(
        "data-active-version-id",
        paperWingV14Id,
      );
      await memberPage.getByRole("button", { name: "启动体验" }).click();
      const pw14 = memberPage.locator('[data-module="paper-wing"]');
      await expect(pw14).toBeVisible({ timeout: 10_000 });
      await expect(pw14).toHaveAttribute("data-early-gate-radius", "92");
      await expect(pw14).toHaveAttribute("data-late-gate-radius", "100");
      await expect(pw14).toHaveAttribute("data-ring4-radius", "100");
      await expect(pw14).toHaveAttribute("data-work-version-id", paperWingV14Id);

      const tl14 = memberPage.locator('[data-testid="feedback-timeline"]').first();
      await expect(tl14).toContainText("v1.4");
      await tl14.getByRole("button", { name: "已改善" }).click();
      await tl14.getByLabel("复测说明").fill("v1.4 体验流畅，已明显改善。");
      await tl14.getByRole("button", { name: "确认已改善" }).click();
      await expect(tl14).toContainText("已改善", { timeout: 15_000 });

      // R5.2.1 补证：v1.4 发布后，成员再次从 /notifications 真实点击旧版 v1.3 发布通知，仍须打开并运行 v1.3（92px）
      await memberPage.goto(`${BASE_URL}/notifications`, { waitUntil: "networkidle" });
      const pubNotifV13Again = memberPage
        .locator("article", { hasText: `纸翼飞行草稿保真 ${RUN_ID}` })
        .filter({ hasText: "v1.3" })
        .filter({ hasNotText: "v1.4" })
        .first();
      await expect(pubNotifV13Again).toBeVisible({ timeout: 15_000 });
      await pubNotifV13Again
        .getByRole("link", { name: new RegExp(`纸翼飞行草稿保真 ${RUN_ID}`) })
        .click();
      await memberPage.waitForURL(
        new RegExp(`/t/${paperWingTopicId}\\?versionId=${paperWingV13Id}`),
        { timeout: 15_000 },
      );
      const panelV13Again = memberPage.locator('[data-testid="work-detail-panel"]');
      await expect(panelV13Again).toHaveAttribute("data-active-version-id", paperWingV13Id);
      await expect(panelV13Again).toHaveAttribute("data-active-version-label", "v1.3");
      await memberPage.getByRole("button", { name: "启动体验" }).click();
      const pw13Again = memberPage.locator('[data-module="paper-wing"]');
      await expect(pw13Again).toBeVisible({ timeout: 10_000 });
      await expect(pw13Again).toHaveAttribute("data-late-gate-radius", "92");
      await expect(pw13Again).toHaveAttribute("data-ring4-radius", "92");
      await expect(pw13Again).toHaveAttribute("data-work-version-id", paperWingV13Id);
    } finally {
      await admin2Ctx.close();
      await memberCtx.close();
    }

    // 断言无多余 XP / 抽奖资格副作用（作品版本流转不额外发 XP）
    const xpWork = await pool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "xp_entries"
       WHERE "user_id" = $1 AND "kind" ILIKE '%work%'`,
      [workAuthor.id],
    );
    expect(Number(xpWork.rows[0]?.cnt ?? "0")).toBe(0);
    expect(paperWingFeedbackId).toBeTruthy();
    expect(paperWingV14Id).toBeTruthy();

    guard.assertClean("04-work-lifecycle");
  });

  test("05 · 清空本地体验同步撤待发引用、保留正文且切号不串历史", async ({ page }) => {
    test.setTimeout(90_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginViaUi(page, workAuthor);

    await page.goto(`${BASE_URL}/t/${paperWingTopicId}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "启动体验" }).click();
    await page.getByRole("button", { name: "开始试玩" }).click();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "结束本局" }).click();
    await page.getByRole("button", { name: "记录本次体验" }).click();
    await page.getByRole("button", { name: "引用到回复" }).first().click();

    await expect(page.locator('[data-testid="experience-citation-bar"]')).toBeVisible();
    await page.locator('#reply-editor [data-editor-surface="true"]').fill("保留这段手写回复正文，测试清空记录后不附带体验。");

    // 反向验证：移除单条引用不会误清本地历史列表
    await page.locator('[data-testid="experience-citation-bar"]').getByRole("button", { name: /移除体验引用|移除引用/ }).click();
    await expect(page.locator('[data-testid="experience-citation-bar"]')).toBeHidden();
    await expect(page.getByRole("button", { name: "引用到回复" }).first()).toBeVisible();

    // 重新引用再点「清空记录」：待发引用同步消失，回复正文完好保留
    await page.getByRole("button", { name: "引用到回复" }).first().click();
    await expect(page.locator('[data-testid="experience-citation-bar"]')).toBeVisible();
    await page.getByRole("button", { name: "清空记录" }).click();
    await expect(page.locator('[data-testid="experience-citation-bar"]')).toBeHidden();
    await expect(page.locator('#reply-editor [data-editor-surface="true"]')).toHaveValue(
      "保留这段手写回复正文，测试清空记录后不附带体验。",
    );

    // 提交回复并拦截请求体，严格断言无 experience 字段
    let postedBody: Record<string, unknown> | null = null;
    const postPromise = page.waitForRequest(
      (req) => req.url().includes(`/api/topics/${paperWingTopicId}/comments`) && req.method() === "POST",
    );
    const postResPromise = page.waitForResponse(
      (r) => r.url().includes(`/api/topics/${paperWingTopicId}/comments`) && r.request().method() === "POST",
    );
    await page.locator("#reply-editor").getByRole("button", { name: "发表回复" }).click();
    const postReq = await postPromise;
    const postRes = await postResPromise;
    expect([200, 201]).toContain(postRes.status());
    postedBody = postReq.postDataJSON() as Record<string, unknown>;
    expect(postedBody.experience).toBeUndefined();
    await expect(page.locator("#floor-2")).toContainText("保留这段手写回复正文", {
      timeout: 15_000,
    });

    // 切号登录 member，确认不串显上一账号的任何本地体验记录
    await logoutViaApi(page);
    await loginViaUi(page, member);
    await page.goto(`${BASE_URL}/t/${paperWingTopicId}`, { waitUntil: "networkidle" });
    await expect(page.getByText(/本次标签页体验记录/)).toHaveCount(0);

    guard.assertClean("05-clear-experience-isolation");
  });

  test("06 · 作品版本风险举报回跳、取消/防重、历史版绑定与跨区版主隔离", async ({
    browser,
    page,
  }) => {
    test.setTimeout(120_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    // 未登录点「举报风险」保留 ?version=v1.2&reportWork=1 回跳
    await page.goto(`${BASE_URL}/t/${paperWingTopicId}?version=v1.2`, { waitUntil: "networkidle" });
    await page.locator('[data-testid="work-detail-panel"]').getByRole("button", { name: "举报风险" }).click();
    await page.waitForURL(/\/login\?returnTo=/, { timeout: 15_000 });
    expect(decodeURIComponent(page.url())).toContain("reportWork=1");

    // 登录后自动弹出针对 v1.2 的风险举报弹窗 -> 测试取消
    await page.locator("#login-email").fill(member.email);
    await page.locator("#login-password").fill(member.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.waitForURL(new RegExp(`/t/${paperWingTopicId}`), { timeout: 20_000 });
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible({ timeout: 15_000 });
    await expect(dlg).toContainText("v1.2");
    await dlg.getByRole("button", { name: "取消" }).click();
    await expect(dlg).toBeHidden();

    // 重新打开提交举报 -> 回执案件号 -> 重复提交提示已举报
    await page.locator('[data-testid="work-detail-panel"]').getByRole("button", { name: "举报风险" }).click();
    await expect(page.getByRole("dialog")).toContainText("v1.2");
    await page.getByRole("dialog").locator("textarea").fill("历史版本 v1.2 风险线索测试。");
    await maybeShot(page, "r51-06-work-report-dialog.png");
    await page.getByRole("dialog").getByRole("button", { name: "提交举报" }).click();
    await expect(page.getByRole("dialog")).toContainText("案件 #", { timeout: 15_000 });
    const receiptText = await page.getByRole("dialog").innerText();
    const matchCase = /案件 #([1-9][0-9]*)/.exec(receiptText);
    expect(matchCase).not.toBeNull();
    reportV12CaseId = matchCase![1]!;
    await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();

    // 再次举报同一历史版本 v1.2：返回重复提示且复用同一案件号
    await page.locator('[data-testid="work-detail-panel"]').getByRole("button", { name: "举报风险" }).click();
    await expect(page.getByRole("dialog")).toContainText("v1.2");
    await page.getByRole("dialog").getByRole("button", { name: "提交举报" }).click();
    await expect(page.getByRole("dialog")).toContainText("你已举报过该版本", { timeout: 15_000 });
    await expect(page.getByRole("dialog")).toContainText(`案件 #${reportV12CaseId}`);
    await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();

    // 严格核验举报绑定到历史版本 v1.2 而非最新版 v1.4
    const caseRow = await pool.query<{ resource_id: string; kind: string }>(
      `SELECT "resource_id"::text, "kind" FROM "cases" WHERE "id" = $1`,
      [reportV12CaseId],
    );
    expect(caseRow.rows[0]?.kind).toBe("report_work_version");
    expect(caseRow.rows[0]?.resource_id).toBe(paperWingV12Id);
    expect(caseRow.rows[0]?.resource_id).not.toBe(paperWingV14Id);

    // 辖区版主 modA 可见该案件，非辖区版主 modB 不可见
    const modACtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const modAPage = await modACtx.newPage();
    try {
      await loginViaUi(modAPage, modA);
      await modAPage.goto(`${BASE_URL}/mod`, { waitUntil: "networkidle" });
      await expect(modAPage.locator("body")).toContainText(/作品版本风险|举报/);
    } finally {
      await modACtx.close();
    }

    const modBCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const modBPage = await modBCtx.newPage();
    try {
      await loginViaUi(modBPage, modB);
      const bRes = await modBPage.evaluate(async (cid) => {
        const res = await fetch(`/api/admin/moderation/cases/${cid}`, { credentials: "same-origin" });
        return res.status;
      }, reportV12CaseId);
      expect([403, 404]).toContain(bRes);
    } finally {
      await modBCtx.close();
    }

    // 管理员停用作品后：原主题正文与举报记录仍完整保留（随后恢复启用供 test 07 验证）
    const admCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const admPage = await admCtx.newPage();
    try {
      await loginViaUi(admPage, admin2);
      const csrfAdm = await fetchCsrfFromPage(admPage);
      const disStatus = await admPage.evaluate(
        async ({ wid, token, runId }) => {
          const res = await fetch("/api/admin/works/controls", {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              "X-CSRF-Token": token,
              "Idempotency-Key": `rep_dis_${runId}_${Date.now()}`,
            },
            body: JSON.stringify({ scope: "work", targetKey: wid, enabled: false, reason: "举报核查临时停用验证。" }),
          });
          return res.status;
        },
        { wid: paperWingWorkId, token: csrfAdm, runId: RUN_ID },
      );
      expect(disStatus).toBe(200);
      await admPage.goto(`${BASE_URL}/t/${paperWingTopicId}`, { waitUntil: "networkidle" });
      await expect(admPage.locator("body")).toContainText(`纸翼飞行草稿保真 ${RUN_ID}`);
      const keptCase = await pool.query<{ id: string }>(
        `SELECT "id"::text FROM "cases" WHERE "id" = $1`,
        [reportV12CaseId],
      );
      expect(keptCase.rows.length).toBe(1);

      const resStatus = await admPage.evaluate(
        async ({ wid, token, runId }) => {
          const res = await fetch("/api/admin/works/controls", {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              "X-CSRF-Token": token,
              "Idempotency-Key": `rep_en_${runId}_${Date.now()}`,
            },
            body: JSON.stringify({ scope: "work", targetKey: wid, enabled: true, reason: "测试核查完毕恢复作品。" }),
          });
          return res.status;
        },
        { wid: paperWingWorkId, token: csrfAdm, runId: RUN_ID },
      );
      expect(resStatus).toBe(200);
    } finally {
      await admCtx.close();
    }

    guard.assertClean("06-work-version-report");
  });

  test("07 · 绑定版本离站中途停用拦截与受控模块 fail-closed 停止/恢复", async ({ page }) => {
    test.setTimeout(120_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginViaUi(page, admin2);

    // 1) 创建外部作品（使用 .example.net，拦截外站请求不访问公网）
    const extHost = `r51-ext-${RUN_ID}.example.net`;
    createdDomainControls.push(extHost);
    const csrf = await fetchCsrfFromPage(page);
    const createExtRes = await page.evaluate(
      async ({ catId, host, token, runId }) => {
        const res = await fetch("/api/topics", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": token,
            "Idempotency-Key": `ext_topic_${runId}_${Date.now()}`,
          },
          body: JSON.stringify({
            title: `外部工具测试作品 ${runId}`,
            body: "这是一个仅用于 R5.1 离站安全闭环验证的模拟外部工具说明。",
            categoryId: catId,
            tagIds: [],
            aiAssisted: false,
            work: {
              kind: "tool",
              label: "v1.0",
              tagline: "外部网站离站安全测试。",
              delivery: "external_web",
              externalUrl: `https://${host}/app`,
              rightsConfirmed: true,
            },
          }),
        });
        return { status: res.status, json: await res.json() };
      },
      { catId: catAId, host: extHost, token: csrf, runId: RUN_ID },
    );
    expect([200, 201]).toContain(createExtRes.status);
    externalWorkTopicId = (createExtRes.json as { data: { id: string } }).data.id;
    createdTopicIds.push(externalWorkTopicId);

    const wRow = await pool.query<{ wid: string; vid: string }>(
      `SELECT w."id"::text AS wid, v."id"::text AS vid
       FROM "works" w INNER JOIN "work_versions" v ON v."work_id" = w."id"
       WHERE w."topic_id" = $1 LIMIT 1`,
      [externalWorkTopicId],
    );
    externalWorkId = wRow.rows[0]!.wid;
    externalWorkVersionId = wRow.rows[0]!.vid;
    createdWorkIds.push(externalWorkId);

    // 提交审核（admin2）再切 admin1 通过（规避自审）
    await page.evaluate(
      async ({ vid, token, runId }) => {
        await fetch(`/api/work-versions/${vid}/submit`, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": token,
            "Idempotency-Key": `ext_sub_${runId}_${Date.now()}`,
          },
          body: JSON.stringify({ version: 1, rightsConfirmed: true }),
        });
      },
      { vid: externalWorkVersionId, token: csrf, runId: RUN_ID },
    );

    await logoutViaApi(page);
    await loginViaUi(page, admin1);
    const csrf1 = await fetchCsrfFromPage(page);
    const apRes = await page.evaluate(
      async ({ vid, token }) => {
        const res = await fetch(`/api/work-versions/${vid}/review`, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": token,
            "Idempotency-Key": `ext_ap_${Date.now()}`,
          },
          body: JSON.stringify({ action: "approve", reason: "外部链接格式合法准予公开测试。" }),
        });
        return res.status;
      },
      { vid: externalWorkVersionId, token: csrf1 },
    );
    expect(apRes).toBe(200);

    // 访问作品页：确认入口严格使用 /jump/<ref> 而非 /jump?to=
    await page.goto(`${BASE_URL}/t/${externalWorkTopicId}`, { waitUntil: "networkidle" });
    const goLink = page.getByRole("link", { name: "前往作者网站" });
    await expect(goLink).toBeVisible();
    externalJumpHref = (await goLink.getAttribute("href")) ?? "";
    expect(externalJumpHref).toMatch(/^\/jump\/[A-Za-z0-9_-]+$/);
    expect(externalJumpHref).not.toContain("?to=");

    // 打开确认页后中途紧急停用该作品，再点继续访问 -> 必须被拒绝且不跳转到外站
    await page.goto(`${BASE_URL}${externalJumpHref}`, { waitUntil: "networkidle" });
    await expect(page.locator("body")).toContainText("未进行外部信誉检测");

    const ctrlRes = await page.evaluate(
      async ({ wid, token, runId }) => {
        const res = await fetch("/api/admin/works/controls", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": token,
            "Idempotency-Key": `ext_dis_${runId}_${Date.now()}`,
          },
          body: JSON.stringify({
            scope: "work",
            targetKey: wid,
            enabled: false,
            reason: "模拟中途发现风险紧急停用。",
          }),
        });
        return res.status;
      },
      { wid: externalWorkId, token: csrf1, runId: RUN_ID },
    );
    expect(ctrlRes).toBe(200);

    guard.assertClean("07-before-mid-disable");
    await page.route(`https://${extHost}/**`, (route) => route.abort());
    await page.locator('form button[type="submit"]').click();
    await page.waitForLoadState("networkidle");
    expect(page.url()).not.toContain(extHost);
    await expect(page.locator("body")).toContainText(/来源内容已不可见|已停用|限制/);
    // 仅剔除上述中途停用 /continue 刻意返回的 4xx console 记录
    for (let i = guard.consoleErrors.length - 1; i >= 0; i--) {
      if (/\b(403|404|409|410)\b/.test(guard.consoleErrors[i]!)) {
        guard.consoleErrors.splice(i, 1);
      }
    }

    // 2) 受控模块启动前 fail-closed（拦截 runtime-status 返回 503）-> 禁止挂载画布；恢复后可正常启动
    let blockStatus = true;
    await page.route(`**/api/work-versions/${paperWingV14Id}/runtime-status`, async (route) => {
      if (blockStatus) {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, error: { code: "UNAVAILABLE", message: "模拟校验服务暂不可用" } }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto(`${BASE_URL}/t/${paperWingTopicId}?version=v1.4`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "启动体验" }).click();
    await expect(page.getByText(/暂不可用|已暂停运行/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("button", { name: "开始试玩" })).toHaveCount(0);

    blockStatus = false;
    await page.getByRole("button", { name: "重新校验并恢复" }).click();
    await expect(page.getByRole("button", { name: "开始试玩" })).toBeVisible({ timeout: 10_000 });

    // 运行中切后台再切前台触发恢复核验，若许可服务 503 则必须立即 fail-closed 停机
    blockStatus = true;
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(page.getByText(/暂不可用|已暂停运行/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("button", { name: "开始试玩" })).toHaveCount(0);

    blockStatus = false;
    await page.getByRole("button", { name: "重新校验并恢复" }).click();
    await expect(page.getByRole("button", { name: "开始试玩" })).toBeVisible({ timeout: 10_000 });

    // 仅剔除上述故意 mock 的 /runtime-status 503 记录
    for (let i = guard.serverErrors.length - 1; i >= 0; i--) {
      if (guard.serverErrors[i]!.startsWith("503 ") && guard.serverErrors[i]!.includes(`/api/work-versions/${paperWingV14Id}/runtime-status`)) {
        guard.serverErrors.splice(i, 1);
      }
    }
    for (let i = guard.consoleErrors.length - 1; i >= 0; i--) {
      if (guard.consoleErrors[i]!.includes("503")) {
        guard.consoleErrors.splice(i, 1);
      }
    }

    guard.assertClean("07-outbound-and-runtime-failclosed");
  });

  test("08 & 09.2 · 排序栏无纵向溢出、空页去重及关闭作品开关后核心论坛不退化", async ({ browser, page }) => {
    test.setTimeout(150_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    // 08: 首页主题排序栏无纵向滚动溢出
    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    const sortNavMetrics = await page.locator('nav[aria-label="主题排序"]').evaluate((el) => ({
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    }));
    expect(
      sortNavMetrics.scrollHeight,
      `排序栏不应产生纵向溢出: ${JSON.stringify(sortNavMetrics)}`,
    ).toBeLessThanOrEqual(sortNavMetrics.clientHeight);

    // /samples 用户视角描述
    await page.goto(`${BASE_URL}/samples`, { waitUntil: "networkidle" });
    const samplesText = await page.locator("body").innerText();
    expect(samplesText).not.toContain("本地功能体验与核验");
    expect(samplesText).toContain("官方体验示例");

    // 09.2: 关闭 features.works（try...finally 确保必恢复）后验证预期状态、语义与完整核心论坛流程
    await pool.query(
      `UPDATE "settings" SET "value" = jsonb_set(jsonb_set("value", '{works}', 'false'::jsonb), '{giveaways}', 'true'::jsonb) WHERE "id" = $1`,
      [insertedFeaturesSettingsId],
    );
    try {
      await waitFeaturesApplied(false);

      const routeChecks: Array<{ path: string; expectUrlPart: string; expectText: RegExp }> = [
        { path: "/", expectUrlPart: `${BASE_URL}/`, expectText: /技术讨论|全部|最新/ },
        { path: "/giveaways", expectUrlPart: "/giveaways", expectText: /抽奖|活动/ },
        { path: "/rankings", expectUrlPart: "/rankings", expectText: /排行榜|排行|榜单/ },
        { path: "/search?q=test", expectUrlPart: "/search", expectText: /搜索/ },
        { path: "/works", expectUrlPart: "/works", expectText: /暂未开启|暂未开放|已关闭/ },
      ];
      for (const chk of routeChecks) {
        const res = await page.goto(`${BASE_URL}${chk.path}`, { waitUntil: "domcontentloaded" });
        expect(res?.status(), `${chk.path} 预期返回 200`).toBe(200);
        expect(page.url()).toContain(chk.expectUrlPart);
        await expect(page.locator("body")).toContainText(chk.expectText);
      }

      // 关闭 works 下普通发帖 + 回复代码引用 + 评论抽奖入池 + 每日签到
      await loginViaUi(page, member);
      await page.goto(`${BASE_URL}/new`, { waitUntil: "networkidle" });
      await page.locator("#topic-title").fill(`关闭作品下核心发帖 ${RUN_ID}`);
      await page.locator("#topic-category").selectOption(catAId);
      await page
        .locator('[data-editor-surface="true"]')
        .fill("```ts\nconst coreLine1 = 1;\nconst CORE_OFF_WORKS_LINE = 'works-off-ok';\n```");
      const postTopicPromise = page.waitForResponse(
        (r) => r.url().includes("/api/topics") && r.request().method() === "POST" && !r.url().includes("/comments"),
      );
      await page.getByRole("button", { name: /发布主题|提交发布/ }).click();
      const postTopicRes = await postTopicPromise;
      expect([200, 201]).toContain(postTopicRes.status());
      const postTopicJson = (await postTopicRes.json()) as { data: { id: string } };
      const coreTopicId = postTopicJson.data.id;
      createdTopicIds.push(coreTopicId);
      await page.waitForURL(new RegExp(`/t/${coreTopicId}`), { timeout: 20_000 });

      // 绑定一个开启态评论抽奖，验证关闭 works 后评论参与抽奖仍正常入池
      const gaRes = await pool.query<{ id: string }>(
        `INSERT INTO "giveaways"
           ("owner_id", "reviewer_id", "topic_id", "official", "entry_mode", "allow_op",
            "result_visibility", "title", "description", "starts_at", "closes_at", "draw_at",
            "rules_revision", "rules_snapshot", "max_entries", "minimum", "state")
         VALUES ($1, $2, $3, true, 'comment', false, 'public_floor', $4, '关闭作品回归评论抽奖',
                 now() - interval '1 hour', now() + interval '1 day', now() + interval '2 days',
                 1, '{"entryPolicy":{"mode":"comment","minChars":5,"allowOp":false,"resultVisibility":"public_floor"},"prizes":[{"kind":"code","name":"回归纪念码","quantity":1}],"eligibility":{"minLevel":1,"minAccountDays":0},"timezone":"Asia/Shanghai"}'::jsonb,
                 50, 1, 'open')
         RETURNING "id"::text`,
        [admin1.id, admin2.id, coreTopicId, `关闭作品抽奖 ${RUN_ID}`],
      );
      const gaId = gaRes.rows[0]!.id;

      // member2 在该帖真实操作代码引用并发表回复（同时参与评论抽奖）
      const m2OffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const m2OffPage = await m2OffCtx.newPage();
      try {
        await loginViaUi(m2OffPage, member2);
        await m2OffPage.goto(`${BASE_URL}/t/${coreTopicId}`, { waitUntil: "networkidle" });
        const mainBlk = m2OffPage.locator(`[data-cite-scope="t-${coreTopicId}"] .of-code-block`).first();
        await mainBlk.locator('button[data-gutter-line="2"]').click();
        await mainBlk.getByRole("button", { name: "引用 L2" }).click();
        const ed = m2OffPage.locator('#reply-editor [data-editor-surface="true"]');
        await expect(ed).toHaveValue(new RegExp(`cite=t-${coreTopicId}-`));
        const citeMd = await ed.inputValue();
        expect(citeMd).not.toContain("CORE_OFF_WORKS_LINE");
        expect(citeMd).toMatch(/"h:[0-9a-f]{32}"/);
        await ed.fill(`${citeMd}\n\n关闭作品下引用与评论抽奖验证`);
        const replyOffP = m2OffPage.waitForResponse(
          (r) => r.url().includes(`/api/topics/${coreTopicId}/comments`) && r.request().method() === "POST",
        );
        await m2OffPage.locator("#reply-editor").getByRole("button", { name: "发表回复" }).click();
        expect([200, 201]).toContain((await replyOffP).status());
        await expect(m2OffPage.locator("#floor-1 .of-code-cite-ref")).toHaveAttribute(
          "data-code-cite-state",
          "resolved",
        );

        // 普通回复（未勾选抽奖）不应静默入池
        const silentCnt = await pool.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM "giveaway_entries" WHERE "giveaway_id" = $1 AND "user_id" = $2`,
          [gaId, member2.id],
        );
        expect(Number(silentCnt.rows[0]?.cnt ?? "0")).toBe(0);
      } finally {
        await m2OffCtx.close();
      }

      // 独立成员（workAuthor，规避 15s 冷却）通过 GiveawayEntryCard 显式勾选并点击「回复并参加抽奖」入池
      const gaOffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const gaOffPage = await gaOffCtx.newPage();
      try {
        await loginViaUi(gaOffPage, workAuthor);
        await gaOffPage.goto(`${BASE_URL}/t/${coreTopicId}`, { waitUntil: "networkidle" });
        const gaCard = gaOffPage.locator('[data-testid="giveaway-entry-card"]');
        await expect(gaCard).toBeVisible({ timeout: 10_000 });
        await gaCard.locator('[data-testid="giveaway-reply-textarea"]').fill("关闭作品开关下正式参与评论抽奖。");
        await gaCard.locator('input[type="checkbox"]').check();
        const gaJoinP = gaOffPage.waitForResponse(
          (r) => r.url().includes(`/api/topics/${coreTopicId}/comments`) && r.request().method() === "POST",
        );
        await gaCard.getByRole("button", { name: "回复并参加抽奖" }).click();
        expect([200, 201]).toContain((await gaJoinP).status());
        await expect(gaCard).toContainText(/已报名|报名成功|第 2 楼/, { timeout: 10_000 });

        await expect
          .poll(
            async () => {
              const eRes = await pool.query<{ cnt: string }>(
                `SELECT count(*)::text AS cnt FROM "giveaway_entries" WHERE "giveaway_id" = $1 AND "user_id" = $2`,
                [gaId, workAuthor.id],
              );
              return Number(eRes.rows[0]?.cnt ?? "0");
            },
            { timeout: 10_000, intervals: [300, 600] },
          )
          .toBe(1);
      } finally {
        await gaOffCtx.close();
      }

      // 每日签到
      await page.goto(`${BASE_URL}/check-in`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "今日签到" }).click();
      await expect(page.getByRole("button", { name: "今日已签到" })).toBeVisible({ timeout: 10_000 });

      // 版主入口 /mod 正常可访问
      const modCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const modPage = await modCtx.newPage();
      try {
        await loginViaUi(modPage, modA);
        const modRes = await modPage.goto(`${BASE_URL}/mod`, { waitUntil: "networkidle" });
        expect(modRes?.status()).toBe(200);
        await expect(modPage.locator("body")).toContainText(/版主工作台/);
        await expect(modPage.locator("body")).not.toContainText(/无法进入版主工作台/);
      } finally {
        await modCtx.close();
      }
    } finally {
      try {
        await pool.query(
          `UPDATE "settings" SET "value" = $2::jsonb WHERE "id" = $1`,
          [
            insertedFeaturesSettingsId,
            JSON.stringify({
              ...originalSiteFeatures,
              works: true,
              workSubmissions: true,
              workRuntime: true,
              workFeatured: true,
              workSampleGallery: true,
              workImageUpload: false,
            }),
          ],
        );
        await waitFeaturesApplied(true);
      } catch {
        // 测试超时后 afterAll 可能已关闭连接池；afterAll 仍会负责恢复原始 settings.features
      }
    }

    guard.assertClean("08-092-ui-and-toggle");
  });
});
