/**
 * HelloPit · OpenForum v1.2 RC.4.2 R5.2 定向补修真实浏览器验收（03 / 04 / 05 / D10–D15）
 *
 * 严格约束：
 * - 严禁直接注入登录 Cookie（全部通过 /login + 真实 TOTP 登录）
 * - 隔离 RUN_ID 账号/分类/主题/作品，afterAll 精确清理（零残留）
 * - D11 明确标注为脚本模拟合成事件，不冒充真实操作系统 IME 验收
 *
 * 环境变量：
 * - E2E_BASE_URL       默认 http://127.0.0.1:3000
 * - R52_ARTIFACTS_DIR  可选，若设置则保存关键脱敏截图
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Request } from "@playwright/test";
import { generateSecret, generateSync } from "otplib";
import { Pool } from "pg";
import { encryptEnvelope, hashPassword } from "../../src/lib/crypto";
import { attachErrorCollector } from "./helpers/guards";

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const ARTIFACTS_DIR = process.env.R52_ARTIFACTS_DIR
  ? path.resolve(process.env.R52_ARTIFACTS_DIR)
  : null;
const RUN_ID = crypto.randomBytes(3).toString("hex");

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
  role: "user" | "admin";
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
  await page.waitForTimeout(250);
}

async function maybeShot(page: Page, filename: string): Promise<void> {
  if (!ARTIFACTS_DIR) return;
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, filename), fullPage: false });
}

test.describe.serial("R5.2 补修与 D 系列真实浏览器验收（03 / 04 / 05 / D10–D15）", () => {
  let pool: Pool;
  let prevFeaturesRow: {
    id: string;
    revision: string;
    state: string;
    value: Record<string, unknown>;
  } | null = null;
  let insertedFeaturesSettingsId: string | null = null;

  let catId = "";
  let author!: TestUser;
  let admin2!: TestUser;
  let memberA!: TestUser;
  let memberB!: TestUser;
  let reader!: TestUser;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdWorkIds: string[] = [];

  async function seedUser(
    suffix: string,
    role: "user" | "admin",
    displayName: string,
    withMfa: boolean,
  ): Promise<TestUser> {
    const username = `r52_${RUN_ID}_${suffix}`.slice(0, 24);
    const email = `r52-${RUN_ID}-${suffix}@example.invalid`;
    const password = `R52Pass!${crypto.randomBytes(6).toString("hex")} safe`;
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
      totpSecret = generateSecret();
      const sealed = encryptEnvelope(totpSecret, `mfa:${id}`).envelope;
      await pool.query(
        `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
         VALUES ($1, $2, 0, now())`,
        [id, sealed],
      );
    }
    return { id, username, email, displayName, password, role, totpSecret };
  }

  test.beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    const conn = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!conn) throw new Error("缺少 MIGRATION_DATABASE_URL 或 DATABASE_URL");
    if (!process.env.APP_ENCRYPTION_KEY) throw new Error("缺少 APP_ENCRYPTION_KEY");

    pool = new Pool({ connectionString: conn, max: 4 });
    pool.on("error", () => {});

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
    const baseFeatures = fRes.rows[0]?.value ?? {};
    if (fRes.rows[0]) {
      prevFeaturesRow = fRes.rows[0];
      await pool.query(`UPDATE "settings" SET "state" = 'archived' WHERE "id" = $1`, [
        fRes.rows[0].id,
      ]);
    }
    const nextRev = Number(fRes.rows[0]?.revision ?? "0") + 1;
    const insF = await pool.query<{ id: string }>(
      `INSERT INTO "settings" ("config_key", "revision", "state", "value")
       VALUES ('features', $1, 'published', $2::jsonb)
       RETURNING "id"::text`,
      [
        nextRev,
        JSON.stringify({
          ...baseFeatures,
          works: true,
          workSubmissions: true,
          workRuntime: true,
          workFeatured: true,
          workSampleGallery: true,
          workImageUpload: false,
        }),
      ],
    );
    insertedFeaturesSettingsId = insF.rows[0]!.id;

    const cRes = await pool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, 'R5.2 补修测试分类', 'Code2', '#2563eb', 95, false, 'active')
       RETURNING "id"::text`,
      [`r52-cat-${RUN_ID}`, `R52验收-${RUN_ID}`],
    );
    catId = cRes.rows[0]!.id;
    createdCategoryIds.push(catId);

    author = await seedUser("au", "admin", "方景行", true);
    admin2 = await seedUser("ad2", "admin", "谢清晏", true);
    memberA = await seedUser("ma", "user", "陆知夏", false);
    memberB = await seedUser("mb", "user", "宋怀川", false);
    reader = await seedUser("rd", "user", "江念初", false);

    await expect
      .poll(
        async () => {
          const r = await fetch(`${BASE_URL}/works`, { cache: "no-store" });
          const html = await r.text();
          return !html.includes("暂未开启") && !html.includes("暂未开放") && !html.includes("已关闭");
        },
        { timeout: 15_000, intervals: [600, 1000] },
      )
      .toBe(true);
  });

  test.afterAll(async () => {
    if (!pool) return;
    try {
      if (insertedFeaturesSettingsId) {
        await pool.query(`DELETE FROM "settings" WHERE "id" = $1`, [insertedFeaturesSettingsId]).catch(() => {});
      }
      if (prevFeaturesRow) {
        await pool.query(`UPDATE "settings" SET "state" = $2 WHERE "id" = $1`, [
          prevFeaturesRow.id,
          prevFeaturesRow.state,
        ]).catch(() => {});
      }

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
          .query(`DELETE FROM "notifications" WHERE "event_key" LIKE 'work:%' AND "recipient_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[])`, [createdWorkIds])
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
          .query(`UPDATE "works" SET "current_version_id" = NULL WHERE "id" = ANY($1::bigint[])`, [createdWorkIds])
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
          .query(`DELETE FROM "topic_read_states" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "outbound_links" WHERE "source_type" = 'topic' AND "source_id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "revisions" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "revisions" WHERE "comment_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = ANY($1::bigint[]))`, [createdTopicIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "comments" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
      }
      if (createdCategoryIds.length > 0) {
        await pool
          .query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds])
          .catch(() => {});
      }
      if (createdUserIds.length > 0) {
        await pool
          .query(`DELETE FROM "drafts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "task_instances" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "wallets" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "auth_challenges" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "user_sessions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "consents" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await pool
          .query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
      }
    } finally {
      await pool.end().catch(() => {});
    }
  });

  test("03 · 草稿提审失败后改选 B 重试，仅关联 B 且仅通知 B（无重复版本/通知）", async ({
    browser,
    page,
  }) => {
    test.setTimeout(150_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const topicRes = await pool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at", "reply_count", "last_floor", "last_visible_floor")
       VALUES ($1, $2, $3, '纸翼草稿重试测试主题。', '<p>纸翼草稿重试测试主题。</p>', 'discussion', 'published', now(), 2, 2, 2)
       RETURNING "id"::text`,
      [catId, author.id, `R52 草稿重试 ${RUN_ID}`],
    );
    const topicId = topicRes.rows[0]!.id;
    createdTopicIds.push(topicId);

    const workRes = await pool.query<{ id: string }>(
      `INSERT INTO "works" ("topic_id", "kind", "display_status")
       VALUES ($1, 'game', 'published')
       RETURNING "id"::text`,
      [topicId],
    );
    const workId = workRes.rows[0]!.id;
    createdWorkIds.push(workId);

    const v12Res = await pool.query<{ id: string }>(
      `INSERT INTO "work_versions"
         ("work_id", "label", "tagline", "change_note", "ask", "privacy_note", "runtime_note",
          "delivery", "module_key", "manifest", "review_state", "created_by", "published_at", "version")
       VALUES
         ($1, 'v1.2', '初始版本', '初始发布', '欢迎体验', '无上报', '本地运行',
          'local_module', 'paper-wing', '{"moduleKey":"paper-wing","schemaVersion":1,"earlyGateRadius":92,"lateGateRadius":71}'::jsonb,
          'approved', $2, now(), 1)
       RETURNING "id"::text`,
      [workId, author.id],
    );
    const v12Id = v12Res.rows[0]!.id;
    await pool.query(`UPDATE "works" SET "current_version_id" = $2 WHERE "id" = $1`, [workId, v12Id]);

    const cARes = await pool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "render_version")
       VALUES ($1, $2, 1, '建议 A：请调整光圈节奏', '<p>建议 A：请调整光圈节奏</p>', 'published', 2)
       RETURNING "id"::text`,
      [topicId, memberA.id],
    );
    const cBRes = await pool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "render_version")
       VALUES ($1, $2, 2, '建议 B：请优化配色对比度', '<p>建议 B：请优化配色对比度</p>', 'published', 2)
       RETURNING "id"::text`,
      [topicId, memberB.id],
    );
    const fbARes = await pool.query<{ id: string }>(
      `INSERT INTO "work_feedbacks" ("work_id", "comment_id", "origin_version_id", "author_state", "author_note", "decided_by", "revision")
       VALUES ($1, $2, $3, 'adopted', '已采纳建议 A', $4, 1)
       RETURNING "id"::text`,
      [workId, cARes.rows[0]!.id, v12Id, author.id],
    );
    const fbBRes = await pool.query<{ id: string }>(
      `INSERT INTO "work_feedbacks" ("work_id", "comment_id", "origin_version_id", "author_state", "author_note", "decided_by", "revision")
       VALUES ($1, $2, $3, 'adopted', '已采纳建议 B', $4, 1)
       RETURNING "id"::text`,
      [workId, cBRes.rows[0]!.id, v12Id, author.id],
    );
    const fbAId = fbARes.rows[0]!.id;
    const fbBId = fbBRes.rows[0]!.id;

    await loginViaUi(page, author);
    await page.goto(`${BASE_URL}/t/${topicId}`, { waitUntil: "networkidle" });
    await page.locator('[data-testid="work-detail-panel"]').getByRole("button", { name: "新建版本" }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    await dlg.locator("#work-label").fill("v1.3");
    await dlg.locator("#work-tagline").fill("测试提审失败后改选 B 的一致性。");

    const fbSection = dlg.locator('section[aria-label="关联本次回应的社区反馈"]');
    const cbA = fbSection.locator("label", { hasText: "建议 A" }).locator('input[type="checkbox"]');
    const cbB = fbSection.locator("label", { hasText: "建议 B" }).locator('input[type="checkbox"]');
    await cbA.check();
    await dlg.locator('section[aria-label="作品扩展信息"] input[type="checkbox"]').last().check();

    // 拦截首次提审请求返回 500 模拟失败
    let failOnce = true;
    await page.route("**/api/work-versions/*/submit", async (route) => {
      if (failOnce && route.request().method() === "POST") {
        failOnce = false;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            ok: false,
            error: { code: "INTERNAL_ERROR", message: "模拟临时提审故障" },
          }),
        });
        return;
      }
      await route.continue();
    });

    await dlg.getByRole("button", { name: "保存并提交审核" }).click();
    await expect(dlg).toContainText(/模拟临时提审故障|提交审核失败/, { timeout: 15_000 });
    await page.unroute("**/api/work-versions/*/submit");

    // 仅剔除本次故意模拟的目标 submit 500 控制台与响应记录
    const idx500 = guard.consoleErrors.findIndex(
      (m) => m.includes("500") && (!m.includes("http") || m.includes("/submit")),
    );
    if (idx500 >= 0) guard.consoleErrors.splice(idx500, 1);
    const srv500 = guard.serverErrors.findIndex(
      (m) => m.startsWith("500 ") && m.includes("/submit"),
    );
    if (srv500 >= 0) guard.serverErrors.splice(srv500, 1);

    // 取消 A，改选 B，再提交重试
    await cbA.uncheck();
    await cbB.check();
    await expect(cbA).not.toBeChecked();
    await expect(cbB).toBeChecked();
    await dlg.getByRole("button", { name: "继续提交审核" }).click();
    await expect(page.getByText(/v1\.3 已提交审核/)).toBeVisible({ timeout: 15_000 });

    const v13Rows = await pool.query<{ id: string }>(
      `SELECT "id"::text FROM "work_versions" WHERE "work_id" = $1 AND "label" = 'v1.3'`,
      [workId],
    );
    expect(v13Rows.rows.length, "重试不得产生重复版本记录").toBe(1);
    const v13Id = v13Rows.rows[0]!.id;

    // 仅允许关联 fbBId
    const relRows = await pool.query<{ feedback_id: string }>(
      `SELECT "feedback_id"::text FROM "feedback_releases" WHERE "work_version_id" = $1`,
      [v13Id],
    );
    expect(relRows.rows.map((r) => r.feedback_id)).toEqual([fbBId]);
    expect(relRows.rows.map((r) => r.feedback_id)).not.toContain(fbAId);

    // admin2 审核通过 v1.3，等待 live Worker 投递通知并验证仅 memberB 收到 1 条
    const admin2Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const admin2Page = await admin2Ctx.newPage();
    try {
      await loginViaUi(admin2Page, admin2);
      await admin2Page.goto(`${BASE_URL}/admin/works`, { waitUntil: "networkidle" });
      const row = admin2Page.locator("tr", { hasText: "v1.3" }).filter({ hasText: `R52 草稿重试 ${RUN_ID}` }).first();
      await expect(row).toBeVisible({ timeout: 15_000 });
      await row.getByRole("button", { name: "通过" }).click();
      await admin2Page.getByRole("dialog").locator("textarea").fill("R5.2 改选 B 重试审核通过。");
      await admin2Page.getByRole("dialog").getByRole("button", { name: "确认通过" }).click();
      await expect(row).toContainText("已通过", { timeout: 15_000 });
    } finally {
      await admin2Ctx.close();
    }

    await expect
      .poll(
        async () => {
          const r = await pool.query<{ cnt: string }>(
            `SELECT count(*)::text AS cnt FROM "notifications"
             WHERE "recipient_id" = $1 AND "event_key" LIKE $2`,
            [memberB.id, `work:version_published:${workId}:${v13Id}:%`],
          );
          return Number(r.rows[0]?.cnt ?? "0");
        },
        { timeout: 15_000, intervals: [400, 600, 1000] },
      )
      .toBe(1);

    const notifA = await pool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "notifications"
       WHERE "recipient_id" = $1 AND "event_key" LIKE $2`,
      [memberA.id, `work:version_published:${workId}:${v13Id}:%`],
    );
    expect(Number(notifA.rows[0]?.cnt ?? "0"), "已取消的 A 不得收到发布通知").toBe(0);

    await page.goto(`${BASE_URL}/t/${topicId}`, { waitUntil: "networkidle" });
    await maybeShot(page, "r52-03-draft-retry-synced.png");

    guard.assertClean("r52-03-draft-retry");
  });

  test("04 · 慢请求期间推进到第 5 楼后停止滚动，完成后自动补发并跨上下文续读", async ({
    browser,
    page,
  }) => {
    test.setTimeout(90_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1280, height: 720 });

    const tRes = await pool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at", "reply_count", "last_floor", "last_visible_floor")
       VALUES ($1, $2, $3, '慢请求阅读进度主题。', '<p>慢请求阅读进度主题。</p>', 'discussion', 'published', now(), 6, 6, 6)
       RETURNING "id"::text`,
      [catId, author.id, `R52 慢请求阅读进度 ${RUN_ID}`],
    );
    const topicId = tRes.rows[0]!.id;
    createdTopicIds.push(topicId);

    for (let f = 1; f <= 6; f += 1) {
      const filler = f <= 5 ? "这是一段用于撑开楼层高度的测试讨论文本。".repeat(12) : "第 6 楼结尾内容。";
      await pool.query(
        `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "render_version")
         VALUES ($1, $2, $3, $4, $5, 'published', 2)`,
        [topicId, author.id, f, filler, `<p>${filler}</p>`],
      );
    }

    await loginViaUi(page, reader);

    let holdReleased = false;
    let releaseHold!: () => void;
    const holdPromise = new Promise<void>((resolve) => {
      releaseHold = () => {
        holdReleased = true;
        resolve();
      };
    });
    const sentFloors: number[] = [];
    let firstHeld = false;

    await page.route(`**/api/topics/${topicId}/read-state`, async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      const payload = route.request().postDataJSON() as { lastReadFloor?: number } | null;
      const floor = payload?.lastReadFloor ?? 0;
      sentFloors.push(floor);
      if (!firstHeld && !holdReleased && floor <= 4) {
        firstHeld = true;
        await holdPromise;
      }
      await route.continue();
    });

    await page.goto(`${BASE_URL}/t/${topicId}`, { waitUntil: "networkidle" });
    // 先滚到第 2 楼触发首个上报并挂起
    await page.locator("#floor-2").scrollIntoViewIfNeeded();
    await expect
      .poll(() => firstHeld, { timeout: 10_000, intervals: [200, 300] })
      .toBe(true);

    // 首个请求仍在途时继续滚到第 5 楼，然后完全停止滚动
    await page.locator("#floor-5").scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);

    // 释放挂起的首个请求，断言无需额外滚动/离页即自动补发 >= 5
    releaseHold();
    await expect
      .poll(
        async () => {
          const tracker = page.locator("[data-read-confirmed]").first();
          const confirmed = Number((await tracker.getAttribute("data-read-confirmed")) ?? "0");
          return confirmed;
        },
        { timeout: 12_000, intervals: [250, 500] },
      )
      .toBeGreaterThanOrEqual(5);
    expect(Math.max(...sentFloors)).toBeGreaterThanOrEqual(5);

    // 独立手机上下文验证跨设备续读 >= 5
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobilePage = await mobileCtx.newPage();
    try {
      await loginViaUi(mobilePage, reader);
      await mobilePage.goto(`${BASE_URL}/t/${topicId}`, { waitUntil: "networkidle" });
      await expect(mobilePage.locator("[data-read-confirmed]").first()).toHaveAttribute(
        "data-read-confirmed",
        /^(5|6)$/,
      );
    } finally {
      await mobileCtx.close();
    }

    guard.assertClean("r52-04-slow-read-progress");
  });

  async function seedRuntimeWork(titleSuffix: string): Promise<{
    topicId: string;
    workId: string;
    versionId: string;
  }> {
    const tRes = await pool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at", "reply_count", "last_floor", "last_visible_floor")
       VALUES ($1, $2, $3, '运行许可前后台验证。', '<p>运行许可前后台验证。</p>', 'discussion', 'published', now(), 0, 0, NULL)
       RETURNING "id"::text`,
      [catId, author.id, `R52 ${titleSuffix} ${RUN_ID}`],
    );
    const topicId = tRes.rows[0]!.id;
    createdTopicIds.push(topicId);

    const wRes = await pool.query<{ id: string }>(
      `INSERT INTO "works" ("topic_id", "kind", "display_status")
       VALUES ($1, 'game', 'published')
       RETURNING "id"::text`,
      [topicId],
    );
    const workId = wRes.rows[0]!.id;
    createdWorkIds.push(workId);

    const vRes = await pool.query<{ id: string }>(
      `INSERT INTO "work_versions"
         ("work_id", "label", "tagline", "change_note", "ask", "privacy_note", "runtime_note",
          "delivery", "module_key", "manifest", "review_state", "created_by", "published_at", "version")
       VALUES
         ($1, 'v1.0', '运行许可测试', '初始', '测试', '无上报', '本地运行',
          'local_module', 'paper-wing', '{"moduleKey":"paper-wing","schemaVersion":1,"earlyGateRadius":92,"lateGateRadius":71}'::jsonb,
          'approved', $2, now(), 1)
       RETURNING "id"::text`,
      [workId, author.id],
    );
    const versionId = vRes.rows[0]!.id;
    await pool.query(`UPDATE "works" SET "current_version_id" = $2 WHERE "id" = $1`, [
      workId,
      versionId,
    ]);
    return { topicId, workId, versionId };
  }

  async function setDocumentVisibility(page: Page, state: "hidden" | "visible"): Promise<void> {
    await page.evaluate((nextState) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => nextState,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  }

  test("05 · 运行许可：恢复中再隐藏、二次前台恢复、denied 停机及重新校验恢复", async ({ page }) => {
    test.setTimeout(90_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const { topicId, versionId } = await seedRuntimeWork("运行许可");
    const statusRoute = `**/api/work-versions/${versionId}/runtime-status`;
    const panel = page.locator('[data-testid="work-detail-panel"]');

    let phase: "allow" | "holdA" | "holdB" | "deny" = "allow";
    let statusCalls = 0;
    let aReceived = false;
    let bReceived = false;
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    const failedRequests = new WeakSet<Request>();
    const onRequestFailed = (req: Request) => {
      failedRequests.add(req);
    };
    page.on("requestfailed", onRequestFailed);

    await page.route(statusRoute, async (route) => {
      statusCalls += 1;
      if (phase === "holdA") {
        aReceived = true;
        await gateA;
        if (page.isClosed() || failedRequests.has(route.request())) return;
        await route
          .fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, data: { allowed: true } }),
          })
          .catch(() => {});
        return;
      }
      if (phase === "holdB") {
        bReceived = true;
        await gateB;
        if (page.isClosed() || failedRequests.has(route.request())) return;
        await route
          .fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, data: { allowed: true } }),
          })
          .catch(() => {});
        return;
      }
      if (phase === "deny") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            data: { allowed: false, reason: "管理员已实时暂停此作品运行许可" },
          }),
        });
        return;
      }
      await route.continue();
    });

    try {
      await loginViaUi(page, reader);
      await page.goto(`${BASE_URL}/t/${topicId}`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "启动体验" }).click();
      await expect(page.locator('[data-module="paper-wing"]')).toBeVisible({ timeout: 10_000 });

      // 切后台暂停：组件立即卸载
      await setDocumentVisibility(page, "hidden");
      await page.waitForTimeout(200);
      await expect(page.locator('[data-module="paper-wing"]')).toHaveCount(0);

      // 切回前台触发恢复请求 A 并暂挂
      const callsBeforeA = statusCalls;
      phase = "holdA";
      await setDocumentVisibility(page, "visible");
      await expect
        .poll(() => aReceived, { timeout: 5_000, intervals: [50, 100] })
        .toBe(true);
      expect(statusCalls).toBe(callsBeforeA + 1);
      await expect(panel).toContainText("正在重新校验运行许可");
      await expect(page.locator('[data-module="paper-wing"]')).toHaveCount(0);

      // A 未返回时再次隐藏，随后放行 A，界面必须保持暂停态不得恢复挂载
      await setDocumentVisibility(page, "hidden");
      await page.waitForTimeout(100);
      releaseA();
      await page.waitForTimeout(400);
      await expect(panel).toContainText("正在重新校验运行许可");
      await expect(page.locator('[data-module="paper-wing"]')).toHaveCount(0);

      // 再次回到前台：必须发起新恢复请求 B，B 挂起时仍未挂载，放行后恢复可见
      const callsBeforeB = statusCalls;
      phase = "holdB";
      await setDocumentVisibility(page, "visible");
      await expect
        .poll(() => bReceived, { timeout: 5_000, intervals: [50, 100] })
        .toBe(true);
      expect(statusCalls).toBe(callsBeforeB + 1);
      await expect(panel).toContainText("正在重新校验运行许可");
      await expect(page.locator('[data-module="paper-wing"]')).toHaveCount(0);
      releaseB();
      await expect(page.locator('[data-module="paper-wing"]')).toBeVisible({ timeout: 8_000 });

      // 再切后台 → 切前台请求 C 返回 denied：立即停机并展示「重新校验并恢复」
      const t0 = Date.now();
      const callsBeforeDeny = statusCalls;
      phase = "deny";
      await setDocumentVisibility(page, "hidden");
      await page.waitForTimeout(200);
      await expect(page.locator('[data-module="paper-wing"]')).toHaveCount(0);

      await setDocumentVisibility(page, "visible");
      await expect
        .poll(() => statusCalls, { timeout: 8_000, intervals: [150, 300] })
        .toBe(callsBeforeDeny + 1);
      await expect(page.locator('[data-module="paper-wing"]')).toHaveCount(0);
      await expect(panel).toContainText(/管理员已实时暂停此作品运行许可/);
      const recoverBtn = panel.getByRole("button", { name: "重新校验并恢复" });
      await expect(recoverBtn).toBeVisible();
      expect(Date.now() - t0).toBeLessThan(8_000);
      await maybeShot(page, "r52-05-runtime-lease-denied.png");

      // 恢复允许后续校验为 allowed: true，点击「重新校验并恢复」成功恢复运行
      const callsBeforeRecover = statusCalls;
      phase = "allow";
      await recoverBtn.click();
      await expect
        .poll(() => statusCalls, { timeout: 8_000, intervals: [150, 300] })
        .toBeGreaterThan(callsBeforeRecover);
      await expect(page.locator('[data-module="paper-wing"]')).toBeVisible({ timeout: 10_000 });
    } finally {
      releaseA();
      releaseB();
      await page.unroute(statusRoute).catch(() => {});
      page.off("requestfailed", onRequestFailed);
    }

    guard.assertClean("r52-05-runtime-lease");
  });

  test("05b · 轮询中切后台再回前台：迟到取消不影响恢复请求且 B 8 秒独立超时", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const { topicId, versionId } = await seedRuntimeWork("运行许可轮询竞态");
    const statusRoute = `**/api/work-versions/${versionId}/runtime-status`;
    const panel = page.locator('[data-testid="work-detail-panel"]');

    let phase: "allow" | "holdPollA" | "holdResumeB" = "allow";
    let statusCalls = 0;
    let pollAReceived = false;
    let resumeBReceived = false;
    let tBStart = 0;
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    const failedRequests = new WeakSet<Request>();
    const onRequestFailed = (req: Request) => {
      failedRequests.add(req);
    };
    page.on("requestfailed", onRequestFailed);

    await page.route(statusRoute, async (route) => {
      statusCalls += 1;
      if (phase === "holdPollA") {
        pollAReceived = true;
        await gateA;
        if (page.isClosed()) return;
        await route
          .fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, data: { allowed: true } }),
          })
          .catch(() => {});
        return;
      }
      if (phase === "holdResumeB") {
        if (!resumeBReceived) {
          resumeBReceived = true;
          tBStart = Date.now();
        }
        await gateB;
        if (page.isClosed() || failedRequests.has(route.request())) return;
        await route
          .fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, data: { allowed: true } }),
          })
          .catch(() => {});
        return;
      }
      await route.continue();
    });

    try {
      await loginViaUi(page, reader);
      await page.goto(`${BASE_URL}/t/${topicId}`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "启动体验" }).click();
      await expect(page.locator('[data-module="paper-wing"]')).toBeVisible({ timeout: 10_000 });

      // 真实等待默认 15s 周期轮询 A 触发并挂起
      phase = "holdPollA";
      await expect
        .poll(() => pollAReceived, { timeout: 22_000, intervals: [200, 400] })
        .toBe(true);
      const callsAfterPollA = statusCalls;

      // A 仍挂起时切后台，确认模块卸载后立即切回前台并挂起新恢复请求 B
      await setDocumentVisibility(page, "hidden");
      await page.waitForTimeout(200);
      await expect(page.locator('[data-module="paper-wing"]')).toHaveCount(0);

      phase = "holdResumeB";
      await setDocumentVisibility(page, "visible");
      await expect
        .poll(() => resumeBReceived, { timeout: 5_000, intervals: [50, 100] })
        .toBe(true);
      expect(statusCalls).toBe(callsAfterPollA + 1);

      // 延迟 ~200ms 后将挂起的 A 迟到释放，确认 B 仍保持等待状态
      await page.waitForTimeout(200);
      releaseA();
      await page.waitForTimeout(300);
      await expect(page.locator('[data-module="paper-wing"]')).toHaveCount(0);
      await expect(panel.getByRole("button", { name: "重新校验并恢复" })).toHaveCount(0);
      await expect(panel).toContainText("正在重新校验运行许可");

      // 在约 5.2s 处确认仍未提前超时
      const remainingToMidCheck = Math.max(0, 5_200 - (Date.now() - tBStart));
      if (remainingToMidCheck > 0) {
        await page.waitForTimeout(remainingToMidCheck);
      }
      await expect(panel.getByRole("button", { name: "重新校验并恢复" })).toHaveCount(0);
      await expect(page.locator('[data-module="paper-wing"]')).toHaveCount(0);

      // 保持 B 永不放行直至 8s 独立超时触发
      const recoverBtn = panel.getByRole("button", { name: "重新校验并恢复" });
      await expect(recoverBtn).toBeVisible({ timeout: 9_000 });
      const timeoutElapsedMs = Date.now() - tBStart;
      await expect(page.locator('[data-module="paper-wing"]')).toHaveCount(0);
      await expect(panel).toContainText(/超时/);
      expect(
        timeoutElapsedMs,
        `恢复请求 B 应独立 8 秒超时，实际耗时 ${timeoutElapsedMs}ms`,
      ).toBeGreaterThanOrEqual(7_500);
      expect(
        timeoutElapsedMs,
        `恢复请求 B 应独立 8 秒超时，实际耗时 ${timeoutElapsedMs}ms`,
      ).toBeLessThanOrEqual(13_500);
      await maybeShot(page, "r52-05b-runtime-resume-timeout.png");
    } finally {
      releaseA();
      releaseB();
      await page.unroute(statusRoute).catch(() => {});
      page.off("requestfailed", onRequestFailed);
    }

    guard.assertClean("r52-05b-runtime-resume-timeout");
  });

  test("05c · 深色模式品牌横标 CSS 即时切换核验", async ({ page }) => {
    test.setTimeout(30_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    await dismissCookieBanner(page);

    const header = page.locator("header").first();
    const darkSwitch = page.getByRole("button", { name: "切换为深色主题" });
    if (!(await darkSwitch.isVisible({ timeout: 500 }).catch(() => false))) {
      await page.getByRole("button", { name: "切换为浅色主题" }).click();
      await page.waitForTimeout(150);
    }

    const darkLogoCount = await header.locator('[data-brand-logo="dark"]').count();
    const lightLogoCount = await header.locator('[data-brand-logo="light"]').count();
    const lightFallbackCount = await header.locator('[data-brand-light-fallback="true"]').count();
    if (darkLogoCount > 0 && lightLogoCount === 0 && lightFallbackCount > 0) {
      await expect(header.locator('[data-brand-light-fallback="true"]').first()).toBeVisible();
    }

    await page.getByRole("button", { name: "切换为深色主题" }).click();

    const logoState = await page.evaluate(() => {
      const hdr = document.querySelector("header");
      const light = hdr?.querySelector('[data-brand-logo="light"]') as HTMLImageElement | null;
      const dark = hdr?.querySelector('[data-brand-logo="dark"]') as HTMLImageElement | null;
      const lightFallback = hdr?.querySelector(
        '[data-brand-light-fallback="true"]',
      ) as HTMLElement | null;
      return {
        theme: document.documentElement.dataset.theme ?? "",
        hasLight: Boolean(light),
        lightDisplay: light ? getComputedStyle(light).display : "",
        hasDark: Boolean(dark),
        darkDisplay: dark ? getComputedStyle(dark).display : "",
        darkNaturalWidth: dark?.naturalWidth ?? 0,
        hasLightFallback: Boolean(lightFallback),
        lightFallbackDisplay: lightFallback ? getComputedStyle(lightFallback).display : "",
      };
    });
    expect(logoState.theme).toBe("dark");

    if (darkLogoCount > 0) {
      if (logoState.hasLight) {
        expect(logoState.lightDisplay).toBe("none");
      } else if (logoState.hasLightFallback) {
        expect(logoState.lightFallbackDisplay).toBe("none");
      }
      expect(logoState.hasDark).toBe(true);
      expect(logoState.darkDisplay).toBe("block");
      expect(logoState.darkNaturalWidth).toBeGreaterThan(0);
    } else {
      if (logoState.hasLight) {
        expect(logoState.lightDisplay).toBe("none");
      }
      await expect(
        header
          .locator(
            '[data-brand-mark="default"], [data-brand-dark-fallback="true"], [data-brand-text-mode="true"]',
          )
          .first(),
      ).toBeVisible();
      const brandName = header.locator('[data-brand-name="true"]').first();
      await expect(brandName).toBeVisible();
      expect((await brandName.innerText()).trim().length).toBeGreaterThan(0);
    }

    await page.getByRole("button", { name: "切换为浅色主题" }).click();
    guard.assertClean("r52-05c-brand-dark-logo");
  });

  test("06 · D10 / D11（模拟合成事件） / D12 / D13 / D15 真实浏览器验证", async ({ page }) => {
    test.setTimeout(120_000);
    const guard = attachErrorCollector(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const codeLines = [
      "const greeting = 'hello world';",
      "export function add(a: number, b: number) {",
      "  return a + b; // 中文注释验证",
      "}",
    ];
    const normalCode = codeLines.join("\n");
    const longFoldCode = Array.from({ length: 28 }, (_, i) => `const line_${i + 1} = ${i + 1};`).join("\n");
    const oversizeCode = Array.from({ length: 520 }, (_, i) => `const big_${i + 1} = "xxxxxxxxxxxxxxxxxxxxxxxxxxxx";`).join("\n");
    const sampleMd = [
      "## D13 与 D15 实测样本",
      "",
      "```ts",
      normalCode,
      "```",
      "",
      "```ts",
      longFoldCode,
      "```",
      "",
      "```ts",
      oversizeCode,
      "```",
    ].join("\n");

    await loginViaUi(page, reader);

    // ---- D10：语言搜索纯文本 + 选区格式一步撤销 ----
    await page.goto(`${BASE_URL}/new`, { waitUntil: "networkidle" });
    const editor = page.locator('[data-editor-surface="true"]');
    await editor.fill("AlphaBeta");
    await page.getByRole("button", { name: "插入代码块" }).click();
    const langSearch = page.getByPlaceholder(/搜索语言/);
    await expect(langSearch).toBeVisible();
    await langSearch.fill("plain");
    await page.getByRole("dialog").getByRole("option", { name: /纯文本/ }).first().click();
    await expect(editor).toHaveValue(/```/);

    // 选区加粗 + 一步撤销（先 pressSequentially 建立跨引擎原生 undo 栈，再 Control+Z / Meta+Z）
    await editor.fill("");
    await editor.focus();
    await editor.pressSequentially("hello world");
    await editor.evaluate((el) => {
      const ta = el as HTMLTextAreaElement;
      ta.setSelectionRange(0, 5);
    });
    await page.getByRole("button", { name: "插入粗体" }).click();
    await expect(editor).toHaveValue("**hello** world");
    await editor.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
    await expect(editor).toHaveValue("hello world");

    // ---- D11（脚本模拟合成事件，真实 OS IME 须单独人工验证）：composition 防误发 + Ctrl+K 不唤起全局面板 ----
    await editor.fill("IME_DRAFT_CHECK");
    await editor.press("Control+k");
    await expect(page.locator('[aria-label="筛选快捷操作"]')).toHaveCount(0);
    await expect(editor).toHaveValue(/\[.*\]\(https?:\/\/.*\)|\[.*\]\(https:\/\/\)/);

    const previewPostsOnCompose: number[] = [];
    await page.route("**/api/topics", async (route) => {
      if (route.request().method() === "POST") previewPostsOnCompose.push(1);
      await route.continue();
    });
    await editor.evaluate((el) => {
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "zhong" }));
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中" }));
    });
    await page.waitForTimeout(300);
    expect(previewPostsOnCompose.length, "模拟 IME composition 期间 Ctrl+Enter 不得触发提交").toBe(0);
    await page.unroute("**/api/topics");

    // D11 草稿冲突恢复验证：拦截 PUT /api/drafts/* 返回 409 VERSION_CONFLICT，断言双版本弹窗与「采用云端版本」
    let draftConflictHit = false;
    await page.route("**/api/drafts/**", async (route) => {
      if (route.request().method() === "PUT" && !draftConflictHit) {
        draftConflictHit = true;
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            ok: false,
            error: {
              code: "VERSION_CONFLICT",
              message: "模拟多标签草稿冲突",
              details: {
                currentVersion: 2,
                currentBody: "REMOTE_CLOUD_DRAFT_BODY_R52",
              },
            },
          }),
        });
        return;
      }
      await route.continue();
    });
    await editor.fill("LOCAL_DRAFT_BODY_R52");
    const conflictDlg = page.getByRole("dialog", { name: "草稿已在其他位置更新" });
    await expect(conflictDlg).toBeVisible({ timeout: 8_000 });
    await expect(conflictDlg).toContainText("LOCAL_DRAFT_BODY_R52");
    await expect(conflictDlg).toContainText("REMOTE_CLOUD_DRAFT_BODY_R52");
    await conflictDlg.getByRole("button", { name: "采用云端版本" }).click();
    await expect(editor).toHaveValue("REMOTE_CLOUD_DRAFT_BODY_R52");
    await page.unroute("**/api/drafts/**");
    const err409Idx = guard.consoleErrors.findIndex(
      (m) => m.includes("409") && (!m.includes("http") || m.includes("/api/drafts")),
    );
    if (err409Idx >= 0) guard.consoleErrors.splice(err409Idx, 1);

    // ---- D12：预览乱序时序（A 慢于 B 到达不得覆盖 B）+ 清空与失败态不残留旧结果 ----
    await page.locator('[aria-label="编辑器视图模式"]').getByRole("button", { name: "分栏" }).click();
    const previewPane = page.locator('[aria-label="正文实时预览"]').first();
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    let aStarted = false;
    await page.route("**/api/preview", async (route) => {
      const payload = route.request().postDataJSON() as { body?: string } | null;
      const body = payload?.body ?? "";
      if (body.includes("PREVIEW_REQ_A_SLOW")) {
        aStarted = true;
        await gateA;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            data: { html: "<p>PREVIEW_REQ_A_SLOW_HTML</p>", toc: [] },
          }),
        });
        return;
      }
      if (body.includes("PREVIEW_FAIL_500")) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "模拟预览失败" } }),
        });
        return;
      }
      await route.continue();
    });

    await editor.fill("PREVIEW_REQ_A_SLOW");
    await expect.poll(() => aStarted, { timeout: 6_000, intervals: [150, 250] }).toBe(true);
    await editor.fill("PREVIEW_REQ_B_FAST");
    await expect(previewPane).toContainText("PREVIEW_REQ_B_FAST", { timeout: 8_000 });
    releaseA();
    await page.waitForTimeout(400);
    await expect(previewPane).toContainText("PREVIEW_REQ_B_FAST");
    await expect(previewPane).not.toContainText("PREVIEW_REQ_A_SLOW_HTML");

    // 清空后不残留旧结果
    await editor.fill("");
    await expect(previewPane).not.toContainText("PREVIEW_REQ_B_FAST");

    // 失败态不残留旧内容
    await editor.fill("PREVIEW_FAIL_500");
    await expect(previewPane).toContainText(/预览|失败/, { timeout: 8_000 });
    await expect(previewPane).not.toContainText("PREVIEW_REQ_B_FAST");
    const err500Idx = guard.consoleErrors.findIndex(
      (m) => m.includes("500") && (!m.includes("http") || m.includes("/api/preview")),
    );
    if (err500Idx >= 0) guard.consoleErrors.splice(err500Idx, 1);
    const srvPrevIdx = guard.serverErrors.findIndex(
      (m) => m.startsWith("500 ") && m.includes("/api/preview"),
    );
    if (srvPrevIdx >= 0) guard.serverErrors.splice(srvPrevIdx, 1);
    await page.unroute("**/api/preview");

    // ---- 发布真实样本帖用于 D13 & D15 验证 ----
    await page.locator('[aria-label="编辑器视图模式"]').getByRole("button", { name: "编辑" }).click();
    await page.locator("#topic-title").fill(`R52 D13 与 D15 实测样本 ${RUN_ID}`);
    await page.locator("#topic-category").selectOption(catId);
    await editor.fill(sampleMd);
    const pubPromise = page.waitForResponse(
      (r) => r.url().includes("/api/topics") && r.request().method() === "POST" && !r.url().includes("/comments"),
    );
    await page.getByRole("button", { name: "发布主题" }).click();
    const pubRes = await pubPromise;
    expect([200, 201]).toContain(pubRes.status());
    const sampleTopicId = ((await pubRes.json()) as { data: { id: string } }).data.id;
    createdTopicIds.push(sampleTopicId);
    await page.waitForURL(new RegExp(`/t/${sampleTopicId}`), { timeout: 20_000 });
    await page.waitForLoadState("networkidle");

    // ---- D13：亮暗模式实际 getComputedStyle 分词 token 计算色值校验 ----
    const readTokenColors = async () =>
      page.evaluate(() => {
        const blk = document.querySelector(".of-code-block pre");
        const tok = blk?.querySelector("span[class*='tok-'], span[class*='tk-'], code span");
        return {
          bg: blk ? getComputedStyle(blk).backgroundColor : "",
          base: blk ? getComputedStyle(blk).color : "",
          token: tok ? getComputedStyle(tok).color : "",
          tokenClass: tok?.className ?? "",
          theme: document.documentElement.dataset.theme ?? document.documentElement.className,
        };
      });

    // 确保先处于亮色模式
    const darkSwitch = page.getByRole("button", { name: "切换为深色主题" });
    if (!(await darkSwitch.isVisible({ timeout: 500 }).catch(() => false))) {
      await page.getByRole("button", { name: "切换为浅色主题" }).click();
      await page.waitForTimeout(200);
    }
    const lightColors = await readTokenColors();
    expect(lightColors.token, `亮色模式应有实际高亮分词节点: ${JSON.stringify(lightColors)}`).toBeTruthy();
    expect(lightColors.token).not.toBe(lightColors.bg);
    await maybeShot(page, "r52-d13-light.png");

    await page.getByRole("button", { name: "切换为深色主题" }).click();
    await page.waitForTimeout(250);
    const darkColors = await readTokenColors();
    expect(darkColors.token).toBeTruthy();
    expect(darkColors.token).not.toBe(darkColors.bg);
    expect(
      darkColors.token !== lightColors.token,
      `明暗模式高亮分词 token 计算色值必须真实变化: light=${JSON.stringify(lightColors)} dark=${JSON.stringify(darkColors)}`,
    ).toBe(true);
    await maybeShot(page, "r52-d13-dark.png");
    // 切回浅色
    await page.getByRole("button", { name: "切换为浅色主题" }).click();
    await page.waitForTimeout(200);

    // ---- D15：普通高亮、折叠块（切换行号/换行/展开前后）、超限降级块剪贴板逐字比对 + 权限拒绝手选路径 ----
    await page.evaluate(() => {
      const store: string[] = [];
      let rejectNext = false;
      (window as unknown as Record<string, unknown>).__r52ClipStore = store;
      (window as unknown as Record<string, unknown>).__r52ClipReject = (v: boolean) => {
        rejectNext = v;
      };
      const fakeClip = {
        writeText: async (text: string) => {
          if (rejectNext) throw new Error("NotAllowedError: simulated denied");
          store.push(text);
        },
        readText: async () => store[store.length - 1] ?? "",
      };
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: fakeClip });
    });

    const blocks = page.locator(".of-code-block");
    await expect(blocks).toHaveCount(3);

    // 普通块复制
    await blocks.nth(0).getByRole("button", { name: "复制代码块" }).click();
    // 折叠块：折叠态 -> 切行号 -> 切换行 -> 展开后再复制
    const foldBlk = blocks.nth(1);
    await foldBlk.getByRole("button", { name: "复制代码块" }).click();
    await foldBlk.getByRole("button", { name: /隐藏行号|显示行号/ }).click();
    await foldBlk.getByRole("button", { name: /换行|横滚/ }).click();
    await foldBlk.getByRole("button", { name: /展开全部/ }).click();
    await foldBlk.getByRole("button", { name: "复制代码块" }).click();
    // 超限降级块（>20KiB）复制
    const fallbackBlk = blocks.nth(2);
    await expect(fallbackBlk).toHaveAttribute("data-highlight-fallback", "size_limit");
    await fallbackBlk.getByRole("button", { name: "复制代码块" }).click();

    const copied = await page.evaluate(
      () => (window as unknown as { __r52ClipStore: string[] }).__r52ClipStore,
    );
    expect(copied.length).toBe(4);
    expect(copied[0]).toBe(normalCode);
    expect(copied[1]).toBe(longFoldCode);
    expect(copied[2]).toBe(longFoldCode);
    expect(copied[3]).toBe(oversizeCode);

    // 剪贴板权限拒绝时，应弹出手动复制 textarea 并保留完整源码
    await page.evaluate(() => {
      (window as unknown as { __r52ClipReject: (v: boolean) => void }).__r52ClipReject(true);
    });
    await blocks.nth(0).getByRole("button", { name: "复制代码块" }).click();
    const manualBox = blocks.nth(0).locator('textarea[aria-label="手动复制代码源文"]');
    await expect(manualBox).toBeVisible();
    await expect(manualBox).toHaveValue(normalCode);
    await maybeShot(page, "r52-d15-code-copy.png");

    guard.assertClean("r52-06-d-checks");
  });
});
