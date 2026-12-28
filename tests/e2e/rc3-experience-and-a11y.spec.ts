/**
 * RC.3 专项真用户浏览器验收与无障碍/响应式/视觉截图套件
 *
 * 原则：
 * - 不注入登录 Cookie（全部通过 /login 与真实两步邮箱验证注册流）
 * - 不靠提前关闭 Cookie 横幅掩盖底部遮挡
 * - 所有新截图保存到 artifacts/rc3/，保留原 artifacts/rc2/
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { generateSync } from "otplib";
import sharp from "sharp";
import { attachErrorCollector } from "./helpers/guards";

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:13001").replace(/\/$/, "");
const MAILPIT_URL = (process.env.RC2_MAILPIT_URL ?? "http://127.0.0.1:28025").replace(/\/$/, "");
const OWNER_EMAIL = process.env.RC2_OWNER_EMAIL ?? "owner@rc2.example.invalid";
const ARTIFACTS_DIR = path.resolve(process.env.RC3_ARTIFACTS_DIR ?? path.join(process.cwd(), "artifacts/rc3"));

const VIEWPORTS = [
  { width: 320, height: 720 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
] as const;

interface MailpitMsg {
  ID: string;
  Subject: string;
  To: Array<{ Address: string }>;
  Created: string;
}

interface MailpitDetail {
  Subject: string;
  Text: string;
  HTML: string;
}

interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string };
}

function ensureDir(): void {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
}

async function shot(page: Page, filename: string, fullPage = false): Promise<void> {
  ensureDir();
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, filename), fullPage });
}

async function assertNoOverflow(page: Page, label: string): Promise<void> {
  const m = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(m.scrollWidth, `${label} 出现横向溢出: ${m.scrollWidth} > ${m.innerWidth}`).toBeLessThanOrEqual(
    m.innerWidth + 1,
  );
}

const lastTotpStep = new Map<string, number>();
async function freshTotp(secret: string): Promise<string> {
  const norm = secret.replace(/\s+/g, "").toUpperCase();
  const prev = lastTotpStep.get(norm) ?? -1;
  let step = Math.floor(Date.now() / 30_000);
  if (step <= prev) {
    await new Promise((r) => setTimeout(r, Math.max(300, (prev + 1) * 30_000 + 300 - Date.now())));
    step = Math.floor(Date.now() / 30_000);
  }
  lastTotpStep.set(norm, step);
  return generateSync({ secret: norm });
}

async function waitForMail(toEmail: string, matcher: RegExp, timeoutMs = 45_000): Promise<MailpitDetail> {
  const deadline = Date.now() + timeoutMs;
  const target = toEmail.toLowerCase();
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=80`);
    if (res.ok) {
      const json = (await res.json()) as { messages?: MailpitMsg[] };
      for (const m of json.messages ?? []) {
        if (!m.To.some((t) => t.Address.toLowerCase() === target)) continue;
        const dRes = await fetch(`${MAILPIT_URL}/api/v1/message/${encodeURIComponent(m.ID)}`);
        if (!dRes.ok) continue;
        const d = (await dRes.json()) as MailpitDetail;
        if (matcher.test(`${d.Subject}\n${d.Text}\n${d.HTML}`)) return d;
      }
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  throw new Error(`Mailpit 超时: to=${toEmail}, matcher=${matcher}`);
}

function extractToken(detail: MailpitDetail, routePath: string): string {
  const escaped = routePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = `${detail.Text}\n${detail.HTML}`.match(new RegExp(`${escaped}#token=([A-Za-z0-9_\\-]+)`));
  if (!match?.[1]) throw new Error(`未在邮件中找到 ${routePath}#token=...`);
  return match[1];
}

async function getCsrf(page: Page): Promise<string> {
  const res = await page.evaluate(async () => {
    const r = await fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" });
    return (await r.json()) as ApiEnvelope<{ csrf: string }>;
  });
  return res.data?.csrf ?? "";
}

async function apiJson<T>(
  page: Page,
  urlPath: string,
  opts: { method?: string; body?: unknown; ifMatchVersion?: number; idempotencyKey?: string } = {},
): Promise<{ status: number; ok: boolean; data?: T; error?: { code?: string; message?: string } }> {
  const csrf = await getCsrf(page);
  const res = await page.evaluate(
    async ({ u, method, body, csrfToken, ifMatch, idem }) => {
      const headers: Record<string, string> = {};
      if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
      if (ifMatch !== undefined) headers["If-Match"] = `"${ifMatch}"`;
      if (idem) headers["Idempotency-Key"] = idem;
      let payload: BodyInit | undefined;
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
      }
      const r = await fetch(u, { method, credentials: "same-origin", cache: "no-store", headers, body: payload });
      const j = (await r.json().catch(() => ({ ok: false }))) as ApiEnvelope<unknown>;
      return { status: r.status, j };
    },
    {
      u: urlPath,
      method: opts.method ?? "GET",
      body: opts.body,
      csrfToken: csrf,
      ifMatch: opts.ifMatchVersion,
      idem: opts.idempotencyKey ?? `rc3-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
    },
  );
  const raw = res.j as ApiEnvelope<T>;
  return { status: res.status, ok: res.status >= 200 && res.status < 300 && Boolean(raw.ok), data: raw.data, error: raw.error };
}

async function newCtx(browser: Browser, vp = { width: 1440, height: 900 }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: BASE_URL,
    viewport: vp,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  });
  const page = await ctx.newPage();
  return { ctx, page };
}

async function loginUi(page: Page, email: string, password: string, totpSecret?: string): Promise<void> {
  await page.goto("/login", { waitUntil: "networkidle" });
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  if (totpSecret) {
    await page.waitForURL(/\/auth\/challenge/, { timeout: 20_000 });
    await page.locator("#challenge-code").fill(await freshTotp(totpSecret));
    await page.getByRole("button", { name: /完成验证并登录/ }).click();
  }
  await page.waitForURL((u) => !u.pathname.startsWith("/login") && !u.pathname.startsWith("/auth/challenge"), {
    timeout: 20_000,
  });
}

async function elevate(page: Page, password: string, totpSecret: string): Promise<void> {
  const res = await apiJson(page, "/api/auth/reauth", {
    method: "POST",
    body: { password, totp: await freshTotp(totpSecret) },
  });
  expect(res.ok, `再认证失败: ${JSON.stringify(res)}`).toBe(true);
}

async function registerTwoStep(browser: Browser, email: string, username: string, password: string): Promise<void> {
  const { ctx, page } = await newCtx(browser);
  try {
    await page.goto("/register", { waitUntil: "networkidle" });
    await page.locator("#register-email").fill(email);
    await page.getByRole("button", { name: /发送验证邮件/ }).click();
    await expect(page.getByRole("status")).toBeVisible({ timeout: 15_000 });

    const detail = await waitForMail(email, /verify-email#token=/, 45_000);
    const token = extractToken(detail, "/verify-email");

    await page.goto(`/verify-email#token=${encodeURIComponent(token)}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /确认验证/ }).click();
    await page.waitForURL(/\/complete-signup/, { timeout: 20_000 });

    await page.locator("#signup-username").fill(username);
    await page.locator("#signup-password").fill(password);
    const cbs = page.locator("input[type='checkbox']");
    const count = await cbs.count();
    for (let i = 0; i < count; i += 1) {
      if (!(await cbs.nth(i).isChecked())) await cbs.nth(i).check();
    }
    await page.getByRole("button", { name: /完成注册/ }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/complete-signup"), { timeout: 20_000 });
  } finally {
    await ctx.close();
  }
}

const RUN = crypto.randomBytes(3).toString("hex");
const shared = {
  ownerPassword: `Rc3Owner!${RUN} safe phrase`,
  ownerSecret: "",
  memberEmail: `rc3-mem-${RUN}@example.invalid`,
  memberUsername: `rc3mem_${RUN}`,
  memberPassword: `Rc3Mem!${RUN} safe phrase`,
  emptyTopicId: "",
  commentTopicId: "",
  giveawayId: "",
  commentGiveawayId: "",
  logo1AssetId: "",
  logo2AssetId: "",
  generalCatId: "",
};

test.describe.serial("RC.3 端到端业务体验、换标可见、抽奖同步、版主后台与移动端无遮挡验收", () => {
  test.setTimeout(240_000);

  test.beforeAll(async () => {
    const h = await fetch(`${BASE_URL}/api/healthz`, { signal: AbortSignal.timeout(5000) });
    if (!h.ok) throw new Error(`Web 不可达: ${BASE_URL}`);
    const mp = await fetch(`${MAILPIT_URL}/api/v1/info`, { signal: AbortSignal.timeout(5000) });
    if (!mp.ok) throw new Error(`Mailpit 不可达: ${MAILPIT_URL}`);
  });

  test("01. 认领站长、校验空列表与单条主题状态、初始化抽奖与法律条款", async ({ browser }) => {
    const { ctx, page } = await newCtx(browser);
    const guard = attachErrorCollector(page);
    try {
      const claimMail = await waitForMail(OWNER_EMAIL, /\/install#token=/, 60_000);
      const token = extractToken(claimMail, "/install");

      await page.goto(`/install#token=${encodeURIComponent(token)}`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /校验令牌并配对二步验证/ }).click();
      await expect(page.locator("#owner-totp")).toBeVisible({ timeout: 15_000 });
      const secret = ((await page.locator("form code").first().textContent()) ?? "").replace(/\s+/g, "").toUpperCase();
      expect(secret.length).toBeGreaterThanOrEqual(16);
      shared.ownerSecret = secret;

      await page.locator("#owner-password").fill(shared.ownerPassword);
      await page.locator("#owner-password-confirm").fill(shared.ownerPassword);
      await page.locator("#owner-totp").fill(await freshTotp(secret));
      await page.getByRole("button", { name: /完成认领并锁定安装/ }).click();
      await expect(page.getByText(/站点所有者账号已创建，安装已持久锁定/)).toBeVisible({ timeout: 20_000 });

      await loginUi(page, OWNER_EMAIL, shared.ownerPassword, shared.ownerSecret);
      await elevate(page, shared.ownerPassword, shared.ownerSecret);

      // 发布必选法律条款 & 开启公开与抽奖
      const legal = await apiJson<{ items: Array<{ id: string; slug: string; locale: string; status: string }> }>(page, "/api/admin/legal");
      expect(legal.ok).toBe(true);
      for (const slug of ["terms", "privacy", "guidelines"] as const) {
        const doc = (legal.data?.items ?? []).find((d) => d.slug === slug && d.locale === "zh-CN" && d.status === "draft");
        if (doc) {
          const p = await apiJson(page, `/api/admin/legal/${doc.id}/publish`, {
            method: "POST",
            body: { effectiveAt: new Date(Date.now() - 60_000).toISOString(), mandatory: true, reason: `RC3 发布条款 ${slug}` },
          });
          expect(p.ok).toBe(true);
        }
      }

      for (const [section, patch] of [
        ["site", { public: true, name: "OpenForum" }],
        ["features", { giveaways: true, memberGiveaways: true }],
        ["moderation", { sandboxDays: 1, topicCooldownSeconds: 60, replyCooldownSeconds: 10, dailyReplies: 100 }],
        ["giveaways", { minHostLevel: 1, minHostDays: 1 }],
      ] as const) {
        const cur = await apiJson<{ publishedVersion?: number; version: number; values: Record<string, unknown> }>(
          page,
          `/api/admin/settings?section=${section}`,
        );
        expect(cur.ok).toBe(true);
        const upd = await apiJson(page, "/api/admin/settings", {
          method: "PUT",
          ifMatchVersion: cur.data!.publishedVersion ?? cur.data!.version,
          body: { section, mode: "publish", fields: { ...cur.data!.values, ...patch }, reason: `RC3 初始化 ${section}` },
        });
        expect(upd.ok, `更新 ${section} 失败: ${JSON.stringify(upd)}`).toBe(true);
      }

      // 站长本人先确认已发布的必选法律条款（避免被法律同意门禁拦截发帖）
      const pendingLegal = await apiJson<{ items?: Array<{ id: string; revision: number }>; pending?: Array<{ id: string; revision: number }> }>(
        page,
        "/api/legal/pending",
      );
      const pendingDocs = pendingLegal.data?.pending ?? pendingLegal.data?.items ?? [];
      if (pendingDocs.length > 0) {
        const consent = await apiJson(page, "/api/legal/consent", {
          method: "POST",
          body: {
            policyIds: pendingDocs.map((d) => d.id),
            policyRevision: Math.max(...pendingDocs.map((d) => d.revision)),
            accept: true,
            privacyRead: true,
          },
        });
        expect(consent.ok, `站长同意必选法律条款失败: ${JSON.stringify(consent)}`).toBe(true);
      }

      // 空列表状态检查（0 条主题）
      await page.goto("/", { waitUntil: "networkidle" });
      await expect(page.getByText("1 / 1", { exact: true })).toHaveCount(0);

      // 读取分类 ID
      const cats = await apiJson<{ items: Array<{ id: string; slug: string }> }>(page, "/api/admin/categories");
      shared.generalCatId = cats.data?.items.find((c) => c.slug === "general")?.id ?? cats.data?.items[0]?.id ?? "1";

      // 创建 1 条空回复主题 + 1 条评论抽奖关联主题
      const emptyTopic = await apiJson<{ id: string }>(page, "/api/topics", {
        method: "POST",
        body: {
          title: "RC3 空回复主题阅读排版验证",
          categoryId: shared.generalCatId,
          body: "用于验证空回复时不渲染虚假楼层范围以及单页不显示无效翻页控件。",
          tagIds: [],
          aiAssisted: false,
        },
      });
      expect(emptyTopic.ok, `空回复主题发帖失败: ${JSON.stringify(emptyTopic)}`).toBe(true);
      shared.emptyTopicId = emptyTopic.data!.id;

      await new Promise((r) => setTimeout(r, 60_500));
      const commentTopic = await apiJson<{ id: string }>(page, "/api/topics", {
        method: "POST",
        body: {
          title: "RC3 评论参与抽奖联合验收主题",
          categoryId: shared.generalCatId,
          body: "欢迎在本主题下回复参与社区体验活动。不勾选参与复选框仅发表普通评论。",
          tagIds: [],
          aiAssisted: false,
        },
      });
      expect(commentTopic.ok, `评论抽奖主题发帖失败: ${JSON.stringify(commentTopic)}`).toBe(true);
      shared.commentTopicId = commentTopic.data!.id;

      // 创建并审批 1 场按钮抽奖
      const btnGa = await apiJson<{ id: string }>(page, "/api/giveaways?official=1", {
        method: "POST",
        body: {
          fields: {
            title: "RC3 按钮报名人数同步验收",
            description: "验证报名后顶部人数同步 0→1→1→0 且票号只显示一次。",
            startsAt: new Date(Date.now() - 5 * 60_000).toISOString(),
            closesAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
            drawAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
            limit: 50,
            minimum: 1,
            eligibility: { minLevel: 1, minAccountDays: 0 },
            prizes: [{ kind: "badge", label: "体验徽章", quantity: 1, badgeSlug: "seed_member" }],
            contact: "站内信联系",
            rulesText: "每人仅限一次机会，免费参与。",
            entryPolicy: { mode: "button", allowOp: false, resultVisibility: "masked" },
          },
        },
      });
      expect(btnGa.ok).toBe(true);
      shared.giveawayId = btnGa.data!.id;

      const btnSub = await apiJson<{ version: number }>(page, `/api/giveaways/${shared.giveawayId}/submit`, {
        method: "POST",
        ifMatchVersion: 1,
      });
      expect(btnSub.ok).toBe(true);
      const btnRev = await apiJson(page, `/api/admin/giveaways/${shared.giveawayId}/review`, {
        method: "POST",
        ifMatchVersion: btnSub.data!.version,
        body: { decision: "approve", reason: "RC3 单站长验收开放按钮活动", confirmSoloOfficial: true },
      });
      expect(btnRev.ok).toBe(true);

      // 创建并审批 1 场评论参与抽奖
      const cmGa = await apiJson<{ id: string }>(page, "/api/giveaways?official=1", {
        method: "POST",
        body: {
          fields: {
            title: "RC3 任意有效评论抽奖验收",
            description: "在本主题下回复并勾选参加抽奖即可报名。",
            topicId: shared.commentTopicId,
            startsAt: new Date(Date.now() - 5 * 60_000).toISOString(),
            closesAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
            drawAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
            limit: 50,
            minimum: 1,
            eligibility: { minLevel: 1, minAccountDays: 0 },
            prizes: [{ kind: "badge", label: "评论徽章", quantity: 1, badgeSlug: "seed_member" }],
            contact: "站内信联系",
            rulesText: "发表有效评论并勾选参与即可。",
            entryPolicy: { mode: "comment", minChars: 5, allowOp: false, resultVisibility: "masked" },
          },
        },
      });
      expect(cmGa.ok).toBe(true);
      shared.commentGiveawayId = cmGa.data!.id;

      const cmSub = await apiJson<{ version: number }>(page, `/api/giveaways/${shared.commentGiveawayId}/submit`, {
        method: "POST",
        ifMatchVersion: 1,
      });
      expect(cmSub.ok).toBe(true);
      const cmRev = await apiJson(page, `/api/admin/giveaways/${shared.commentGiveawayId}/review`, {
        method: "POST",
        ifMatchVersion: cmSub.data!.version,
        body: { decision: "approve", reason: "RC3 单站长验收开放评论活动", confirmSoloOfficial: true },
      });
      expect(cmRev.ok).toBe(true);

      // 后台总览三分组 + 无重复「下钻」 + 分组折叠侧栏
      await page.goto("/admin", { waitUntil: "networkidle" });
      await expect(page.getByRole("heading", { name: "待处理" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "社区动态" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "系统运行" })).toBeVisible();
      await expect(page.getByText("下钻", { exact: true })).toHaveCount(0);
      await shot(page, "rc3-01-admin-overview-grouped.png", true);

      const siteGroupBtn = page.getByRole("button", { name: "站点与邮件" });
      await expect(siteGroupBtn).toHaveAttribute("aria-expanded", "true");
      await siteGroupBtn.click();
      await expect(siteGroupBtn).toHaveAttribute("aria-expanded", "false");
      await siteGroupBtn.click();
      await expect(siteGroupBtn).toHaveAttribute("aria-expanded", "true");

      guard.assertClean("rc3-01-setup");
    } finally {
      await ctx.close();
    }
  });

  test("02. 品牌素材上传 → 发布 → 草稿隔离（访客404）→ 访客明暗/320px/200% 缩放 → 历史回退", async ({ browser }) => {
    const logo1Buf = await sharp({
      create: { width: 120, height: 32, channels: 4, background: { r: 29, g: 78, b: 216, alpha: 1 } },
    }).png().toBuffer();
    const logo2Buf = await sharp({
      create: { width: 120, height: 32, channels: 4, background: { r: 6, g: 99, b: 71, alpha: 1 } },
    }).png().toBuffer();
    const iconBuf = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 51, g: 65, b: 85, alpha: 1 } },
    }).png().toBuffer();

    const { ctx: adminCtx, page: adminPage } = await newCtx(browser);
    const adminGuard = attachErrorCollector(adminPage);
    try {
      await loginUi(adminPage, OWNER_EMAIL, shared.ownerPassword, shared.ownerSecret);
      await elevate(adminPage, shared.ownerPassword, shared.ownerSecret);

      await adminPage.goto("/admin/appearance", { waitUntil: "networkidle" });
      await adminPage.getByTestId("upload-logoId").setInputFiles({ name: "logo-blue.png", mimeType: "image/png", buffer: logo1Buf });
      await expect(adminPage.locator('[data-brand-slot="logoId"] img')).toBeVisible({ timeout: 15_000 });
      await adminPage.getByTestId("upload-iconId").setInputFiles({ name: "site-icon.png", mimeType: "image/png", buffer: iconBuf });
      await expect(adminPage.locator('[data-brand-slot="iconId"] img')).toBeVisible({ timeout: 15_000 });
      await shot(adminPage, "rc3-03-admin-appearance-uploader.png", true);

      // 真实点击发布外观（修订 1）
      await adminPage.getByRole("button", { name: "发布外观" }).click();
      await adminPage.getByRole("dialog").locator("textarea").first().fill("RC3 浏览器上传并发布蓝标与站点图标");
      await adminPage.getByRole("dialog").getByRole("button", { name: "确认执行" }).click();
      await expect(adminPage.getByText(/外观品牌已发布并对访客生效/)).toBeVisible({ timeout: 15_000 });

      const pub1Meta = await apiJson<{ publishedRevision: number; values: { logoId: string | null } }>(
        adminPage,
        "/api/admin/settings?section=brand",
      );
      shared.logo1AssetId = pub1Meta.data?.values.logoId ?? "";
      expect(shared.logo1AssetId).not.toBe("");

      // 上传图二并保存为草稿（不发布）→ 验证草稿图对访客不可见
      await adminPage.getByTestId("upload-logoId").setInputFiles({ name: "logo-green.png", mimeType: "image/png", buffer: logo2Buf });
      await expect(adminPage.locator('[data-brand-slot="logoId"] img')).toBeVisible({ timeout: 15_000 });
      await adminPage.getByRole("button", { name: "保存草稿" }).click();
      await adminPage.getByRole("dialog").locator("textarea").first().fill("RC3 保存绿标草稿验证访客隔离");
      await adminPage.getByRole("dialog").getByRole("button", { name: "确认执行" }).click();
      await expect(adminPage.getByText(/外观草稿已保存/)).toBeVisible({ timeout: 15_000 });

      const draftMeta = await apiJson<{ values: { logoId: string | null } }>(
        adminPage,
        "/api/admin/settings?section=brand",
      );
      shared.logo2AssetId = draftMeta.data?.values.logoId ?? "";
      expect(shared.logo2AssetId).not.toBe("");
      expect(shared.logo2AssetId).not.toBe(shared.logo1AssetId);

      // 无 Cookie 访客访问草稿图必须 404，同时首页显示已发布蓝标且破图为 0
      const draftProbe = await fetch(`${BASE_URL}/api/uploads/${shared.logo2AssetId}`);
      expect(draftProbe.status, "未发布草稿图不应被访客读取").toBe(404);

      const pub1Probe = await fetch(`${BASE_URL}/api/uploads/${shared.logo1AssetId}`);
      expect(pub1Probe.status, "已发布品牌图应对访客 200").toBe(200);

      // 再发布绿标，然后点击历史列表回退至蓝标修订
      await adminPage.getByRole("button", { name: "发布外观" }).click();
      await adminPage.getByRole("dialog").locator("textarea").first().fill("RC3 发布绿标以验证一键历史回退");
      await adminPage.getByRole("dialog").getByRole("button", { name: "确认执行" }).click();
      await expect(adminPage.getByText(/外观品牌已发布并对访客生效/)).toBeVisible({ timeout: 15_000 });

      // 回退至蓝标修订（按素材编号精确选择，避免误选默认修订）
      const historyCard = adminPage.getByLabel("历史修订");
      const blueRow = historyCard.locator("li", { hasText: `Logo #${shared.logo1AssetId}` }).first();
      await expect(blueRow).toBeVisible({ timeout: 10_000 });
      await blueRow.getByRole("button", { name: "回退" }).click();
      await adminPage.getByRole("dialog").locator("textarea").first().fill("RC3 验证一键回退至上一修订蓝标");
      await adminPage.getByRole("dialog").getByRole("button", { name: "确认执行" }).click();
      await expect(adminPage.getByText(/外观已回退至修订/)).toBeVisible({ timeout: 15_000 });

      adminGuard.assertClean("rc3-02-admin-brand");
    } finally {
      await adminCtx.close();
    }

    // 干净无 Cookie 访客端验证：回退后的蓝标 naturalWidth > 0，明/暗/320px/390px/Cookie 不遮挡/空回复
    const { ctx: guestCtx, page: guestPage } = await newCtx(browser, { width: 1440, height: 900 });
    const guestGuard = attachErrorCollector(guestPage);
    try {
      await guestPage.goto("/", { waitUntil: "networkidle" });
      const imgs = await guestPage.evaluate(() =>
        [...document.querySelectorAll("header img")].map((i) => ({
          src: (i as HTMLImageElement).src,
          complete: (i as HTMLImageElement).complete,
          naturalWidth: (i as HTMLImageElement).naturalWidth,
        })),
      );
      expect(imgs.length).toBeGreaterThan(0);
      expect(
        imgs.some((i) => i.src.includes(`/api/uploads/${shared.logo1AssetId}`)),
        `访客端应渲染回退后的自定义品牌 Logo #${shared.logo1AssetId}，实际: ${JSON.stringify(imgs)}`,
      ).toBe(true);
      for (const info of imgs) {
        expect(info.complete, `图片未加载完: ${info.src}`).toBe(true);
        expect(info.naturalWidth, `访客端品牌图破图: ${info.src}`).toBeGreaterThan(0);
      }

      // 单页列表不渲染 1 / 1
      await expect(guestPage.getByText("1 / 1", { exact: true })).toHaveCount(0);

      // 不关闭 Cookie 横幅时滚动至底部页脚验证可操作且有底部留白
      await expect(guestPage.getByRole("region", { name: "Cookie 与隐私偏好" })).toBeVisible();
      const footerLink = guestPage.locator("footer a", { hasText: "关于" }).first();
      await footerLink.scrollIntoViewIfNeeded();
      await expect(footerLink).toBeVisible();
      const offsetPx = await guestPage.evaluate(() =>
        parseInt(getComputedStyle(document.documentElement).getPropertyValue("--of-cookie-banner-offset") || "0", 10),
      );
      expect(offsetPx).toBeGreaterThan(0);
      await shot(guestPage, "rc3-04-guest-home-light-cookie-clear.png", true);

      // 切换暗色模式并截图
      await guestPage.getByRole("button", { name: /切换为深色主题/ }).click();
      await guestPage.waitForTimeout(180);
      await guestPage.evaluate(() => window.scrollTo(0, 0));
      await shot(guestPage, "rc3-05-guest-home-dark.png", false);

      // 320px 移动端：品牌 + 登录 + 注册入口清晰且零横滚
      await guestPage.setViewportSize({ width: 320, height: 720 });
      await guestPage.waitForTimeout(120);
      await assertNoOverflow(guestPage, "guest-home @ 320px");
      await expect(guestPage.locator("header a", { hasText: "登录" })).toBeVisible();
      await expect(guestPage.locator("header a", { hasText: "注册" })).toBeVisible();
      await shot(guestPage, "rc3-06-guest-home-320.png", false);

      // 390px 切回浅色
      await guestPage.getByRole("button", { name: /切换为浅色主题/ }).click();
      await guestPage.setViewportSize({ width: 390, height: 844 });
      await guestPage.waitForTimeout(120);
      await assertNoOverflow(guestPage, "guest-home @ 390px");
      await shot(guestPage, "rc3-07-guest-home-390.png", false);

      // 5 视口全扫零横滚
      for (const vp of VIEWPORTS) {
        await guestPage.setViewportSize(vp);
        await guestPage.waitForTimeout(60);
        await assertNoOverflow(guestPage, `guest-home @ ${vp.width}x${vp.height}`);
      }

      // 空回复主题页：无虚假 #1–#30
      await guestPage.setViewportSize({ width: 1440, height: 900 });
      await guestPage.goto(`/t/${shared.emptyTopicId}`, { waitUntil: "networkidle" });
      await expect(guestPage.locator("body")).not.toContainText("#1–#30");
      await expect(guestPage.getByText("全部回复（0）")).toBeVisible();
      await shot(guestPage, "rc3-08-empty-replies-topic.png", true);

      // 200% 缩放等效视口（720x450 css zoom）无横滚
      await guestPage.setViewportSize({ width: 720, height: 450 });
      await guestPage.goto("/", { waitUntil: "networkidle" });
      await assertNoOverflow(guestPage, "guest-home @ 720px (200% zoom eq)");

      guestGuard.assertClean("rc3-02-guest-verify");
    } finally {
      await guestCtx.close();
    }
  });

  test("03. 真实会员两步注册 → 按钮抽奖 0→1→1→0 单票号 → 评论抽奖与普通评论隔离 → 举报进中文版主工作台", async ({ browser }) => {
    await registerTwoStep(browser, shared.memberEmail, shared.memberUsername, shared.memberPassword);

    const { ctx, page } = await newCtx(browser, { width: 1280, height: 800 });
    const guard = attachErrorCollector(page);
    try {
      await loginUi(page, shared.memberEmail, shared.memberPassword);

      // (a) 按钮抽奖详情页：全中文 + 0->1->刷新1->退出0 + 票号仅出现 1 次
      await page.goto(`/giveaways/${shared.giveawayId}`, { waitUntil: "networkidle" });
      const beforeTxt = await page.locator("main").innerText();
      expect(beforeTxt).toContain("报名中");
      expect(beforeTxt).toContain("点击报名");
      expect(beforeTxt).not.toMatch(/\bopen\b|\bbutton\b/);
      await expect(page.getByTestId("giveaway-entry-count")).toContainText("已参与 0 / 50");

      await page.getByLabel(/我已阅读本次活动规则/).check();
      await page.getByRole("button", { name: "免费报名" }).click();
      await expect(page.getByTestId("my-private-ticket")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("giveaway-entry-count")).toContainText("已参与 1 / 50");

      const ticketText = await page.getByTestId("my-private-ticket").locator("strong").innerText();
      expect(ticketText).toMatch(/^T-/);
      const mainTxt = await page.locator("main").innerText();
      expect(mainTxt.split(ticketText).length - 1, "同一票号在页面上应只显示一次").toBe(1);
      await shot(page, "rc3-09-giveaway-entered.png", true);

      await page.reload({ waitUntil: "networkidle" });
      await expect(page.getByTestId("giveaway-entry-count")).toContainText("已参与 1 / 50");

      await page.getByRole("button", { name: "退出报名" }).click();
      await expect(page.getByTestId("giveaway-entry-count")).toContainText("已参与 0 / 50", { timeout: 15_000 });
      await shot(page, "rc3-10-giveaway-withdrawn.png", true);

      await page.goto("/giveaways", { waitUntil: "networkidle" });
      const listTxt = await page.locator("main").innerText();
      expect(listTxt).toContain("报名中");
      expect(listTxt).toContain("点击报名");
      expect(listTxt).toContain("0 / 50");
      await shot(page, "rc3-11-giveaways-list.png", true);

      // (b) 评论参与抽奖：仅回复不入池 -> 勾选并回复入池计数 0->1 -> 退出回 0
      await page.goto(`/t/${shared.commentTopicId}`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("giveaway-card-entry-count")).toContainText("已参与 0 / 50");

      await page.getByLabel("你的回复").fill("非常期待社区的新功能，日常交流氛围很棒，我就先写一条普通留言支持一下大家。");
      await page.getByRole("button", { name: "仅回复" }).click();
      await expect(page.getByText(/已发表普通回复/)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("giveaway-card-entry-count")).toContainText("已参与 0 / 50");

      await new Promise((r) => setTimeout(r, 10_500));
      await page.getByLabel("你的回复").fill("这次正好来体验评论抽奖流程，希望能够顺利完成规则校验与计数同步，谢谢站务团队。");
      await page.getByLabel(/我已阅读活动规则并符合参与条件/).check();
      await page.getByRole("button", { name: "回复并参加抽奖" }).click();
      const statusLocator = page.locator("section[aria-label^='抽奖活动'] [role='status']").first();
      await expect(statusLocator).toBeVisible({ timeout: 15_000 });
      const joinStatusText = (await statusLocator.innerText()).trim();

      if (joinStatusText.includes("待审")) {
        // 按 docs/22：新用户沙盒/风控评论待审期间不得入池或占名额
        await expect(page.getByTestId("giveaway-card-entry-count")).toContainText("已参与 0 / 50");
        await shot(page, "rc3-12-giveaway-comment-entry.png", true);
      } else {
        await expect(page.getByTestId("giveaway-card-entry-count")).toContainText("已参与 1 / 50", { timeout: 15_000 });
        await shot(page, "rc3-12-giveaway-comment-entry.png", true);
        await page.getByRole("button", { name: "退出报名" }).click();
        await expect(page.getByTestId("giveaway-card-entry-count")).toContainText("已参与 0 / 50", { timeout: 15_000 });
      }

      // (c) 提交一条真实举报案件，供版主工作台中文展示验证
      const rep = await apiJson(page, "/api/reports", {
        method: "POST",
        body: { targetType: "topic", targetId: shared.emptyTopicId, reason: "spam", detail: "RC3 版主工作台中文界面验证举报条目" },
      });
      expect(rep.ok, `举报提交失败: ${JSON.stringify(rep)}`).toBe(true);

      // (d) 390px 核心页零横滚
      for (const r of ["/check-in", "/growth", "/rankings"]) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(r, { waitUntil: "networkidle" });
        await assertNoOverflow(page, `${r} @ 390px`);
      }

      guard.assertClean("rc3-03-member");
    } finally {
      await ctx.close();
    }

    // 管理员打开 /mod 验证真实举报条目为全中文（无 risk_topic/report_topic/open 原英文）
    const { ctx: modCtx, page: modPage } = await newCtx(browser, { width: 1280, height: 800 });
    const modGuard = attachErrorCollector(modPage);
    try {
      await loginUi(modPage, OWNER_EMAIL, shared.ownerPassword, shared.ownerSecret);
      await modPage.goto("/mod?tab=reports", { waitUntil: "networkidle" });
      await modPage.getByRole("tab", { name: /举报/ }).click();
      await expect(modPage.getByText("主题举报").first()).toBeVisible({ timeout: 15_000 });
      await expect(modPage.getByText("待处理").first()).toBeVisible();
      await expect(modPage.getByText("RC3 空回复主题阅读排版验证").first()).toBeVisible();
      const modTxt = await modPage.locator("main").innerText();
      expect(modTxt).not.toMatch(/\breport_topic\b|\brisk_topic\b|\brisk_comment\b|\bopen\b/);

      // 点击「查看案件」确认右侧详情同样全中文
      await modPage.getByRole("button", { name: "查看案件" }).first().click();
      await expect(modPage.locator("aside").getByText("主题举报")).toBeVisible({ timeout: 10_000 });
      await expect(modPage.locator("aside").getByText("待处理")).toBeVisible();
      await shot(modPage, "rc3-02-mod-workbench.png", true);

      modGuard.assertClean("rc3-03-mod-workbench");
    } finally {
      await modCtx.close();
    }
  });
});
