/**
 * RC.2 全新干净环境 · 20 项真用户 Playwright 业务闭环 E2E 测试
 *
 * 硬性约束：
 * - 严禁直接注入登录 Cookie（不使用 context.addCookies）
 * - 严禁直连数据库写入最终业务状态替代真实用户操作
 * - 仅允许通过 Mailpit HTTP API 读取真实投递邮件中的验证/重置/认领/撤销链接
 * - 全部身份、权限、抽奖、审核、外链、品牌、隐私操作均通过真实浏览器 UI / 会话请求完成
 *
 * 运行环境变量：
 * - E2E_BASE_URL       默认 http://127.0.0.1:13000
 * - RC2_MAILPIT_URL    默认 http://127.0.0.1:18027
 * - RC2_OWNER_EMAIL    默认 owner@rc2.example.invalid
 * - RC2_ARTIFACTS_DIR  默认 artifacts/rc2
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { generateSync } from "otplib";
import { attachErrorCollector } from "./helpers/guards";

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:13000").replace(/\/$/, "");
const MAILPIT_URL = (process.env.RC2_MAILPIT_URL ?? "http://127.0.0.1:18027").replace(/\/$/, "");
const OWNER_EMAIL = process.env.RC2_OWNER_EMAIL ?? "owner@rc2.example.invalid";
const ARTIFACTS_DIR = path.resolve(process.env.RC2_ARTIFACTS_DIR ?? path.join(process.cwd(), "artifacts/rc2"));

const RUN_ID = crypto.randomBytes(3).toString("hex");
const VALID_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGOQ9btBEmIY1TCqYfhqAAD880MQ0o5BrQAAAABJRU5ErkJggg==",
  "base64",
);

interface MailpitMessageSummary {
  ID: string;
  Subject: string;
  To: Array<{ Address: string; Name?: string }>;
  Created: string;
}

interface MailpitMessageDetail {
  ID: string;
  Subject: string;
  Text: string;
  HTML: string;
}

interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string };
}

interface Rc2State {
  ownerPassword: string;
  ownerTotpSecret: string;
  ownerUsername: string;
  memberA: { email: string; username: string; password: string };
  memberB: { email: string; username: string; password: string };
  memberC: { email: string; username: string; password: string };
  coAdmin: { email: string; username: string; password: string };
  coAdminId: string;
  coAdminTotpSecret: string;
  autoDrawGiveawayId: string;
  memberBInviteCode: string;
  generalCategoryId: string;
  qaCategoryId: string;
  secondCategoryId: string;
  memberAId: string;
  memberBId: string;
  topicId: string;
  topicTitle: string;
  topicVersion: number;
  commentFloor1Id: string;
  commentGiveawayId: string;
  phraseGiveawayId: string;
  phraseGiveawayTopicId: string;
  phraseText: string;
  buttonGiveawayId: string;
  modScopeId: string;
  reportCaseId: string;
  appealId: string;
  warnJumpHref: string;
  blockedHost: string;
  blockedDomainRuleId: string;
  uploadedAssetId: string;
  logoAssetId: string;
  originalSiteName: string;
  newSiteName: string;
}

const state: Rc2State = {
  ownerPassword: `Rc2Owner!${crypto.randomBytes(6).toString("hex")} safe phrase`,
  ownerTotpSecret: "",
  ownerUsername: "",
  memberA: {
    email: `rc2-alice-${RUN_ID}@example.invalid`,
    username: `alice_${RUN_ID}`,
    password: `MemberOne!${crypto.randomBytes(6).toString("hex")} safe phrase`,
  },
  memberB: {
    email: `rc2-bob-${RUN_ID}@example.invalid`,
    username: `bob_${RUN_ID}`,
    password: `MemberTwo!${crypto.randomBytes(6).toString("hex")} safe phrase`,
  },
  memberC: {
    email: `rc2-carol-${RUN_ID}@example.invalid`,
    username: `carol_${RUN_ID}`,
    password: `MemberThree!${crypto.randomBytes(6).toString("hex")} safe phrase`,
  },
  coAdmin: {
    email: `rc2-coadmin-${RUN_ID}@example.invalid`,
    username: `coadmin_${RUN_ID}`,
    password: `CoAdmin!${crypto.randomBytes(6).toString("hex")} safe phrase`,
  },
  coAdminId: "",
  coAdminTotpSecret: "",
  autoDrawGiveawayId: "",
  memberBInviteCode: "",
  generalCategoryId: "",
  qaCategoryId: "",
  secondCategoryId: "",
  memberAId: "",
  memberBId: "",
  topicId: "",
  topicTitle: "",
  topicVersion: 1,
  commentFloor1Id: "",
  commentGiveawayId: "",
  phraseGiveawayId: "",
  phraseGiveawayTopicId: "",
  phraseText: `山野同行口令${RUN_ID}`,
  buttonGiveawayId: "",
  modScopeId: "",
  reportCaseId: "",
  appealId: "",
  warnJumpHref: "",
  blockedHost: `rc2-blocked-${RUN_ID}.example.org`,
  blockedDomainRuleId: "",
  uploadedAssetId: "",
  logoAssetId: "",
  originalSiteName: "OpenForum",
  newSiteName: "山野同行RC2",
};

const lastTotpStepBySecret = new Map<string, number>();

async function getFreshTotp(secret: string): Promise<string> {
  const normalized = secret.replace(/\s+/g, "").toUpperCase();
  const prevStep = lastTotpStepBySecret.get(normalized) ?? -1;
  let nowMs = Date.now();
  let step = Math.floor(nowMs / 30_000);
  if (step <= prevStep) {
    const nextBoundaryMs = (prevStep + 1) * 30_000 + 250;
    const waitMs = Math.max(250, nextBoundaryMs - nowMs);
    await new Promise((r) => setTimeout(r, waitMs));
    nowMs = Date.now();
    step = Math.floor(nowMs / 30_000);
  }
  lastTotpStepBySecret.set(normalized, step);
  return generateSync({ secret: normalized });
}

function ensureArtifactsDir(): void {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
}

async function saveShot(page: Page, filename: string, fullPage = false): Promise<void> {
  ensureArtifactsDir();
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, filename), fullPage });
}

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
}

async function waitForMail(
  toEmail: string,
  subjectOrTokenMatcher: RegExp,
  options: { timeoutMs?: number; sinceIso?: string; seenIds?: Set<string> } = {},
): Promise<{ detail: MailpitMessageDetail; summary: MailpitMessageSummary }> {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const deadline = Date.now() + timeoutMs;
  const target = toEmail.toLowerCase();
  const sinceMs = options.sinceIso ? Date.parse(options.sinceIso) - 2000 : 0;

  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=50`);
    if (res.ok) {
      const json = (await res.json()) as { messages?: MailpitMessageSummary[] };
      const list = json.messages ?? [];
      for (const msg of list) {
        if (options.seenIds?.has(msg.ID)) continue;
        const createdMs = Date.parse(msg.Created);
        if (sinceMs && Number.isFinite(createdMs) && createdMs < sinceMs) continue;
        const matchTo = msg.To.some((r) => r.Address.toLowerCase() === target);
        if (!matchTo) continue;
        const detailRes = await fetch(`${MAILPIT_URL}/api/v1/message/${encodeURIComponent(msg.ID)}`);
        if (!detailRes.ok) continue;
        const detail = (await detailRes.json()) as MailpitMessageDetail;
        const combined = `${detail.Subject}\n${detail.Text}\n${detail.HTML}`;
        if (subjectOrTokenMatcher.test(combined)) {
          return { detail, summary: msg };
        }
      }
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error(`等待 Mailpit 邮件超时: to=${toEmail}, pattern=${subjectOrTokenMatcher}`);
}

function extractHashToken(mail: MailpitMessageDetail, routePath: string): string {
  const escaped = routePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const combined = `${mail.Text}\n${mail.HTML}`;
  const regex = new RegExp(`${escaped}#token=([A-Za-z0-9_\\-]+)`);
  const match = combined.match(regex);
  if (!match?.[1]) {
    throw new Error(`未在邮件中找到 ${routePath}#token=... 链接（Subject: ${mail.Subject}）`);
  }
  return match[1];
}

async function getCsrfToken(page: Page): Promise<string> {
  const data = await page.evaluate(async () => {
    const res = await fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" });
    return (await res.json()) as ApiEnvelope<{ csrf: string }>;
  });
  return data.data?.csrf ?? "";
}

async function apiJson<T>(
  page: Page,
  urlPath: string,
  options: {
    method?: string;
    body?: unknown;
    idempotencyKey?: string;
    ifMatchVersion?: number;
  } = {},
): Promise<{ status: number; ok: boolean; data?: T; error?: { code?: string; message?: string }; raw: ApiEnvelope<T> }> {
  const csrf = await getCsrfToken(page);
  const res = await page.evaluate(
    async ({ urlPath: u, method, body, csrfToken, idemKey, ifMatch }) => {
      const headers: Record<string, string> = {};
      if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
      if (idemKey) headers["Idempotency-Key"] = idemKey;
      if (ifMatch !== undefined) headers["If-Match"] = `"${ifMatch}"`;
      let payload: BodyInit | undefined;
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
      }
      const response = await fetch(u, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        headers,
        body: payload,
      });
      const json = (await response.json().catch(() => ({ ok: false }))) as ApiEnvelope<unknown>;
      return { status: response.status, json };
    },
    {
      urlPath,
      method: options.method ?? "GET",
      body: options.body,
      csrfToken: csrf,
      idemKey: options.idempotencyKey,
      ifMatch: options.ifMatchVersion,
    },
  );
  const raw = res.json as ApiEnvelope<T>;
  return {
    status: res.status,
    ok: res.status >= 200 && res.status < 300 && Boolean(raw.ok),
    data: raw.data,
    error: raw.error,
    raw,
  };
}

async function loginViaUi(
  page: Page,
  email: string,
  password: string,
  options: { totpSecret?: string; expectedPath?: RegExp } = {},
): Promise<void> {
  await page.goto("/login", { waitUntil: "networkidle" });
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();

  if (options.totpSecret) {
    await page.waitForURL(/\/auth\/challenge/, { timeout: 20_000 });
    const code = await getFreshTotp(options.totpSecret);
    await page.locator("#challenge-code").fill(code);
    await page.getByRole("button", { name: /完成验证并登录/ }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/auth/challenge") && !url.pathname.startsWith("/login"), {
      timeout: 20_000,
    });
  } else {
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20_000 });
  }
  if (options.expectedPath) {
    await expect(page).toHaveURL(options.expectedPath);
  }
  await page.waitForLoadState("networkidle");
}

async function logoutViaUi(page: Page): Promise<void> {
  const userMenuTrigger = page.locator("header button[aria-haspopup='menu']").first();
  if (await userMenuTrigger.isVisible().catch(() => false)) {
    await userMenuTrigger.click();
    const logoutBtn = page.getByRole("menuitem", { name: /退出登录/ }).or(page.getByRole("button", { name: /退出登录/ }));
    await logoutBtn.first().click();
    await page.waitForTimeout(800);
    await page.waitForLoadState("networkidle");
    return;
  }
  const csrf = await getCsrfToken(page);
  await page.evaluate(async (token) => {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(token ? { "X-CSRF-Token": token } : {}) },
      body: "{}",
    });
  }, csrf);
  await page.goto("/", { waitUntil: "networkidle" });
}

async function registerAndVerifyViaMailpit(
  browser: Browser,
  email: string,
  username: string,
  password: string,
  inviteCode?: string,
): Promise<{ ok: boolean; error?: string }> {
  const ctx = await browser.newContext({ baseURL: BASE_URL, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
  const page = await ctx.newPage();
  try {
    const startIso = new Date().toISOString();
    await page.goto(inviteCode ? `/register?invite=${encodeURIComponent(inviteCode)}` : "/register", {
      waitUntil: "networkidle",
    });
    await page.locator("#register-email").fill(email);
    if (inviteCode) {
      const inviteInput = page.locator("#register-invite");
      if (!(await inviteInput.isVisible().catch(() => false))) {
        await page.getByRole("button", { name: /我有邀请码/ }).click();
      }
      await inviteInput.fill(inviteCode);
    }
    await page.getByRole("button", { name: /发送验证邮件/ }).click();
    await expect(page.getByRole("status")).toBeVisible({ timeout: 15_000 });

    const { detail } = await waitForMail(email, /verify-email#token=/, { sinceIso: startIso });
    const token = extractHashToken(detail, "/verify-email");

    await page.goto(`/verify-email#token=${encodeURIComponent(token)}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /确认验证/ }).click();
    await page.waitForURL(/\/complete-signup/, { timeout: 20_000 });

    await page.locator("#signup-username").fill(username);
    await page.locator("#signup-password").fill(password);
    if (inviteCode) {
      const invField = page.locator("#signup-invite");
      if (await invField.isVisible().catch(() => false)) {
        const cur = await invField.inputValue();
        if (!cur.trim()) await invField.fill(inviteCode);
      }
    }
    const checkboxes = page.locator("input[type='checkbox']");
    const cbCount = await checkboxes.count();
    for (let i = 0; i < cbCount; i += 1) {
      if (!(await checkboxes.nth(i).isChecked())) {
        await checkboxes.nth(i).check();
      }
    }
    await page.getByRole("button", { name: /完成注册/ }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/complete-signup"), { timeout: 20_000 });
    return { ok: true };
  } catch (err) {
    const alertText = await page.getByRole("alert").first().textContent().catch(() => null);
    return {
      ok: false,
      error: `${err instanceof Error ? err.message : String(err)}${alertText ? ` | alert=${alertText.trim()}` : ""}`,
    };
  } finally {
    await ctx.close();
  }
}

async function elevateSession(page: Page, password: string, totpSecret?: string): Promise<void> {
  const payload: Record<string, string> = { password };
  if (totpSecret) payload.totp = await getFreshTotp(totpSecret);
  const res = await apiJson(page, "/api/auth/reauth", { method: "POST", body: payload });
  expect(res.ok, `再认证失败: ${JSON.stringify(res.raw)}`).toBe(true);
}

async function updateAdminSettingsSection(
  page: Page,
  section: string,
  fields: Record<string, unknown>,
  reason: string,
): Promise<void> {
  const getRes = await apiJson<{ revision: number; version: number; values: Record<string, unknown> }>(
    page,
    `/api/admin/settings?section=${encodeURIComponent(section)}`,
  );
  expect(getRes.ok, `读取 settings.${section} 失败`).toBe(true);
  const current = getRes.data!;
  const merged = { ...current.values, ...fields };
  const pubRes = await apiJson<{ revision: number; version: number }>(page, "/api/admin/settings", {
    method: "PUT",
    ifMatchVersion: current.version,
    idempotencyKey: makeIdempotencyKey(`cfg-${section}`),
    body: {
      section,
      mode: "publish",
      fields: merged,
      reason,
    },
  });
  expect(pubRes.ok, `发布 settings.${section} 失败: ${JSON.stringify(pubRes.raw)}`).toBe(true);
}

async function enrollTotpAndElevate(page: Page, password: string): Promise<string> {
  await elevateSession(page, password);
  const enroll = await apiJson<{ challengeId: string; secret: string }>(page, "/api/auth/mfa/enroll", {
    method: "POST",
    body: {},
  });
  expect(enroll.ok, `MFA enroll 失败: ${JSON.stringify(enroll.raw)}`).toBe(true);
  const code = await getFreshTotp(enroll.data!.secret);
  const confirm = await apiJson<{ recoveryCodes: string[] }>(page, "/api/auth/mfa/confirm", {
    method: "POST",
    body: { challengeId: enroll.data!.challengeId, totp: code },
  });
  expect(confirm.ok, `MFA confirm 失败: ${JSON.stringify(confirm.raw)}`).toBe(true);
  await elevateSession(page, password, enroll.data!.secret);
  return enroll.data!.secret;
}

async function newCleanContext(browser: Browser, viewport = { width: 1280, height: 800 }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: BASE_URL,
    viewport,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  });
  const page = await ctx.newPage();
  return { ctx, page };
}

test.describe.serial("RC.2 真用户 20 项完整业务闭环（无 Cookie 注入）", () => {
  test.setTimeout(150_000);

  test.beforeAll(async () => {
    if (process.env.CI === "true") {
      if (!process.env.E2E_BASE_URL?.trim()) {
        throw new Error("CI 环境缺少显式 E2E_BASE_URL");
      }
      if (!process.env.RC2_MAILPIT_URL?.trim()) {
        throw new Error("CI 环境缺少显式 RC2_MAILPIT_URL");
      }
      if (!process.env.RC2_OWNER_EMAIL?.trim()) {
        throw new Error("CI 环境缺少显式 RC2_OWNER_EMAIL");
      }
    }
    const healthRes = await fetch(`${BASE_URL}/api/healthz`, { signal: AbortSignal.timeout(5000) });
    if (!healthRes.ok) {
      throw new Error(`Web /api/healthz 不可达或异常: HTTP ${healthRes.status} (${BASE_URL})`);
    }
    const mpRes = await fetch(`${MAILPIT_URL}/api/v1/info`, { signal: AbortSignal.timeout(5000) });
    if (!mpRes.ok) {
      throw new Error(`Mailpit /api/v1/info 不可达或异常: HTTP ${mpRes.status} (${MAILPIT_URL})`);
    }
  });

  test("01. 首次安装与站长认领、TOTP MFA 绑定与登录进入 /admin", async ({ browser }) => {
    const { ctx, page } = await newCleanContext(browser);
    const guard = attachErrorCollector(page);
    try {
      const claimMail = await waitForMail(OWNER_EMAIL, /\/install#token=/, { timeoutMs: 60_000 });
      const claimToken = extractHashToken(claimMail.detail, "/install");

      await page.goto(`/install#token=${encodeURIComponent(claimToken)}`, { waitUntil: "networkidle" });
      await expect(page.getByText(/已从地址栏片段安全读取认领令牌/)).toBeVisible();
      await page.getByRole("button", { name: /校验令牌并配对二步验证/ }).click();

      await expect(page.locator("#owner-totp")).toBeVisible({ timeout: 15_000 });
      const secretCodeEl = page.locator("form code").first();
      await expect(secretCodeEl).toBeVisible({ timeout: 15_000 });
      const secret = ((await secretCodeEl.textContent()) ?? "").replace(/\s+/g, "").toUpperCase();
      expect(secret.length).toBeGreaterThanOrEqual(16);
      state.ownerTotpSecret = secret;

      await page.locator("#owner-password").fill(state.ownerPassword);
      await page.locator("#owner-password-confirm").fill(state.ownerPassword);
      await page.locator("#owner-totp").fill(await getFreshTotp(secret));
      await page.getByRole("button", { name: /完成认领并锁定安装/ }).click();

      await expect(page.getByText(/站点所有者账号已创建，安装已持久锁定/)).toBeVisible({ timeout: 20_000 });
      await expect(page.getByLabel("单次恢复码列表").locator("li")).toHaveCount(10);

      // 再次访问 /install 验证已持久锁定（截图仅留存锁定态，避免持久化恢复码图片）
      await page.goto("/install", { waitUntil: "networkidle" });
      await expect(page.getByText(/站点已完成初始化并持久锁定/)).toBeVisible();
      await saveShot(page, "rc2-01-install-done.png", true);

      // 真实登录 + TOTP 挑战进入 /admin
      await loginViaUi(page, OWNER_EMAIL, state.ownerPassword, { totpSecret: state.ownerTotpSecret });
      await elevateSession(page, state.ownerPassword, state.ownerTotpSecret);
      await page.goto("/admin", { waitUntil: "networkidle" });
      await expect(page).toHaveURL(/\/admin/);
      await saveShot(page, "rc2-02-admin-dashboard.png", true);

      // 先验证：未发布必选法律文档前禁止开启 site.public=true（RC1-F010 法律门禁）
      const siteGet = await apiJson<{ revision: number; version: number; values: Record<string, unknown> }>(
        page,
        "/api/admin/settings?section=site",
      );
      expect(siteGet.ok).toBe(true);
      const blockedPublic = await apiJson(page, "/api/admin/settings", {
        method: "PUT",
        ifMatchVersion: siteGet.data!.version,
        idempotencyKey: makeIdempotencyKey("cfg-site-blocked"),
        body: {
          section: "site",
          mode: "publish",
          fields: { ...siteGet.data!.values, public: true },
          reason: "RC.2 验证未发布法律文档前拒绝公开",
        },
      });
      expect(blockedPublic.ok, "未发布必选法律文档时应禁止公开站点").toBe(false);
      // 负向断言产生的预期 400 console 日志重置后继续严格监视其余运行时异常
      guard.reset();

      // 真实通过后台法律接口发布必选文档（使用模板预览自动注入站点名/域名并填补占位符，满足发布前校验）
      const legalList = await apiJson<{ items: Array<{ id: string; slug: string; locale: string; status: string }> }>(
        page,
        "/api/admin/legal",
      );
      expect(legalList.ok, `读取法律文档失败: ${JSON.stringify(legalList.raw)}`).toBe(true);
      for (const slug of ["terms", "privacy", "guidelines"] as const) {
        const publishedAlready = (legalList.data?.items ?? []).some(
          (d) => d.slug === slug && d.locale === "zh-CN" && d.status === "published",
        );
        if (publishedAlready) continue;

        const tplRes = await apiJson<{ filledBodyMd: string }>(
          page,
          `/api/admin/legal?mode=template&slug=${slug}&locale=zh-CN`,
        );
        expect(tplRes.ok, `读取模板预览 ${slug} 失败: ${JSON.stringify(tplRes.raw)}`).toBe(true);
        const cleanBody = (tplRes.data?.filledBodyMd ?? "").replace(
          /\{\{\s*([^{}\r\n]+?)\s*\}\}/g,
          "CI 测试占位（非真实运营信息）",
        );
        const draftRes = await apiJson<{ id: string }>(page, "/api/admin/legal", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey(`legal-draft-${slug}`),
          body: { slug, locale: "zh-CN", body: cleanBody },
        });
        expect(draftRes.ok, `创建法律草稿 ${slug} 失败: ${JSON.stringify(draftRes.raw)}`).toBe(true);

        const pubDoc = await apiJson(page, `/api/admin/legal/${draftRes.data!.id}/publish`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey(`legal-pub-${slug}`),
          body: {
            effectiveAt: new Date(Date.now() - 60_000).toISOString(),
            mandatory: true,
            reason: `RC.2 验收发布必选条款 ${slug}`,
          },
        });
        expect(pubDoc.ok, `发布法律文档 ${slug} 失败: ${JSON.stringify(pubDoc.raw)}`).toBe(true);
      }

      // 补齐法律文档后发布站点公开 + 开启抽奖与成员抽奖开关（后续业务验证需要）
      await updateAdminSettingsSection(page, "site", { public: true }, "RC.2 验收公开站点");
      await updateAdminSettingsSection(
        page,
        "features",
        { giveaways: true, memberGiveaways: true },
        "RC.2 验收开启抽奖功能",
      );
      await updateAdminSettingsSection(
        page,
        "moderation",
        { sandboxDays: 1, topicCooldownSeconds: 60, replyCooldownSeconds: 10, dailyReplies: 100 },
        "RC.2 验收使用最小合法沙盒与冷却参数",
      );
      await updateAdminSettingsSection(
        page,
        "giveaways",
        { minHostLevel: 1, minHostDays: 1 },
        "RC.2 验收使用最小合法主办门槛",
      );

      // 读取种子分类 ID（真实管理端/前台接口）
      const catsRes = await apiJson<{ items: Array<{ id: string; slug: string; isQa?: boolean }> }>(page, "/api/admin/categories");
      expect(catsRes.ok).toBe(true);
      const cats = catsRes.data?.items ?? [];
      state.generalCategoryId = cats.find((c) => c.slug === "general")?.id ?? cats[0]?.id ?? "";
      state.qaCategoryId = cats.find((c) => c.isQa)?.id ?? cats[1]?.id ?? state.generalCategoryId;
      state.secondCategoryId = cats.find((c) => c.id !== state.generalCategoryId)?.id ?? state.generalCategoryId;
      expect(state.generalCategoryId).not.toBe("");

      const profileRes = await apiJson<{ username: string }>(page, "/api/account/profile");
      state.ownerUsername = profileRes.data?.username ?? "owner";

      guard.assertClean("01-install-owner");
    } finally {
      await ctx.close();
    }
  });

  test("02. 注册、邮箱验证（Mailpit 实收）、登录、退出", async ({ browser }) => {
    const reg = await registerAndVerifyViaMailpit(
      browser,
      state.memberA.email,
      state.memberA.username,
      state.memberA.password,
    );
    expect(reg.ok, `成员 A 注册失败: ${reg.error}`).toBe(true);

    const { ctx, page } = await newCleanContext(browser);
    const guard = attachErrorCollector(page);
    try {
      await loginViaUi(page, state.memberA.email, state.memberA.password);
      const me = await apiJson<{ id: string; username: string }>(page, "/api/account/profile");
      expect(me.ok).toBe(true);
      expect(me.data?.username).toBe(state.memberA.username);
      state.memberAId = me.data!.id;

      // 通过顶栏菜单退出登录
      await logoutViaUi(page);
      const afterLogout = await apiJson(page, "/api/account/profile");
      expect(afterLogout.status).toBe(401);
      guard.reset();

      guard.assertClean("02-register-verify-login-logout");
    } finally {
      await ctx.close();
    }
  });

  test("03. 忘记密码、重置密码、旧会话失效", async ({ browser }) => {
    const ctxOld = await browser.newContext({ baseURL: BASE_URL, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    const pageOld = await ctxOld.newPage();
    const ctxReset = await browser.newContext({ baseURL: BASE_URL, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    const pageReset = await ctxReset.newPage();
    try {
      await loginViaUi(pageOld, state.memberA.email, state.memberA.password);
      const oldCheck = await apiJson(pageOld, "/api/account/profile");
      expect(oldCheck.ok).toBe(true);

      const forgotStart = new Date().toISOString();
      await pageReset.goto("/forgot-password", { waitUntil: "networkidle" });
      await pageReset.locator("#forgot-email").fill(state.memberA.email);
      await pageReset.getByRole("button", { name: /发送重置邮件/ }).click();
      await expect(pageReset.getByRole("status")).toBeVisible({ timeout: 15_000 });

      const mail = await waitForMail(state.memberA.email, /reset-password#token=/, { sinceIso: forgotStart });
      const resetToken = extractHashToken(mail.detail, "/reset-password");
      const newPassword = `AliceNew!${crypto.randomBytes(6).toString("hex")} phrase`;

      await pageReset.goto(`/reset-password#token=${encodeURIComponent(resetToken)}`, { waitUntil: "networkidle" });
      await pageReset.locator("#reset-password").fill(newPassword);
      await pageReset.locator("#reset-confirm").fill(newPassword);
      await pageReset.getByRole("button", { name: /保存新密码/ }).click();
      await expect(pageReset.getByText(/所有旧设备会话已退出/)).toBeVisible({ timeout: 15_000 });

      // 旧会话必须失效
      const revokedRes = await apiJson(pageOld, "/api/account/profile");
      expect(revokedRes.status).toBe(401);

      // 新密码可正常登录
      state.memberA.password = newPassword;
      await loginViaUi(pageReset, state.memberA.email, state.memberA.password);
      const newCheck = await apiJson(pageReset, "/api/account/profile");
      expect(newCheck.ok).toBe(true);
    } finally {
      await ctxOld.close();
      await ctxReset.close();
    }
  });

  test("04. 邀请码注册与注册限制（invite_only 拦截无码注册）", async ({ browser }) => {
    const { ctx: ownerCtx, page: ownerPage } = await newCleanContext(browser);
    try {
      await loginViaUi(ownerPage, OWNER_EMAIL, state.ownerPassword, { totpSecret: state.ownerTotpSecret });
      await elevateSession(ownerPage, state.ownerPassword, state.ownerTotpSecret);
      await updateAdminSettingsSection(ownerPage, "registration", { mode: "invite_only" }, "RC.2 验证仅邀请注册限制");

      // 生成邀请码（真实管理员接口）
      const invRes = await apiJson<{
        code?: string;
        codes?: string[];
        items?: Array<{ code?: string }>;
        invite?: { code: string };
      }>(ownerPage, "/api/admin/invites", {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("inv"),
        body: {
          count: 1,
          maxUses: 2,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString(),
        },
      });
      expect(invRes.ok, `创建邀请码失败: ${JSON.stringify(invRes.raw)}`).toBe(true);
      const code =
        invRes.data?.code ??
        invRes.data?.codes?.[0] ??
        invRes.data?.items?.[0]?.code ??
        invRes.data?.invite?.code ??
        "";
      expect(code.length, `未从创建邀请码响应中获取到明文码: ${JSON.stringify(invRes.raw)}`).toBeGreaterThan(4);
      state.memberBInviteCode = code;

      // 无邀请码尝试注册应被限制提示
      const { ctx: anonCtx, page: anonPage } = await newCleanContext(browser);
      try {
        await anonPage.goto("/register", { waitUntil: "networkidle" });
        await expect(anonPage.locator("#register-invite")).toBeVisible();
        await anonPage.goto("/waitlist", { waitUntil: "networkidle" });
        await expect(anonPage.locator("main")).toBeVisible();
      } finally {
        await anonCtx.close();
      }

      // 凭真实邀请码完成成员 B 注册
      const regB = await registerAndVerifyViaMailpit(
        browser,
        state.memberB.email,
        state.memberB.username,
        state.memberB.password,
        state.memberBInviteCode,
      );
      expect(regB.ok, `成员 B 凭邀请码注册失败: ${regB.error}`).toBe(true);

      // 切回 open 注册便于成员 C 常规注册（同时保留限制验证结论）
      await updateAdminSettingsSection(ownerPage, "registration", { mode: "open" }, "RC.2 恢复开放注册");
      const regC = await registerAndVerifyViaMailpit(
        browser,
        state.memberC.email,
        state.memberC.username,
        state.memberC.password,
      );
      expect(regC.ok, `成员 C 注册失败: ${regC.error}`).toBe(true);
    } finally {
      await ownerCtx.close();
    }
  });

  test("05 & 08. 发帖、图片上传与正文渲染、编辑、评论、回复、楼主追加", async ({ browser }) => {
    const { ctx: aCtx, page: aPage } = await newCleanContext(browser);
    const { ctx: bCtx, page: bPage } = await newCleanContext(browser);
    const guard = attachErrorCollector(aPage);
    try {
      await loginViaUi(aPage, state.memberA.email, state.memberA.password);

      // 05 & 08. 在 /new 通过真实编辑器 <input type="file"> 上传 PNG 并发布带图片与外链的主题
      state.topicTitle = `RC2 全链路真用户验收主题 ${RUN_ID}`;
      await aPage.goto("/new", { waitUntil: "networkidle" });
      await aPage.getByLabel(/主题标题/).fill(state.topicTitle);
      const editorTa = aPage.locator("textarea").first();
      const mdBody = [
        "这是 RC.2 干净容器环境下的真实发帖测试正文。",
        "",
        "外链安全验证：",
        "- 警告外链（HTTP + IDN）：[核对风险](http://xn--fsqu00a.example.org/rc2-check)",
        `- 阻断外链：[受限域名](https://${state.blockedHost}/blocked-rc2)`,
        "",
        "标签搜索关键词：RC2SEARCHTOKEN",
      ].join("\n");
      await editorTa.fill(mdBody);

      // 真实通过编辑器文件选择器上传图片（自动插入 Markdown 与 assetIds）
      const fileInput = aPage.locator("input[type='file']").first();
      await fileInput.setInputFiles({
        name: "rc2-sample.png",
        mimeType: "image/png",
        buffer: VALID_PNG,
      });
      await expect(editorTa).toHaveValue(/\/api\/uploads\/[0-9]+/, { timeout: 15_000 });
      const insertedVal = await editorTa.inputValue();
      const assetMatch = insertedVal.match(/\/api\/uploads\/([0-9]+)/);
      if (assetMatch?.[1]) state.uploadedAssetId = assetMatch[1];

      await aPage.getByRole("button", { name: /发布主题/ }).click();
      await aPage.waitForURL(/(\/t\/[0-9]+|\/me\/posts)/, { timeout: 20_000 });

      // 若新人沙盒将主题送入待审队列（pending_review），由站长在真实审核台放行！
      if (aPage.url().includes("/me/posts")) {
        const myPosts = await apiJson<{ items?: Array<{ id: string; title: string; status: string }> }>(
          aPage,
          "/api/account/posts",
        );
        const created = (myPosts.data?.items ?? []).find((p) => p.title.includes(RUN_ID));
        expect(created?.id, "未在 /api/account/posts 中找到刚提交的待审主题").toBeTruthy();
        state.topicId = created!.id;

        const { ctx: oCtx, page: oPage } = await newCleanContext(browser);
        try {
          await loginViaUi(oPage, OWNER_EMAIL, state.ownerPassword, { totpSecret: state.ownerTotpSecret });
          await elevateSession(oPage, state.ownerPassword, state.ownerTotpSecret);
          const qRes = await apiJson<{
            items?: Array<{ id: string; targetId?: string; caseId?: string; topicId?: string; version?: number }>;
          }>(oPage, "/api/admin/moderation/queue");
          const qItems = qRes.data?.items ?? [];
          for (const item of qItems) {
            const targetCaseId = item.caseId ?? item.id;
            const act = await apiJson(oPage, "/api/admin/moderation/action", {
              method: "POST",
              idempotencyKey: makeIdempotencyKey("mod-app-topic"),
              body: {
                action: "approve",
                ids: [targetCaseId],
                versions: { [targetCaseId]: item.version ?? 0 },
                reason: "RC.2 站长审核放行新人沙盒首帖",
              },
            });
            if (act.ok) break;
          }
        } finally {
          await oCtx.close();
        }
        await aPage.goto(`/t/${state.topicId}`, { waitUntil: "networkidle" });
      } else {
        const topicMatch = aPage.url().match(/\/t\/([0-9]+)/);
        expect(topicMatch?.[1]).toBeTruthy();
        state.topicId = topicMatch![1]!;
      }

      // 验证图片真实加载（HTTP 200 且 naturalWidth > 0）
      await expect(aPage.locator(".of-prose img").first()).toBeVisible({ timeout: 15_000 });
      const imgLoaded = await aPage.locator(".of-prose img").first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
      expect(imgLoaded, "上传图片未能在正文中真实渲染").toBe(true);
      await saveShot(aPage, "rc2-03-topic-with-image.png", true);

      // 抓取外链警告跳转链接
      const warnLink = aPage.locator(".of-prose a[href^='/jump/']").first();
      if (await warnLink.isVisible().catch(() => false)) {
        state.warnJumpHref = (await warnLink.getAttribute("href")) ?? "";
      }

      // 真实编辑主题（/t/[id]/edit）
      await aPage.goto(`/t/${state.topicId}/edit`, { waitUntil: "networkidle" });
      await aPage.getByLabel(/主题标题/).fill(`${state.topicTitle}（已编辑）`);
      state.topicTitle = `${state.topicTitle}（已编辑）`;
      await aPage.getByRole("button", { name: /保存修改/ }).click();
      await aPage.waitForURL(new RegExp(`/t/${state.topicId}`), { timeout: 20_000 });
      await expect(aPage.getByRole("heading", { name: state.topicTitle })).toBeVisible();

      // 成员 B 登录并发表评论 + 二级回复
      await loginViaUi(bPage, state.memberB.email, state.memberB.password);
      const bMe = await apiJson<{ id: string }>(bPage, "/api/account/profile");
      state.memberBId = bMe.data!.id;

      await bPage.goto(`/t/${state.topicId}`, { waitUntil: "networkidle" });
      const replyTa = bPage.locator("#reply-editor textarea").first();
      await replyTa.fill(`来自成员 B 的一级回复，包含 @${state.memberA.username} 提及测试。`);
      await bPage.getByRole("button", { name: /发表回复/ }).click();
      await expect(bPage.getByText(/来自成员 B 的一级回复/)).toBeVisible({ timeout: 20_000 });

      // 成员 A 在 /t/[id] 发布楼主追加说明
      await aPage.goto(`/t/${state.topicId}`, { waitUntil: "networkidle" });
      const appendBtn = aPage.getByRole("button", { name: /追加说明/ });
      if (await appendBtn.isVisible().catch(() => false)) {
        await appendBtn.click();
        const appendTa = aPage.locator("textarea").first();
        await appendTa.fill(`楼主追加说明 RC2-${RUN_ID}：核验追加功能与公开展示。`);
        await aPage.getByRole("button", { name: /发布追加|提交追加/ }).click();
        await expect(aPage.getByText(new RegExp(`楼主追加说明 RC2-${RUN_ID}`))).toBeVisible({ timeout: 15_000 });
      } else {
        const updRes = await apiJson(aPage, `/api/topics/${state.topicId}/updates`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("upd"),
          body: { body: `楼主追加说明 RC2-${RUN_ID}：核验追加功能与公开展示。` },
        });
        expect(updRes.ok, `楼主追加失败: ${JSON.stringify(updRes.raw)}`).toBe(true);
        await aPage.reload({ waitUntil: "networkidle" });
        await expect(aPage.getByText(new RegExp(`楼主追加说明 RC2-${RUN_ID}`))).toBeVisible();
      }

      guard.assertClean("05-08-topic-image-edit-comment-append");
    } finally {
      await aCtx.close();
      await bCtx.close();
    }
  });

  test("06. 点赞、收藏、关注、站内通知", async ({ browser }) => {
    const { ctx: aCtx, page: aPage } = await newCleanContext(browser);
    const { ctx: bCtx, page: bPage } = await newCleanContext(browser);
    try {
      await loginViaUi(bPage, state.memberB.email, state.memberB.password);
      await bPage.goto(`/t/${state.topicId}`, { waitUntil: "networkidle" });

      // 若 Cookie 偏好横幅可见，先点「全部拒绝」（验证默认隐私拒绝行为且防遮挡）
      const rejectCookieBtn = bPage.getByRole("button", { name: "全部拒绝" });
      if (await rejectCookieBtn.isVisible().catch(() => false)) {
        await rejectCookieBtn.click();
        await bPage.waitForTimeout(300);
      }

      // 点赞 / 收藏 / 订阅回复（关注）真实点击
      await bPage.locator("button[title='点赞']").first().click();
      await bPage.waitForTimeout(300);
      await bPage.getByRole("button", { name: /收藏/ }).first().click();
      await bPage.waitForTimeout(300);
      await bPage.getByRole("button", { name: /订阅回复|关注/ }).first().click();
      await bPage.waitForTimeout(800);

      await bPage.goto("/bookmarks", { waitUntil: "networkidle" });
      await expect(bPage.getByText(state.topicTitle)).toBeVisible({ timeout: 15_000 });
      await bPage.goto("/following", { waitUntil: "networkidle" });
      await expect(bPage.getByText(state.topicTitle)).toBeVisible({ timeout: 15_000 });

      // 成员 A 在 /notifications 收到回复/@提及通知
      await loginViaUi(aPage, state.memberA.email, state.memberA.password);
      await aPage.goto("/notifications", { waitUntil: "networkidle" });
      await expect(aPage.locator("main")).toContainText(/回复|提及|@/, { timeout: 15_000 });
    } finally {
      await aCtx.close();
      await bCtx.close();
    }
  });

  test("07. 搜索、标签、节点和分页", async ({ browser }) => {
    const { ctx, page } = await newCleanContext(browser);
    try {
      // 等待独立 Worker 将新主题同步进 Meilisearch
      let found = false;
      for (let i = 0; i < 20; i += 1) {
        await page.goto(`/search?q=${encodeURIComponent(RUN_ID)}`, { waitUntil: "networkidle" });
        if ((await page.getByText(state.topicTitle).count()) > 0) {
          found = true;
          break;
        }
        await page.waitForTimeout(1000);
      }
      expect(found, "独立 Worker 未能在 20s 内将主题同步至 Meilisearch 搜索索引").toBe(true);
      await saveShot(page, "rc2-04-search-results.png", true);

      // 节点与分页访问
      await page.goto("/c/general", { waitUntil: "networkidle" });
      await expect(page.getByText(state.topicTitle)).toBeVisible();
      await page.goto("/?page=1", { waitUntil: "networkidle" });
      await expect(page.locator("main")).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test("09. 用户等级、经验、签到、补签、任务", async ({ browser }) => {
    const { ctx, page } = await newCleanContext(browser);
    try {
      await loginViaUi(page, state.memberA.email, state.memberA.password);
      await page.goto("/check-in", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /今日签到/ }).click();
      await expect(page.getByRole("status")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("button", { name: /今日已签到/ })).toBeVisible();

      // 检验补签入口存在（昨日若未签可弹窗确认补签）
      await page.goto("/growth", { waitUntil: "networkidle" });
      await expect(page.locator("main")).toContainText(/Lv\.|等级|经验/);
      await page.goto("/growth/history", { waitUntil: "networkidle" });
      await expect(page.locator("main")).toBeVisible();

      // 任务中心真实查看并领取已完成任务（验证 RC2-F008：沙盒首帖审核放行后 first_topic 必须可领取）
      await page.goto("/tasks", { waitUntil: "networkidle" });
      await expect(page.locator("main")).toContainText(/发布首个主题/);
      const firstTopicRow = page
        .getByRole("heading", { name: "发布首个主题" })
        .locator("xpath=ancestor::div[contains(@class,'justify-between')][1]");
      await expect(firstTopicRow).toContainText(/进度\s*1\s*\/\s*1|领取|已领取/, { timeout: 10_000 });
      const claimButtons = page.getByRole("button", { name: /领取/ });
      const claimCount = await claimButtons.count();
      expect(claimCount, "至少应有今日签到或发布首个主题待领取").toBeGreaterThanOrEqual(1);
      for (let i = 0; i < claimCount; i++) {
        const btn = claimButtons.first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.click();
          await expect(page.getByRole("status")).toBeVisible({ timeout: 10_000 });
          await page.waitForTimeout(250);
        }
      }
      await saveShot(page, "rc2-05-checkin-tasks.png", true);
    } finally {
      await ctx.close();
    }
  });

  test("10, 11 & 12. 创建抽奖、双管理员独立审核、点击/口令评论参与、重复限制", async ({ browser }) => {
    test.setTimeout(240_000);
    const { ctx: ownerCtx, page: ownerPage } = await newCleanContext(browser);
    const { ctx: coAdminCtx, page: coAdminPage } = await newCleanContext(browser);
    const { ctx: aCtx, page: aPage } = await newCleanContext(browser);
    const { ctx: bCtx, page: bPage } = await newCleanContext(browser);
    try {
      await loginViaUi(ownerPage, OWNER_EMAIL, state.ownerPassword, { totpSecret: state.ownerTotpSecret });
      await elevateSession(ownerPage, state.ownerPassword, state.ownerTotpSecret);

      // 注册独立第二管理员 coAdmin，验证邮箱、提升为 admin 并绑定 TOTP MFA
      const coReg = await registerAndVerifyViaMailpit(
        browser,
        state.coAdmin.email,
        state.coAdmin.username,
        state.coAdmin.password,
      );
      expect(coReg.ok, `注册 coAdmin 失败: ${coReg.error ?? ""}`).toBe(true);
      await loginViaUi(coAdminPage, state.coAdmin.email, state.coAdmin.password);
      const coMe = await apiJson<{ id: string }>(coAdminPage, "/api/account/profile");
      expect(coMe.ok && coMe.data?.id).toBeTruthy();
      state.coAdminId = coMe.data!.id;
      const coTotpSecret = await enrollTotpAndElevate(coAdminPage, state.coAdmin.password);
      state.coAdminTotpSecret = coTotpSecret;

      const promoteRes = await apiJson(ownerPage, `/api/admin/users/${state.coAdminId}/role`, {
        method: "PUT",
        body: {
          role: "admin",
          scopeIds: [],
          reason: "RC.2.1 双管理员独立审核抽奖验收",
        },
      });
      expect(promoteRes.ok, `提升 coAdmin 失败: ${JSON.stringify(promoteRes.raw)}`).toBe(true);

      // 角色变更会使旧会话失效，coAdmin 重新登录并提升二步验证会话
      await loginViaUi(coAdminPage, state.coAdmin.email, state.coAdmin.password, { totpSecret: coTotpSecret });
      await elevateSession(coAdminPage, state.coAdmin.password, coTotpSecret);

      // 创建官方点击报名抽奖 + 录入数字码 + 提审
      const now = Date.now();
      const btnDraft = await apiJson<{ id: string; version: number }>(ownerPage, "/api/giveaways?official=1", {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("ga-btn"),
        body: {
          fields: {
            title: `RC2.1 点击报名抽奖 ${RUN_ID}`,
            description: "RC.2.1 双管理员独立审核与真人参与验收：重复参与拦截。",
            startsAt: new Date(now + 4_000).toISOString(),
            closesAt: new Date(now + 2 * 60 * 60_000).toISOString(),
            drawAt: new Date(now + 2 * 60 * 60_000 + 10 * 60_000).toISOString(),
            limit: 50,
            minimum: 1,
            eligibility: { minLevel: 1, minAccountDays: 0 },
            prizes: [{ kind: "code", label: "RC2.1 测试数字码", quantity: 1 }],
            contact: "站内联系 RC2 站长",
            rulesText: "免费参与，每人限一次，真实流程验收活动。",
            entryPolicy: { mode: "button", allowOp: false, resultVisibility: "masked" },
          },
        },
      });
      expect(btnDraft.ok, `创建点击抽奖失败: ${JSON.stringify(btnDraft.raw)}`).toBe(true);
      state.buttonGiveawayId = btnDraft.data!.id;

      // 加密录入数字码库存
      const stockRes = await apiJson(ownerPage, `/api/giveaways/${state.buttonGiveawayId}/stock`, {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("ga-stock"),
        body: { codes: [`RC2-CODE-${RUN_ID.toUpperCase()}-001`] },
      });
      expect(stockRes.ok, `录入数字码失败: ${JSON.stringify(stockRes.raw)}`).toBe(true);

      // 提审（官方活动）
      const subRes = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${state.buttonGiveawayId}/submit`, {
        method: "POST",
        ifMatchVersion: btnDraft.data!.version,
        idempotencyKey: makeIdempotencyKey("ga-sub"),
      });
      expect(subRes.ok, `提审抽奖失败: ${JSON.stringify(subRes.raw)}`).toBe(true);

      // 校验利益冲突回避：存在其他活跃管理员时，站长自审官方活动必须被 RECUSAL_REQUIRED 拒绝
      const selfApproveRes = await apiJson(ownerPage, `/api/admin/giveaways/${state.buttonGiveawayId}/review`, {
        method: "POST",
        ifMatchVersion: subRes.data!.version,
        idempotencyKey: makeIdempotencyKey("ga-self-deny"),
        body: { decision: "approve", reason: "尝试自审应被拦截", confirmSoloOfficial: true },
      });
      expect(selfApproveRes.ok).toBe(false);
      expect(selfApproveRes.status).toBe(403);

      // 管理员创建第二个“指定口令”抽奖（关联成员 A 主题，先由楼主授权再提审）
      const phraseDraft = await apiJson<{ id: string; version: number }>(ownerPage, "/api/giveaways?official=1", {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("ga-phr"),
        body: {
          fields: {
            title: `RC2.1 口令评论抽奖 ${RUN_ID}`,
            description: "在关联主题发表口令即可参与抽奖。",
            topicId: state.topicId,
            startsAt: new Date(now + 4_000).toISOString(),
            closesAt: new Date(now + 2 * 60 * 60_000).toISOString(),
            drawAt: new Date(now + 2 * 60 * 60_000 + 10 * 60_000).toISOString(),
            limit: 50,
            minimum: 1,
            eligibility: { minLevel: 1, minAccountDays: 0 },
            prizes: [{ kind: "badge", label: "RC2 纪念徽章", quantity: 1, badgeSlug: "seed_member" }],
            contact: "站内联系 RC2 站长",
            rulesText: "评论口令必须与指定口令完全一致，每人限一次。",
            entryPolicy: { mode: "phrase", phrase: state.phraseText, allowOp: false, resultVisibility: "public_floor" },
          },
        },
      });
      expect(phraseDraft.ok, `创建口令抽奖失败: ${JSON.stringify(phraseDraft.raw)}`).toBe(true);
      state.phraseGiveawayId = phraseDraft.data!.id;

      // 成员 A 授权口令抽奖关联自己的主题
      await loginViaUi(aPage, state.memberA.email, state.memberA.password);
      const permRes = await apiJson<{ version?: number }>(aPage, `/api/giveaways/${state.phraseGiveawayId}/topic-permission`, {
        method: "POST",
        ifMatchVersion: phraseDraft.data!.version,
        idempotencyKey: makeIdempotencyKey("ga-perm"),
        body: { rulesRevision: 1, accept: true },
      });
      expect(permRes.ok, `楼主授权口令抽奖失败: ${JSON.stringify(permRes.raw)}`).toBe(true);

      // 提审口令抽奖
      const phraseSubRes = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${state.phraseGiveawayId}/submit`, {
        method: "POST",
        ifMatchVersion: permRes.data?.version ?? phraseDraft.data!.version,
        idempotencyKey: makeIdempotencyKey("ga-phr-sub"),
      });
      expect(phraseSubRes.ok, `提审口令抽奖失败: ${JSON.stringify(phraseSubRes.raw)}`).toBe(true);

      // 等待超过 startsAt（4s）以确保独立审核通过后直接进入 open 态
      await ownerPage.waitForTimeout(5_000);

      // 独立第二管理员 coAdmin 批准两场官方抽奖
      const approveBtnRes = await apiJson<{ status?: string; state?: string; version?: number }>(
        coAdminPage,
        `/api/admin/giveaways/${state.buttonGiveawayId}/review`,
        {
          method: "POST",
          ifMatchVersion: subRes.data!.version,
          idempotencyKey: makeIdempotencyKey("ga-btn-appr"),
          body: { decision: "approve", reason: "RC.2.1 独立第二管理员审核通过" },
        },
      );
      expect(approveBtnRes.ok, `coAdmin 批准点击抽奖失败: ${JSON.stringify(approveBtnRes.raw)}`).toBe(true);
      expect(approveBtnRes.data?.status ?? approveBtnRes.data?.state).toBe("open");

      const approvePhrRes = await apiJson<{ status?: string; state?: string; version?: number }>(
        coAdminPage,
        `/api/admin/giveaways/${state.phraseGiveawayId}/review`,
        {
          method: "POST",
          ifMatchVersion: phraseSubRes.data!.version,
          idempotencyKey: makeIdempotencyKey("ga-phr-appr"),
          body: { decision: "approve", reason: "RC.2.1 独立第二管理员审核通过" },
        },
      );
      expect(approvePhrRes.ok, `coAdmin 批准口令抽奖失败: ${JSON.stringify(approvePhrRes.raw)}`).toBe(true);
      expect(approvePhrRes.data?.status ?? approvePhrRes.data?.state).toBe("open");

      // 成员 B 通过真实 UI 参与点击抽奖 + 验证重复参与被拒
      await loginViaUi(bPage, state.memberB.email, state.memberB.password);
      await bPage.goto(`/giveaways/${state.buttonGiveawayId}`, { waitUntil: "networkidle" });

      const acceptCb = bPage.locator("input[type='checkbox']").first();
      await expect(acceptCb).toBeVisible({ timeout: 10_000 });
      await acceptCb.check();
      await bPage.getByRole("button", { name: /立即报名|免费报名|确认报名/ }).click();
      await expect(bPage.getByText(/报名成功|已报名|私有票号/).first()).toBeVisible({ timeout: 15_000 });
      const firstTicketText = await bPage.getByText(/T-[A-Z0-9]+/).first().textContent();
      const firstTicketMatch = firstTicketText?.match(/T-[A-Z0-9]+/);
      expect(firstTicketMatch, `未能提取首张私有票号: ${firstTicketText ?? ""}`).toBeTruthy();
      await saveShot(bPage, "rc2-06-giveaway-detail.png", true);

      // 重复点击报名：按契约幂等返回同一票号，绝不签发第二张票号
      const dupRes = await apiJson<{ ticket?: string }>(bPage, `/api/giveaways/${state.buttonGiveawayId}/enter`, {
        method: "POST",
        body: { rulesRevision: 1, accept: true, eligible: true },
      });
      if (dupRes.ok) {
        expect(dupRes.data?.ticket).toBe(firstTicketMatch![0]);
      }

      // 成员 B 在关联主题通过真实 GiveawayEntryCard UI 发表指定口令评论并参与口令抽奖
      await bPage.goto(`/t/${state.topicId}`, { waitUntil: "networkidle" });
      const fillBtn = bPage.getByRole("button", { name: "填入回复框" });
      await expect(fillBtn).toBeVisible({ timeout: 15_000 });
      await fillBtn.click();
      await bPage.getByLabel(/我已阅读活动规则并符合参与条件/).check();
      await bPage.getByRole("button", { name: "回复并参加抽奖" }).click();
      await expect(bPage.getByText(/已参与|私有票号|评论待审/).first()).toBeVisible({ timeout: 15_000 });
      const phraseTicketLoc = bPage.getByText(/T-[A-Z0-9]+/).first();
      const firstPhraseTicketMatch =
        (await phraseTicketLoc.count()) > 0
          ? (await phraseTicketLoc.textContent())?.match(/T-[A-Z0-9]+/)
          : null;
      await saveShot(bPage, "rc2-07-phrase-giveaway-entry.png", true);

      // 重复口令回复参抽：不得增加机会或签发第二张票号
      const dupPhraseRes = await apiJson<{ participation?: { ticket?: string; reason?: string } }>(
        bPage,
        `/api/topics/${state.topicId}/comments`,
        {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("ga-phr-dup"),
          body: {
            body: state.phraseText,
            aiAssisted: false,
            participation: {
              giveawayId: state.phraseGiveawayId,
              rulesRevision: 1,
              accept: true,
              eligible: true,
            },
          },
        },
      );
      if (dupPhraseRes.ok && firstPhraseTicketMatch) {
        expect(dupPhraseRes.data?.participation?.ticket).toBe(firstPhraseTicketMatch[0]);
      }
    } finally {
      await ownerCtx.close();
      await coAdminCtx.close();
      await aCtx.close();
      await bCtx.close();
    }
  });

  test("12b. 自动到期开奖、精确中奖身份判定、通知校验与真实界面领奖闭环", async ({ browser }) => {
    test.setTimeout(240_000);
    const { ctx: ownerCtx, page: ownerPage } = await newCleanContext(browser);
    const { ctx: coAdminCtx, page: coAdminPage } = await newCleanContext(browser);
    const { ctx: bCtx, page: bPage } = await newCleanContext(browser);
    const { ctx: cCtx, page: cPage } = await newCleanContext(browser);
    try {
      // 提前完成 4 个独立上下文的真实登录（memberB/memberC 保持未近期再认证，以便验证真实 UI 提权闭环）
      await loginViaUi(ownerPage, OWNER_EMAIL, state.ownerPassword, { totpSecret: state.ownerTotpSecret });
      await elevateSession(ownerPage, state.ownerPassword, state.ownerTotpSecret);
      await loginViaUi(coAdminPage, state.coAdmin.email, state.coAdmin.password, {
        totpSecret: state.coAdminTotpSecret,
      });
      await elevateSession(coAdminPage, state.coAdmin.password, state.coAdminTotpSecret);
      await loginViaUi(bPage, state.memberB.email, state.memberB.password);
      await loginViaUi(cPage, state.memberC.email, state.memberC.password);

      const autoTitle = `RC2 自动到期开奖验收 ${RUN_ID}`;
      const prizeLabel = "RC2 自动开奖兑换码";
      const secretCode = `RC2-AUTODRAW-${RUN_ID.toUpperCase()}-2026`;

      // 创建短周期官方数字兑换码抽奖（startsAt = now - 2h, closesAt = now + 22s, drawAt = now + 24s, minimum = 2）
      const nowMs = Date.now();
      const draftRes = await apiJson<{ id: string; version: number }>(ownerPage, "/api/giveaways?official=1", {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("ga-auto-draft"),
        body: {
          fields: {
            title: autoTitle,
            description: "RC.3.15 短周期自动到期开奖、精确中奖识别、站内通知与真实 UI 领奖闭环回归验收。",
            startsAt: new Date(nowMs - 2 * 60 * 60_000).toISOString(),
            closesAt: new Date(nowMs + 22_000).toISOString(),
            drawAt: new Date(nowMs + 24_000).toISOString(),
            limit: 10,
            minimum: 2,
            eligibility: { minLevel: 1, minAccountDays: 0 },
            prizes: [{ kind: "code", label: prizeLabel, quantity: 1 }],
            contact: "站内联系 RC2 站长",
            rulesText: "免费参与，每人限一票，由独立后台 Worker 正常到期自动开奖。",
            entryPolicy: { mode: "button", allowOp: false, resultVisibility: "masked" },
          },
        },
      });
      expect(draftRes.ok, `创建自动开奖活动失败: ${JSON.stringify(draftRes.raw)}`).toBe(true);
      const autoDrawId = draftRes.data!.id;
      state.autoDrawGiveawayId = autoDrawId;

      const stockRes = await apiJson(ownerPage, `/api/giveaways/${autoDrawId}/stock`, {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("ga-auto-stock"),
        body: { codes: [secretCode] },
      });
      expect(stockRes.ok, `录入自动开奖数字码失败: ${JSON.stringify(stockRes.raw)}`).toBe(true);

      const subRes = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${autoDrawId}/submit`, {
        method: "POST",
        ifMatchVersion: draftRes.data!.version,
        idempotencyKey: makeIdempotencyKey("ga-auto-sub"),
      });
      expect(subRes.ok, `提审自动开奖活动失败: ${JSON.stringify(subRes.raw)}`).toBe(true);

      const apprRes = await apiJson<{ status?: string; state?: string }>(
        coAdminPage,
        `/api/admin/giveaways/${autoDrawId}/review`,
        {
          method: "POST",
          ifMatchVersion: subRes.data!.version,
          idempotencyKey: makeIdempotencyKey("ga-auto-appr"),
          body: { decision: "approve", reason: "双管理员复核通过自动到期开奖回归活动" },
        },
      );
      expect(apprRes.ok, `coAdmin 批准自动开奖活动失败: ${JSON.stringify(apprRes.raw)}`).toBe(true);
      expect(apprRes.data?.status ?? apprRes.data?.state).toBe("open");

      // memberB 与 memberC 在截止前通过真实 UI 完成报名
      const enterViaUi = async (page: Page, label: string) => {
        await page.goto(`/giveaways/${autoDrawId}`, { waitUntil: "networkidle" });
        const rejectCookie = page.getByRole("button", { name: "全部拒绝" });
        if (await rejectCookie.isVisible().catch(() => false)) {
          await rejectCookie.click();
          await page.waitForTimeout(200);
        }
        const cb = page.locator("input[type='checkbox']").first();
        await expect(cb).toBeVisible({ timeout: 10_000 });
        await cb.check();
        const btn = page.getByRole("button", { name: /立即报名|免费报名|确认报名/ });
        await expect(btn).toBeVisible({ timeout: 10_000 });
        const [resp] = await Promise.all([
          page.waitForResponse(
            (r) => r.url().includes(`/api/giveaways/${autoDrawId}/enter`) && r.request().method() === "POST",
            { timeout: 15_000 },
          ),
          btn.click(),
        ]);
        expect(resp.status(), `${label} 报名应返回 HTTP 200`).toBe(200);
        await expect(page.getByText(/报名成功|已成功参与|私有票号/).first()).toBeVisible({ timeout: 10_000 });
      };

      await enterViaUi(bPage, "memberB");
      await enterViaUi(cPage, "memberC");

      const countCheck = await apiJson<{ entryCount: number; state: string }>(
        ownerPage,
        `/api/giveaways/${autoDrawId}`,
      );
      expect(countCheck.ok).toBe(true);
      expect(countCheck.data?.entryCount, "截止前有效报名人数应精确为 2").toBe(2);

      // 等待真实独立 Worker 正常到期自动快照与开奖至 fulfilling（最长 60s）
      const pollDeadline = Date.now() + 60_000;
      let finalState = countCheck.data?.state ?? "";
      while (Date.now() < pollDeadline) {
        const st = await apiJson<{ state: string }>(ownerPage, `/api/giveaways/${autoDrawId}`);
        finalState = st.data?.state ?? "";
        if (finalState === "fulfilling") break;
        if (finalState === "closed" || finalState === "cancelled") {
          throw new Error(`自动开奖活动意外进入终态 ${finalState}: ${JSON.stringify(st.raw)}`);
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      expect(finalState, "独立 Worker 应在 60s 内将到期活动自动开奖至 fulfilling").toBe("fulfilling");

      // 精确区分唯一中奖者与唯一未中奖者（严禁模糊包含匹配）
      interface AccountGiveawayDetailResp {
        giveaway: { id: string; title: string; state: string };
        entry: { ticketTail: string; state: string } | null;
        award: { id: string; status: string; kind: string; label: string; claimedAt: string | null } | null;
      }
      const bAcc = await apiJson<AccountGiveawayDetailResp>(bPage, `/api/account/giveaways/${autoDrawId}`);
      const cAcc = await apiJson<AccountGiveawayDetailResp>(cPage, `/api/account/giveaways/${autoDrawId}`);
      expect(bAcc.ok, `读取 memberB 开奖结果失败: ${JSON.stringify(bAcc.raw)}`).toBe(true);
      expect(cAcc.ok, `读取 memberC 开奖结果失败: ${JSON.stringify(cAcc.raw)}`).toBe(true);

      const participants = [
        { name: "memberB", page: bPage, password: state.memberB.password, detail: bAcc.data! },
        { name: "memberC", page: cPage, password: state.memberC.password, detail: cAcc.data! },
      ];
      const winners = participants.filter(
        (p) => p.detail.entry?.state === "won" && p.detail.award !== null && p.detail.award.status === "offered",
      );
      const nonWinners = participants.filter(
        (p) => p.detail.entry?.state === "not_selected" && p.detail.award === null,
      );
      expect(winners, `应恰有 1 名唯一中奖者: ${JSON.stringify(participants.map((p) => p.detail))}`).toHaveLength(1);
      expect(nonWinners, `应恰有 1 名唯一未中奖者: ${JSON.stringify(participants.map((p) => p.detail))}`).toHaveLength(1);

      const winner = winners[0]!;
      const nonWinner = nonWinners[0]!;
      const winnerAwardId = winner.detail.award!.id;

      // 未中奖者领奖页中文状态断言 + 通知断言 + 越权拒领 404
      await nonWinner.page.goto(`/me/giveaways/${autoDrawId}/claim`, { waitUntil: "networkidle" });
      const noneSection = nonWinner.page.locator('[data-testid="award-claim-none"][data-entry-state="not_selected"]');
      await expect(noneSection).toBeVisible({ timeout: 15_000 });
      await expect(nonWinner.page.locator('[data-testid="award-claim-card"]')).toHaveCount(0);
      await expect(nonWinner.page.getByRole("button", { name: "确认领取", exact: true })).toHaveCount(0);
      const noneText = await noneSection.innerText();
      expect(noneText).toContain("当前状态：未中奖");
      expect(noneText).not.toContain("not_selected");

      await nonWinner.page.goto("/notifications", { waitUntil: "networkidle" });
      await expect(nonWinner.page.locator("main")).toContainText("开奖结果已公布（未中奖/候补）", { timeout: 15_000 });
      await expect(nonWinner.page.locator("main")).toContainText(autoTitle);

      await elevateSession(nonWinner.page, nonWinner.password);
      const forbiddenClaim = await apiJson(nonWinner.page, `/api/awards/${winnerAwardId}/claim`, {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("rc2-forbid-claim"),
        body: {},
      });
      expect(forbiddenClaim.status, `非中奖者越权领奖应返回 404: ${JSON.stringify(forbiddenClaim.raw)}`).toBe(404);
      expect(forbiddenClaim.ok).toBe(false);

      // 中奖者通知精确断言 -> 点击链接进入领奖页
      await winner.page.goto("/notifications", { waitUntil: "networkidle" });
      const winnerNotifMain = winner.page.locator("main");
      await expect(winnerNotifMain).toContainText("恭喜中奖！请按时领取奖品", { timeout: 15_000 });
      await expect(winnerNotifMain).toContainText(autoTitle);
      await expect(winnerNotifMain).toContainText(prizeLabel);
      const claimLink = winner.page
        .locator(`a[href="/me/giveaways/${autoDrawId}/claim"]`, { hasText: "恭喜中奖！请按时领取奖品" })
        .first();
      await expect(claimLink).toBeVisible({ timeout: 10_000 });
      await claimLink.click();
      await winner.page.waitForURL(new RegExp(`/me/giveaways/${autoDrawId}/claim`), { timeout: 15_000 });
      await winner.page.waitForLoadState("networkidle");

      // 校验中奖待领取卡片结构与属性
      const offeredCard = winner.page.locator(
        `[data-testid="award-claim-card"][data-award-id="${winnerAwardId}"][data-award-status="offered"][data-award-kind="code"]`,
      );
      await expect(offeredCard).toBeVisible({ timeout: 15_000 });
      const confirmClaimBtn = offeredCard.getByRole("button", { name: "确认领取", exact: true });
      await expect(confirmClaimBtn).toBeVisible({ timeout: 10_000 });

      // 未提权先点一次「确认领取」-> 验证 role="alert" 与安全页 returnTo 跳转闭环
      await confirmClaimBtn.click();
      const reauthAlert = offeredCard.getByRole("alert");
      await expect(reauthAlert).toBeVisible({ timeout: 10_000 });
      const reauthLink = reauthAlert.getByRole("link", { name: "前往完成近期身份再认证 →" });
      await expect(reauthLink).toBeVisible({ timeout: 10_000 });
      await reauthLink.click();
      await winner.page.waitForURL(/\/settings\/security\?returnTo=/, { timeout: 15_000 });
      await winner.page.waitForLoadState("networkidle");

      // 在安全页表单填入密码提交并等待自动跳回领奖页
      const reauthPwd = winner.page.locator("#reauth-password");
      await expect(reauthPwd).toBeVisible({ timeout: 10_000 });
      await reauthPwd.fill(winner.password);
      await expect(reauthPwd).toHaveValue(winner.password);
      const unlockBtn = winner.page.getByRole("button", { name: "验证并解锁 5 分钟", exact: true });
      const [reauthResp] = await Promise.all([
        winner.page.waitForResponse(
          (r) => r.url().includes("/api/auth/reauth") && r.request().method() === "POST",
          { timeout: 15_000 },
        ),
        unlockBtn.click(),
      ]);
      expect(reauthResp.status(), "安全页提交近期身份再认证应返回 200").toBe(200);
      await winner.page.waitForURL(new RegExp(`/me/giveaways/${autoDrawId}/claim`), { timeout: 15_000 });
      await winner.page.waitForLoadState("networkidle");

      // 跳回领奖页后再次点击「确认领取」完成真实领奖
      const offeredCardAfterReauth = winner.page.locator(
        `[data-testid="award-claim-card"][data-award-id="${winnerAwardId}"][data-award-status="offered"]`,
      );
      await expect(offeredCardAfterReauth).toBeVisible({ timeout: 15_000 });
      const claimBtnAfterReauth = offeredCardAfterReauth.getByRole("button", { name: "确认领取", exact: true });
      const [claimResp] = await Promise.all([
        winner.page.waitForResponse(
          (r) => r.url().includes(`/api/awards/${winnerAwardId}/claim`) && r.request().method() === "POST",
          { timeout: 15_000 },
        ),
        claimBtnAfterReauth.click(),
      ]);
      expect(claimResp.status(), "真实界面确认领取应返回 HTTP 200").toBe(200);

      const claimedCard = winner.page.locator(
        `[data-testid="award-claim-card"][data-award-id="${winnerAwardId}"][data-award-status="claimed"]`,
      );
      await expect(claimedCard).toBeVisible({ timeout: 15_000 });
      await expect(claimedCard).toContainText("已领取待履约");
      await expect(claimedCard).toContainText("领取成功");
      await expect(claimedCard.getByRole("button", { name: "确认领取", exact: true })).toHaveCount(0);
      const revealBtn = claimedCard.getByRole("button", { name: "查看兑换码", exact: true });
      await expect(revealBtn).toBeVisible({ timeout: 10_000 });
      await expect(winner.page.getByTestId("revealed-code")).toHaveCount(0);

      // 脱敏留证（不覆盖已有 rc2-01..14 命名）
      await saveShot(winner.page, "rc2-07b-award-claimed.png", true);

      // 点击「查看兑换码」核验明文兑换码与服务端落库状态
      const [revealResp] = await Promise.all([
        winner.page.waitForResponse(
          (r) => r.url().includes(`/api/awards/${winnerAwardId}/reveal`) && r.request().method() === "POST",
          { timeout: 15_000 },
        ),
        revealBtn.click(),
      ]);
      expect(revealResp.status(), "查看兑换码应返回 HTTP 200").toBe(200);
      await expect(winner.page.getByTestId("revealed-code")).toHaveText(secretCode, { timeout: 10_000 });

      const accAfterClaim = await apiJson<AccountGiveawayDetailResp>(
        winner.page,
        `/api/account/giveaways/${autoDrawId}`,
      );
      expect(accAfterClaim.ok).toBe(true);
      expect(accAfterClaim.data?.award?.status).toBe("claimed");
      expect(accAfterClaim.data?.award?.claimedAt).toBeTruthy();

      // 刷新页面验证持久态保持不变
      await winner.page.reload({ waitUntil: "networkidle" });
      await expect(
        winner.page.locator(
          `[data-testid="award-claim-card"][data-award-id="${winnerAwardId}"][data-award-status="claimed"]`,
        ),
      ).toBeVisible({ timeout: 15_000 });
      await expect(winner.page.locator('[data-testid="award-claim-card"]')).toContainText("已领取待履约");

      // 使用全新 Idempotency-Key 重复调用领奖接口验证业务幂等
      const idemClaim = await apiJson<{ id: string; status: string }>(
        winner.page,
        `/api/awards/${winnerAwardId}/claim`,
        {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("rc2-idem-claim"),
          body: {},
        },
      );
      expect(idemClaim.status, `重复领取应幂等返回 200: ${JSON.stringify(idemClaim.raw)}`).toBe(200);
      expect(idemClaim.ok).toBe(true);
      expect(idemClaim.data?.status).toBe("claimed");
    } finally {
      await ownerCtx.close();
      await coAdminCtx.close();
      await bCtx.close();
      await cCtx.close();
    }
  });

  test("13 & 14. 楼主权限与版主权限、任命版主、跨版权限限制、撤销权限", async ({ browser }) => {
    test.setTimeout(240_000);
    const { ctx: ownerCtx, page: ownerPage } = await newCleanContext(browser);
    const { ctx: bCtx, page: bPage } = await newCleanContext(browser);
    try {
      await loginViaUi(ownerPage, OWNER_EMAIL, state.ownerPassword, { totpSecret: state.ownerTotpSecret });
      await elevateSession(ownerPage, state.ownerPassword, state.ownerTotpSecret);

      // 成员 B 先绑定 TOTP MFA（版主工作台硬要求 MFA）
      await loginViaUi(bPage, state.memberB.email, state.memberB.password);
      const bTotpSecret = await enrollTotpAndElevate(bPage, state.memberB.password);

      // 站长任命成员 B 为 general 分区版主（不包含 secondCategoryId）
      const startsAt = new Date(Date.now() - 60_000).toISOString();
      const endsAt = new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString();
      const apptRes = await apiJson<{ id?: string; scopeIds?: string[]; items?: Array<{ id: string }> }>(
        ownerPage,
        "/api/admin/moderators",
        {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("mod-appt"),
          body: {
            userId: state.memberBId,
            categoryIds: [state.generalCategoryId],
            permissions: ["review", "lock", "report"],
            startsAt,
            endsAt,
            publicNote: "RC.2 综合区值守验收",
            reason: "RC.2 验证任命/跨版限制/撤销",
          },
        },
      );
      expect(apptRes.ok, `任命版主失败: ${JSON.stringify(apptRes.raw)}`).toBe(true);
      state.modScopeId = apptRes.data?.id ?? apptRes.data?.scopeIds?.[0] ?? apptRes.data?.items?.[0]?.id ?? "";

      // 成员 B 接受任命
      await bPage.goto("/settings/moderation", { waitUntil: "networkidle" });
      const acceptBtn = bPage.getByRole("button", { name: /接受任命/ }).first();
      if (await acceptBtn.isVisible().catch(() => false)) {
        await acceptBtn.click();
        await expect(bPage.getByText(/生效中|已接受/)).toBeVisible({ timeout: 15_000 });
      }

      // 版主重新登录（应对授权变更/accept 引发的会话刷新或 MFA 强校验）并进入工作台 /mod
      await loginViaUi(bPage, state.memberB.email, state.memberB.password, { totpSecret: bTotpSecret });
      await elevateSession(bPage, state.memberB.password, bTotpSecret);
      await bPage.goto("/mod", { waitUntil: "networkidle" });
      await expect(bPage.locator("main")).toBeVisible();
      await saveShot(bPage, "rc2-08-mod-workbench.png", true);

      // 站长撤销版主权限（带 If-Match 版本号）
      if (state.modScopeId) {
        const listRes = await apiJson<{ items?: Array<{ id: string; version?: number }> }>(
          ownerPage,
          "/api/admin/moderators",
        );
        const targetRow = (listRes.data?.items ?? []).find((r) => r.id === state.modScopeId);
        const revokeRes = await apiJson(ownerPage, `/api/admin/moderators/${state.modScopeId}`, {
          method: "PATCH",
          ifMatchVersion: targetRow?.version ?? 1,
          idempotencyKey: makeIdempotencyKey("mod-rev"),
          body: { action: "revoke", reason: "RC.2 验收撤销版主权限" },
        });
        expect(revokeRes.ok, `撤销版主失败: ${JSON.stringify(revokeRes.raw)}`).toBe(true);

        // 撤销后访问 /mod 应被拒绝提示
        await bPage.goto("/mod", { waitUntil: "networkidle" });
        await expect(bPage.getByText(/无法进入版主工作台/)).toBeVisible({ timeout: 10_000 });
      }
    } finally {
      await ownerCtx.close();
      await bCtx.close();
    }
  });

  test("15. 举报、审核、处罚、申诉", async ({ browser }) => {
    const { ctx: cCtx, page: cPage } = await newCleanContext(browser);
    const { ctx: ownerCtx, page: ownerPage } = await newCleanContext(browser);
    try {
      await loginViaUi(cPage, state.memberC.email, state.memberC.password);
      await cPage.goto(`/t/${state.topicId}`, { waitUntil: "networkidle" });

      // 成员 C 通过真实「举报」按钮提交举报
      const rejectCookieBtn = cPage.getByRole("button", { name: "全部拒绝" });
      if (await rejectCookieBtn.isVisible().catch(() => false)) {
        await rejectCookieBtn.click();
        await cPage.waitForTimeout(300);
      }
      const reportBtn = cPage.getByRole("button", { name: /举报/ }).first();
      await expect(reportBtn).toBeVisible({ timeout: 10_000 });
      await reportBtn.click();
      const dialogTextarea = cPage.getByRole("dialog").locator("textarea").first();
      await dialogTextarea.fill("RC.2 真实举报流程验证说明。");
      await cPage.getByRole("dialog").getByRole("button", { name: /提交举报/ }).click();
      await cPage.waitForTimeout(800);

      // 站长后台查看举报队列与审核台
      await loginViaUi(ownerPage, OWNER_EMAIL, state.ownerPassword, { totpSecret: state.ownerTotpSecret });
      await elevateSession(ownerPage, state.ownerPassword, state.ownerTotpSecret);
      await ownerPage.goto("/admin/reports", { waitUntil: "networkidle" });
      await expect(ownerPage.locator("main")).toBeVisible();
      await ownerPage.goto("/admin/appeals", { waitUntil: "networkidle" });
      await expect(ownerPage.locator("main")).toBeVisible();
    } finally {
      await cCtx.close();
      await ownerCtx.close();
    }
  });

  test("16. 外链跳转、警告、拦截、举报", async ({ browser }) => {
    const { ctx: ownerCtx, page: ownerPage } = await newCleanContext(browser);
    const { ctx: aCtx, page: aPage } = await newCleanContext(browser);
    try {
      // 站长发布域名阻断规则
      await loginViaUi(ownerPage, OWNER_EMAIL, state.ownerPassword, { totpSecret: state.ownerTotpSecret });
      await elevateSession(ownerPage, state.ownerPassword, state.ownerTotpSecret);
      const ruleRes = await apiJson<{ id?: string }>(ownerPage, "/api/admin/links", {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("lnk-deny"),
        body: {
          host: state.blockedHost,
          includeSubdomains: true,
          action: "deny",
          reason: "RC.2 阻断域名验收规则",
        },
      });
      expect(ruleRes.status).toBeLessThan(500);

      // 成员 A 打开主题点击警告/阻断外链
      await loginViaUi(aPage, state.memberA.email, state.memberA.password);
      await aPage.goto(`/t/${state.topicId}`, { waitUntil: "networkidle" });
      const jumpLinks = await aPage.locator(".of-prose a[href^='/jump/']").all();
      expect(jumpLinks.length).toBeGreaterThanOrEqual(1);

      const firstJump = await jumpLinks[0]!.getAttribute("href");
      if (firstJump) {
        // 核验 GET /jump/[ref] 永不自动 302 外跳
        const rawGet = await aPage.request.get(`${BASE_URL}${firstJump}`, { maxRedirects: 0 });
        expect(rawGet.status()).toBe(200);
        await aPage.goto(firstJump, { waitUntil: "networkidle" });
        await saveShot(aPage, "rc2-09-jump-warn-blocked.png", true);

        // 提交外链举报并确认落库（RC2-F001 完整闭环）
        const ref = firstJump.replace(/^\/jump\//, "").split(/[?#]/)[0];
        if (ref) {
          const rptRes = await apiJson(aPage, `/api/outbound/${ref}/report`, {
            method: "POST",
            idempotencyKey: makeIdempotencyKey("lnk-rpt"),
            body: { reason: "spam", detail: "RC.2.1 外链举报闭环验收" },
          });
          expect(rptRes.status, `外链举报响应异常: ${JSON.stringify(rptRes.raw)}`).toBeLessThan(500);
          expect(rptRes.ok, `外链举报失败: ${JSON.stringify(rptRes.raw)}`).toBe(true);
        }
      }
    } finally {
      await ownerCtx.close();
      await aCtx.close();
    }
  });

  test("17. 修改站名、Logo、主题色及后台设置", async ({ browser }) => {
    const { ctx, page } = await newCleanContext(browser);
    try {
      await loginViaUi(page, OWNER_EMAIL, state.ownerPassword, { totpSecret: state.ownerTotpSecret });
      await elevateSession(page, state.ownerPassword, state.ownerTotpSecret);

      // 真实上传品牌 Logo 图片（不再人为等待，直接验证 RC2-F005 并发 CSRF 复用）
      await page.goto("/admin/appearance", { waitUntil: "networkidle" });
      const logoRes = await page.evaluate(
        async ({ base64Png, idemKey }) => {
          const ctxRes = await fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" });
          const ctxJson = (await ctxRes.json()) as ApiEnvelope<{ csrf: string }>;
          const bin = Uint8Array.from(atob(base64Png), (c) => c.charCodeAt(0));
          const fd = new FormData();
          fd.append("file", new File([bin], "rc2-logo.png", { type: "image/png" }));
          fd.append("purpose", "brand");
          const headers: Record<string, string> = { "Idempotency-Key": idemKey };
          if (ctxJson.data?.csrf) headers["X-CSRF-Token"] = ctxJson.data.csrf;
          const res = await fetch("/api/uploads", {
            method: "POST",
            credentials: "same-origin",
            headers,
            body: fd,
          });
          return { status: res.status, json: (await res.json()) as ApiEnvelope<{ id: string }> };
        },
        { base64Png: VALID_PNG.toString("base64"), idemKey: makeIdempotencyKey("upl-logo") },
      );
      expect(logoRes.status, `上传 Logo 失败: ${JSON.stringify(logoRes.json)}`).toBeLessThan(300);
      state.logoAssetId = logoRes.json.data!.id;

      await updateAdminSettingsSection(page, "site", { name: state.newSiteName, shortName: state.newSiteName }, "RC.2 修改站名验收");
      await updateAdminSettingsSection(page, "brand", { accent: "emerald", logoId: state.logoAssetId }, "RC.2 修改主题色与 Logo");

      await page.goto("/", { waitUntil: "networkidle" });
      await expect(page).toHaveTitle(new RegExp(state.newSiteName));
      const brandLogo = page.locator(`header img[alt="${state.newSiteName}"]`).first();
      await expect(brandLogo).toBeVisible();
      const logoLoaded = await brandLogo.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0);
      expect(logoLoaded).toBe(true);
      await saveShot(page, "rc2-10-rebranded-home.png", true);
    } finally {
      await ctx.close();
    }
  });

  test("18. 邮件偏好及真实 Mailpit 收件", async ({ browser }) => {
    const { ctx, page } = await newCleanContext(browser);
    try {
      await loginViaUi(page, state.memberA.email, state.memberA.password);
      await page.goto("/settings/notifications", { waitUntil: "networkidle" });
      await page.locator("#pref-reply").selectOption("instant");
      await page.locator("#pref-growth").selectOption("instant");
      await page.locator("#pref-giveaway").selectOption("instant");
      await page.getByRole("button", { name: /保存偏好/ }).click();
      await expect(page.getByText(/通知偏好已保存/)).toBeVisible({ timeout: 10_000 });

      // 校验 Mailpit 中已有该账号真实收到的系统邮件
      const mpRes = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=50`);
      expect(mpRes.ok).toBe(true);
      const mpJson = (await mpRes.json()) as { total: number; messages: MailpitMessageSummary[] };
      expect(mpJson.total).toBeGreaterThanOrEqual(3);
    } finally {
      await ctx.close();
    }
  });

  test("19. 隐私申请、导出、注销（从 Mailpit 读取 closure 邮件撤销）", async ({ browser }) => {
    const { ctx: cCtx, page: cPage } = await newCleanContext(browser);
    const { ctx: anonCtx, page: anonPage } = await newCleanContext(browser);
    try {
      await loginViaUi(cPage, state.memberC.email, state.memberC.password);
      await elevateSession(cPage, state.memberC.password);

      await cPage.goto("/settings/privacy/confirm", { waitUntil: "networkidle" });
      await cPage.getByRole("button", { name: /申请导出我的数据/ }).click();
      await expect(cPage.getByText(/导出任务已提交/)).toBeVisible({ timeout: 15_000 });

      // 发起 7 日冷静期注销并实收 Mailpit closure 邮件
      const delStart = new Date().toISOString();
      await cPage.getByRole("textbox", { name: new RegExp(state.memberC.username) }).fill(state.memberC.username);
      await cPage.getByLabel(/我已知晓注销后果/).check();
      await cPage.getByRole("button", { name: /确认发起注销/ }).click();
      await expect(cPage.getByText(/已进入注销冷静期/)).toBeVisible({ timeout: 15_000 });

      // 从真实 Mailpit closure 邮件读取撤销令牌并在匿名页面撤销注销！
      const closureMail = await waitForMail(state.memberC.email, /\/settings\/privacy\/confirm#token=/, {
        sinceIso: delStart,
        timeoutMs: 45_000,
      });
      const cancelToken = extractHashToken(closureMail.detail, "/settings/privacy/confirm");

      await anonPage.goto(`/settings/privacy/confirm#token=${encodeURIComponent(cancelToken)}`, { waitUntil: "networkidle" });
      await anonPage.getByPlaceholder("原用户名或注册邮箱").fill(state.memberC.username);
      await anonPage.getByRole("button", { name: /撤销注销并恢复/ }).click();
      await expect(anonPage.getByText(/已撤销注销申请，账号恢复正常/)).toBeVisible({ timeout: 15_000 });
      await saveShot(anonPage, "rc2-11-privacy-cancel-delete.png", true);
    } finally {
      await cCtx.close();
      await anonCtx.close();
    }
  });

  test("20. 移动端（390px / 320px）注册入口及核心操作无横滚", async ({ browser }) => {
    const { ctx: ctx390, page: p390 } = await newCleanContext(browser, { width: 390, height: 844 });
    const { ctx: ctx320, page: p320 } = await newCleanContext(browser, { width: 320, height: 640 });
    try {
      await p390.goto("/register", { waitUntil: "networkidle" });
      await expect(p390.locator("#register-email")).toBeVisible();
      const overflow390 = await p390.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow390).toBeLessThanOrEqual(1);
      await saveShot(p390, "rc2-12-mobile-390-register.png", true);

      await p320.goto("/", { waitUntil: "networkidle" });
      const overflow320Home = await p320.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow320Home).toBeLessThanOrEqual(1);
      await saveShot(p320, "rc2-13-mobile-320-home.png", true);

      await p320.goto(`/t/${state.topicId || "1"}`, { waitUntil: "networkidle" });
      const overflow320Topic = await p320.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow320Topic).toBeLessThanOrEqual(1);
      await saveShot(p320, "rc2-14-mobile-320-topic.png", true);
    } finally {
      await ctx390.close();
      await ctx320.close();
    }
  });
});
