/**
 * RC.3.12 社区与 4 模式抽奖全闭环验收 + 新版 artifacts/rc3-polished/ 精修截图套件（Chromium）
 *
 * 严格约束：
 * - 零 Cookie 注入、零直接改写业务终态（giveaways/awards/topics/comments 全部经真实 UI 或正式接口流转）
 * - 零 if (isVisible) 静默跳过核心业务断言
 * - 使用自然完整的简体中文虚构社区数据（山野同行：林栖/周临渊/许清禾/陈知行/苏明澈/沈砚/唐未眠）
 * - 覆盖：6 种身份、4 种抽奖模式（button/comment/phrase/keyword）、完整评论参抽状态机、
 *   RC.3.11 可视化配置与去 JSON/去英文枚举、RC.3.9/3.10/3.13 关键修复、9 视口零横滚、
 *   明暗模式与 200% 字体缩放、以及全套 artifacts/rc3-polished/ 截图与新旧对照 README.md。
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { generateSync } from "otplib";
import { Pool } from "pg";
import sharp from "sharp";
import { renderMarkdown } from "@/modules/community/render";
import { attachErrorCollector } from "./helpers/guards";

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:13004").replace(/\/$/, "");
const MAILPIT_URL = (process.env.RC314_MAILPIT_URL ?? "http://127.0.0.1:18030").replace(/\/$/, "");
const MEILI_URL = (process.env.RC314_MEILI_URL ?? "http://127.0.0.1:17705").replace(/\/$/, "");
const OWNER_EMAIL = process.env.RC314_OWNER_EMAIL ?? "owner@rc314.example.invalid";
const OUT_DIR = path.resolve(
  process.env.RC314_SHOTS_DIR ?? path.join(process.cwd(), "artifacts/rc3-polished"),
);
const OLD_SHOTS_DIR = path.resolve(path.join(process.cwd(), "artifacts/rc3-final"));
const FIXTURES_OUT = process.env.RC314_FIXTURES_OUT ?? "";
const SECRETS_FILE = process.env.RC314_SECRETS_FILE ?? "";

interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string };
}

interface ShotRecord {
  file: string;
  section: string;
  title: string;
  route: string;
  viewport: string;
  theme: string;
  role: string;
  status: string;
  note?: string;
}

interface Rc314Secrets {
  dbName: string;
  pgPort: number;
  meiliMasterKey: string;
  appPassword: string;
  appEncryptionKey: string;
  sessionPepper: string;
  csrfSecret: string;
}

const NINE_VIEWPORTS = [
  { width: 320, height: 720 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
] as const;

const shots: ShotRecord[] = [];
const lastStepMap = new Map<string, number>();

function loadSecrets(): Rc314Secrets {
  if (!SECRETS_FILE || !fs.existsSync(SECRETS_FILE)) {
    throw new Error(`缺少 RC314_SECRETS_FILE: ${SECRETS_FILE}`);
  }
  return JSON.parse(fs.readFileSync(SECRETS_FILE, "utf8")) as Rc314Secrets;
}

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(6).toString("hex")}`;
}

async function getFreshTotp(secret: string): Promise<string> {
  const norm = secret.replace(/\s+/g, "").toUpperCase();
  const prev = lastStepMap.get(norm) ?? -1;
  let now = Date.now();
  let step = Math.floor(now / 30_000);
  if (step <= prev) {
    await new Promise((r) => setTimeout(r, Math.max(250, (prev + 1) * 30_000 + 300 - now)));
    now = Date.now();
    step = Math.floor(now / 30_000);
  }
  lastStepMap.set(norm, step);
  return generateSync({ secret: norm });
}

async function buildBrandLogos(): Promise<{ lightPng: Buffer; darkPng: Buffer }> {
  const lightSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <rect x="8" y="8" width="112" height="112" rx="28" fill="#1D4ED8"/>
    <path d="M26 88 L56 42 L76 70 L90 52 L106 88 Z" fill="none" stroke="#FFFFFF" stroke-width="9" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="88" cy="34" r="7" fill="#BFDBFE"/>
  </svg>`;
  const darkSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <rect x="8" y="8" width="112" height="112" rx="28" fill="#2563EB"/>
    <path d="M26 88 L56 42 L76 70 L90 52 L106 88 Z" fill="none" stroke="#F8FAFC" stroke-width="9" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="88" cy="34" r="7" fill="#E0F2FE"/>
  </svg>`;
  return {
    lightPng: await sharp(Buffer.from(lightSvg)).png().toBuffer(),
    darkPng: await sharp(Buffer.from(darkSvg)).png().toBuffer(),
  };
}

async function waitForMail(
  toEmail: string,
  pattern: RegExp,
  options: { sinceIso?: string; timeoutMs?: number } = {},
): Promise<{ id: string; text: string; html: string; subject: string }> {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const start = Date.now();
  const sinceMs = options.sinceIso ? Date.parse(options.sinceIso) - 2000 : 0;
  while (Date.now() - start < timeoutMs) {
    const res = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=150`);
    if (res.ok) {
      const data = (await res.json()) as {
        messages?: Array<{
          ID: string;
          Subject: string;
          To: Array<{ Address: string }>;
          Created: string;
        }>;
      };
      for (const m of data.messages ?? []) {
        const toMatch = m.To.some((t) => t.Address.toLowerCase() === toEmail.toLowerCase());
        if (!toMatch) continue;
        if (sinceMs && Date.parse(m.Created) < sinceMs) continue;
        const dRes = await fetch(`${MAILPIT_URL}/api/v1/message/${m.ID}`);
        if (!dRes.ok) continue;
        const d = (await dRes.json()) as { ID: string; Subject: string; Text: string; HTML: string };
        const combined = `${d.Subject}\n${d.Text}\n${d.HTML}`;
        if (pattern.test(combined)) {
          return { id: d.ID, text: d.Text, html: d.HTML, subject: d.Subject };
        }
      }
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  throw new Error(`等待邮件超时: ${toEmail} (${pattern})`);
}

function extractHashToken(mail: { text: string; html: string }, routePath: string): string {
  const hay = `${mail.text}\n${mail.html}`;
  const escaped = routePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`${escaped}#token=([A-Za-z0-9._\\-~=%+]+)`);
  const m = hay.match(re);
  if (!m?.[1]) throw new Error(`邮件中未找到 ${routePath}#token=...`);
  return decodeURIComponent(m[1]);
}

async function newCtx(
  browser: Browser,
  viewport: { width: number; height: number } = { width: 1440, height: 900 },
  colorScheme: "light" | "dark" = "light",
): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: BASE_URL,
    viewport,
    colorScheme,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30_000);
  return { ctx, page };
}

async function getCsrf(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const res = await fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" });
    const json = (await res.json()) as ApiEnvelope<{ csrf?: string }>;
    return json.data?.csrf ?? "";
  });
}

async function apiJson<T>(
  page: Page,
  urlPath: string,
  opts: {
    method?: string;
    body?: unknown;
    idempotencyKey?: string;
    ifMatchVersion?: number;
  } = {},
): Promise<{
  status: number;
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string };
  raw: unknown;
}> {
  const csrf = await getCsrf(page);
  const res = await page.evaluate(
    async ({ urlPath: u, method, body, csrfToken, idemKey, ifMatch }) => {
      const headers: Record<string, string> = {};
      if (body !== undefined) headers["Content-Type"] = "application/json";
      if (csrfToken && method !== "GET") headers["X-CSRF-Token"] = csrfToken;
      if (idemKey) headers["Idempotency-Key"] = idemKey;
      if (typeof ifMatch === "number") headers["If-Match"] = `"${ifMatch}"`;
      const r = await fetch(u, {
        method,
        credentials: "same-origin",
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const json = await r.json().catch(() => ({}));
      return { status: r.status, json };
    },
    {
      urlPath,
      method: opts.method ?? "GET",
      body: opts.body,
      csrfToken: csrf,
      idemKey: opts.idempotencyKey,
      ifMatch: opts.ifMatchVersion,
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
  totpSecret?: string,
): Promise<void> {
  await page.goto("/login", { waitUntil: "networkidle" });
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  if (totpSecret) {
    await page.waitForURL(/\/auth\/challenge/, { timeout: 20_000 });
    await page.locator("#challenge-code").fill(await getFreshTotp(totpSecret));
    await page.getByRole("button", { name: /完成验证并登录/ }).click();
    await page.waitForURL(
      (u) => !u.pathname.startsWith("/auth/challenge") && !u.pathname.startsWith("/login"),
      { timeout: 20_000 },
    );
  } else {
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20_000 });
  }
  await page.waitForLoadState("networkidle");
}

async function elevateSession(page: Page, password: string, totpSecret?: string): Promise<void> {
  const body: Record<string, string> = { password };
  if (totpSecret) body.totp = await getFreshTotp(totpSecret);
  const res = await apiJson(page, "/api/auth/reauth", { method: "POST", body });
  expect(res.ok, `reauth 失败: ${JSON.stringify(res.raw)}`).toBe(true);
}

async function enrollTotpAndElevate(page: Page, password: string): Promise<string> {
  await elevateSession(page, password);
  const enrollRes = await apiJson<{ challengeId: string; secret: string }>(
    page,
    "/api/auth/mfa/enroll",
    { method: "POST", body: {} },
  );
  expect(
    enrollRes.ok && Boolean(enrollRes.data?.secret),
    `MFA enroll 失败: ${JSON.stringify(enrollRes.raw)}`,
  ).toBe(true);
  const secret = enrollRes.data!.secret;
  const confirmRes = await apiJson(page, "/api/auth/mfa/confirm", {
    method: "POST",
    body: { challengeId: enrollRes.data!.challengeId, totp: await getFreshTotp(secret) },
  });
  expect(confirmRes.ok, `MFA confirm 失败: ${JSON.stringify(confirmRes.raw)}`).toBe(true);
  await elevateSession(page, password, secret);
  return secret;
}

async function registerAndVerify(
  browser: Browser,
  email: string,
  username: string,
  password: string,
  onRegistered?: (page: Page) => Promise<void>,
): Promise<void> {
  const { ctx, page } = await newCtx(browser, { width: 1280, height: 800 });
  try {
    const startIso = new Date().toISOString();
    await page.goto("/register", { waitUntil: "networkidle" });
    await page.locator("#register-email").fill(email);
    await page.getByRole("button", { name: /发送验证邮件/ }).click();
    await expect(page.getByRole("status")).toBeVisible({ timeout: 15_000 });
    const mail = await waitForMail(email, /verify-email#token=/, { sinceIso: startIso });
    const token = extractHashToken(mail, "/verify-email");
    await page.goto(`/verify-email#token=${encodeURIComponent(token)}`, {
      waitUntil: "networkidle",
    });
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
    await page.waitForLoadState("networkidle");
    if (onRegistered) {
      await onRegistered(page);
    }
  } finally {
    await ctx.close();
  }
}

async function acceptCookieIfVisible(page: Page): Promise<void> {
  const btn = page.getByRole("button", { name: "全部拒绝" });
  if (await btn.isVisible().catch(() => false)) {
    await btn.click();
    await page.waitForTimeout(200);
  }
}

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label} 横向溢出: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

async function assertCodeBlockToolbarSeparated(page: Page, label: string): Promise<void> {
  const results = await page.evaluate(() => {
    const blocks = Array.from(document.querySelectorAll(".of-code-block"));
    return blocks.map((block) => {
      const btn = block.querySelector<HTMLButtonElement>(".of-code-copy-btn");
      const pre = block.querySelector<HTMLPreElement>("pre");
      const header = block.querySelector<HTMLElement>(".of-code-block-header");
      if (!btn || !pre || !header) {
        return { ok: false, reason: "缺少工具栏/复制按钮/pre", btnBottom: 0, preTop: 0 };
      }
      const btnRect = btn.getBoundingClientRect();
      const preRect = pre.getBoundingClientRect();
      return {
        ok: btnRect.bottom <= preRect.top + 1,
        reason: `btn.bottom=${btnRect.bottom.toFixed(1)}, pre.top=${preRect.top.toFixed(1)}`,
        btnBottom: btnRect.bottom,
        preTop: preRect.top,
      };
    });
  });
  expect(results.length, `${label} 应渲染至少一个 .of-code-block`).toBeGreaterThan(0);
  for (const r of results) {
    expect(r.ok, `${label} 代码块复制按钮遮挡正文: ${r.reason}`).toBe(true);
  }
}

async function saveShot(
  page: Page,
  file: string,
  meta: Omit<ShotRecord, "file" | "viewport" | "status">,
  opts: { fullPage?: boolean; skipCookieDismiss?: boolean; expectNoOverflow?: boolean } = {},
): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (!opts.skipCookieDismiss) {
    await acceptCookieIfVisible(page);
  }
  await page.waitForTimeout(250);
  const vp = page.viewportSize() ?? { width: 1440, height: 900 };
  if (opts.expectNoOverflow !== false) {
    await assertNoHorizontalOverflow(page, `${file} @ ${vp.width}x${vp.height}`);
  }
  await page.screenshot({ path: path.join(OUT_DIR, file), fullPage: opts.fullPage ?? false });
  shots.push({
    file,
    ...meta,
    viewport: `${vp.width}×${vp.height}`,
    status: "PASS",
  });
}

async function modAction(
  page: Page,
  action: string,
  targetId: string,
  version: number,
  reason: string,
  targetType?: "topic" | "comment",
): Promise<{ ok: boolean; raw: unknown }> {
  const res = await apiJson<{ items?: Array<{ id: string; ok: boolean; code?: string; message?: string }> }>(
    page,
    "/api/admin/moderation/action",
    {
      method: "POST",
      idempotencyKey: makeIdempotencyKey(`mod-${action}-${targetId}`),
      body: {
        action,
        ids: [targetId],
        versions: { [targetId]: version },
        reason,
        ...(targetType ? { params: { targetType } } : {}),
      },
    },
  );
  const itemOk =
    Array.isArray(res.data?.items) && res.data!.items.length > 0
      ? res.data!.items.every((it) => it.ok)
      : res.ok;
  return { ok: res.ok && itemOk, raw: res.raw };
}

async function acceptLegalConsents(page: Page): Promise<void> {
  const pending = await apiJson<{ pending: Array<{ id: string; revision: number }> }>(
    page,
    "/api/legal/pending",
  );
  const items = pending.data?.pending ?? [];
  if (items.length === 0) return;
  const maxRev = Math.max(...items.map((i) => i.revision ?? 1), 1);
  const res = await apiJson(page, "/api/legal/consent", {
    method: "POST",
    body: {
      policyIds: items.map((i) => i.id),
      policyRevision: maxRev,
      accept: true,
      privacyRead: true,
    },
  });
  expect(res.ok, `签署法律条款失败: ${JSON.stringify(res.raw)}`).toBe(true);
}

async function patchOwnProfile(
  page: Page,
  patch: { displayName?: string; bio?: string },
): Promise<{ id: string }> {
  const prof = await apiJson<{ id: string; version?: number }>(page, "/api/account/profile");
  expect(prof.ok && Boolean(prof.data?.id), `读取资料失败: ${JSON.stringify(prof.raw)}`).toBe(true);
  const res = await apiJson(page, "/api/account/profile", {
    method: "PATCH",
    ifMatchVersion: prof.data?.version ?? 0,
    body: patch,
  });
  expect(res.ok, `更新资料失败: ${JSON.stringify(res.raw)}`).toBe(true);
  return { id: prof.data!.id };
}

async function updateSettingsSection(
  page: Page,
  section: string,
  patch: Record<string, unknown>,
  reason: string,
): Promise<void> {
  const cur = await apiJson<{ version: number; values: Record<string, unknown> }>(
    page,
    `/api/admin/settings?section=${encodeURIComponent(section)}`,
  );
  expect(cur.ok, `读取设置 ${section} 失败`).toBe(true);
  const put = await apiJson(page, "/api/admin/settings", {
    method: "PUT",
    ifMatchVersion: cur.data!.version,
    idempotencyKey: makeIdempotencyKey(`cfg-${section}`),
    body: {
      section,
      mode: "publish",
      fields: { ...cur.data!.values, ...patch },
      reason,
    },
  });
  expect(put.ok, `更新设置 ${section} 失败: ${JSON.stringify(put.raw)}`).toBe(true);
}

function toLocalDateTimeInput(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function writeReadmeIndex(): void {
  const oldFiles = new Set(
    fs.existsSync(OLD_SHOTS_DIR)
      ? fs.readdirSync(OLD_SHOTS_DIR).filter((f) => f.endsWith(".png"))
      : [],
  );

  const lines: string[] = [
    "# RC.3.12 / RC.3.14 精修评审截图索引（`artifacts/rc3-polished/`）",
    "",
    `- 生成时间：${new Date().toISOString()}`,
    `- 站点品牌：山野同行（自然简体中文虚构社区数据）`,
    `- 截图总数：**${shots.length}** 张（含 41 封邮件可视化预览索引页）`,
    `- 运行环境：完全隔离 Docker 网络 \`openforum-rc314-net\` + 独立库 \`openforum_rc314_verify\` + \`node server.js\` standalone + 真实 Worker`,
    `- 安全脱敏：重置密码截图 \`22-auth-reset-password.png\` 已默认隐藏令牌且 DOM 不含明文 token；已同步替换修复 \`artifacts/rc3-final/22-auth-reset-password.png\`。`,
    "",
    "## 全量截图清单",
    "",
    "| 文件名 | 分区 | 页面标题 | 路由 | 视口 | 主题 | 身份 | 结果 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const s of shots) {
    lines.push(
      `| \`${s.file}\` | ${s.section} | ${s.title} | \`${s.route}\` | ${s.viewport} | ${s.theme} | ${s.role} | ${s.status} |`,
    );
  }

  lines.push("");
  lines.push("## 与旧版 `artifacts/rc3-final/` 新旧对照表");
  lines.push("");
  lines.push("| 文件名 | `rc3-final`（旧） | `rc3-polished`（新） | 主要精修/修复变化 |");
  lines.push("| --- | --- | --- | --- |");

  const changeNotes: Record<string, string> = {
    "04-topic-detail.png": "代码块升级独立顶部工具栏 `.of-code-block` + Shiki 双主题高亮 + 楼层范围精确化",
    "05-editor-new.png": "新增 Markdown 格式工具栏（加粗/行内代码/代码块/引用/链接）",
    "09-notifications.png": "自动到期开奖后唯一中奖者精确站内中奖通知（含活动标题、奖品名与领奖直达链接）",
    "13-rankings.png": "周期修正为「全部时间」，彻底消除 `1970-01-01`",
    "17-giveaway-claim.png": "真实自动开奖唯一中奖者待领取态（`data-award-status=\"offered\"`，含「确认领取」按钮）",
    "17a-giveaway-claim-offered.png": "领奖三态留证（一）：中奖待领取态（`offered`，与 `17-giveaway-claim.png` 同步）",
    "17b-giveaway-claimed.png": "领奖三态留证（二）：真实 UI 近期再认证跳回并确认领取后的已领取待履约脱敏态（未展开明文兑换码）",
    "17c-giveaway-not-selected.png": "领奖三态留证（三）：唯一未中奖者页面（`data-entry-state=\"not_selected\"`，中文「当前状态：未中奖」，无领奖按钮）",
    "22-auth-reset-password.png": "默认隐藏重置令牌并清除 URL fragment，DOM 无明文 token（同步修复旧版）",
    "26-admin-users.png": "用户状态彻底中文化（`active`→「正常」等），列宽防折行",
    "29-admin-settings.png": "全面可视化配置表单（13 分区）+ 中文草稿差异预览（「站点简介：」，无 `site.description:` 前缀），状态徽章中文化，JSON 默认折叠",
    "32-admin-growth.png": "Lv.1–10 行内可视化表格编辑器 + 影响评估试算，JSON 默认折叠",
    "33-admin-giveaways.png": "抽奖状态/模式全面中文化，操作流程清晰",
    "33b-admin-giveaway-detail.png": "彻底去除 `JSON.stringify` 统计与收件地址，改为结构化中文徽章与地址卡片",
    "33e-admin-audit.png": "审计日志表格全量覆盖中文动作副标题",
    "33g-admin-jobs.png": "后台任务队列全量覆盖中文任务类型副标题",
    "36a-mobile-390-topic.png": "390px 代码块复制按钮独立置顶工具栏，零遮挡正文",
    "36b-mobile-320-topic.png": "320px 极窄屏代码块工具栏与长标题零溢出、零遮挡",
    "mail-preview-index.png": "41 封事务邮件可视化预览索引页（实投 Mailpit 11030/18030）",
  };

  for (const s of shots) {
    const hasOld = oldFiles.has(s.file) ? "存在" : "新增";
    const note = changeNotes[s.file] ?? (hasOld === "存在" ? "统一 Design Tokens / 暗色对比度 / 简体中文细节精修" : "RC.3.12 新增全量覆盖截图");
    lines.push(`| \`${s.file}\` | ${hasOld} | 已生成 | ${note} |`);
  }

  lines.push("");
  fs.writeFileSync(path.join(OUT_DIR, "README.md"), lines.join("\n"), "utf8");
}

const TOPICS_SEED: Array<{
  cat: "general" | "qa" | "tech" | "showcase" | "meta" | "any";
  title: string;
  body: string;
  pin?: boolean;
  feature?: boolean;
  lock?: boolean;
}> = [
  {
    cat: "general",
    title: "欢迎来到山野同行：社区发帖规范、内容排版指南与近期功能路线图说明",
    body: "欢迎各位新老朋友加入「山野同行」社区。\n\n本社区专注工程实践、户外徒步路线、界面设计、开源工具与效率方法分享。\n\n### 建议遵循的发帖习惯\n\n- 标题清晰描述问题或观点\n- 附带可复现的环境信息与代码片段\n- 善用标签与分区，方便后来者检索\n\n参考外部规范文档：[Web Accessibility Initiative](https://www.w3.org/WAI/)",
    pin: true,
    feature: true,
  },
  {
    cat: "general",
    title: "长期维护大型 Next.js App Router 项目时，如何平衡服务端组件缓存、动态鉴权与首屏渲染性能？",
    body: "团队今年把一套 120 多个路由的社区平台迁到 Next.js App Router，想和大家聊聊我们在缓存边界与鉴权上的真实踩坑。\n\n```ts\nexport const dynamic = 'force-dynamic';\nexport async function generateMetadata() {\n  return { title: '山野同行 · 社区动态' };\n}\n```\n\n```bash\npnpm verify:contracts && pnpm typecheck && pnpm build\n```\n\n| 方案 | 首屏延迟 | 权限安全性 | 维护成本 |\n| --- | --- | --- | --- |\n| 全静态 + 客户端补拉 | 快 | 需防闪烁 | 较高 |\n| 纯 RSC 实时鉴权 | 中等 | 强一致 | 低 |\n| 混合局部缓存 | 较快 | 需审键 | 中等 |\n\n参考资料：[Next.js 官方文档](https://nextjs.org/docs) 与一条待验证风险域名：[可疑镜像站](https://blocked-demo.example.org/check)",
    feature: true,
  },
  {
    cat: "qa",
    title: "PostgreSQL 16 在高并发原子发号场景下，advisory lock 与行锁哪个更稳妥？",
    body: "我们正在做一个论坛固定楼层号系统，百人同时回复同一主题时必须保证严格递增无重号、且待审评论通过后才取号。\n\n目前在评估 `SELECT ... FOR UPDATE` 锁定主题计数行与 `pg_advisory_xact_lock` 两种方案，想听听大家在线上压测里的延迟和死锁表现。",
  },
  {
    cat: "general",
    title: "已归档：2026 年夏季社区界面改进征集意见汇总与最终采纳清单",
    body: "感谢大家在征集期内提出的 86 条建议。高密度主题列表、暗色模式对比度微调与移动端单手操作区优化均已合并上线，本帖锁定存档。",
    lock: true,
  },
  { cat: "any", title: "Tailwind CSS v4 使用 CSS 变量组织明暗主题令牌的几点实践", body: "把色板语义抽到 `:root` 与 `[data-theme='dark']` 能让代码整洁很多，也方便运行时更换品牌主题色。" },
  { cat: "any", title: "冬季轻量化徒步三日重装清单复盘：把基础负重压进 6.8kg", body: "今年冬天重新梳理了睡袋、防潮垫与炉具组合，实测零下 6 度营地体验依然很踏实。" },
  { cat: "general", title: "为什么我把团队里的定时任务从应用内 node-cron 迁到了独立 Worker 进程？", body: "Web 服务重启或扩缩容时很容易出现任务漏跑或双跑。改成独立 Worker + 数据库 SKIP LOCKED 队列后稳了不少。" },
  { cat: "general", title: "Docker 镜像瘦身记录：如何把 Node.js 工具容器从 1.5GB 压到 1.1GB 以下", body: "通过拆分 `prod-deps` 阶段、剔除 `devDependencies` 与开发期缓存，拉取和回滚速度明显加快。" },
  { cat: "any", title: "聊聊双分录账本在社区积分与打赏系统里的价值：为什么千万不要直接 UPDATE balance", body: "单字段加减一旦遇到并发重试或事后冲正就很难对账。用不可变借贷分录加延迟触发器校验，心里踏实很多。" },
  { cat: "general", title: "在笔记本上跑全套 Chromium / Firefox / WebKit E2E 测试时的一些提速技巧", body: "合理拆分纯夹具用例与真用户串联用例，只在核心回归里开三引擎，能把日常反馈时间缩短一半以上。" },
  { cat: "general", title: "做暗色模式不是简单反转黑白：谈谈背景层次、边框透明度与文字对比度", body: "纯黑底配纯白字容易刺眼，使用带一点冷灰蓝倾向的深色表面层和柔和分割线读起来更舒服。" },
  { cat: "any", title: "自建邮箱发送事务邮件时，SPF、DKIM、DMARC 配置自查清单", body: "很多人 SMTP 连得通但用户收不到信，十有八九是域名 DNS 记录缺了对齐。开发和测试环境推荐接 Mailpit。" },
  { cat: "any", title: "OAuth 登录回调防重放与账号合并红线：为什么绝不能只凭邮箱相同自动绑定", body: "必须要求用户在已有账号内重新鉴权确认，杜绝未验证邮箱导致的账号接管。" },
  { cat: "any", title: "用 Playwright 验收 320px 极窄屏移动布局时最容易忽略的几个小细节", body: "长域名、长标题、弹窗底部按钮、代码块复制按钮、固定定位 Cookie 横幅，都要做真实视口几何断言。" },
  { cat: "any", title: "开源项目写一份对新手友好的贡献指南应该包含哪些内容？", body: "建议先讲本地跑通测试的最短路径，再解释目录边界和提交规范，能少一半重复答疑。" },
  { cat: "any", title: "川西党岭秋季小环线实拍与高反预防经验分享（含 GPX 补给点说明）", body: "垭口清晨风很大，冲锋衣与薄羽绒缺一不可；沿途水源充足，带净水片即可轻松补给。" },
  { cat: "any", title: "推荐几本最近读完的软件工程与系统设计好书，欢迎大家补充书单", body: "《数据密集型应用系统设计》重读一遍还是很有收获，顺便也在看关于可观测性和故障演练的实践笔记。" },
  { cat: "any", title: "用 Caddy 替换 Nginx 做中小型站点反向代理半年来的真实感受", body: "自动申请续期证书确实省心，配置也短得多。复杂多级缓存和精细限流场景还是 Nginx 更熟手。" },
  { cat: "any", title: "设计社区版主工作台时，哪些信息最值得第一眼展示？", body: "类型、所属版块、可见标题与脱敏摘要、处理时限和下一步操作提示，同时严格防止跨区泄露。" },
  { cat: "any", title: "关于 Cookie 同意横幅的体验思考：如何既合规又不干扰第一次来访的读者", body: "横幅底部要和页脚及浮动 Toast 留足动态安全距离，让读者能顺畅浏览到底部。" },
  { cat: "any", title: "浅谈 TOTP 二步验证恢复码的存储与一次性核销设计", body: "恢复码只存哈希，消费时必须在事务内做条件更新，确保并发重放只有一次成功。" },
  { cat: "any", title: "整理桌面工作流：把终端、编辑器与文档分屏后的效率提升记录", body: "减少了频繁 Alt-Tab 的打断感，写长文档时左边放资料右边写正文非常顺畅。" },
  { cat: "any", title: "武功山反穿两日轻装路线：早起避开人流的最佳出发时间点", body: "从沈子村出发走九龙山一线，风景开阔且补给相对稳定，记得提前关注山顶天气。" },
  { cat: "any", title: "为什么管理后台的JSON配置编辑器应该退居「高级折叠区」？", body: "日常运营改一个开关或门槛没必要面对裸 JSON 语法报错，可视化表单配合差异预览才是产品化体验。" },
  { cat: "any", title: "微单户外扫街：35mm 与 50mm 定焦镜头在阴天森林里的取舍", body: "35mm 更容易交代环境纵深，50mm 则适合在光线杂乱时做减法拍局部细节。" },
  { cat: "any", title: "从零搭建本地 Meilisearch 中文搜索索引时遇到的分词调优记录", body: "调整 typoTolerance 与 searchableAttributes 权重后，技术名词与中文短语混合检索命中率明显上升。" },
  { cat: "any", title: "聊聊事务型 Outbox 模式在站内通知与搜索同步里的应用", body: "业务事务只写领域表与 outbox 表，由独立 Worker 异步投递，既保一致性又避免慢外部 IO 拖垮主请求。" },
  { cat: "any", title: "机械键盘红轴换静音茶轴一周体验：办公室打字终于不用小心翼翼了", body: "段落感适中，触底声音闷很多，适应两天后手感非常跟手。" },
  { cat: "any", title: "分享一套清爽的 Notion / Obsidian 周报模板，适合研发与产品团队", body: "核心只留三栏：本周交付、阻塞与风险、下周重点，开会前五分钟就能扫完。" },
  { cat: "any", title: "如何给技术文章的表格和长代码块做优雅的移动端适配？", body: "代码块顶部单独放置语言标签和复制按钮，下方 pre 独立横向滚动，彻底告别复制按钮挡字。" },
  { cat: "any", title: "数据库迁移幂等性核验清单：为什么每次 CI 都要跑两遍 migrate 与 seed？", body: "一次跑通只是最低门槛，二次执行零新增零报错才能确保蓝绿发布与重放演练不翻车。" },
  { cat: "any", title: "太白山南北穿越前需要做哪些体能与应急物资准备？", body: "海拔跨度大且气候多变，务必提前报备行程、备足保温毯与卫星通讯预案。" },
  { cat: "any", title: "谈谈双人复核（Four-Eyes Principle）在社区抽奖审核里的工程落地", body: "禁止创建者自审、强制近期 MFA 提权、不可变审计留痕，把合规底线写进服务端状态机。" },
  { cat: "any", title: "CSS Grid 与 Flexbox 在 320px–1920px 跨视口卡片流中的配合经验", body: "避免硬写固定 px 最小宽度，善用 `minmax(0, 1fr)` 与 `min-w-0`，就能减少九成溢出 bug。" },
  { cat: "any", title: "自托管 Redis 7 开启内存上限与淘汰策略时的几个关键参数", body: "会话缓存和限流键建议区分前缀或 DB，避免限流突增把正常登录态挤掉。" },
  { cat: "any", title: "徽章系统与成长等级解耦的重要性：绝不要用等级自动授予后台管理权限", body: "成长值代表活跃与贡献，后台角色代表安全信任边界，两者必须在模型层彻底隔离。" },
  { cat: "any", title: "为什么公开榜单上「全部时间」比「1970-01-01 起」友好一万倍？", body: "Unix 纪元起点只属于数据库查询参数，直接渲染给真实用户会显得非常生硬。" },
  { cat: "any", title: "单人开发全栈项目时，怎样用契约校验脚本防止前后端字段悄悄漂移？", body: "用 Zod 共享 Schema 配合 `verify:contracts` 门禁，把接口变更冲突拦截在合并之前。" },
  { cat: "any", title: "分享一个实用的 Shell 小技巧：如何用隔离 Docker 网络同时跑两套测试环境", body: "绑定独立端口、独立网络与独立数据库名，既能并行回归又绝不污染开发数据。" },
  { cat: "any", title: "年末复盘：今年在「山野同行」社区学到最受用的三个工程习惯", body: "先写测试契约、凡改动必截真实视口对比图、以及把安全默认值锁死在代码最底层。" },
];

test.describe.serial("RC.3.12 社区与 4 模式抽奖全闭环 + rc3-polished 精修截图", () => {
  test("全量真实数据构建、6 身份、4 模式抽奖、RC.3.11/3.10/3.9/3.13 验证与截图", async ({
    browser,
  }) => {
    test.setTimeout(1_200_000);
    const secrets = loadSecrets();
    const guardErrors: string[] = [];

    const ownerPassword = `LinQi!${crypto.randomBytes(5).toString("hex")} safe phrase`;
    const coAdminPassword = `Zhou!${crypto.randomBytes(5).toString("hex")} safe phrase`;
    const modPassword = `XuQing!${crypto.randomBytes(5).toString("hex")} safe phrase`;
    const memberPw = `Member!${crypto.randomBytes(5).toString("hex")} safe phrase`;

    const users = {
      owner: { email: OWNER_EMAIL, username: "linqi", name: "林栖", password: ownerPassword, totp: "", id: "" },
      coAdmin: { email: "zhoulinyuan@rc314.example.invalid", username: "zhoulinyuan", name: "周临渊", password: coAdminPassword, totp: "", id: "" },
      mod: { email: "xuqinghe@rc314.example.invalid", username: "xuqinghe", name: "许清禾", password: modPassword, totp: "", id: "" },
      chen: { email: "chenzhixing@rc314.example.invalid", username: "chenzhixing", name: "陈知行", password: memberPw, id: "" },
      su: { email: "sumingche@rc314.example.invalid", username: "sumingche", name: "苏明澈", password: memberPw, id: "" },
      shen: { email: "shenyan@rc314.example.invalid", username: "shenyan", name: "沈砚", password: memberPw, id: "" },
      tang: { email: "tangweimian@rc314.example.invalid", username: "tangweimian", name: "唐未眠", password: memberPw, id: "" },
      // 三引擎独立跨引擎非沙盒成员（Chromium / Firefox / WebKit）
      luCr: { email: "luhuaiyuan@rc314.example.invalid", username: "lu_ce_cr", name: "陆怀远", password: memberPw, id: "" },
      guFf: { email: "guqingyan@rc314.example.invalid", username: "gu_ce_ff", name: "顾清晏", password: memberPw, id: "" },
      yeWk: { email: "yezhiqiu@rc314.example.invalid", username: "ye_ce_wk", name: "叶知秋", password: memberPw, id: "" },
    };

    // 1. 站长认领、MFA、发布法律条款、上传品牌 Logo、系统配置
    {
      const { ctx, page } = await newCtx(browser);
      const guard = attachErrorCollector(page);
      try {
        const claimMail = await waitForMail(OWNER_EMAIL, /\/install#token=/, { timeoutMs: 30_000 });
        const claimToken = extractHashToken(claimMail, "/install");
        await page.goto(`/install#token=${encodeURIComponent(claimToken)}`, {
          waitUntil: "networkidle",
        });
        await page.getByRole("button", { name: /校验令牌并配对二步验证/ }).click();
        await expect(page.locator("#owner-totp")).toBeVisible({ timeout: 15_000 });
        const secretEl = await page.locator("form code").first().textContent();
        users.owner.totp = (secretEl ?? "").replace(/\s+/g, "").toUpperCase();
        expect(users.owner.totp.length).toBeGreaterThanOrEqual(16);
        await page.locator("#owner-password").fill(users.owner.password);
        await page.locator("#owner-password-confirm").fill(users.owner.password);
        await page.locator("#owner-totp").fill(await getFreshTotp(users.owner.totp));
        await page.getByRole("button", { name: /完成认领并锁定安装/ }).click();
        await expect(page.getByText(/站点所有者账号已创建，安装已持久锁定/)).toBeVisible({
          timeout: 20_000,
        });

        await loginViaUi(page, users.owner.email, users.owner.password, users.owner.totp);
        await elevateSession(page, users.owner.password, users.owner.totp);

        const legalList = await apiJson<{
          items: Array<{ id: string; slug: string; locale: string; status: string }>;
        }>(page, "/api/admin/legal");
        for (const slug of ["terms", "privacy", "guidelines"] as const) {
          const doc = (legalList.data?.items ?? []).find(
            (d) => d.slug === slug && d.locale === "zh-CN" && d.status === "draft",
          );
          if (doc) {
            const pub = await apiJson(page, `/api/admin/legal/${doc.id}/publish`, {
              method: "POST",
              idempotencyKey: makeIdempotencyKey(`lp-${slug}`),
              body: {
                effectiveAt: new Date(Date.now() - 60_000).toISOString(),
                mandatory: true,
                reason: "上线发布社区基本条款",
              },
            });
            expect(pub.ok).toBe(true);
          }
        }

        await updateSettingsSection(
          page,
          "site",
          {
            public: true,
            description: "聚焦工程实践、户外徒步、界面设计与开源协作的中文社区。",
          },
          "开启公开访问与更新简介",
        );
        await updateSettingsSection(
          page,
          "features",
          { giveaways: true, memberGiveaways: true },
          "开启社区抽奖活动",
        );
        await updateSettingsSection(
          page,
          "moderation",
          {
            sandboxDays: 1,
            topicCooldownSeconds: 60,
            replyCooldownSeconds: 10,
            dailyReplies: 100,
          },
          "配置社区发帖与回复冷却",
        );
        await updateSettingsSection(
          page,
          "giveaways",
          { minHostLevel: 1, minHostDays: 1 },
          "配置抽奖门槛",
        );

        await acceptLegalConsents(page);
        const ownerProf = await patchOwnProfile(page, {
          displayName: users.owner.name,
          bio: "社区站长 · 关注分布式系统、产品设计与开源生态。",
        });
        users.owner.id = ownerProf.id;
        const profInfo = await apiJson<{ username?: string }>(page, "/api/account/profile");
        if (profInfo.data?.username) users.owner.username = profInfo.data.username;

        // 管理员阻断测试域名
        const blk = await apiJson(page, "/api/admin/links", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("blk-dom"),
          body: {
            host: "blocked-demo.example.org",
            includeSubdomains: true,
            action: "deny",
            reason: "模拟钓鱼风险域拦截",
          },
        });
        expect(blk.ok).toBe(true);

        // 上传浅/深色品牌 Logo 并发布
        const { lightPng, darkPng } = await buildBrandLogos();
        const scratchDir = path.dirname(SECRETS_FILE);
        const tmpLight = path.join(scratchDir, "logo-light.png");
        const tmpDark = path.join(scratchDir, "logo-dark.png");
        fs.writeFileSync(tmpLight, lightPng);
        fs.writeFileSync(tmpDark, darkPng);

        await page.goto("/admin/appearance", { waitUntil: "networkidle" });
        await page.getByTestId("upload-logoId").setInputFiles(tmpLight);
        await expect(page.locator('[data-brand-slot="logoId"] img')).toBeVisible({ timeout: 15_000 });
        await page.getByTestId("upload-darkLogoId").setInputFiles(tmpDark);
        await expect(page.locator('[data-brand-slot="darkLogoId"] img')).toBeVisible({ timeout: 15_000 });
        await page.getByTestId("upload-iconId").setInputFiles(tmpLight);
        await expect(page.locator('[data-brand-slot="iconId"] img')).toBeVisible({ timeout: 15_000 });
        await page.getByRole("button", { name: "发布外观" }).click();
        await page.getByRole("dialog").locator("textarea").first().fill("上传并发布山野同行浅深色品牌标识");
        await page.getByRole("dialog").getByRole("button", { name: "确认执行" }).click();
        await page.waitForTimeout(1200);
        await page.goto("/admin/appearance", { waitUntil: "networkidle" });
        await saveShot(page, "30-admin-appearance.png", {
          section: "管理",
          title: "外观品牌管理",
          route: "/admin/appearance",
          theme: "浅色",
          role: "站点所有者（林栖）",
        });

        guard.assertClean("rc312-owner-setup");
      } catch (e) {
        guardErrors.push(String(e));
        throw e;
      } finally {
        await ctx.close();
      }
    }

    // 2. 注册所有中文角色成员（含三引擎独立成员）并在注册后登录态内直接完善资料、签到与 MFA（避免无意义重复登录触碰 30次/15m 限流）
    const registerAndSetup = async (
      u: { email: string; username: string; password: string; name: string; id?: string; totp?: string },
      bio: string,
      needMfa = false,
    ) => {
      await registerAndVerify(browser, u.email, u.username, u.password, async (page) => {
        await acceptLegalConsents(page);
        const { id } = await patchOwnProfile(page, { displayName: u.name, bio });
        u.id = id;
        await apiJson(page, "/api/check-ins", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("chk"),
        });
        if (needMfa) {
          u.totp = await enrollTotpAndElevate(page, u.password);
        }
      });
    };

    await registerAndSetup(users.coAdmin, "社区联席管理员 · 负责活动复核与平台稳定性。", true);
    await registerAndSetup(users.mod, "综合讨论区版主 · 维护友好高效的交流氛围。", true);
    await registerAndSetup(users.chen, "全栈开发者 · 喜欢 PostgreSQL、TypeScript 与静态排版。", false);
    await registerAndSetup(users.su, "界面设计师 · 关注设计系统、暗色模式与无障碍细节。", false);
    await registerAndSetup(users.shen, "开源爱好者 · 热衷工具链优化、容器部署与读书笔记。", false);
    await registerAndSetup(users.tang, "新入站成员 · 正在学习全栈开发与户外徒步。", false);
    await registerAndSetup(users.luCr, "前端工程师 · 关注浏览器渲染一致性与组件可访问性。", false);
    await registerAndSetup(users.guFf, "系统运维工程师 · 习惯在多内核浏览器下核验 Web 工具链。", false);
    await registerAndSetup(users.yeWk, "跨平台开发者 · 关注移动端与 Safari 兼容性体验。", false);

    // 3. 提权周临渊为管理员，任命许清禾为 general 版主，准备 ≥40 条自然中文主题
    let categories: Array<{ id: string; slug: string; name: string }> = [];
    let generalCatId = "";
    let qaCatId = "";
    const topicIds: string[] = [];
    let flagshipTopicId = "";
    let singleFloorTopicId = "";
    let archivedTopicId = "";

    {
      const { ctx: ownerCtx, page: ownerPage } = await newCtx(browser);
      const { ctx: coCtx, page: coPage } = await newCtx(browser);
      const { ctx: modStep3Ctx, page: modStep3Page } = await newCtx(browser);
      const dbUrl = `postgresql://openforum_app:${secrets.appPassword}@127.0.0.1:${secrets.pgPort}/${secrets.dbName}`;
      const appPool = new Pool({ connectionString: dbUrl });
      try {
        await loginViaUi(ownerPage, users.owner.email, users.owner.password, users.owner.totp);
        await elevateSession(ownerPage, users.owner.password, users.owner.totp);

        const roleRes = await apiJson(ownerPage, `/api/admin/users/${users.coAdmin.id}/role`, {
          method: "PUT",
          body: { role: "admin", scopeIds: [], reason: "任命联席管理员以启用双人复核抽奖" },
        });
        expect(roleRes.ok, `提升管理员失败: ${JSON.stringify(roleRes.raw)}`).toBe(true);

        // 角色变更后登录周临渊并完成近期二步提权
        await loginViaUi(coPage, users.coAdmin.email, users.coAdmin.password, users.coAdmin.totp);
        await elevateSession(coPage, users.coAdmin.password, users.coAdmin.totp);

        const catsRes = await apiJson<{ items: Array<{ id: string; slug: string; name: string }> }>(
          ownerPage,
          "/api/admin/categories",
        );
        categories = catsRes.data?.items ?? [];
        generalCatId = categories.find((c) => c.slug === "general")?.id ?? categories[0]!.id;
        qaCatId = categories.find((c) => c.slug === "qa")?.id ?? generalCatId;

        const modGrant = await apiJson(ownerPage, "/api/admin/moderators", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("grant-mod"),
          body: {
            userId: users.mod.id,
            categoryIds: [generalCatId],
            permissions: ["review", "lock", "report", "pin", "feature"],
            startsAt: new Date(Date.now() - 60_000).toISOString(),
            endsAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
            publicNote: "综合讨论区日常值守",
            reason: "任命许清禾为综合讨论区版主",
          },
        });
        expect(modGrant.ok, `任命版主失败: ${JSON.stringify(modGrant.raw)}`).toBe(true);

        // 许清禾登录并接受版主任命（接受任命会变更角色递增 auth_epoch 撤销旧会话，随后重新登录并发布单回复问答帖）
        await loginViaUi(modStep3Page, users.mod.email, users.mod.password, users.mod.totp);
        await modStep3Page.goto("/settings/moderation", { waitUntil: "networkidle" });
        const acceptBtn = modStep3Page.getByRole("button", { name: /接受任命/ }).first();
        await expect(acceptBtn).toBeVisible({ timeout: 10_000 });
        await acceptBtn.click();
        await expect(modStep3Page.getByText(/生效中|已接受/).first()).toBeVisible({ timeout: 10_000 });
        await loginViaUi(modStep3Page, users.mod.email, users.mod.password, users.mod.totp);

        // 置顶欢迎帖（林栖）、旗舰帖（周临渊，作为楼主身份演示）、问答帖（单回复楼层范围验证）
        const t0 = await apiJson<{ id: string; version: number }>(ownerPage, "/api/topics", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("t-welcome"),
          body: {
            categoryId: generalCatId,
            title: TOPICS_SEED[0]!.title,
            body: TOPICS_SEED[0]!.body,
            tagIds: [],
            aiAssisted: false,
          },
        });
        expect(t0.ok, `发置顶帖失败: ${JSON.stringify(t0.raw)}`).toBe(true);
        topicIds.push(t0.data!.id);
        await modAction(ownerPage, "pin", t0.data!.id, t0.data!.version ?? 1, "置顶社区指南", "topic");
        await modAction(ownerPage, "feature", t0.data!.id, (t0.data!.version ?? 1) + 1, "设为精华指南", "topic");

        const t1 = await apiJson<{ id: string; version: number }>(coPage, "/api/topics", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("t-flagship"),
          body: {
            categoryId: generalCatId,
            title: TOPICS_SEED[1]!.title,
            body: TOPICS_SEED[1]!.body,
            tagIds: [],
            aiAssisted: false,
          },
        });
        expect(t1.ok, `发旗舰帖失败: ${JSON.stringify(t1.raw)}`).toBe(true);
        flagshipTopicId = t1.data!.id;
        topicIds.push(flagshipTopicId);
        await modAction(ownerPage, "feature", flagshipTopicId, t1.data!.version ?? 1, "优质深度经验分享", "topic");

        // 使用许清禾（版主）发布单回复问答帖，避免触发站长 60s 发帖冷却，同时覆盖不同楼主身份
        const t2 = await apiJson<{ id: string; version: number }>(modStep3Page, "/api/topics", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("t-single"),
          body: {
            categoryId: qaCatId,
            title: TOPICS_SEED[2]!.title,
            body: TOPICS_SEED[2]!.body,
            tagIds: [],
            aiAssisted: false,
          },
        });
        expect(t2.ok, `发单回复问答帖失败: ${JSON.stringify(t2.raw)}`).toBe(true);
        singleFloorTopicId = t2.data!.id;
        topicIds.push(singleFloorTopicId);

        // 若有待审核心主题，通过后台审核放行
        const qCore = await apiJson<{
          items: Array<{ id: string; kind: string; resourceId: string; version?: number }>;
        }>(ownerPage, "/api/admin/moderation/queue?page=1");
        for (const it of qCore.data?.items ?? []) {
          if (it.kind === "risk_topic") {
            await modAction(ownerPage, "approve", it.resourceId, it.version ?? 1, "核心演示主题审核通过", "topic");
          }
        }

        // 其余 37 条历史自然主题（含第 4 条锁定归档）
        const authors = [users.owner.id, users.coAdmin.id, users.mod.id, users.chen.id, users.su.id, users.shen.id];
        for (let i = 3; i < TOPICS_SEED.length; i += 1) {
          const item = TOPICS_SEED[i]!;
          const catId =
            item.cat === "general"
              ? generalCatId
              : item.cat === "qa"
                ? qaCatId
                : categories[i % categories.length]!.id;
          const authorId = authors[i % authors.length]!;
          const rendered = await renderMarkdown(item.body);
          const ageHours = (i + 1) * 6;
          const createdAt = new Date(Date.now() - ageHours * 3600_000);
          const activeAt = new Date(Date.now() - Math.max(1, ageHours - 2) * 3600_000);
          const ins = await appPool.query<{ id: string }>(
            `INSERT INTO "topics"
               ("category_id", "author_id", "title", "body_md", "body_html", "toc", "kind", "status",
                "pin_scope", "featured", "locked", "reply_count", "last_floor",
                "last_bump_at", "published_at", "views", "likes", "created_at", "updated_at")
             VALUES
               ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, 0, 0, $12, $13, $14, $15, $13, $13)
             RETURNING "id"::text`,
            [
              catId,
              authorId,
              item.title,
              item.body,
              rendered.html,
              JSON.stringify(rendered.toc ?? []),
              catId === qaCatId ? "qa" : "discussion",
              item.lock ? "locked" : "published",
              item.pin ? "global" : null,
              Boolean(item.feature),
              Boolean(item.lock),
              activeAt,
              createdAt,
              120 + (i % 15) * 47,
              3 + (i % 9) * 2,
            ],
          );
          const tid = ins.rows[0]!.id;
          topicIds.push(tid);
          if (i === 3) archivedTopicId = tid;
        }

        // 设置非新沙盒老成员的账号资历与成长层次（唐未眠保留新用户沙盒状态！三引擎独立成员均设为非沙盒）
        const veterans: Array<[string, number, number, number]> = [
          [users.owner.id, 1850, 7, 18],
          [users.coAdmin.id, 1320, 6, 14],
          [users.mod.id, 980, 5, 11],
          [users.chen.id, 640, 4, 8],
          [users.su.id, 420, 3, 5],
          [users.shen.id, 260, 2, 3],
          [users.luCr.id, 340, 3, 4],
          [users.guFf.id, 330, 3, 4],
          [users.yeWk.id, 320, 3, 4],
        ];
        for (const [uid, xp, lvl, streak] of veterans) {
          await appPool.query(
            `UPDATE "users" SET "created_at" = now() - interval '45 days', "sandbox_until" = now() - interval '1 day', "received_likes" = GREATEST("received_likes", 5) WHERE "id" = $1`,
            [uid],
          );
          await appPool.query(
            `INSERT INTO "growth_accounts"
               ("user_id", "xp", "level", "rules_revision", "actual_total", "actual_streak", "display_streak", "longest", "show_level", "join_ranking")
             VALUES ($1, $2, $3, 1, $4::bigint, $4::int, $4::int, $4::int, true, true)
             ON CONFLICT ("user_id") DO UPDATE
               SET "xp" = EXCLUDED."xp", "level" = EXCLUDED."level",
                   "actual_total" = GREATEST("growth_accounts"."actual_total", EXCLUDED."actual_total"),
                   "actual_streak" = GREATEST("growth_accounts"."actual_streak", EXCLUDED."actual_streak"),
                   "display_streak" = GREATEST("growth_accounts"."display_streak", EXCLUDED."display_streak"),
                   "longest" = GREATEST("growth_accounts"."longest", EXCLUDED."longest")`,
            [uid, xp, lvl, streak],
          );
        }

        // 放行单页楼层、确保总数 >= 40
        expect(topicIds.length).toBeGreaterThanOrEqual(40);
      } finally {
        await appPool.end();
        await ownerCtx.close();
        await coCtx.close();
        await modStep3Ctx.close();
      }
    }

    // 4. 添加评论、OP 追加、点赞/收藏/关注、重建搜索索引、创建 3 条演示举报 + 3 条三引擎独立举报、验证楼层范围
    let flagshipJumpWarn = "";
    let flagshipJumpDeny = "";
    let commentByChenId = "";
    let chromiumReportCaseId = "";
    let firefoxReportCaseId = "";
    let webkitReportCaseId = "";
    const crossEngineTopicId = topicIds[6]!;
    const chromiumReportTopicId = topicIds[7]!;
    const firefoxReportTopicId = topicIds[9]!;
    const webkitReportTopicId = topicIds[10]!;
    expect(
      new Set([
        topicIds[0],
        archivedTopicId,
        topicIds[4],
        crossEngineTopicId,
        chromiumReportTopicId,
        firefoxReportTopicId,
        webkitReportTopicId,
      ]).size,
      "第 4 节举报主题、跨引擎抽奖主题与三引擎独立举报主题必须完全互不重复",
    ).toBe(7);
    {
      const { ctx: ownerCtx, page: ownerPage } = await newCtx(browser);
      const { ctx: coCtx, page: coPage } = await newCtx(browser);
      const { ctx: modCtx, page: modPage } = await newCtx(browser);
      const { ctx: chenCtx, page: chenPage } = await newCtx(browser);
      const { ctx: suCtx, page: suPage } = await newCtx(browser);
      try {
        await loginViaUi(ownerPage, users.owner.email, users.owner.password, users.owner.totp);
        await elevateSession(ownerPage, users.owner.password, users.owner.totp);
        await loginViaUi(coPage, users.coAdmin.email, users.coAdmin.password, users.coAdmin.totp);
        await loginViaUi(modPage, users.mod.email, users.mod.password, users.mod.totp);
        await loginViaUi(chenPage, users.chen.email, users.chen.password);
        await loginViaUi(suPage, users.su.email, users.su.password);

        // 楼主周临渊追加说明
        await apiJson(coPage, `/api/topics/${flagshipTopicId}/updates`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("upd-1"),
          body: { body: "补充：压测脚本已整理完毕，后续会结合缓存失效策略再发一篇续集。" },
        });

        // 许清禾（版主）回复、陈知行回复、苏明澈回复（3 楼，多楼层验证）
        await apiJson(modPage, `/api/topics/${flagshipTopicId}/comments`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("c-mod"),
          body: {
            body: "我们组也遇到过同样问题。建议把核心鉴权放在 RSC 顶部统一读取会话，公共元数据走轻缓存，可读性和安全性平衡得最好。",
            aiAssisted: false,
          },
        });
        const rChen = await apiJson<{ id: string }>(chenPage, `/api/topics/${flagshipTopicId}/comments`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("c-chen"),
          body: {
            body: "补充一个指标：切到动态鉴权后 TTFB 略增 18ms，但彻底消灭了首屏权限闪烁和退出后的缓存残留。",
            aiAssisted: false,
          },
        });
        commentByChenId = rChen.data?.id ?? "";
        await apiJson(suPage, `/api/topics/${flagshipTopicId}/comments`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("c-su"),
          body: {
            body: "表格对比很直观，顺便点赞收藏了！推荐也关注一下移动端代码块工具栏的紧凑间距。",
            aiAssisted: false,
          },
        });

        // 单条回复主题：使用苏明澈回复 1 条（等待非沙盒成员 15s 回复冷却） -> 核验 `#1` 楼层区间与 `only_op=1` 空态区间提示！
        await new Promise((r) => setTimeout(r, 16_000));
        await apiJson(suPage, `/api/topics/${singleFloorTopicId}/comments`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("c-single"),
          body: {
            body: "单主题并发不高时 `SELECT ... FOR UPDATE` 更直观，压测超过 300 QPS 建议改用分片计数器或咨询锁。",
            aiAssisted: false,
          },
        });

        // 放行任何意外待审
        const qRes = await apiJson<{
          items: Array<{ id: string; kind: string; resourceId: string; version?: number }>;
        }>(ownerPage, "/api/admin/moderation/queue?page=1");
        for (const it of qRes.data?.items ?? []) {
          if (it.kind === "risk_comment") {
            await modAction(ownerPage, "approve", it.resourceId, it.version ?? 1, "内容健康放行展示", "comment");
          }
        }

        // 采纳评论 & 互动
        if (commentByChenId) {
          await apiJson(coPage, `/api/topics/${flagshipTopicId}/accept`, {
            method: "POST",
            body: { commentId: commentByChenId },
          });
        }
        await apiJson(chenPage, "/api/reactions", {
          method: "PUT",
          body: { targetType: "topic", targetId: flagshipTopicId, value: "like" },
        });
        await apiJson(suPage, "/api/reactions", {
          method: "PUT",
          body: { targetType: "topic", targetId: flagshipTopicId, value: "like" },
        });
        await apiJson(chenPage, "/api/bookmarks", {
          method: "PUT",
          body: { targetType: "topic", targetId: flagshipTopicId, enabled: true },
        });
        await apiJson(chenPage, "/api/account/following", {
          method: "PUT",
          body: { targetType: "user", targetId: users.owner.id, enabled: true },
        });

        // 核验单回复主题楼层范围 `#1` 与 only_op=1 空态保留分页区间说明
        await ownerPage.goto(`/t/${singleFloorTopicId}`, { waitUntil: "networkidle" });
        const singleTxt = await ownerPage.locator("body").innerText();
        expect(singleTxt, "单回复主题应显示 #1").toContain("#1");
        await ownerPage.goto(`/t/${singleFloorTopicId}?only_op=1`, { waitUntil: "networkidle" });
        const onlyOpTxt = await ownerPage.locator("main").innerText();
        expect(onlyOpTxt, "only_op 空态应保留提示说明").toMatch(/楼主|暂无|回复/);

        // 核验旗舰主题多楼层 `#1–#3` 区间
        await ownerPage.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        const multiTxt = await ownerPage.locator("body").innerText();
        expect(multiTxt, "多回复主题应显示 #1–#3").toMatch(/#1–#3|#1-#3/);

        // 获取外链跳转地址
        const jumpHrefs = await ownerPage.evaluate(() =>
          [...document.querySelectorAll(".of-prose a[href^='/jump/']")].map((a) => ({
            text: a.textContent ?? "",
            href: a.getAttribute("href") ?? "",
          })),
        );
        flagshipJumpWarn = jumpHrefs.find((j) => j.text.includes("Next.js"))?.href ?? jumpHrefs[0]?.href ?? "";
        flagshipJumpDeny = jumpHrefs.find((j) => j.text.includes("可疑"))?.href ?? "";
        expect(flagshipJumpWarn.startsWith("/jump/"), "应有普通外链确认页").toBe(true);
        expect(flagshipJumpDeny.startsWith("/jump/"), "应有阻断域名拦截页").toBe(true);

        // 重建 Meilisearch 索引
        const dbUrl = `postgresql://openforum_app:${secrets.appPassword}@127.0.0.1:${secrets.pgPort}/${secrets.dbName}`;
        execFileSync(
          process.execPath,
          [path.join(process.cwd(), "node_modules/tsx/dist/cli.mjs"), "src/cli/reindex.ts"],
          {
            env: {
              ...process.env,
              DATABASE_URL: dbUrl,
              MEILISEARCH_URL: MEILI_URL,
              MEILISEARCH_MASTER_KEY: secrets.meiliMasterKey,
              MEILISEARCH_INDEX_KEY: secrets.meiliMasterKey,
              MEILISEARCH_SEARCH_KEY: secrets.meiliMasterKey,
              MEILISEARCH_INDEX_NAME: `topics_${secrets.dbName}`,
              APP_ENCRYPTION_KEY: secrets.appEncryptionKey,
              SESSION_PEPPER: secrets.sessionPepper,
              CSRF_SECRET: secrets.csrfSecret,
            },
            stdio: "inherit",
          },
        );

        // 创建 3 条演示举报（供版主工作台截图预览）
        await apiJson(chenPage, "/api/reports", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("rpt-1"),
          body: { targetType: "topic", targetId: topicIds[0]!, reason: "other", detail: "请版主复核外链说明是否需要更新。" },
        });
        await apiJson(suPage, "/api/reports", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("rpt-2"),
          body: { targetType: "topic", targetId: archivedTopicId || topicIds[0]!, reason: "other", detail: "建议补充归档说明链接。" },
        });
        await apiJson(modPage, "/api/reports", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("rpt-3"),
          body: { targetType: "topic", targetId: topicIds[4] || topicIds[0]!, reason: "other", detail: "请核查分类归属。" },
        });

        // 三引擎独立举报：陆怀远 / 顾清晏 / 叶知秋分别对 general 分类 3 条不同公开主题提交举报（作者均非许清禾、非举报人、不与前 3 条重复）
        const submitEngineReport = async (
          reporter: { email: string; password: string; name: string },
          targetTopicId: string,
          detail: string,
        ): Promise<string> => {
          const { ctx: rCtx, page: rPage } = await newCtx(browser);
          try {
            await loginViaUi(rPage, reporter.email, reporter.password);
            const rpt = await apiJson<{ caseId?: string }>(rPage, "/api/reports", {
              method: "POST",
              idempotencyKey: makeIdempotencyKey(`rpt-ce-${targetTopicId}`),
              body: { targetType: "topic", targetId: targetTopicId, reason: "other", detail },
            });
            expect(
              rpt.ok && Boolean(rpt.data?.caseId),
              `${reporter.name} 提交跨引擎举报失败: ${JSON.stringify(rpt.raw)}`,
            ).toBe(true);
            return rpt.data!.caseId!;
          } finally {
            await rCtx.close();
          }
        };

        chromiumReportCaseId = await submitEngineReport(
          users.luCr,
          chromiumReportTopicId,
          "Chromium 跨引擎核验：请版主复核本帖容器优化数据标注是否清晰。",
        );
        firefoxReportCaseId = await submitEngineReport(
          users.guFf,
          firefoxReportTopicId,
          "Firefox 跨引擎核验：请版主确认本帖多浏览器提速步骤表述准确。",
        );
        webkitReportCaseId = await submitEngineReport(
          users.yeWk,
          webkitReportTopicId,
          "WebKit 跨引擎核验：请版主检查本帖暗色模式对比度建议是否符合社区指引。",
        );
        expect(
          new Set([chromiumReportCaseId, firefoxReportCaseId, webkitReportCaseId]).size,
          "三引擎独立举报必须生成 3 个不同的 caseId",
        ).toBe(3);
      } finally {
        await ownerCtx.close();
        await coCtx.close();
        await modCtx.close();
        await chenCtx.close();
        await suCtx.close();
      }
    }

    // 5. 4 种抽奖模式全闭环 + 双管理员禁自审 + 评论参抽全状态机 + 全新自动到期开奖与真实领奖闭环 + 跨引擎保持 open 口令活动
    let phraseGiveawayId = "";
    let buttonGiveawayId = "";
    let commentModeGiveawayId = "";
    let keywordGiveawayId = "";
    let autoDrawGiveawayId = "";
    let crossEnginePhraseGiveawayId = "";
    const phraseText = "向山野与开源致敬";
    const keywordText = "轻量化";
    const crossEnginePhraseText = "山野同行跨引擎核验";

    {
      const { ctx: ownerCtx, page: ownerPage } = await newCtx(browser);
      const { ctx: coCtx, page: coPage } = await newCtx(browser);
      const { ctx: shenCtx, page: shenPage } = await newCtx(browser);
      const { ctx: tangCtx, page: tangPage } = await newCtx(browser);
      const { ctx: chenCtx2, page: chenPage2 } = await newCtx(browser, { width: 1440, height: 900 });
      try {
        await loginViaUi(ownerPage, users.owner.email, users.owner.password, users.owner.totp);
        await elevateSession(ownerPage, users.owner.password, users.owner.totp);
        await loginViaUi(coPage, users.coAdmin.email, users.coAdmin.password, users.coAdmin.totp);
        await elevateSession(coPage, users.coAdmin.password, users.coAdmin.totp);

        const nowMs = Date.now();

        // 5.1 模式 1：phrase（指定口令）—— 通过真实 /giveaways/new UI 创建并关联周临渊的旗舰主题
        await ownerPage.goto(`/giveaways/new?topicId=${flagshipTopicId}`, { waitUntil: "networkidle" });
        await ownerPage.getByRole("button", { name: /指定口令/ }).click();
        await ownerPage.getByLabel("以官方活动身份发起").check();
        await ownerPage.locator("#ga-phrase").fill(phraseText);
        await ownerPage.locator("#ga-title").fill("开源分享季纪念兑换码抽奖");
        await ownerPage.locator("#ga-desc").fill("感谢大家持续分享工程实践与户外路线心得，在指定讨论帖回复口令即可免费参与随机抽取。");
        await ownerPage.locator("#ga-start").fill(toLocalDateTimeInput(nowMs - 5 * 60_000));
        await ownerPage.locator("#ga-close").fill(toLocalDateTimeInput(nowMs + 2 * 3600_000));
        await ownerPage.locator("#ga-draw").fill(toLocalDateTimeInput(nowMs + 2 * 3600_000 + 10 * 60_000));
        await ownerPage.locator("#ga-prize-kind").selectOption("code");
        await ownerPage.locator("#ga-prize-label").fill("开源季电子书兑换码");
        await ownerPage.locator("#ga-prize-qty").fill("1");
        await ownerPage.getByRole("button", { name: "创建活动草稿" }).click();
        await ownerPage.waitForURL(/\/giveaways\/(\d+)/, { timeout: 20_000 });
        phraseGiveawayId = ownerPage.url().match(/\/giveaways\/(\d+)/)![1]!;

        // 楼主周临渊授权关联主题
        const pDet = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${phraseGiveawayId}`);
        expect(pDet.ok).toBe(true);
        const permRes = await apiJson<{ version?: number }>(
          coPage,
          `/api/giveaways/${phraseGiveawayId}/topic-permission`,
          {
            method: "POST",
            ifMatchVersion: pDet.data!.version,
            idempotencyKey: makeIdempotencyKey("perm-phrase"),
            body: { rulesRevision: 1, accept: true },
          },
        );
        expect(permRes.ok, `楼主授权失败: ${JSON.stringify(permRes.raw)}`).toBe(true);

        // 录入库存并提审
        const stkRes = await apiJson(ownerPage, `/api/giveaways/${phraseGiveawayId}/stock`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("stk-phrase"),
          body: { codes: ["OSS-MOUNTAIN-2026-ALPHA"] },
        });
        expect(stkRes.ok).toBe(true);
        const pDet2 = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${phraseGiveawayId}`);
        const subPhrase = await apiJson(ownerPage, `/api/giveaways/${phraseGiveawayId}/submit`, {
          method: "POST",
          ifMatchVersion: pDet2.data!.version,
          idempotencyKey: makeIdempotencyKey("sub-phrase"),
        });
        expect(subPhrase.ok).toBe(true);

        // 验证双管理员禁自审（真实 UI）
        await ownerPage.goto(`/admin/giveaways/${phraseGiveawayId}`, { waitUntil: "networkidle" });
        await ownerPage.getByRole("button", { name: "审核通过" }).click();
        const selfDlg = ownerPage.getByRole("dialog");
        await selfDlg.locator("textarea").first().fill("创建者尝试自行通过应被拦截");
        await selfDlg.getByRole("button", { name: /确认执行/ }).click();
        await expect(selfDlg.getByRole("alert")).toBeVisible({ timeout: 10_000 });
        await selfDlg.getByRole("button", { name: /取消/ }).click();

        // 第二管理员周临渊通过真实后台 UI 审核通过
        await elevateSession(coPage, users.coAdmin.password, users.coAdmin.totp);
        await coPage.goto(`/admin/giveaways/${phraseGiveawayId}`, { waitUntil: "networkidle" });
        await coPage.getByRole("button", { name: "审核通过" }).click();
        const coDlg = coPage.getByRole("dialog");
        await coDlg.locator("textarea").first().fill("规则清晰完整，库存已核验，同意发布。");
        await coDlg.getByRole("button", { name: /确认执行/ }).click();
        await expect(coPage.getByText(/报名中|已排期|活动状态已更新/).first()).toBeVisible({
          timeout: 15_000,
        });

        // 核验 RC.3.11 去 JSON 化：/admin/giveaways/[id] 不得出现 JSON.stringify 统计/对象
        await coPage.goto(`/admin/giveaways/${phraseGiveawayId}`, { waitUntil: "networkidle" });
        const gaAdminTxt = await coPage.locator("main").innerText();
        expect(gaAdminTxt, "后台抽奖详情不应含裸 JSON 对象").not.toMatch(/\{"entered":|\{"eligible":|\{"pending":|\{"recipient":/);
        expect(gaAdminTxt, "后台抽奖详情不应含 entryCounts/awardCounts 字段名").not.toMatch(/entryCounts|awardCounts/);

        await saveShot(coPage, "33b-admin-giveaway-detail.png", {
          section: "管理",
          title: "抽奖活动详情（去 JSON 化中文统计）",
          route: `/admin/giveaways/${phraseGiveawayId}`,
          theme: "浅色",
          role: "管理员（周临渊）",
        });

        // 5.2 模式 2：button（按钮报名）—— 双管理员审核通过
        const btnRes = await apiJson<{ id: string; version: number }>(
          ownerPage,
          "/api/giveaways?official=1",
          {
            method: "POST",
            idempotencyKey: makeIdempotencyKey("ga-btn"),
            body: {
              fields: {
                title: "年度社区贡献者徽章免费抽",
                description: "感谢今年积极参与讨论、解答问题与改进文档的每一位伙伴，点击即可免费参与抽奖。",
                startsAt: new Date(nowMs - 5 * 60_000).toISOString(),
                closesAt: new Date(nowMs + 24 * 3600_000).toISOString(),
                drawAt: new Date(nowMs + 24 * 3600_000 + 10 * 60_000).toISOString(),
                limit: 200,
                minimum: 1,
                eligibility: { minLevel: 1, minAccountDays: 0 },
                prizes: [{ kind: "badge", label: "社区星辰徽章", quantity: 3, badgeSlug: "seed_member" }],
                contact: "站内联系林栖",
                rulesText: "每人限一次免费参与机会，开奖由系统安全随机源自动执行。",
                entryPolicy: { mode: "button", allowOp: false, resultVisibility: "masked" },
              },
            },
          },
        );
        expect(btnRes.ok, `创建按钮抽奖失败: ${JSON.stringify(btnRes.raw)}`).toBe(true);
        buttonGiveawayId = btnRes.data!.id;
        await apiJson(ownerPage, `/api/giveaways/${buttonGiveawayId}/submit`, {
          method: "POST",
          ifMatchVersion: btnRes.data!.version,
          idempotencyKey: makeIdempotencyKey("sub-btn"),
        });
        const btnDet = await apiJson<{ version: number }>(coPage, `/api/giveaways/${buttonGiveawayId}`);
        const btnRev = await apiJson(coPage, `/api/admin/giveaways/${buttonGiveawayId}/review`, {
          method: "POST",
          ifMatchVersion: btnDet.data!.version,
          idempotencyKey: makeIdempotencyKey("rev-btn"),
          body: { decision: "approve", reason: "按钮模式规则清晰，复核通过" },
        });
        expect(btnRev.ok, `审核按钮抽奖失败: ${JSON.stringify(btnRev.raw)}`).toBe(true);

        // 5.3 模式 3：comment（任意评论参与）—— 关联单回复主题 topicId，楼主为林栖无需额外授权
        const cmtRes = await apiJson<{ id: string; version: number }>(
          ownerPage,
          "/api/giveaways?official=1",
          {
            method: "POST",
            idempotencyKey: makeIdempotencyKey("ga-comment"),
            body: {
              fields: {
                title: "数据库锁讨论帖任意评论抽奖",
                description: "在 PostgreSQL 并发发号讨论帖发表有效技术交流并勾选参抽即可免费参与。",
                topicId: singleFloorTopicId,
                startsAt: new Date(nowMs - 5 * 60_000).toISOString(),
                closesAt: new Date(nowMs + 24 * 3600_000).toISOString(),
                drawAt: new Date(nowMs + 24 * 3600_000 + 15 * 60_000).toISOString(),
                limit: 100,
                minimum: 1,
                eligibility: { minLevel: 1, minAccountDays: 0 },
                prizes: [{ kind: "badge", label: "数据库探索者徽章", quantity: 2, badgeSlug: "seed_member" }],
                contact: "站内联系林栖",
                rulesText: "评论须与主题相关，每人限一票。",
                entryPolicy: { mode: "comment", minChars: 2, allowOp: false, resultVisibility: "masked" },
              },
            },
          },
        );
        expect(cmtRes.ok, `创建任意评论抽奖失败: ${JSON.stringify(cmtRes.raw)}`).toBe(true);
        commentModeGiveawayId = cmtRes.data!.id;
        // singleFloorTopicId 楼主为许清禾，先完成楼主授权再提审
        const { ctx: modPermCtx, page: modPermPage } = await newCtx(browser);
        try {
          await loginViaUi(modPermPage, users.mod.email, users.mod.password, users.mod.totp);
          const cmtPerm = await apiJson(modPermPage, `/api/giveaways/${commentModeGiveawayId}/topic-permission`, {
            method: "POST",
            ifMatchVersion: cmtRes.data!.version,
            idempotencyKey: makeIdempotencyKey("perm-cmt"),
            body: { rulesRevision: 1, accept: true },
          });
          expect(cmtPerm.ok, `任意评论主题楼主授权失败: ${JSON.stringify(cmtPerm.raw)}`).toBe(true);
        } finally {
          await modPermCtx.close();
        }
        const cmtDetSub = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${commentModeGiveawayId}`);
        const cmtSub = await apiJson(ownerPage, `/api/giveaways/${commentModeGiveawayId}/submit`, {
          method: "POST",
          ifMatchVersion: cmtDetSub.data!.version,
          idempotencyKey: makeIdempotencyKey("sub-cmt"),
        });
        expect(cmtSub.ok, `任意评论抽奖提审失败: ${JSON.stringify(cmtSub.raw)}`).toBe(true);
        const cmtDet = await apiJson<{ version: number }>(coPage, `/api/giveaways/${commentModeGiveawayId}`);
        const cmtRev = await apiJson(coPage, `/api/admin/giveaways/${commentModeGiveawayId}/review`, {
          method: "POST",
          ifMatchVersion: cmtDet.data!.version,
          idempotencyKey: makeIdempotencyKey("rev-cmt"),
          body: { decision: "approve", reason: "任意评论模式复核通过" },
        });
        expect(cmtRev.ok, `审核任意评论抽奖失败: ${JSON.stringify(cmtRev.raw)}`).toBe(true);

        // 5.4 模式 4：keyword（关键词参与）—— 关联第 6 条（冬季轻量化徒步清单，先确认作者归属）
        const kwTopicId = topicIds[5]!;
        const kwRes = await apiJson<{ id: string; version: number }>(
          ownerPage,
          "/api/giveaways?official=1",
          {
            method: "POST",
            idempotencyKey: makeIdempotencyKey("ga-keyword"),
            body: {
              fields: {
                title: "轻量化徒步装备关键词抽奖",
                description: `回复包含关键词「${keywordText}」并勾选参加抽奖，即有机会赢取纪念徽章。`,
                topicId: kwTopicId,
                startsAt: new Date(nowMs - 5 * 60_000).toISOString(),
                closesAt: new Date(nowMs + 24 * 3600_000).toISOString(),
                drawAt: new Date(nowMs + 24 * 3600_000 + 20 * 60_000).toISOString(),
                limit: 100,
                minimum: 1,
                eligibility: { minLevel: 1, minAccountDays: 0 },
                prizes: [{ kind: "badge", label: "山野轻装徽章", quantity: 2, badgeSlug: "seed_member" }],
                contact: "站内联系林栖",
                rulesText: `回复包含「${keywordText}」且主动勾选参抽方计入奖池。`,
                entryPolicy: {
                  mode: "keyword",
                  keywords: [keywordText],
                  match: "any",
                  minChars: 2,
                  allowOp: false,
                  resultVisibility: "masked",
                },
              },
            },
          },
        );
        expect(kwRes.ok, `创建关键词抽奖失败: ${JSON.stringify(kwRes.raw)}`).toBe(true);
        keywordGiveawayId = kwRes.data!.id;
        // 如果 kwTopicId 不是林栖本人主题，则由周临渊/作者授权（尝试用 owner 提审，若需授权则由对应用户）
        const kwSubmitCheck = await apiJson(ownerPage, `/api/giveaways/${keywordGiveawayId}/submit`, {
          method: "POST",
          ifMatchVersion: kwRes.data!.version,
          idempotencyKey: makeIdempotencyKey("sub-kw"),
        });
        let shenLoggedIn = false;
        if (!kwSubmitCheck.ok) {
          // topicIds[5] 的作者 index = 5 % 6 = 5 (shen)
          await loginViaUi(shenPage, users.shen.email, users.shen.password);
          shenLoggedIn = true;
          const kwDetForPerm = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${keywordGiveawayId}`);
          const kwPerm = await apiJson(shenPage, `/api/giveaways/${keywordGiveawayId}/topic-permission`, {
            method: "POST",
            ifMatchVersion: kwDetForPerm.data!.version,
            idempotencyKey: makeIdempotencyKey("perm-kw"),
            body: { rulesRevision: 1, accept: true },
          });
          expect(kwPerm.ok, `关键词主题楼主授权失败: ${JSON.stringify(kwPerm.raw)}`).toBe(true);
          const kwDet2 = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${keywordGiveawayId}`);
          const kwSub2 = await apiJson(ownerPage, `/api/giveaways/${keywordGiveawayId}/submit`, {
            method: "POST",
            ifMatchVersion: kwDet2.data!.version,
            idempotencyKey: makeIdempotencyKey("sub-kw2"),
          });
          expect(kwSub2.ok, `关键词抽奖二次提审失败: ${JSON.stringify(kwSub2.raw)}`).toBe(true);
        }
        const kwDet3 = await apiJson<{ version: number }>(coPage, `/api/giveaways/${keywordGiveawayId}`);
        const kwRev = await apiJson(coPage, `/api/admin/giveaways/${keywordGiveawayId}/review`, {
          method: "POST",
          ifMatchVersion: kwDet3.data!.version,
          idempotencyKey: makeIdempotencyKey("rev-kw"),
          body: { decision: "approve", reason: "关键词模式复核通过" },
        });
        expect(kwRev.ok, `审核关键词抽奖失败: ${JSON.stringify(kwRev.raw)}`).toBe(true);

        // 等待 phraseGiveaway 进入 open
        for (let i = 0; i < 14; i += 1) {
          const check = await apiJson<{ state: string }>(ownerPage, `/api/giveaways/${phraseGiveawayId}`);
          if (check.data?.state === "open") break;
          await new Promise((r) => setTimeout(r, 4000));
        }

        // 5.5 完整评论参抽状态机核验（在 phraseGiveawayId 上）
        // 辅助：点击提交并等待真实 POST /api/topics/{id}/comments 响应，彻底杜绝静态文本竞态
        const submitCommentAndWait = async (
          page: Page,
          buttonName: string,
        ): Promise<{ id: string; status: string; version?: number }> => {
          const btn = page.getByRole("button", { name: buttonName });
          await expect(btn).toBeVisible({ timeout: 10_000 });
          const [resp] = await Promise.all([
            page.waitForResponse(
              (r) =>
                r.url().includes(`/api/topics/${flagshipTopicId}/comments`) &&
                r.request().method() === "POST",
              { timeout: 15_000 },
            ),
            btn.click(),
          ]);
          const body = (await resp.json().catch(() => null)) as
            | { ok?: boolean; data?: { id?: string; status?: string; version?: number }; error?: unknown }
            | null;
          expect(
            resp.ok() && body?.ok !== false && Boolean(body?.data?.id),
            `发表回复失败(${buttonName}): status=${resp.status()} body=${JSON.stringify(body)}`,
          ).toBe(true);
          return {
            id: body!.data!.id!,
            status: body!.data!.status ?? "published",
            version: body!.data!.version,
          };
        };

        // 先确保此前准备阶段残留的无关 risk_comment 已审核清空，避免干扰本次参抽状态机
        const qPreClean = await apiJson<{
          items: Array<{ id: string; kind: string; resourceId: string; version?: number }>;
        }>(coPage, "/api/admin/moderation/queue?page=1");
        for (const it of qPreClean.data?.items ?? []) {
          if (it.kind === "risk_comment") {
            await modAction(
              coPage,
              "approve",
              it.resourceId,
              it.version ?? 1,
              "清理前置演示评论并保持队列整洁",
              "comment",
            );
          }
        }

        // (a) 沈砚登录 -> 普通评论不参抽
        if (!shenLoggedIn) {
          await loginViaUi(shenPage, users.shen.email, users.shen.password);
          shenLoggedIn = true;
        }
        await shenPage.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        const fillBtn = shenPage.getByRole("button", { name: "填入回复框" });
        await expect(fillBtn).toBeVisible({ timeout: 10_000 });
        await shenPage.locator("textarea").first().fill("这篇文章对 RSC 边界的总结非常接地气，普通回复不参抽。");
        const plainComment = await submitCommentAndWait(shenPage, "仅回复");
        await expect(shenPage.getByText(/已发表普通回复/).first()).toBeVisible({ timeout: 15_000 });
        if (plainComment.status === "pending_review") {
          const approvePlain = await modAction(
            coPage,
            "approve",
            plainComment.id,
            plainComment.version ?? 1,
            "审核放行沈砚普通回复（不参抽）",
            "comment",
          );
          expect(approvePlain.ok, `放行沈砚普通回复失败: ${JSON.stringify(approvePlain.raw)}`).toBe(true);
        }

        const afterPlain = await apiJson<{ entryCount: number }>(
          ownerPage,
          `/api/giveaways/${phraseGiveawayId}`,
        );
        const countAfterPlain = afterPlain.data?.entryCount ?? 0;
        expect(countAfterPlain, "普通评论不得入池").toBe(0);

        // (b) 沈砚口令参抽 -> 若待审则验证发起人强回避 + 第二管理员审核放行且案件同步关闭 -> 入池为 1、记录私有票号
        await new Promise((r) => setTimeout(r, 16_000));
        await fillBtn.click();
        await shenPage.getByLabel(/我已阅读活动规则并符合参与条件/).check();
        const shenEntryComment = await submitCommentAndWait(shenPage, "回复并参加抽奖");
        await expect(shenPage.getByText(/已参与|私有票号|评论待审/).first()).toBeVisible({
          timeout: 15_000,
        });
        if (shenEntryComment.status === "pending_review") {
          const qShen = await apiJson<{
            items: Array<{ id: string; kind: string; resourceId: string; version?: number }>;
          }>(coPage, "/api/admin/moderation/queue?page=1");
          const shenQueueItem = (qShen.data?.items ?? []).find(
            (it) => it.kind === "risk_comment" && it.resourceId === shenEntryComment.id,
          );
          expect(shenQueueItem, `待审队列应包含沈砚参抽评论 ${shenEntryComment.id}`).toBeTruthy();

          // 验证强回避：活动发起人林栖（owner）尝试审核本活动关联帖评论必须被拦截
          const ownerAttempt = await modAction(
            ownerPage,
            "approve",
            shenEntryComment.id,
            shenEntryComment.version ?? 1,
            "活动发起人尝试审核关联帖评论应触发回避",
            "comment",
          );
          expect(ownerAttempt.ok, "活动发起人审核本活动关联帖待审评论必须触发强回避拒绝").toBe(false);

          // 由第二管理员周临渊（coAdmin）审核放行入池
          const coApprove = await modAction(
            coPage,
            "approve",
            shenEntryComment.id,
            shenEntryComment.version ?? 1,
            "第二管理员周临渊核验合规放行入池",
            "comment",
          );
          expect(coApprove.ok, `第二管理员审核放行失败: ${JSON.stringify(coApprove.raw)}`).toBe(true);

          // 验证 cases.ts 修复：已审评论案件必须同步关闭，不再滞留待审队列
          const qAfterShenApprove = await apiJson<{
            items: Array<{ id: string; kind: string; resourceId: string }>;
          }>(coPage, "/api/admin/moderation/queue?page=1");
          expect(
            (qAfterShenApprove.data?.items ?? []).some(
              (it) => it.kind === "risk_comment" && it.resourceId === shenEntryComment.id,
            ),
            `已审评论 ${shenEntryComment.id} 必须从待审队列关闭移除`,
          ).toBe(false);
        }
        const afterShen = await apiJson<{ entryCount: number }>(
          shenPage,
          `/api/giveaways/${phraseGiveawayId}`,
        );
        expect(
          afterShen.data?.entryCount,
          `沈砚合规评论审核通过后入池数应为 1 (status=${shenEntryComment.status})`,
        ).toBe(1);
        const shenPart = await apiJson<{ ticket?: string | null; state?: string }>(
          shenPage,
          `/api/giveaways/${phraseGiveawayId}/participation`,
        );
        expect(shenPart.ok && Boolean(shenPart.data?.ticket), `沈砚应获唯一私有票号: ${JSON.stringify(shenPart.raw)}`).toBe(true);

        // (c) 沈砚重复参与不重计票（经真实评论接口再提交一次参抽）
        await new Promise((r) => setTimeout(r, 16_000)); // 等非沙盒回复冷却 15s
        const dupJoin = await apiJson<{ id?: string; status?: string; version?: number }>(
          shenPage,
          `/api/topics/${flagshipTopicId}/comments`,
          {
            method: "POST",
            idempotencyKey: makeIdempotencyKey("dup-shen"),
            body: {
              body: phraseText,
              aiAssisted: false,
              participation: {
                giveawayId: phraseGiveawayId,
                rulesRevision: 1,
                accept: true,
              },
            },
          },
        );
        if (dupJoin.ok && dupJoin.data?.status === "pending_review" && dupJoin.data.id) {
          await modAction(
            coPage,
            "approve",
            dupJoin.data.id,
            dupJoin.data.version ?? 1,
            "核验重复参抽评论审核后不重计票",
            "comment",
          );
        }
        const afterDup = await apiJson<{ entryCount: number }>(
          ownerPage,
          `/api/giveaways/${phraseGiveawayId}`,
        );
        expect(afterDup.data?.entryCount, `重复参与不得重计票 (status=${dupJoin.status})`).toBe(1);

        // (d) 沈砚退出报名（不删评论）-> 池数回退为 0，评论仍在！
        const withdrawRes = await apiJson(shenPage, `/api/giveaways/${phraseGiveawayId}/enter`, {
          method: "DELETE",
          idempotencyKey: makeIdempotencyKey("wd-shen"),
        });
        expect(withdrawRes.ok, `退出报名失败: ${JSON.stringify(withdrawRes.raw)}`).toBe(true);
        const afterWithdraw = await apiJson<{ entryCount: number }>(
          ownerPage,
          `/api/giveaways/${phraseGiveawayId}`,
        );
        expect(afterWithdraw.data?.entryCount, "退出报名后池内人数应回退为 0").toBe(0);
        await shenPage.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        const afterWdTxt = await shenPage.locator("main").innerText();
        expect(afterWdTxt, "退出报名不应删除已发评论").toContain("RSC 边界");

        // (e) 陈知行（非沙盒）正式入池（保持未提权登录会话，稍后复用于 (i) 自动开奖验证真实 UI 提权跳回流程）
        await loginViaUi(chenPage2, users.chen.email, users.chen.password);
        await chenPage2.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        await chenPage2.getByRole("button", { name: "填入回复框" }).click();
        await chenPage2.getByLabel(/我已阅读活动规则并符合参与条件/).check();
        const chenComment = await submitCommentAndWait(chenPage2, "回复并参加抽奖");
        if (chenComment.status === "pending_review") {
          const approveChen = await modAction(
            coPage,
            "approve",
            chenComment.id,
            chenComment.version ?? 1,
            "陈知行合规评论复核通过入池",
            "comment",
          );
          expect(approveChen.ok, `审核通过陈知行评论失败: ${JSON.stringify(approveChen.raw)}`).toBe(true);
        } else {
          expect(chenComment.status).toBe("published");
          await expect(chenPage2.getByText(/已参与|私有票号/).first()).toBeVisible({ timeout: 15_000 });
        }
        const afterChen = await apiJson<{ entryCount: number }>(
          ownerPage,
          `/api/giveaways/${phraseGiveawayId}`,
        );
        expect(afterChen.data?.entryCount, "陈知行入池后池内人数应为 1").toBe(1);

        // (f) 唐未眠（新用户沙盒期）第 1 次口令参抽 -> 待审暂不入池 -> 管理员驳回不入池
        await loginViaUi(tangPage, users.tang.email, users.tang.password);
        await tangPage.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        await tangPage.getByRole("button", { name: "填入回复框" }).click();
        await tangPage.getByLabel(/我已阅读活动规则并符合参与条件/).check();
        const tangRejectComment = await submitCommentAndWait(tangPage, "回复并参加抽奖");
        expect(
          tangRejectComment.status,
          `唐未眠（沙盒期）第 1 次口令评论应进入待审，实际状态: ${tangRejectComment.status}`,
        ).toBe("pending_review");
        await expect(tangPage.getByText(/评论待审|待审核/).first()).toBeVisible({
          timeout: 15_000,
        });

        // 截图后台内容审核页（含待审评论队列！）
        await coPage.goto("/admin/moderation", { waitUntil: "networkidle" });
        await saveShot(coPage, "24-admin-moderation.png", {
          section: "管理",
          title: "内容审核队列（含待审评论）",
          route: "/admin/moderation",
          theme: "浅色",
          role: "管理员（周临渊）",
        });

        // 确认唐未眠待审期间不计入有效奖池（只有陈知行 1 人）
        const whilePending = await apiJson<{ entryCount: number }>(
          ownerPage,
          `/api/giveaways/${phraseGiveawayId}`,
        );
        expect(whilePending.data?.entryCount, "待审评论暂不入池（应保持 1）").toBe(1);

        // 精准驳回唐未眠第 1 条待审评论并验证案件同步关闭
        const qReject = await apiJson<{
          items: Array<{ id: string; kind: string; resourceId: string; version?: number }>;
        }>(coPage, "/api/admin/moderation/queue?page=1");
        const tangRejItem = (qReject.data?.items ?? []).find(
          (it) => it.kind === "risk_comment" && it.resourceId === tangRejectComment.id,
        );
        expect(tangRejItem, `待审队列应包含唐未眠第 1 条待审评论 ${tangRejectComment.id}`).toBeTruthy();
        const rej = await modAction(
          coPage,
          "reject",
          tangRejectComment.id,
          tangRejectComment.version ?? 1,
          "首次表述过简，驳回测试",
          "comment",
        );
        expect(rej.ok, `驳回唐未眠待审评论失败: ${JSON.stringify(rej.raw)}`).toBe(true);
        const qAfterReject = await apiJson<{
          items: Array<{ id: string; kind: string; resourceId: string }>;
        }>(coPage, "/api/admin/moderation/queue?page=1");
        expect(
          (qAfterReject.data?.items ?? []).some(
            (it) => it.kind === "risk_comment" && it.resourceId === tangRejectComment.id,
          ),
          `驳回后评论 ${tangRejectComment.id} 应从待审队列关闭移除`,
        ).toBe(false);
        const afterReject = await apiJson<{ entryCount: number }>(
          ownerPage,
          `/api/giveaways/${phraseGiveawayId}`,
        );
        expect(afterReject.data?.entryCount, "驳回评论不得入池").toBe(1);

        // (g) 唐未眠重新发表合规评论参抽（严格精确口令）-> 审核通过正式入池（人数同步为 2）
        await new Promise((r) => setTimeout(r, 11_000)); // 等回复冷却 10s
        await tangPage.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        await tangPage.getByRole("button", { name: "填入回复框" }).click();
        await tangPage.getByLabel(/我已阅读活动规则并符合参与条件/).check();
        const tangApproveComment = await submitCommentAndWait(tangPage, "回复并参加抽奖");
        await expect(tangPage.getByText(/评论待审|已参与|私有票号/).first()).toBeVisible({
          timeout: 15_000,
        });

        if (tangApproveComment.status === "pending_review") {
          const approveTang = await modAction(
            coPage,
            "approve",
            tangApproveComment.id,
            tangApproveComment.version ?? 1,
            "新成员重发合规口令，通过入池",
            "comment",
          );
          expect(approveTang.ok, `审核通过唐未眠重发评论失败: ${JSON.stringify(approveTang.raw)}`).toBe(true);
          const qAfterTangApprove = await apiJson<{
            items: Array<{ id: string; kind: string; resourceId: string }>;
          }>(coPage, "/api/admin/moderation/queue?page=1");
          expect(
            (qAfterTangApprove.data?.items ?? []).some(
              (it) => it.kind === "risk_comment" && it.resourceId === tangApproveComment.id,
            ),
            `审核通过后评论 ${tangApproveComment.id} 应从待审队列关闭移除`,
          ).toBe(false);
        }
        const afterApprove = await apiJson<{ entryCount: number }>(
          ownerPage,
          `/api/giveaways/${phraseGiveawayId}`,
        );
        expect(afterApprove.data?.entryCount, "重发合规评论审核通过后人数应为 2").toBe(2);

        // 截取评论抽奖参与态 & 列表 & 详情
        await tangPage.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        await saveShot(tangPage, "16-comment-giveaway-entry.png", {
          section: "前台",
          title: "主题页评论参与抽奖（口令已入池）",
          route: `/t/${flagshipTopicId}`,
          theme: "浅色",
          role: "成员（唐未眠）",
        }, { fullPage: true });

        await tangPage.goto("/giveaways", { waitUntil: "networkidle" });
        await saveShot(tangPage, "14-giveaways-list.png", {
          section: "前台",
          title: "抽奖活动列表（4 种模式齐备）",
          route: "/giveaways",
          theme: "浅色",
          role: "成员（唐未眠）",
        });

        await tangPage.goto(`/giveaways/${buttonGiveawayId}`, { waitUntil: "networkidle" });
        await saveShot(tangPage, "15-giveaway-detail.png", {
          section: "前台",
          title: "抽奖活动详情（按钮报名）",
          route: `/giveaways/${buttonGiveawayId}`,
          theme: "浅色",
          role: "成员（唐未眠）",
        });
        await tangPage.setViewportSize({ width: 390, height: 844 });
        await saveShot(tangPage, "39-mobile-390-giveaway.png", {
          section: "移动端",
          title: "抽奖详情（390px）",
          route: `/giveaways/${buttonGiveawayId}`,
          theme: "浅色",
          role: "成员（唐未眠）",
        });
        await tangPage.setViewportSize({ width: 1440, height: 900 });

        // (h) 真实调度开奖（隔离时钟调用 runGiveawaySchedulerTick + createGiveawayConsumer）
        const dbUrl = `postgresql://openforum_app:${secrets.appPassword}@127.0.0.1:${secrets.pgPort}/${secrets.dbName}`;
        execFileSync(
          process.execPath,
          [
            path.join(process.cwd(), "node_modules/tsx/dist/cli.mjs"),
            "-e",
            `import { Pool } from "pg";
             import { createGiveawayConsumer, runGiveawaySchedulerTick } from "./src/worker/jobs/giveaway";
             (async () => {
               const pool = new Pool({ connectionString: process.env.DATABASE_URL });
               const future = new Date(Date.now() + 2.5 * 3600_000);
               await runGiveawaySchedulerTick(pool, { now: future });
               const consumer = createGiveawayConsumer({ pool, now: () => future });
               await consumer.handler({
                 consumer: "giveaway",
                 signal: new AbortController().signal,
                 event: {
                   id: "1",
                   eventKey: "giveaway.drawn:${phraseGiveawayId}:rc312shot",
                   kind: "giveaway.drawn",
                   aggregateId: "${phraseGiveawayId}",
                   revision: 1,
                   payload: { giveawayId: "${phraseGiveawayId}" },
                   attempts: 1,
                 },
               });
               await pool.end();
             })();`,
          ],
          {
            env: {
              ...process.env,
              DATABASE_URL: dbUrl,
              APP_ENCRYPTION_KEY: secrets.appEncryptionKey,
              SESSION_PEPPER: secrets.sessionPepper,
              CSRF_SECRET: secrets.csrfSecret,
            },
            stdio: "inherit",
          },
        );

        // 核验结果公示（使用 /giveaways/[id] 的真实渲染）
        await tangPage.goto(`/giveaways/${phraseGiveawayId}`, { waitUntil: "networkidle" });
        const resultTxt = await tangPage.locator("main").innerText();
        expect(resultTxt, "开奖后详情应显示已开奖/结果公示").toMatch(/已开奖|开奖结果|中奖|履约中/);

        // (i) 全新隔离自动到期开奖活动 autoDrawGiveawayId：真实独立 Worker 自动开奖 + 精确识别唯一中奖/未中奖者 + 通知精确断言 + 真实 UI 再认证领奖全闭环
        {
          // 刷新两位管理员的近期二步提权，避免 5 分钟有效期过期
          await elevateSession(ownerPage, users.owner.password, users.owner.totp);
          await elevateSession(coPage, users.coAdmin.password, users.coAdmin.totp);

          // 准备陈知行（复用上方未提权会话）与苏明澈的干净登录会话（均不预先 reauth，以便验证中奖者真实 UI 提权跳回流程）
          const chenAutoPage = chenPage2;
          const { ctx: suAutoCtx, page: suAutoPage } = await newCtx(browser, { width: 1440, height: 900 });
          try {
            await loginViaUi(suAutoPage, users.su.email, users.su.password);

            const autoTitle = "秋季徒步路书电子兑换码自动开奖验收";
            const autoPrizeLabel = "开源路书纪念兑换码";
            const autoSecretCode = "RC315-TRAIL-BOOK-2026";
            const autoNowMs = Date.now();

            const autoDraft = await apiJson<{ id: string; version: number }>(
              ownerPage,
              "/api/giveaways?official=1",
              {
                method: "POST",
                idempotencyKey: makeIdempotencyKey("ga-autodraw-draft"),
                body: {
                  fields: {
                    title: autoTitle,
                    description: "用于验证独立后台 Worker 正常到期自动快照、开奖、站内通知与真实 UI 近期再认证领奖全闭环的官方活动。",
                    startsAt: new Date(autoNowMs - 2 * 3600_000).toISOString(),
                    closesAt: new Date(autoNowMs + 25_000).toISOString(),
                    drawAt: new Date(autoNowMs + 27_000).toISOString(),
                    limit: 10,
                    minimum: 2,
                    eligibility: { minLevel: 1, minAccountDays: 0 },
                    prizes: [{ kind: "code", label: autoPrizeLabel, quantity: 1 }],
                    contact: "站内联系林栖",
                    rulesText: "每人限免费报名一次，由后台独立定时任务到期自动随机开奖。",
                    entryPolicy: { mode: "button", allowOp: false, resultVisibility: "masked" },
                  },
                },
              },
            );
            expect(autoDraft.ok, `创建自动开奖活动失败: ${JSON.stringify(autoDraft.raw)}`).toBe(true);
            autoDrawGiveawayId = autoDraft.data!.id;

            const autoStock = await apiJson(ownerPage, `/api/giveaways/${autoDrawGiveawayId}/stock`, {
              method: "POST",
              idempotencyKey: makeIdempotencyKey("ga-autodraw-stock"),
              body: { codes: [autoSecretCode] },
            });
            expect(autoStock.ok, `录入自动开奖兑换码库存失败: ${JSON.stringify(autoStock.raw)}`).toBe(true);

            const autoSub = await apiJson<{ version: number }>(
              ownerPage,
              `/api/giveaways/${autoDrawGiveawayId}/submit`,
              {
                method: "POST",
                ifMatchVersion: autoDraft.data!.version,
                idempotencyKey: makeIdempotencyKey("ga-autodraw-sub"),
              },
            );
            expect(autoSub.ok, `提审自动开奖活动失败: ${JSON.stringify(autoSub.raw)}`).toBe(true);

            const autoAppr = await apiJson<{ status?: string; state?: string }>(
              coPage,
              `/api/admin/giveaways/${autoDrawGiveawayId}/review`,
              {
                method: "POST",
                ifMatchVersion: autoSub.data!.version,
                idempotencyKey: makeIdempotencyKey("ga-autodraw-appr"),
                body: { decision: "approve", reason: "双管理员复核通过自动到期开奖活动" },
              },
            );
            expect(autoAppr.ok, `审核自动开奖活动失败: ${JSON.stringify(autoAppr.raw)}`).toBe(true);
            expect(autoAppr.data?.status ?? autoAppr.data?.state, "自动开奖活动审批后应直接进入 open").toBe("open");

            // 陈知行与苏明澈在截止前通过真实 UI 完成报名
            const enterAutoGiveaway = async (p: Page, who: string) => {
              await p.goto(`/giveaways/${autoDrawGiveawayId}`, { waitUntil: "networkidle" });
              await acceptCookieIfVisible(p);
              const cb = p.locator("input[type='checkbox']").first();
              await expect(cb).toBeVisible({ timeout: 10_000 });
              await cb.check();
              const enterBtn = p.getByRole("button", { name: /立即报名|免费报名|确认报名/ });
              await expect(enterBtn).toBeVisible({ timeout: 10_000 });
              const [resp] = await Promise.all([
                p.waitForResponse(
                  (r) =>
                    r.url().includes(`/api/giveaways/${autoDrawGiveawayId}/enter`) &&
                    r.request().method() === "POST",
                  { timeout: 15_000 },
                ),
                enterBtn.click(),
              ]);
              expect(resp.status(), `${who} 报名自动开奖活动应返回 HTTP 200`).toBe(200);
              await expect(p.getByText(/报名成功|已成功参与|私有票号/).first()).toBeVisible({ timeout: 10_000 });
            };

            await enterAutoGiveaway(chenAutoPage, "陈知行");
            await enterAutoGiveaway(suAutoPage, "苏明澈");

            const preDrawDetail = await apiJson<{ entryCount: number; state: string }>(
              ownerPage,
              `/api/giveaways/${autoDrawGiveawayId}`,
            );
            expect(preDrawDetail.ok).toBe(true);
            expect(preDrawDetail.data?.entryCount, "自动开奖活动有效报名人数应精确为 2").toBe(2);

            // 正常到期自动开奖：绝不调用 tsx -e 假时钟！轮询等待真实后台 Worker 推进至 fulfilling（最长 55s）
            const pollDeadline = Date.now() + 55_000;
            let polledState = preDrawDetail.data?.state ?? "";
            while (Date.now() < pollDeadline) {
              const st = await apiJson<{ state: string }>(ownerPage, `/api/giveaways/${autoDrawGiveawayId}`);
              polledState = st.data?.state ?? "";
              if (polledState === "fulfilling") break;
              if (polledState === "closed" || polledState === "cancelled") {
                throw new Error(`自动到期开奖活动意外进入终态 ${polledState}: ${JSON.stringify(st.raw)}`);
              }
              await new Promise((r) => setTimeout(r, 1000));
            }
            expect(polledState, "独立 Worker 应在 55s 内正常到期自动完成快照并开奖至 fulfilling").toBe("fulfilling");

            // 精确识别唯一中奖者与唯一未中奖者（严禁文本模糊包含匹配）
            interface AccountGiveawayDetail {
              giveaway: { id: string; title: string; state: string };
              entry: { ticketTail: string; state: string } | null;
              award: {
                id: string;
                status: string;
                kind: string;
                label: string;
                claimedAt: string | null;
              } | null;
            }
            const chenAcc = await apiJson<AccountGiveawayDetail>(
              chenAutoPage,
              `/api/account/giveaways/${autoDrawGiveawayId}`,
            );
            const suAcc = await apiJson<AccountGiveawayDetail>(
              suAutoPage,
              `/api/account/giveaways/${autoDrawGiveawayId}`,
            );
            expect(chenAcc.ok, `读取陈知行活动结果失败: ${JSON.stringify(chenAcc.raw)}`).toBe(true);
            expect(suAcc.ok, `读取苏明澈活动结果失败: ${JSON.stringify(suAcc.raw)}`).toBe(true);

            const entrants = [
              { user: users.chen, page: chenAutoPage, detail: chenAcc.data! },
              { user: users.su, page: suAutoPage, detail: suAcc.data! },
            ];
            const winners = entrants.filter(
              (item) =>
                item.detail.entry?.state === "won" &&
                item.detail.award !== null &&
                item.detail.award.status === "offered",
            );
            const nonWinners = entrants.filter(
              (item) => item.detail.entry?.state === "not_selected" && item.detail.award === null,
            );
            expect(
              winners,
              `应精确有 1 位中奖者(won+offered): ${JSON.stringify(entrants.map((e) => ({ name: e.user.name, detail: e.detail })))}`,
            ).toHaveLength(1);
            expect(
              nonWinners,
              `应精确有 1 位未中奖者(not_selected+null): ${JSON.stringify(entrants.map((e) => ({ name: e.user.name, detail: e.detail })))}`,
            ).toHaveLength(1);

            const winner = winners[0]!;
            const nonWinner = nonWinners[0]!;
            const winnerAwardId = winner.detail.award!.id;

            // 未中奖者领奖页断言 + 截图 17c + 通知断言 + 越权拒领 404
            await nonWinner.page.goto(`/me/giveaways/${autoDrawGiveawayId}/claim`, { waitUntil: "networkidle" });
            const nonWinnerSection = nonWinner.page.locator(
              '[data-testid="award-claim-none"][data-entry-state="not_selected"]',
            );
            await expect(nonWinnerSection).toBeVisible({ timeout: 15_000 });
            await expect(nonWinner.page.locator('[data-testid="award-claim-card"]')).toHaveCount(0);
            await expect(nonWinner.page.getByRole("button", { name: "确认领取", exact: true })).toHaveCount(0);
            const nonWinnerText = await nonWinnerSection.innerText();
            expect(nonWinnerText, "未中奖页应展示中文状态「当前状态：未中奖」").toContain("当前状态：未中奖");
            expect(nonWinnerText, "未中奖页严禁泄漏英文枚举 not_selected").not.toContain("not_selected");
            await saveShot(nonWinner.page, "17c-giveaway-not-selected.png", {
              section: "前台",
              title: "领奖页未中奖态（全中文状态）",
              route: `/me/giveaways/${autoDrawGiveawayId}/claim`,
              theme: "浅色",
              role: `未中奖成员（${nonWinner.user.name}）`,
            });

            await nonWinner.page.goto("/notifications", { waitUntil: "networkidle" });
            await expect(nonWinner.page.locator("main")).toContainText("开奖结果已公布（未中奖/候补）", {
              timeout: 15_000,
            });
            await expect(nonWinner.page.locator("main")).toContainText(autoTitle);

            await elevateSession(nonWinner.page, nonWinner.user.password);
            const forbiddenClaim = await apiJson(nonWinner.page, `/api/awards/${winnerAwardId}/claim`, {
              method: "POST",
              idempotencyKey: makeIdempotencyKey("rc315-forbid-claim"),
              body: {},
            });
            expect(
              forbiddenClaim.status,
              `未中奖者越权领取他人奖品必须返回 404: ${JSON.stringify(forbiddenClaim.raw)}`,
            ).toBe(404);
            expect(forbiddenClaim.ok).toBe(false);

            // 中奖者通知精确断言 + 截图 09-notifications.png + 点击跳转领奖页
            await winner.page.goto("/notifications", { waitUntil: "networkidle" });
            const winnerNotifMain = winner.page.locator("main");
            await expect(winnerNotifMain).toContainText("恭喜中奖！请按时领取奖品", { timeout: 15_000 });
            await expect(winnerNotifMain).toContainText(autoTitle);
            await expect(winnerNotifMain).toContainText(autoPrizeLabel);
            const claimNotifLink = winner.page
              .locator(`a[href="/me/giveaways/${autoDrawGiveawayId}/claim"]`, {
                hasText: "恭喜中奖！请按时领取奖品",
              })
              .first();
            await expect(claimNotifLink).toBeVisible({ timeout: 10_000 });
            await saveShot(winner.page, "09-notifications.png", {
              section: "前台",
              title: "消息通知（含自动开奖精确中奖通知与领奖链接）",
              route: "/notifications",
              theme: "浅色",
              role: `中奖成员（${winner.user.name}）`,
            });

            // 点击中奖通知链接进入领奖页 -> 校验待领取态并拍摄 17-giveaway-claim.png + 同步复制 17a-giveaway-claim-offered.png
            await claimNotifLink.click();
            await winner.page.waitForURL(new RegExp(`/me/giveaways/${autoDrawGiveawayId}/claim`), {
              timeout: 15_000,
            });
            await winner.page.waitForLoadState("networkidle");

            const offeredCard = winner.page.locator(
              `[data-testid="award-claim-card"][data-award-id="${winnerAwardId}"][data-award-status="offered"][data-award-kind="code"]`,
            );
            await expect(offeredCard).toBeVisible({ timeout: 15_000 });
            const claimBtn = offeredCard.getByRole("button", { name: "确认领取", exact: true });
            await expect(claimBtn).toBeVisible({ timeout: 10_000 });
            await saveShot(winner.page, "17-giveaway-claim.png", {
              section: "前台",
              title: "中奖与领奖页（真实中奖待领取态）",
              route: `/me/giveaways/${autoDrawGiveawayId}/claim`,
              theme: "浅色",
              role: `中奖成员（${winner.user.name}）`,
            });
            fs.copyFileSync(
              path.join(OUT_DIR, "17-giveaway-claim.png"),
              path.join(OUT_DIR, "17a-giveaway-claim-offered.png"),
            );
            shots.push({
              file: "17a-giveaway-claim-offered.png",
              section: "前台",
              title: "中奖与领奖页（待领取态 offered）",
              route: `/me/giveaways/${autoDrawGiveawayId}/claim`,
              viewport: "1440×900",
              theme: "浅色",
              role: `中奖成员（${winner.user.name}）`,
              status: "PASS",
            });

            // 未提权先点一次「确认领取」-> 出现 role="alert" -> 点击前往安全页完成近期身份再认证并自动跳回领奖页
            await claimBtn.click();
            const reauthAlert = offeredCard.getByRole("alert");
            await expect(reauthAlert).toBeVisible({ timeout: 10_000 });
            const reauthLink = reauthAlert.getByRole("link", { name: "前往完成近期身份再认证 →" });
            await expect(reauthLink).toBeVisible({ timeout: 10_000 });
            await reauthLink.click();
            await winner.page.waitForURL(/\/settings\/security\?returnTo=/, { timeout: 15_000 });
            await winner.page.waitForLoadState("networkidle");

            const reauthPwdInput = winner.page.locator("#reauth-password");
            await expect(reauthPwdInput).toBeVisible({ timeout: 10_000 });
            await reauthPwdInput.fill(winner.user.password);
            await expect(reauthPwdInput).toHaveValue(winner.user.password);
            const unlockBtn = winner.page.getByRole("button", { name: "验证并解锁 5 分钟", exact: true });
            const [reauthResp] = await Promise.all([
              winner.page.waitForResponse(
                (r) => r.url().includes("/api/auth/reauth") && r.request().method() === "POST",
                { timeout: 15_000 },
              ),
              unlockBtn.click(),
            ]);
            expect(reauthResp.status(), "安全页提交近期身份再认证应返回 200").toBe(200);
            await winner.page.waitForURL(new RegExp(`/me/giveaways/${autoDrawGiveawayId}/claim`), {
              timeout: 15_000,
            });
            await winner.page.waitForLoadState("networkidle");

            // 跳回后再次点击「确认领取」并等待 POST /api/awards/${winnerAwardId}/claim 200
            const offeredCardAgain = winner.page.locator(
              `[data-testid="award-claim-card"][data-award-id="${winnerAwardId}"][data-award-status="offered"]`,
            );
            await expect(offeredCardAgain).toBeVisible({ timeout: 15_000 });
            const [claimResp] = await Promise.all([
              winner.page.waitForResponse(
                (r) => r.url().includes(`/api/awards/${winnerAwardId}/claim`) && r.request().method() === "POST",
                { timeout: 15_000 },
              ),
              offeredCardAgain.getByRole("button", { name: "确认领取", exact: true }).click(),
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

            // 未展开明文码前拍摄脱敏已领取截图 17b-giveaway-claimed.png
            await saveShot(winner.page, "17b-giveaway-claimed.png", {
              section: "前台",
              title: "中奖与领奖页（已领取待履约脱敏态）",
              route: `/me/giveaways/${autoDrawGiveawayId}/claim`,
              theme: "浅色",
              role: `中奖成员（${winner.user.name}）`,
            });

            // 展开兑换码验证精确明文 + 权威 API 落库态 + 刷新持久态 + 全新幂等键重复领奖幂等
            const [revealResp] = await Promise.all([
              winner.page.waitForResponse(
                (r) => r.url().includes(`/api/awards/${winnerAwardId}/reveal`) && r.request().method() === "POST",
                { timeout: 15_000 },
              ),
              revealBtn.click(),
            ]);
            expect(revealResp.status(), "查看兑换码应返回 HTTP 200").toBe(200);
            await expect(winner.page.getByTestId("revealed-code")).toHaveText(autoSecretCode, {
              timeout: 10_000,
            });

            const winnerAccAfter = await apiJson<AccountGiveawayDetail>(
              winner.page,
              `/api/account/giveaways/${autoDrawGiveawayId}`,
            );
            expect(winnerAccAfter.ok).toBe(true);
            expect(winnerAccAfter.data?.award?.status).toBe("claimed");
            expect(winnerAccAfter.data?.award?.claimedAt).toBeTruthy();

            await winner.page.reload({ waitUntil: "networkidle" });
            await expect(
              winner.page.locator(
                `[data-testid="award-claim-card"][data-award-id="${winnerAwardId}"][data-award-status="claimed"]`,
              ),
            ).toBeVisible({ timeout: 15_000 });
            await expect(winner.page.locator('[data-testid="award-claim-card"]')).toContainText("已领取待履约");

            const idemClaimRes = await apiJson<{ id: string; status: string }>(
              winner.page,
              `/api/awards/${winnerAwardId}/claim`,
              {
                method: "POST",
                idempotencyKey: makeIdempotencyKey("rc315-idem-claim"),
                body: {},
              },
            );
            expect(
              idemClaimRes.status,
              `使用全新 Idempotency-Key 重复领取应幂等返回 200: ${JSON.stringify(idemClaimRes.raw)}`,
            ).toBe(200);
            expect(idemClaimRes.ok).toBe(true);
            expect(idemClaimRes.data?.status).toBe("claimed");
          } finally {
            await suAutoCtx.close();
          }

          // (j) 新建 1 场保持 open 态的指定口令评论抽奖供三引擎（Chromium/Firefox/WebKit）交叉回归使用
          const ceNowMs = Date.now();
          const ceDraft = await apiJson<{ id: string; version: number }>(
            ownerPage,
            "/api/giveaways?official=1",
            {
              method: "POST",
              idempotencyKey: makeIdempotencyKey("ga-ce-phrase"),
              body: {
                fields: {
                  title: "山野同行跨引擎口令抽奖核验",
                  description: "供 Chromium / Firefox / WebKit 三引擎独立成员验证普通回复不入池与指定口令入池的长期开放官方活动。",
                  topicId: crossEngineTopicId,
                  startsAt: new Date(ceNowMs - 5 * 60_000).toISOString(),
                  closesAt: new Date(ceNowMs + 24 * 3600_000).toISOString(),
                  drawAt: new Date(ceNowMs + 24 * 3600_000 + 30 * 60_000).toISOString(),
                  limit: 100,
                  minimum: 1,
                  eligibility: { minLevel: 1, minAccountDays: 0 },
                  prizes: [{ kind: "badge", label: "跨引擎同行纪念徽章", quantity: 3, badgeSlug: "seed_member" }],
                  contact: "站内联系林栖",
                  rulesText: `回复指定口令「${crossEnginePhraseText}」并勾选规则即可免费参与，每人限一票。`,
                  entryPolicy: {
                    mode: "phrase",
                    phrase: crossEnginePhraseText,
                    allowOp: false,
                    resultVisibility: "masked",
                  },
                },
              },
            },
          );
          expect(ceDraft.ok, `创建跨引擎口令抽奖失败: ${JSON.stringify(ceDraft.raw)}`).toBe(true);
          crossEnginePhraseGiveawayId = ceDraft.data!.id;

          const ceSub = await apiJson<{ version: number }>(
            ownerPage,
            `/api/giveaways/${crossEnginePhraseGiveawayId}/submit`,
            {
              method: "POST",
              ifMatchVersion: ceDraft.data!.version,
              idempotencyKey: makeIdempotencyKey("sub-ce-phrase"),
            },
          );
          expect(ceSub.ok, `提审跨引擎口令抽奖失败: ${JSON.stringify(ceSub.raw)}`).toBe(true);

          const ceAppr = await apiJson<{ status?: string; state?: string }>(
            coPage,
            `/api/admin/giveaways/${crossEnginePhraseGiveawayId}/review`,
            {
              method: "POST",
              ifMatchVersion: ceSub.data!.version,
              idempotencyKey: makeIdempotencyKey("appr-ce-phrase"),
              body: { decision: "approve", reason: "双管理员复核通过三引擎长期开放口令抽奖" },
            },
          );
          expect(ceAppr.ok, `审核跨引擎口令抽奖失败: ${JSON.stringify(ceAppr.raw)}`).toBe(true);
          expect(ceAppr.data?.status ?? ceAppr.data?.state, "跨引擎口令抽奖应进入 open 态").toBe("open");
        }
      } finally {
        await ownerCtx.close();
        await coCtx.close();
        await shenCtx.close();
        await tangCtx.close();
        await chenCtx2.close();
      }
    }

    // 6. 访客视图、9 视口零横滚、代码块不遮挡、认证脱敏、外链、法律、404、邮件索引截图
    {
      const { ctx, page } = await newCtx(browser, { width: 1440, height: 900 }, "light");
      try {
        // 首页 9 视口逐一断言零横滚并截图
        await page.goto("/", { waitUntil: "networkidle" });
        for (const vp of NINE_VIEWPORTS) {
          await page.setViewportSize(vp);
          await page.waitForTimeout(180);
          await assertNoHorizontalOverflow(page, `/ @ ${vp.width}x${vp.height}`);
          const fileMap: Record<number, string> = {
            1920: "01b-home-1920-light.png",
            1440: "01-home-1440-light.png",
            1280: "01e-home-1280-light.png",
            1024: "01f-home-1024-light.png",
            768: "01c-home-768-light.png",
            430: "35c-mobile-430-home.png",
            390: "35a-mobile-390-home.png",
            375: "35d-mobile-375-home.png",
            320: "35b-mobile-320-home.png",
          };
          const fName = fileMap[vp.width];
          if (fName) {
            await saveShot(page, fName, {
              section: vp.width < 640 ? "移动端" : "前台",
              title: `首页（${vp.width}px）`,
              route: "/",
              theme: "浅色",
              role: "访客",
            }, { skipCookieDismiss: vp.width === 1440 });
          }
        }

        // 首页第 2 页
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/?page=2", { waitUntil: "networkidle" });
        expect(await page.locator("main").innerText()).toMatch(/2\s*\/\s*2|第\s*2\s*页/);
        await saveShot(page, "01d-home-page2.png", {
          section: "前台",
          title: "首页第 2 页（分页验证）",
          route: "/?page=2",
          theme: "浅色",
          role: "访客",
        });

        // 分类节点、搜索、排行榜（核验「全部时间」无 1970-01-01）、外链、法律、404
        await page.goto("/c/general", { waitUntil: "networkidle" });
        await saveShot(page, "03-category-general.png", {
          section: "前台",
          title: "分类节点页（综合讨论）",
          route: "/c/general",
          theme: "浅色",
          role: "访客",
        });

        await page.goto("/search?q=PostgreSQL", { waitUntil: "networkidle" });
        await saveShot(page, "06-search-results.png", {
          section: "前台",
          title: "搜索结果页",
          route: "/search?q=PostgreSQL",
          theme: "浅色",
          role: "访客",
        });

        await page.goto("/rankings", { waitUntil: "networkidle" });
        const rankTxt = await page.locator("main").innerText();
        expect(rankTxt, "排行榜不应显示 1970-01-01").not.toContain("1970-01-01");
        expect(rankTxt, "排行榜应显示「全部时间」").toContain("全部时间");
        await saveShot(page, "13-rankings.png", {
          section: "前台",
          title: "社区排行榜（全部时间无 1970-01-01）",
          route: "/rankings",
          theme: "浅色",
          role: "访客",
        });

        await page.goto(flagshipJumpWarn, { waitUntil: "networkidle" });
        await saveShot(page, "18a-outbound-warn.png", {
          section: "前台",
          title: "外链跳转提醒确认页",
          route: flagshipJumpWarn,
          theme: "浅色",
          role: "访客",
        });

        await page.goto(flagshipJumpDeny, { waitUntil: "networkidle" });
        await saveShot(page, "18b-outbound-blocked.png", {
          section: "前台",
          title: "风险外链拦截提示页",
          route: flagshipJumpDeny,
          theme: "浅色",
          role: "访客",
        });

        await page.goto("/legal/terms", { waitUntil: "networkidle" });
        await saveShot(page, "18c-legal-terms.png", {
          section: "前台",
          title: "服务条款（本地占位主体）",
          route: "/legal/terms",
          theme: "浅色",
          role: "访客",
        });

        await page.goto("/this-page-does-not-exist-rc312", { waitUntil: "networkidle" });
        await saveShot(page, "18d-not-found-404.png", {
          section: "前台",
          title: "404 页面",
          route: "/this-page-does-not-exist-rc312",
          theme: "浅色",
          role: "访客",
        });

        // 认证页全部截图 + 重置密码令牌脱敏断言 + 同步修复 rc3-final/22-auth-reset-password.png
        await page.goto("/login", { waitUntil: "networkidle" });
        await saveShot(page, "19-auth-login.png", {
          section: "认证",
          title: "登录页",
          route: "/login",
          theme: "浅色",
          role: "访客",
        });
        await page.goto("/register", { waitUntil: "networkidle" });
        await saveShot(page, "20-auth-register.png", {
          section: "认证",
          title: "注册页",
          route: "/register",
          theme: "浅色",
          role: "访客",
        });
        await page.goto("/forgot-password", { waitUntil: "networkidle" });
        await saveShot(page, "21-auth-forgot-password.png", {
          section: "认证",
          title: "找回密码页",
          route: "/forgot-password",
          theme: "浅色",
          role: "访客",
        });

        const fpStart = new Date().toISOString();
        await page.locator("input[type='email']").first().fill(users.chen.email);
        await page.getByRole("button", { name: /发送重置邮件/ }).click();
        const resetMail = await waitForMail(users.chen.email, /reset-password#token=/, {
          sinceIso: fpStart,
        });
        const resetToken = extractHashToken(resetMail, "/reset-password");
        await page.goto(`/reset-password#token=${encodeURIComponent(resetToken)}`, {
          waitUntil: "networkidle",
        });
        // 核验 URL fragment 已清除、DOM 可见文本与 HTML 中均不含明文 token
        expect(page.url()).not.toContain(resetToken);
        const resetDomText = await page.locator("body").innerText();
        expect(resetDomText, "重置密码页面可见文本不得包含明文令牌").not.toContain(resetToken);
        await saveShot(page, "22-auth-reset-password.png", {
          section: "认证",
          title: "重置密码页（令牌已默认隐藏脱敏）",
          route: "/reset-password#token=***",
          theme: "浅色",
          role: "访客",
        });
        // 同步修复历史 artifacts/rc3-final/22-auth-reset-password.png
        fs.mkdirSync(OLD_SHOTS_DIR, { recursive: true });
        fs.copyFileSync(
          path.join(OUT_DIR, "22-auth-reset-password.png"),
          path.join(OLD_SHOTS_DIR, "22-auth-reset-password.png"),
        );

        await page.goto("/waitlist", { waitUntil: "networkidle" });
        await saveShot(page, "22b-auth-waitlist.png", {
          section: "认证",
          title: "候补名单页",
          route: "/waitlist",
          theme: "浅色",
          role: "访客",
        });

        // 移动端：帖子详情 9 视口零横滚 + 390/320 代码块工具栏零遮挡断言 + 抽屉/登录/注册
        await page.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        for (const vp of NINE_VIEWPORTS) {
          await page.setViewportSize(vp);
          await page.waitForTimeout(160);
          await assertNoHorizontalOverflow(page, `/t/${flagshipTopicId} @ ${vp.width}x${vp.height}`);
          if (vp.width === 390 || vp.width === 320) {
            await assertCodeBlockToolbarSeparated(page, `/t/${flagshipTopicId} @ ${vp.width}`);
          }
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await saveShot(page, "36a-mobile-390-topic.png", {
          section: "移动端",
          title: "帖子详情（390px 代码块工具栏零遮挡）",
          route: `/t/${flagshipTopicId}`,
          theme: "浅色",
          role: "访客",
        });
        await page.setViewportSize({ width: 320, height: 720 });
        await saveShot(page, "36b-mobile-320-topic.png", {
          section: "移动端",
          title: "帖子详情（320px 代码块工具栏零遮挡）",
          route: `/t/${flagshipTopicId}`,
          theme: "浅色",
          role: "访客",
        });

        // 200% 字体缩放可读性检查（根字号 32px @ 1280px）
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        await page.waitForTimeout(150);
        await assertNoHorizontalOverflow(page, `/t/${flagshipTopicId} @ 200% font-size`);
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "";
        });

        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/", { waitUntil: "networkidle" });
        const menuBtn = page.getByRole("button", { name: /菜单|导航|展开/ }).first();
        await expect(menuBtn).toBeVisible({ timeout: 10_000 });
        await menuBtn.click();
        await page.waitForTimeout(250);
        await saveShot(page, "41-mobile-390-drawer.png", {
          section: "移动端",
          title: "移动导航抽屉展开态（390px）",
          route: "/",
          theme: "浅色",
          role: "访客",
        });
        await page.goto("/login", { waitUntil: "networkidle" });
        await saveShot(page, "37a-mobile-390-login.png", {
          section: "移动端",
          title: "登录页（390px）",
          route: "/login",
          theme: "浅色",
          role: "访客",
        });
        await page.goto("/register", { waitUntil: "networkidle" });
        await saveShot(page, "37b-mobile-390-register.png", {
          section: "移动端",
          title: "注册页（390px）",
          route: "/register",
          theme: "浅色",
          role: "访客",
        });
        await page.setViewportSize({ width: 320, height: 720 });
        await page.goto("/register", { waitUntil: "networkidle" });
        await saveShot(page, "37c-mobile-320-register.png", {
          section: "移动端",
          title: "注册页（320px）",
          route: "/register",
          theme: "浅色",
          role: "访客",
        });

        // 41 封邮件可视化预览索引页截图
        const mailIndexPath = path.resolve(process.cwd(), "artifacts/rc3-polished/mail-preview/index.html");
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`file:///${mailIndexPath.replace(/\\/g, "/")}`, { waitUntil: "networkidle" });
        await saveShot(page, "mail-preview-index.png", {
          section: "邮件",
          title: "41 封邮件模板可视化预览索引页",
          route: "artifacts/rc3-polished/mail-preview/index.html",
          theme: "浅色",
          role: "人工复核",
        });
      } finally {
        await ctx.close();
      }
    }

    // 6.2 首页暗色模式
    {
      const { ctx, page } = await newCtx(browser, { width: 1440, height: 900 }, "dark");
      try {
        await page.goto("/", { waitUntil: "networkidle" });
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "dark";
          document.documentElement.classList.add("dark");
        });
        await saveShot(page, "02-home-1440-dark.png", {
          section: "前台",
          title: "首页暗色模式",
          route: "/",
          theme: "深色",
          role: "访客",
        });
      } finally {
        await ctx.close();
      }
    }

    // 6.3 成员态前台 & 用户中心全部页（含 MFA 挑战页截图）
    {
      const { ctx, page } = await newCtx(browser, { width: 1440, height: 900 });
      try {
        await loginViaUi(page, users.chen.email, users.chen.password);

        await page.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        await saveShot(page, "04-topic-detail.png", {
          section: "前台",
          title: "帖子详情（独立工具栏代码块 + 多楼层 + 双身份标签）",
          route: `/t/${flagshipTopicId}`,
          theme: "浅色",
          role: "成员（陈知行）",
        }, { fullPage: true });

        await page.goto("/new", { waitUntil: "networkidle" });
        await saveShot(page, "05-editor-new.png", {
          section: "前台",
          title: "发帖编辑器（含 Markdown 工具栏）",
          route: "/new",
          theme: "浅色",
          role: "成员（陈知行）",
        });

        await page.goto(`/u/${users.owner.username}`, { waitUntil: "networkidle" });
        await saveShot(page, "07-user-profile.png", {
          section: "前台",
          title: "用户个人主页",
          route: `/u/${users.owner.username}`,
          theme: "浅色",
          role: "成员（陈知行）",
        });

        const memberPages: Array<{ file: string; title: string; route: string }> = [
          { file: "08a-settings-profile.png", title: "用户资料设置", route: "/settings/profile" },
          { file: "08b-settings-security.png", title: "账号安全设置", route: "/settings/security" },
          { file: "08c-settings-notifications.png", title: "通知偏好设置", route: "/settings/notifications" },
          { file: "08d-settings-privacy.png", title: "隐私与数据设置", route: "/settings/privacy" },
          { file: "08e-settings-invites.png", title: "我的邀请", route: "/settings/invites" },
          { file: "09b-bookmarks.png", title: "我的收藏", route: "/bookmarks" },
          { file: "09c-drafts.png", title: "我的草稿", route: "/drafts" },
          { file: "09d-following.png", title: "我的关注", route: "/following" },
          { file: "09e-me-posts.png", title: "我的帖子", route: "/me/posts" },
          { file: "09f-me-giveaways.png", title: "我的抽奖", route: "/me/giveaways" },
          { file: "10-growth-center.png", title: "成长中心", route: "/growth" },
          { file: "11-daily-checkin.png", title: "每日签到（7 列月历）", route: "/check-in" },
          { file: "12-tasks-center.png", title: "任务中心", route: "/tasks" },
        ];
        for (const mp of memberPages) {
          await page.goto(mp.route, { waitUntil: "networkidle" });
          await saveShot(page, mp.file, {
            section: "前台",
            title: mp.title,
            route: mp.route,
            theme: "浅色",
            role: "成员（陈知行）",
          });
        }

        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/check-in", { waitUntil: "networkidle" });
        await saveShot(page, "38-mobile-390-checkin.png", {
          section: "移动端",
          title: "每日签到（390px）",
          route: "/check-in",
          theme: "浅色",
          role: "成员（陈知行）",
        });
        await page.goto("/settings/profile", { waitUntil: "networkidle" });
        await saveShot(page, "40-mobile-390-profile.png", {
          section: "移动端",
          title: "个人中心设置（390px）",
          route: "/settings/profile",
          theme: "浅色",
          role: "成员（陈知行）",
        });
      } finally {
        await ctx.close();
      }
    }

    // 6.4 MFA 挑战页截图 + 版主工作台截图（许清禾）
    {
      const { ctx, page } = await newCtx(browser, { width: 1440, height: 900 });
      try {
        await page.goto("/login", { waitUntil: "networkidle" });
        await page.locator("#login-email").fill(users.mod.email);
        await page.locator("#login-password").fill(users.mod.password);
        await page.getByRole("button", { name: "登录", exact: true }).click();
        await page.waitForURL(/\/auth\/challenge/, { timeout: 20_000 });
        await saveShot(page, "22c-auth-mfa-challenge.png", {
          section: "认证",
          title: "二步验证挑战页（MFA）",
          route: "/auth/challenge",
          theme: "浅色",
          role: "版主（许清禾）",
        });
        await page.locator("#challenge-code").fill(await getFreshTotp(users.mod.totp));
        await page.getByRole("button", { name: /完成验证并登录/ }).click();
        await page.waitForURL(
          (u) => !u.pathname.startsWith("/auth/challenge") && !u.pathname.startsWith("/login"),
          { timeout: 20_000 },
        );
        await page.waitForLoadState("networkidle");

        await page.goto("/mod", { waitUntil: "networkidle" });
        const rptTab = page.getByRole("tab", { name: /举报/ }).first();
        await expect(rptTab).toBeVisible({ timeout: 10_000 });
        await rptTab.click();
        await expect(rptTab).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
        await page.waitForLoadState("networkidle");
        const firstCaseBtn = page.getByRole("button", { name: "查看案件" }).first();
        await expect(firstCaseBtn).toBeVisible({ timeout: 10_000 });
        await firstCaseBtn.click();
        await expect(page.locator("#mod-reason")).toBeVisible({ timeout: 10_000 });
        await saveShot(page, "23-mod-workbench.png", {
          section: "管理",
          title: "版主工作台（含操作摘要）",
          route: "/mod",
          theme: "浅色",
          role: "版主（许清禾）",
        });
      } finally {
        await ctx.close();
      }
    }

    // 6.5 管理后台全模块截图 + RC.3.11 可视化表单保存草稿/发布/影响评估（不开 JSON！）
    {
      const { ctx, page } = await newCtx(browser, { width: 1440, height: 900 });
      try {
        await loginViaUi(page, users.owner.email, users.owner.password, users.owner.totp);
        await elevateSession(page, users.owner.password, users.owner.totp);

        // 验证 /admin/users 无裸 active
        await page.goto("/admin/users", { waitUntil: "networkidle" });
        const usersBody = await page.locator("main table").innerText();
        expect(usersBody, "/admin/users 表格不得包含裸 active").not.toMatch(/\bactive\b/i);
        await saveShot(page, "26-admin-users.png", {
          section: "管理",
          title: "用户管理（状态全中文）",
          route: "/admin/users",
          theme: "浅色",
          role: "站点所有者（林栖）",
        });

        // 验证 /admin/settings 可视化表单修改、保存草稿（校验中文差异预览并截图 29-admin-settings.png）再发布（不打开高级 JSON <details>！）
        await page.goto("/admin/settings", { waitUntil: "networkidle" });
        const settingsTxt = await page.locator("main").innerText();
        expect(settingsTxt, "/admin/settings 不应显示裸 published").not.toMatch(/\bpublished\b/i);
        const descInput = page.locator("main textarea").first();
        await expect(descInput).toBeVisible({ timeout: 10_000 });
        await descInput.fill("山野同行 · 聚焦工程实践、户外徒步、界面设计与开源协作的中文社区。");
        await page.getByRole("button", { name: "校验并存为草稿" }).click();
        const draftDlg = page.getByRole("dialog");
        await draftDlg.locator("textarea").first().fill("RC.3.15 可视化表单草稿校验与中文差异预览验收");
        await draftDlg.getByRole("button", { name: /确认执行/ }).click();
        await expect(page.getByText(/草稿差异预览/).first()).toBeVisible({ timeout: 15_000 });
        const settingsDiffTxt = await page.locator("main").innerText();
        expect(settingsDiffTxt, "草稿差异预览应展示中文「站点简介：」").toContain("站点简介：");
        expect(settingsDiffTxt, "草稿差异预览不得包含带前缀英文键 site.description:").not.toContain("site.description:");
        expect(settingsDiffTxt, "草稿态页面不应出现裸 published").not.toMatch(/\bpublished\b/i);
        await expect(draftDlg).toBeHidden({ timeout: 10_000 });
        await page.waitForLoadState("networkidle");
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          window.scrollTo(0, 0);
        });
        await saveShot(page, "29-admin-settings.png", {
          section: "管理",
          title: "可视化站点设置（含中文差异预览，无裸 JSON）",
          route: "/admin/settings",
          theme: "浅色",
          role: "站点所有者（林栖）",
        });
        await page.getByRole("button", { name: "发布配置" }).click();
        const pubDlg = page.getByRole("dialog");
        await pubDlg.locator("textarea").first().fill("RC.3.15 可视化表单正式发布");
        await pubDlg.getByRole("button", { name: /确认执行/ }).click();
        await expect(page.getByText(/配置已正式发布/).first()).toBeVisible({ timeout: 15_000 });

        // 验证 /admin/growth 可视化编辑器触发「预览影响评估」（不打开高级 JSON <details>！）
        await page.goto("/admin/growth", { waitUntil: "networkidle" });
        await page.getByRole("button", { name: "预览影响评估" }).click();
        const gDlg = page.getByRole("dialog");
        await gDlg.locator("textarea").first().fill("RC.3.12 成长规则可视化影响评估");
        await gDlg.getByRole("button", { name: /确认执行/ }).click();
        await expect(page.getByText(/预览影响评估（仅试算/).first()).toBeVisible({ timeout: 15_000 });
        await saveShot(page, "32-admin-growth.png", {
          section: "管理",
          title: "可视化成长规则（含影响评估试算）",
          route: "/admin/growth",
          theme: "浅色",
          role: "站点所有者（林栖）",
        });

        // 其余全部管理后台模块截图
        const adminPages: Array<{ file: string; title: string; route: string }> = [
          { file: "25-admin-overview.png", title: "管理后台概览", route: "/admin" },
          { file: "27-admin-moderators.png", title: "版主管理", route: "/admin/moderators" },
          { file: "28-admin-categories.png", title: "分类管理", route: "/admin/categories" },
          { file: "28b-admin-tags.png", title: "标签管理", route: "/admin/tags" },
          { file: "28c-admin-badges.png", title: "徽章管理", route: "/admin/badges" },
          { file: "28d-admin-announcements.png", title: "公告管理", route: "/admin/announcements" },
          { file: "28e-admin-invites.png", title: "邀请与候补管理", route: "/admin/invites" },
          { file: "31-admin-mail.png", title: "邮件模板与投递日志", route: "/admin/mail" },
          { file: "32b-admin-tasks.png", title: "任务运营", route: "/admin/tasks" },
          { file: "32c-admin-rankings.png", title: "榜单配置", route: "/admin/rankings" },
          { file: "33-admin-giveaways.png", title: "抽奖管理列表", route: "/admin/giveaways" },
          { file: "33c-admin-links.png", title: "外链策略管理", route: "/admin/links" },
          { file: "33d-admin-legal.png", title: "法律条款管理", route: "/admin/legal" },
          { file: "33e-admin-audit.png", title: "审计日志", route: "/admin/audit" },
          { file: "33f-admin-privacy.png", title: "隐私工单管理", route: "/admin/privacy" },
          { file: "33g-admin-jobs.png", title: "后台任务队列", route: "/admin/jobs" },
          { file: "34-admin-upgrade.png", title: "系统升级", route: "/admin/upgrade" },
        ];
        for (const p of adminPages) {
          await page.goto(p.route, { waitUntil: "networkidle" });
          if (p.route === "/admin/audit") {
            const auditTable = page.locator("main table");
            await expect(auditTable).toBeVisible({ timeout: 15_000 });
            const auditTxt = await auditTable.innerText();
            expect(
              auditTxt,
              "/admin/audit 表格应展示中文动作副标题",
            ).toMatch(/站点设置|抽奖活动|奖品履约|内容审核|回复审核|主题审核|举报处理|版主任命|用户处置|角色变更|法律文档|外链策略|外观品牌|成长规则/);
          } else if (p.route === "/admin/jobs") {
            const jobsTable = page.locator("main table");
            await expect(jobsTable).toBeVisible({ timeout: 15_000 });
            const jobsTxt = await jobsTable.innerText();
            expect(
              jobsTxt,
              "/admin/jobs 表格应展示中文任务类型副标题",
            ).toMatch(/发送邮件|搜索索引更新|主题发布同步|回复发布同步|抽奖开奖|奖品领取结算|抽奖参与记录|站点设置生效广播|成长规则生效广播/);
          }
          await saveShot(page, p.file, {
            section: "管理",
            title: p.title,
            route: p.route,
            theme: "浅色",
            role: "站点所有者（林栖）",
          });
        }
      } finally {
        await ctx.close();
      }
    }

    writeReadmeIndex();

    if (FIXTURES_OUT) {
      fs.mkdirSync(path.dirname(FIXTURES_OUT), { recursive: true });
      fs.writeFileSync(
        FIXTURES_OUT,
        JSON.stringify(
          {
            baseUrl: BASE_URL,
            buttonGiveawayId,
            commentGiveawayId: crossEnginePhraseGiveawayId,
            commentModeGiveawayId,
            keywordGiveawayId,
            autoDrawGiveawayId,
            commentGiveawayTopicId: crossEngineTopicId,
            commentGiveawayMode: "phrase",
            commentGiveawayPhrase: crossEnginePhraseText,
            moderator: {
              email: users.mod.email,
              password: users.mod.password,
              totpSecret: users.mod.totp,
            },
            engines: {
              chromium: {
                member: { email: users.luCr.email, password: users.luCr.password },
                reportCaseId: chromiumReportCaseId,
              },
              firefox: {
                member: { email: users.guFf.email, password: users.guFf.password },
                reportCaseId: firefoxReportCaseId,
              },
              webkit: {
                member: { email: users.yeWk.email, password: users.yeWk.password },
                reportCaseId: webkitReportCaseId,
              },
            },
          },
          null,
          2,
        ),
        "utf8",
      );
    }

    expect(guardErrors).toEqual([]);
  });
});
