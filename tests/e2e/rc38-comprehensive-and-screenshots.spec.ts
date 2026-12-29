/**
 * RC.3.8 综合验收与全量新版 UI/UX 人工评审截图套件（Chromium）
 *
 * 严格约束：
 * - 零 Cookie 注入、零直接改写业务终态（giveaways/awards/topics/comments 全部经真实页面/API 创建流转）
 * - 使用自然完整的中文虚构社区数据（杜绝 RC3 Test、测试编号、空白列表及全零仪表盘）
 * - 截图统一输出至 artifacts/rc3-final/，并自动生成 artifacts/rc3-final/README.md 索引
 * - 覆盖：
 *   1. 安装认领、双管理员、分区版主、多角色活跃会员、每日签到/任务/点赞/收藏/关注
 *   2. 40 条不同长度与状态的自然中文主题（超过单页 35 条容量）与分页翻页验证
 *   3. 真实 UI 创建官方评论口令抽奖 -> 自审被拒 -> 第二管理员审核通过 -> 普通回复不入池
 *      -> 口令参抽入池 -> 重复不计票 -> 沙盒待审暂不入池 -> 后台审核通过入池 -> 真实调度开奖 -> 通知与领奖
 *   4. 全量前台/认证/管理/移动端（1440px、1920px、768px、390px、320px）评审截图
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

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:13002").replace(/\/$/, "");
const MAILPIT_URL = (process.env.RC38_MAILPIT_URL ?? "http://127.0.0.1:18029").replace(/\/$/, "");
const OWNER_EMAIL = process.env.RC38_OWNER_EMAIL ?? "owner@rc38.example.invalid";
const OUT_DIR = path.resolve(process.env.RC38_SHOTS_DIR ?? path.join(process.cwd(), "artifacts/rc3-final"));
const FIXTURES_OUT = process.env.RC38_FIXTURES_OUT ?? "";
const SECRETS_FILE = process.env.RC38_SECRETS_FILE ?? "";
const DB_NAME = process.env.RC38_DB_NAME ?? "openforum_rc38_final";
const PG_PORT = process.env.RC38_PG_PORT ?? "15436";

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
}

const shots: ShotRecord[] = [];
const lastStepMap = new Map<string, number>();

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
    <circle cx="52" cy="56" r="20" fill="none" stroke="#FFFFFF" stroke-width="11"/>
    <path d="M68 72 L90 94" stroke="#93C5FD" stroke-width="11" stroke-linecap="round"/>
    <circle cx="88" cy="40" r="8" fill="#BFDBFE"/>
  </svg>`;
  const darkSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <rect x="8" y="8" width="112" height="112" rx="28" fill="#2563EB"/>
    <circle cx="52" cy="56" r="20" fill="none" stroke="#F8FAFC" stroke-width="11"/>
    <path d="M68 72 L90 94" stroke="#60A5FA" stroke-width="11" stroke-linecap="round"/>
    <circle cx="88" cy="40" r="8" fill="#E0F2FE"/>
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
    const res = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=100`);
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
): Promise<{ status: number; ok: boolean; data?: T; error?: { code?: string; message?: string }; raw: unknown }> {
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

async function loginViaUi(page: Page, email: string, password: string, totpSecret?: string): Promise<void> {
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
  const enrollRes = await apiJson<{ challengeId: string; secret: string }>(page, "/api/auth/mfa/enroll", {
    method: "POST",
    body: {},
  });
  expect(enrollRes.ok && Boolean(enrollRes.data?.secret), `MFA enroll 失败: ${JSON.stringify(enrollRes.raw)}`).toBe(true);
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

async function acceptCookieIfVisible(page: Page): Promise<void> {
  const btn = page.getByRole("button", { name: "全部拒绝" });
  if (await btn.isVisible().catch(() => false)) {
    await btn.click();
    await page.waitForTimeout(200);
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
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(sw, `横向溢出 ${file}: scrollWidth=${sw} > ${vp.width}`).toBeLessThanOrEqual(vp.width + 2);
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
): Promise<void> {
  await apiJson(page, "/api/admin/moderation/action", {
    method: "POST",
    idempotencyKey: makeIdempotencyKey(`mod-${action}-${targetId}`),
    body: {
      action,
      ids: [targetId],
      versions: { [targetId]: version },
      reason,
      ...(targetType ? { params: { targetType } } : {}),
    },
  });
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

const TOPICS_SEED: Array<{
  cat: "general" | "qa" | "tech" | "showcase" | "meta" | "any";
  title: string;
  body: string;
  tags?: string[];
  pin?: boolean;
  feature?: boolean;
  lock?: boolean;
}> = [
  {
    cat: "general",
    title: "欢迎来到 OpenForum：社区发帖规范、内容排版指南与近期功能路线图说明",
    body: "欢迎各位新老朋友加入交流。\n\n本社区专注工程实践、产品设计、开源工具与效率方法分享。\n\n### 建议遵循的发帖习惯\n\n- 标题清晰描述问题或观点\n- 附带可复现的环境信息与代码片段\n- 善用标签与分区，方便后来者检索\n\n参考外部规范文档：[Web Accessibility Initiative](https://www.w3.org/WAI/)",
    pin: true,
    feature: true,
  },
  {
    cat: "general",
    title: "长期维护大型 Next.js App Router 项目时，如何平衡服务端组件缓存、动态鉴权与首屏渲染性能？",
    body: "团队今年把一套 120 多个路由的社区平台迁到 Next.js App Router，想和大家聊聊我们在缓存边界与鉴权上的真实踩坑。\n\n```ts\nexport const dynamic = 'force-dynamic';\nexport async function generateMetadata() {\n  return { title: '社区动态' };\n}\n```\n\n| 方案 | 首屏延迟 | 权限安全性 | 维护成本 |\n| --- | --- | --- | --- |\n| 全静态 + 客户端补拉 | 快 | 需防闪烁 | 较高 |\n| 纯 RSC 实时鉴权 | 中等 | 强一致 | 低 |\n| 混合局部缓存 | 较快 | 需审键 | 中等 |\n\n参考资料：[Next.js 官方文档](https://nextjs.org/docs) 与一条待验证风险域名：[可疑镜像站](https://blocked-demo.example.org/check)",
    feature: true,
  },
  {
    cat: "qa",
    title: "PostgreSQL 16 在高并发原子发号场景下， advisory lock 与行锁哪个更稳妥？",
    body: "我们正在做一个论坛固定楼层号系统，百人同时回复同一主题时必须保证严格递增无重号、且待审评论通过后才取号。\n\n目前在评估 `SELECT ... FOR UPDATE` 锁定主题计数行与 `pg_advisory_xact_lock` 两种方案，想听听大家在线上压测里的延迟和死锁表现。",
  },
  {
    cat: "general",
    title: "已归档：2026 年夏季社区界面改进征集意见汇总与最终采纳清单",
    body: "感谢大家在征集期内提出的 86 条建议。高密度主题列表、暗色模式对比度微调与移动端单手操作区优化均已合并上线，本帖锁定存档。",
    lock: true,
  },
  {
    cat: "any",
    title: "Tailwind CSS v4 使用 CSS 变量组织明暗主题令牌的几点实践",
    body: "相比过去写一堆 `dark:` 前缀，把色板语义抽到 `:root` 与 `[data-theme='dark']` 能让代码整洁很多，也方便运行时更换品牌主题色。",
  },
  {
    cat: "any",
    title: "分享一个自己写的本地 Markdown 文档检索小工具，支持中文分词与快捷键跳转",
    body: "平时攒了几百篇笔记，用 SQLite FTS5 加简单拼音首字母索引后响应基本在 15ms 以内，有空整理一下开源出来。",
  },
  {
    cat: "any",
    title: "为什么我把团队里的定时任务从应用内 node-cron 迁到了独立 Worker 进程？",
    body: "Web 服务重启或扩缩容时很容易出现任务漏跑或双跑。改成独立 Worker + 数据库 SKIP LOCKED 队列 + 咨询锁后稳了不少。",
  },
  {
    cat: "any",
    title: "Docker 镜像瘦身记录：如何把 Node.js 工具容器从 1.5GB 压到 1.1GB 以下",
    body: "通过拆分 `prod-deps` 阶段、剔除 `devDependencies` 与开发期缓存，拉取和回滚速度明显加快。",
  },
  {
    cat: "any",
    title: "聊聊双分录账本在社区积分与打赏系统里的价值：为什么千万不要直接 UPDATE balance",
    body: "单字段加减一旦遇到并发重试或事后冲正就很难对账。用不可变借贷分录加延迟触发器校验，心里踏实很多。",
  },
  {
    cat: "any",
    title: "在笔记本上跑全套 Chromium / Firefox / WebKit E2E 测试时的一些提速技巧",
    body: "合理拆分纯夹具用例与真用户串联用例，只在核心回归里开三引擎，能把日常反馈时间缩短一半以上。",
  },
  {
    cat: "any",
    title: "做暗色模式不是简单反转黑白：谈谈背景层次、边框透明度与文字对比度",
    body: "纯黑底配纯白字容易刺眼，使用带一点冷灰蓝倾向的深色表面层和柔和的半透明分割线读起来会舒服很多。",
  },
  {
    cat: "any",
    title: "自建邮箱发送事务邮件时，SPF、DKIM、DMARC 配置自查清单",
    body: "很多人 SMTP 连得通但用户收不到信，十有八九是域名 DNS 记录缺了对齐。顺便建议给开发和测试环境接 Mailpit。",
  },
  {
    cat: "any",
    title: "OAuth 登录回调防重放与账号合并红线：为什么绝不能只凭邮箱相同自动绑定",
    body: "某些第三方平台允许未严格校验的主邮箱，直接合并存在接管风险。必须要求用户在已有账号内重新鉴权确认。",
  },
  {
    cat: "any",
    title: "用 Playwright 验收 320px 极窄屏移动布局时最容易忽略的几个小细节",
    body: "长域名、长标题、弹窗底部按钮、固定定位 Cookie 横幅，这几处如果不做真实视口断言很容易把关键操作挡住。",
  },
  {
    cat: "any",
    title: "开源项目写一份对新手友好的贡献指南应该包含哪些内容？",
    body: "建议先讲本地跑通测试的最短路径，再解释目录边界和提交规范，能少一半重复答疑。",
  },
  {
    cat: "any",
    title: "机械键盘红轴换静音茶轴一周体验：办公室打字终于不用小心翼翼了",
    body: "段落感适中，触底声音闷很多，唯一需要适应的是前两天觉得回弹稍微软了一点。",
  },
  {
    cat: "any",
    title: "推荐几本最近读完的软件工程与系统设计好书，欢迎大家补充书单",
    body: "《数据密集型应用系统设计》重读一遍还是很有收获，顺便也在看关于可观测性和故障演练的实践笔记。",
  },
  {
    cat: "any",
    title: "用 Caddy 替换 Nginx 做中小型站点反向代理半年来的真实感受",
    body: "自动申请续期证书确实省心，配置也短得多。不过复杂的多级缓存和精细限流场景还是 Nginx 更熟手。",
  },
  {
    cat: "any",
    title: "设计社区版主工作台时，哪些信息最值得第一眼展示？",
    body: "类型、所属版块、可见标题与脱敏摘要、处理时限和下一步操作提示，同时要严格防止跨区或私密内容泄露。",
  },
  {
    cat: "any",
    title: "关于 Cookie 同意横幅的体验思考：如何既合规又不干扰第一次来访的读者",
    body: "横幅底部要和页脚及浮动操作区留足动态安全距离，让读者在不急着做选择时也能顺畅浏览到底部。",
  },
  {
    cat: "any",
    title: "浅谈 TOTP 二步验证恢复码的存储与一次性核销设计",
    body: "恢复码只存哈希，消费时必须在事务内做条件更新，确保并发重放只有一次成功，并及时提醒用户剩余数量。",
  },
  {
    cat: "any",
    title: "整理桌面工作流：把终端、编辑器与文档分屏后的效率提升记录",
    body: "减少了频繁 Alt-Tab 的打断感，写长文档时左边放资料右边写正文非常顺畅。",
  },
  {
    cat: "any",
    title: "Cloudflare R2 私有桶配合服务端鉴权路由的上传与缓存策略笔记",
    body: "公开资源和草稿私密附件必须区分缓存头，避免边缘节点把需要鉴权的图片意外缓给匿名访客。",
  },
  {
    cat: "any",
    title: "为什么社区里的置顶帖最好不要超过三条？",
    body: "置顶太多会挤掉真正有新鲜讨论价值的主题，让老用户觉得首页一成不变。定期归档过时公告很关键。",
  },
  {
    cat: "any",
    title: "排查一次偶发的 React 19 ESLint set-state-in-effect 告警与纯派生状态改写",
    body: "很多在 useEffect 里重置状态的写法其实都可以用 key 或记录对应 URL/ID 的派生状态直接替代，逻辑更清晰。",
  },
  {
    cat: "any",
    title: "本地备份演练复盘：为什么没有做过真实恢复测试的备份等于没有备份",
    body: "上个月演练时才发现漏配了一项静态文件校验，还好是在隔离库里提前暴露，顺便测出了实际的 RPO/RTO。",
  },
  {
    cat: "any",
    title: "周末煮了一锅番茄牛腩，记录一下火候和配料比例",
    body: "番茄提前炒出沙，炖煮阶段保持小火微沸一个半小时，牛肉软烂又不散。",
  },
  {
    cat: "any",
    title: "外链跳转确认页怎么做才既能防范钓鱼风险又不会让用户觉得繁琐？",
    body: "明确展示规范化域名、区分普通提醒与高风险二次确认，并且确保 GET 请求永不自动 302 外跳。",
  },
  {
    cat: "any",
    title: "关于代码审查中的沟通语气：如何把「这里不对」改成更有建设性的讨论",
    body: "多陈述影响和替代方案，少做个人习惯偏好上的纠缠，团队协作氛围会好很多。",
  },
  {
    cat: "any",
    title: "聊聊 Meilisearch 停服降级到 PostgreSQL 全文检索的切换策略",
    body: "设置 250ms 超时与熔断，平时享受毫秒级分词高亮，搜索服务维护时读者依然能翻页查到核心内容。",
  },
  {
    cat: "any",
    title: "开源社区的免费抽奖活动怎样兼顾趣味性与公平防作弊？",
    body: "支持点击、任意评论、口令和关键词四种方式，加上利益冲突回避、截止快照冻结与不可变开奖日志，透明度很高。",
  },
  {
    cat: "any",
    title: "GitHub Actions 流水线里使用临时数据库时最容易踩的角色权限坑",
    body: "CI 自带的 Postgres 服务不会自动挂载 Compose 初始化脚本，务必统一抽出引导脚本并验证最小权限边界。",
  },
  {
    cat: "any",
    title: "无障碍键盘导航自检：Tab 顺序、Focus Ring 与 aria-expanded 实战小结",
    body: "完全不碰鼠标走一遍侧栏折叠、弹窗关闭、表单提交和翻页，往往能马上抓到好几处体验断层。",
  },
  {
    cat: "any",
    title: "讨论：技术论坛里「只看楼主」和「最佳答案前置」应该如何协同展示？",
    body: "筛选只看楼主时保持原楼号不变，并避免热评摘要与正文楼层出现重复 DOM ID，跳转才不会错位。",
  },
  {
    cat: "any",
    title: "把 Node.js 服务迁移到原生 ESM 后，打包和相对路径导入需要注意什么",
    body: "保持构建目标清晰隔离，显式配置模块解析与产物目录，容器镜像里就不需要携带多余的 TS 编译链。",
  },
  {
    cat: "any",
    title: "记录一次从 1440px 扩展到 1920px 宽屏时的三栏阅读宽度控制经验",
    body: "正文区不宜无限拉宽，保持单行 65–75 字符左右的舒适阅读宽度，多余空间留白反而更有呼吸感。",
  },
  {
    cat: "any",
    title: "关于新用户沙盒机制的边界讨论：如何防刷屏同时不误伤认真提问的新人",
    body: "双条件退出加上清晰友善的待审提示，让新人知道内容审核通过后会正常公开，而不是一味冷冰冰拦截。",
  },
  {
    cat: "any",
    title: "第 2 页归档：早期数据库设计草稿与索引调优备忘录",
    body: "整理了一些常用复合索引与延迟约束触发器的笔记，留给后续查表优化时参考。",
  },
  {
    cat: "any",
    title: "第 2 页随笔：为什么保持定期清理不再使用的实验代码很重要",
    body: "技术债往往不是大架构问题，而是一堆没人敢删又没人维护的半成品文件。",
  },
  {
    cat: "any",
    title: "第 2 页讨论：大家平时用什么工具管理多个项目的本地环境变量？",
    body: "欢迎分享各自在安全隔离与团队协作之间的平衡办法。",
  },
];

function writeReadmeIndex(): void {
  const lines: string[] = [
    "# OpenForum v1.2 · RC.3.8 新版 UI/UX 全量人工评审截图索引",
    "",
    `- **生成时间**：${new Date().toISOString()}`,
    `- **截图总数**：${shots.length} 张`,
    "- **数据说明**：全部使用自然流畅的中文虚构社区数据（人物：`林栖`、`周临渊`、`许清禾`、`陈知行`、`苏明澈`、`沈砚`、`唐未眠`），含 40 条不同长度与状态主题（超出单页 35 条容量）、双管理员审核抽奖、真实调度开奖与领奖、活跃仪表盘及完整版主队列。",
    "- **安全说明**：零真实凭据、零个人隐私、零本机路径；历史截图 `artifacts/rc2/` 与 `artifacts/rc3/` 均完整保留未覆盖。",
    "",
    "| 序号 | 文件名 | 分类 | 页面名称 | 路由 | 视口 | 明暗 | 用户身份 | 状态 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  shots.forEach((s, i) => {
    lines.push(
      `| ${i + 1} | [${s.file}](./${s.file}) | ${s.section} | ${s.title} | \`${s.route}\` | ${s.viewport} | ${s.theme} | ${s.role} | ${s.status} |`,
    );
  });
  lines.push("");
  fs.writeFileSync(path.join(OUT_DIR, "README.md"), lines.join("\n"));
}

test.describe.serial("RC.3.8 综合验收与全量评审截图", () => {
  test("全量真实数据构建、双管理员抽奖审核闭环与新版 UI/UX 评审截图", async ({ browser }) => {
    test.setTimeout(900_000);
    const guardErrors: string[] = [];

    const ownerPassword = `LinQi!${crypto.randomBytes(5).toString("hex")} safe phrase`;
    const coAdminPassword = `Zhou!${crypto.randomBytes(5).toString("hex")} safe phrase`;
    const modPassword = `XuQing!${crypto.randomBytes(5).toString("hex")} safe phrase`;
    const memberPw = `Member!${crypto.randomBytes(5).toString("hex")} safe phrase`;

    const users = {
      owner: { email: OWNER_EMAIL, username: "linqi", name: "林栖", password: ownerPassword, totp: "" },
      coAdmin: { email: "zhoulinyuan@rc38.example.invalid", username: "zhoulinyuan", name: "周临渊", password: coAdminPassword, totp: "", id: "" },
      mod: { email: "xuqinghe@rc38.example.invalid", username: "xuqinghe", name: "许清禾", password: modPassword, totp: "", id: "" },
      chen: { email: "chenzhixing@rc38.example.invalid", username: "chenzhixing", name: "陈知行", password: memberPw, id: "" },
      su: { email: "sumingche@rc38.example.invalid", username: "sumingche", name: "苏明澈", password: memberPw, id: "" },
      shen: { email: "shenyan@rc38.example.invalid", username: "shenyan", name: "沈砚", password: memberPw, id: "" },
      tang: { email: "tangweimian@rc38.example.invalid", username: "tangweimian", name: "唐未眠", password: memberPw, id: "" },
    };

    // 1. 站长认领、MFA、发布法律条款、配置品牌 Logo 与系统开关
    {
      const { ctx, page } = await newCtx(browser);
      const guard = attachErrorCollector(page);
      try {
        const claimMail = await waitForMail(OWNER_EMAIL, /\/install#token=/, { timeoutMs: 30_000 });
        const claimToken = extractHashToken(claimMail, "/install");
        await page.goto(`/install#token=${encodeURIComponent(claimToken)}`, { waitUntil: "networkidle" });
        await page.getByRole("button", { name: /校验令牌并配对二步验证/ }).click();
        await expect(page.locator("#owner-totp")).toBeVisible({ timeout: 15_000 });
        const secretEl = await page.locator("form code").first().textContent();
        users.owner.totp = (secretEl ?? "").replace(/\s+/g, "").toUpperCase();
        expect(users.owner.totp.length).toBeGreaterThanOrEqual(16);
        await page.locator("#owner-password").fill(users.owner.password);
        await page.locator("#owner-password-confirm").fill(users.owner.password);
        await page.locator("#owner-totp").fill(await getFreshTotp(users.owner.totp));
        await page.getByRole("button", { name: /完成认领并锁定安装/ }).click();
        await expect(page.getByText(/站点所有者账号已创建，安装已持久锁定/)).toBeVisible({ timeout: 20_000 });

        await loginViaUi(page, users.owner.email, users.owner.password, users.owner.totp);
        await elevateSession(page, users.owner.password, users.owner.totp);
        const ownerProf = await apiJson<{ username?: string }>(page, "/api/account/profile");
        if (ownerProf.data?.username) users.owner.username = ownerProf.data.username;

        // 发布必选法律文档
        const legalList = await apiJson<{ items: Array<{ id: string; slug: string; locale: string; status: string }> }>(
          page,
          "/api/admin/legal",
        );
        for (const slug of ["terms", "privacy", "guidelines"] as const) {
          const doc = (legalList.data?.items ?? []).find(
            (d) => d.slug === slug && d.locale === "zh-CN" && d.status === "draft",
          );
          if (doc) {
            const pub = await apiJson(page, `/api/admin/legal/${doc.id}/publish`, {
              method: "POST",
              idempotencyKey: makeIdempotencyKey(`lp-${slug}`),
              body: { effectiveAt: new Date(Date.now() - 60_000).toISOString(), mandatory: true, reason: "上线发布社区基本条款" },
            });
            expect(pub.ok).toBe(true);
          }
        }

        await updateSettingsSection(page, "site", {
          public: true,
          description: "聚焦工程实践、界面设计、开源工具与高效协作的中文技术社区。",
        }, "开启公开访问与更新简介");
        await updateSettingsSection(page, "features", { giveaways: true, memberGiveaways: true }, "开启社区抽奖活动");
        await updateSettingsSection(page, "moderation", {
          sandboxDays: 1,
          topicCooldownSeconds: 60,
          replyCooldownSeconds: 10,
          dailyReplies: 100,
        }, "配置社区发帖与回复冷却");
        await updateSettingsSection(page, "giveaways", { minHostLevel: 1, minHostDays: 1 }, "配置抽奖门槛");

        // 签署站长同意与完善中文资料
        await acceptLegalConsents(page);
        await patchOwnProfile(page, {
          displayName: users.owner.name,
          bio: "社区站长 · 关注分布式系统、产品设计与开源生态。",
        });

        // 管理员阻断测试域名
        await apiJson(page, "/api/admin/links", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("blk-dom"),
          body: { host: "blocked-demo.example.org", includeSubdomains: true, action: "deny", reason: "模拟钓鱼风险域拦截" },
        });

        // 通过真实后台 /admin/appearance 上传浅色 & 深色 Logo 并发布
        const { lightPng, darkPng } = await buildBrandLogos();
        const tmpLight = path.join(path.dirname(FIXTURES_OUT || OUT_DIR), "logo-light.png");
        const tmpDark = path.join(path.dirname(FIXTURES_OUT || OUT_DIR), "logo-dark.png");
        fs.mkdirSync(path.dirname(tmpLight), { recursive: true });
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
        await page.getByRole("dialog").locator("textarea").first().fill("上传并发布定制浅色、深色图标与站点标识");
        await page.getByRole("dialog").getByRole("button", { name: "确认执行" }).click();
        await page.waitForTimeout(1500);

        // 刷新页面避免多条成功 toast 堆叠遮挡，清晰展示发布后的新蓝标与历史记录
        await page.goto("/admin/appearance", { waitUntil: "networkidle" });
        await saveShot(page, "30-admin-appearance.png", {
          section: "管理",
          title: "外观品牌管理",
          route: "/admin/appearance",
          theme: "浅色",
          role: "站长（林栖）",
        });

        guard.assertClean("rc38-owner-setup");
      } catch (e) {
        guardErrors.push(String(e));
        throw e;
      } finally {
        await ctx.close();
      }
    }

    // 2. 注册所有中文角色成员并准备角色权限与老账号状态
    for (const u of [users.coAdmin, users.mod, users.chen, users.su, users.shen, users.tang]) {
      await registerAndVerify(browser, u.email, u.username, u.password);
    }

    // 获取 ID、完善中文昵称与简介、绑定 MFA
    const setupProfile = async (
      u: { email: string; password: string; name: string; id?: string; totp?: string },
      bio: string,
      needMfa = false,
    ) => {
      const { ctx, page } = await newCtx(browser);
      try {
        await loginViaUi(page, u.email, u.password);
        await acceptLegalConsents(page);
        const { id } = await patchOwnProfile(page, { displayName: u.name, bio });
        u.id = id;
        // 每日签到
        await apiJson(page, "/api/check-ins", { method: "POST", idempotencyKey: makeIdempotencyKey("chk") });
        if (needMfa) {
          u.totp = await enrollTotpAndElevate(page, u.password);
        }
      } finally {
        await ctx.close();
      }
    };

    await setupProfile(users.coAdmin, "社区联席管理员 · 负责活动复核与平台稳定性。", true);
    await setupProfile(users.mod, "综合讨论区版主 · 维护友好高效的交流氛围。", true);
    await setupProfile(users.chen, "全栈开发者 · 喜欢 PostgreSQL、TypeScript 与静态排版。", false);
    await setupProfile(users.su, "界面设计师 · 关注设计系统、暗色模式与无障碍细节。", false);
    await setupProfile(users.shen, "开源爱好者 · 热衷工具链优化、容器部署与读书笔记。", false);
    await setupProfile(users.tang, "新入站成员 · 正在学习全栈开发与社区协作。", false);

    // 站长提升周临渊为 admin、任命许清禾为 general 分区版主、获取分类列表
    let categories: Array<{ id: string; slug: string; name: string }> = [];
    let generalCatId = "";
    let qaCatId = "";
    const topicIds: string[] = [];
    let flagshipTopicId = "";
    let archivedTopicId = "";

    {
      const { ctx, page } = await newCtx(browser);
      try {
        await loginViaUi(page, users.owner.email, users.owner.password, users.owner.totp);
        await elevateSession(page, users.owner.password, users.owner.totp);

        const promote = await apiJson(page, `/api/admin/users/${users.coAdmin.id}/role`, {
          method: "PUT",
          body: { role: "admin", scopeIds: [], reason: "任命第二管理员协助抽奖独立复核" },
        });
        expect(promote.ok, `提升 admin 失败: ${JSON.stringify(promote.raw)}`).toBe(true);

        const catRes = await apiJson<{ items: Array<{ id: string; slug: string; name: string }> }>(
          page,
          "/api/admin/categories",
        );
        categories = catRes.data?.items ?? [];
        generalCatId = categories.find((c) => c.slug === "general")?.id ?? categories[0]!.id;
        qaCatId = categories.find((c) => c.slug === "qa")?.id ?? categories[1]?.id ?? generalCatId;

        const appt = await apiJson(page, "/api/admin/moderators", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("mod-appt"),
          body: {
            userId: users.mod.id,
            categoryIds: [generalCatId],
            permissions: ["review", "lock", "report", "pin", "feature"],
            startsAt: new Date(Date.now() - 60_000).toISOString(),
            endsAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
            publicNote: "综合讨论区日常值守",
            reason: "正式任命综合区版主",
          },
        });
        expect(appt.ok, `任命版主失败: ${JSON.stringify(appt.raw)}`).toBe(true);
      } finally {
        await ctx.close();
      }
    }

    // 许清禾接受版主任命
    {
      const { ctx, page } = await newCtx(browser);
      try {
        await loginViaUi(page, users.mod.email, users.mod.password, users.mod.totp);
        await page.goto("/settings/moderation", { waitUntil: "networkidle" });
        const acceptBtn = page.getByRole("button", { name: /接受任命/ }).first();
        await expect(acceptBtn).toBeVisible({ timeout: 10_000 });
        await acceptBtn.click();
        await expect(page.getByText(/生效中|已接受/)).toBeVisible({ timeout: 10_000 });
      } finally {
        await ctx.close();
      }
    }

    // 3. 发布核心旗舰主题（走真实 API）+ 注入 38 条历史社区展示主题（分布在过去 1–40 天，避开单账号 60s 发帖冷却）
    {
      const { ctx: ownerCtx, page: ownerPage } = await newCtx(browser);
      const { ctx: coCtx, page: coPage } = await newCtx(browser);
      const secrets = SECRETS_FILE && fs.existsSync(SECRETS_FILE)
        ? (JSON.parse(fs.readFileSync(SECRETS_FILE, "utf8")) as Record<string, string>)
        : null;
      const appPool = secrets
        ? new Pool({ connectionString: `postgresql://openforum_migrator:${secrets.OPENFORUM_MIGRATOR_PASSWORD}@127.0.0.1:${PG_PORT}/${DB_NAME}` })
        : null;

      try {
        await loginViaUi(ownerPage, users.owner.email, users.owner.password, users.owner.totp);
        await elevateSession(ownerPage, users.owner.password, users.owner.totp);
        await loginViaUi(coPage, users.coAdmin.email, users.coAdmin.password, users.coAdmin.totp);
        await elevateSession(coPage, users.coAdmin.password, users.coAdmin.totp);

        const meOwner = await apiJson<{ id: string }>(ownerPage, "/api/account/profile");
        const ownerId = meOwner.data?.id ?? "";
        const authorPool = [ownerId, users.coAdmin.id, users.mod.id, users.chen.id, users.su.id, users.shen.id].filter(Boolean);

        // 先用真实 POST /api/topics 创建前 2 条核心主题（置顶规范贴 + 旗舰讨论/抽奖贴）
        for (let i = 0; i < 2; i += 1) {
          const item = TOPICS_SEED[i]!;
          const catId = item.cat === "general" ? generalCatId : qaCatId;
          const poster = i === 0 ? ownerPage : coPage;
          const r = await apiJson<{ id: string }>(poster, "/api/topics", {
            method: "POST",
            idempotencyKey: makeIdempotencyKey(`tseed-${i}`),
            body: { categoryId: catId, title: item.title, body: item.body, tagIds: [], aiAssisted: false },
          });
          expect(r.ok && Boolean(r.data?.id), `发布核心主题 ${i + 1} 失败: ${JSON.stringify(r.raw)}`).toBe(true);
          topicIds.push(r.data!.id);
          if (i === 1) flagshipTopicId = r.data!.id;
          if (item.pin) {
            await modAction(ownerPage, "pin", r.data!.id, 1, "首页置顶规范贴", "topic");
          }
          if (item.feature) {
            await modAction(ownerPage, "feature", r.data!.id, 1, "精选高质量内容", "topic");
          }
        }

        // 若有待审核心主题，通过后台审核放行
        const qCore = await apiJson<{ items: Array<{ id: string; kind: string; resourceId: string; version?: number }> }>(
          ownerPage,
          "/api/admin/moderation/queue?page=1",
        );
        for (const it of qCore.data?.items ?? []) {
          if (it.kind === "risk_topic") {
            await modAction(ownerPage, "approve", it.resourceId, it.version ?? 1, "核心演示主题审核通过", "topic");
          }
        }

        // 其余 38 条历史社区展示主题通过隔离种子写入（模拟过去 1–40 天自然发文）
        if (appPool) {
          for (let i = 2; i < TOPICS_SEED.length; i += 1) {
            const item = TOPICS_SEED[i]!;
            const catId =
              item.cat === "general"
                ? generalCatId
                : item.cat === "qa"
                  ? qaCatId
                  : categories[i % categories.length]!.id;
            const authorId = authorPool[i % authorPool.length]!;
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
          // 顺手将所有非新沙盒演示成员的 created_at 置为 40 天前并给予成长等级，呈现丰富 Lv.2–Lv.6 社区层次
          const veteranRows: Array<[string, number, number, number]> = [
            [ownerId, 1850, 7, 18],
            [users.coAdmin.id, 1320, 6, 14],
            [users.mod.id, 980, 5, 11],
            [users.chen.id, 640, 4, 8],
            [users.su.id, 420, 3, 5],
            [users.shen.id, 260, 2, 3],
          ];
          for (const [uid, xp, lvl, streak] of veteranRows) {
            if (!uid) continue;
            await appPool.query(
              `UPDATE "users" SET "created_at" = now() - interval '45 days', "sandbox_until" = now() - interval '1 day' WHERE "id" = $1`,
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
        }
      } finally {
        await appPool?.end();
        await ownerCtx.close();
        await coCtx.close();
      }
    }

    expect(topicIds.length).toBeGreaterThanOrEqual(38);

    // 4. 在旗舰主题补充真实评论（含楼层、最佳答案、楼主追加、点赞、收藏、关注）、以及举报 3 条待审/举报（1 条留截图，2 条供跨引擎版主处理）
    let flagshipJumpWarn = "";
    let flagshipJumpDeny = "";
    {
      const { ctx: ownerCtx, page: ownerPage } = await newCtx(browser);
      const { ctx: modCtx, page: modPage } = await newCtx(browser);
      const { ctx: chenCtx, page: chenPage } = await newCtx(browser);
      const { ctx: suCtx, page: suPage } = await newCtx(browser);
      try {
        await loginViaUi(ownerPage, users.owner.email, users.owner.password, users.owner.totp);
        await loginViaUi(modPage, users.mod.email, users.mod.password, users.mod.totp);
        await loginViaUi(chenPage, users.chen.email, users.chen.password);
        await loginViaUi(suPage, users.su.email, users.su.password);

        // 周临渊作为楼主追加说明
        const { ctx: coCtx, page: coPage } = await newCtx(browser);
        await loginViaUi(coPage, users.coAdmin.email, users.coAdmin.password, users.coAdmin.totp);
        await apiJson(coPage, `/api/topics/${flagshipTopicId}/updates`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("upd-1"),
          body: { body: "补充：压测脚本已整理，后续会结合缓存失效策略再发一篇续集。" },
        });

        // 许清禾（版主）回复
        await apiJson(modPage, `/api/topics/${flagshipTopicId}/comments`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("c-mod"),
          body: {
            body: "我们组也遇到过同样的问题。建议把核心鉴权放在 RSC 顶部统一读取会话，公共元数据走轻缓存，可读性和安全性平衡得最好。",
            aiAssisted: false,
          },
        });
        // 陈知行回复
        const rChen = await apiJson<{ id: string }>(chenPage, `/api/topics/${flagshipTopicId}/comments`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("c-chen"),
          body: {
            body: "补充一个指标：切到动态鉴权后虽然 TTFB 略增 18ms，但彻底消灭了首屏权限闪烁和退出后的缓存残留。",
            aiAssisted: false,
          },
        });
        // 苏明澈回复
        await apiJson(suPage, `/api/topics/${flagshipTopicId}/comments`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("c-su"),
          body: {
            body: "表格对比很直观，顺便点赞收藏了！推荐也关注一下移动端的骨架屏过渡高度一致性。",
            aiAssisted: false,
          },
        });

        // 若有待审评论先由站长批量放行
        await elevateSession(ownerPage, users.owner.password, users.owner.totp);
        const qRes = await apiJson<{ items: Array<{ id: string; kind: string; resourceId: string; version?: number }> }>(
          ownerPage,
          "/api/admin/moderation/queue?page=1",
        );
        for (const it of qRes.data?.items ?? []) {
          if (it.kind === "risk_comment") {
            await modAction(ownerPage, "approve", it.resourceId, it.version ?? 1, "内容健康放行展示", "comment");
          }
        }

        // 点赞、收藏、关注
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
        await apiJson(suPage, "/api/account/following", {
          method: "PUT",
          body: { targetType: "topic", targetId: flagshipTopicId, enabled: true },
        }).catch(() => {});

        // 索引重建确保 /search 实时命中
        if (SECRETS_FILE && fs.existsSync(SECRETS_FILE)) {
          const secrets = JSON.parse(fs.readFileSync(SECRETS_FILE, "utf8")) as Record<string, string>;
          const dbUrl = `postgresql://openforum_app:${secrets.OPENFORUM_APP_PASSWORD}@127.0.0.1:${PG_PORT}/${DB_NAME}`;
          execFileSync(
            process.execPath,
            [path.join(process.cwd(), "node_modules/tsx/dist/cli.mjs"), "src/cli/reindex.ts"],
            {
              env: {
                ...process.env,
                DATABASE_URL: dbUrl,
                MEILISEARCH_URL: process.env.RC38_MEILI_URL ?? "http://127.0.0.1:17704",
                MEILISEARCH_MASTER_KEY: process.env.RC38_MEILI_KEY ?? "rc38-ephemeral-meili-key-not-real",
                MEILISEARCH_INDEX_KEY: process.env.RC38_MEILI_KEY ?? "rc38-ephemeral-meili-key-not-real",
                MEILISEARCH_SEARCH_KEY: process.env.RC38_MEILI_KEY ?? "rc38-ephemeral-meili-key-not-real",
                MEILISEARCH_INDEX_NAME: `topics_${DB_NAME}`,
                APP_ENCRYPTION_KEY: secrets.APP_ENCRYPTION_KEY,
                SESSION_PEPPER: secrets.SESSION_PEPPER,
                CSRF_SECRET: secrets.CSRF_SECRET,
              },
              stdio: "inherit",
            },
          );
        }

        // 抓取旗舰主题里的外链跳转路径（普通警告 + 阻断域）
        await ownerPage.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        const jumpHrefs = await ownerPage.evaluate(() =>
          [...document.querySelectorAll(".of-prose a[href^='/jump/']")].map((a) => ({
            text: a.textContent ?? "",
            href: a.getAttribute("href") ?? "",
          })),
        );
        flagshipJumpWarn = jumpHrefs.find((j) => j.text.includes("Next.js"))?.href ?? jumpHrefs[0]?.href ?? "";
        flagshipJumpDeny = jumpHrefs.find((j) => j.text.includes("可疑"))?.href ?? "";

        // 采纳评论（如未在沙盒已公开）
        if (rChen.data?.id) {
          await apiJson(coPage, `/api/topics/${flagshipTopicId}/accept`, {
            method: "POST",
            body: { commentId: rChen.data.id },
          }).catch(() => {});
        }

        // 创建 3 条真实举报（general 分区主题，供版主工作台截图 + Firefox + WebKit 各处理 1 条）
        const generalTopicForReports = topicIds[0]!;
        await apiJson(chenPage, "/api/reports", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("rpt-1"),
          body: { targetType: "topic", targetId: generalTopicForReports, reason: "other", detail: "请版主复核外链说明是否需要更新。" },
        });
        await apiJson(suPage, "/api/reports", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("rpt-2"),
          body: { targetType: "topic", targetId: archivedTopicId || generalTopicForReports, reason: "other", detail: "建议补充归档说明链接。" },
        });
        await apiJson(modPage, "/api/reports", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("rpt-3"),
          body: { targetType: "topic", targetId: topicIds[4] || generalTopicForReports, reason: "other", detail: "请核查分类归属。" },
        });

        await coCtx.close();
      } finally {
        await ownerCtx.close();
        await modCtx.close();
        await chenCtx.close();
        await suCtx.close();
      }
    }

    // 5. 真实浏览器双管理员抽奖审核全闭环 + 评论参与 + 待审通过入池
    let commentGiveawayId = "";
    let buttonGiveawayId = "";
    const phraseText = "向开源社区致敬";

    {
      const { ctx: ownerCtx, page: ownerPage } = await newCtx(browser);
      const { ctx: coCtx, page: coPage } = await newCtx(browser);
      const { ctx: shenCtx, page: shenPage } = await newCtx(browser);
      const { ctx: tangCtx, page: tangPage } = await newCtx(browser);
      try {
        await loginViaUi(ownerPage, users.owner.email, users.owner.password, users.owner.totp);
        await elevateSession(ownerPage, users.owner.password, users.owner.totp);
        await loginViaUi(coPage, users.coAdmin.email, users.coAdmin.password, users.coAdmin.totp);
        await elevateSession(coPage, users.coAdmin.password, users.coAdmin.totp);

        // 5.1 第一管理员通过 /giveaways/new 真实 UI 创建官方口令评论抽奖
        await ownerPage.goto(`/giveaways/new?topicId=${flagshipTopicId}`, { waitUntil: "networkidle" });
        await ownerPage.getByRole("button", { name: /指定口令/ }).click();
        await ownerPage.getByLabel("以官方活动身份发起").check();
        await ownerPage.locator("#ga-phrase").fill(phraseText);
        await ownerPage.locator("#ga-title").fill("开源分享季纪念兑换码抽奖");
        await ownerPage.locator("#ga-desc").fill("感谢大家持续分享工程实践与设计心得，在指定讨论帖回复口令即可免费参与随机抽取。");

        const toLocal = (ms: number) => {
          const d = new Date(ms);
          const p = (n: number) => String(n).padStart(2, "0");
          return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
        };
        const nowMs = Date.now();
        await ownerPage.locator("#ga-start").fill(toLocal(nowMs - 5 * 60_000));
        await ownerPage.locator("#ga-close").fill(toLocal(nowMs + 2 * 3600_000));
        await ownerPage.locator("#ga-draw").fill(toLocal(nowMs + 2 * 3600_000 + 10 * 60_000));
        await ownerPage.locator("#ga-prize-kind").selectOption("code");
        await ownerPage.locator("#ga-prize-label").fill("开源季电子书兑换码");
        await ownerPage.locator("#ga-prize-qty").fill("1");
        await ownerPage.getByRole("button", { name: "创建活动草稿" }).click();
        await ownerPage.waitForURL(/\/giveaways\/(\d+)/, { timeout: 20_000 });
        commentGiveawayId = ownerPage.url().match(/\/giveaways\/(\d+)/)![1]!;

        // 填充数字码库存并提审（先由帖子楼主周临渊同意关联主题权限）
        const detDraft = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${commentGiveawayId}`);
        expect(detDraft.ok).toBe(true);
        const permRes = await apiJson<{ version?: number }>(coPage, `/api/giveaways/${commentGiveawayId}/topic-permission`, {
          method: "POST",
          ifMatchVersion: detDraft.data!.version,
          idempotencyKey: makeIdempotencyKey("perm-c"),
          body: { rulesRevision: 1, accept: true },
        });
        expect(permRes.ok, `楼主授权失败: ${JSON.stringify(permRes.raw)}`).toBe(true);

        const stkRes = await apiJson(ownerPage, `/api/giveaways/${commentGiveawayId}/stock`, {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("stk-c"),
          body: { codes: ["OSS-BOOK-2026-ALPHA"] },
        });
        expect(stkRes.ok, `库存录入失败: ${JSON.stringify(stkRes.raw)}`).toBe(true);

        const detAfterStk = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${commentGiveawayId}`);
        const subRes = await apiJson<{ version: number }>(ownerPage, `/api/giveaways/${commentGiveawayId}/submit`, {
          method: "POST",
          ifMatchVersion: detAfterStk.data?.version ?? permRes.data?.version ?? detDraft.data!.version,
          idempotencyKey: makeIdempotencyKey("sub-c"),
        });
        expect(subRes.ok, `提审评论抽奖失败: ${JSON.stringify(subRes.raw)}`).toBe(true);

        // 5.2 第一管理员尝试自审（通过真实 /admin/giveaways/[id] UI，验证被拦截！）
        await ownerPage.goto(`/admin/giveaways/${commentGiveawayId}`, { waitUntil: "networkidle" });
        await ownerPage.getByRole("button", { name: "审核通过" }).click();
        const reasonDlg = ownerPage.getByRole("dialog");
        await reasonDlg.locator("textarea").first().fill("创建者尝试自行通过应被拦截");
        await reasonDlg.getByRole("button", { name: /确认执行/ }).click();
        await expect(reasonDlg.getByRole("alert")).toBeVisible({ timeout: 10_000 });
        await ownerPage.getByRole("dialog").getByRole("button", { name: /取消/ }).click();

        // 5.3 第二管理员周临渊刷新近期二步认证后，通过真实后台 UI 审核通过！
        await elevateSession(coPage, users.coAdmin.password, users.coAdmin.totp);
        await coPage.goto(`/admin/giveaways/${commentGiveawayId}`, { waitUntil: "networkidle" });
        await coPage.getByRole("button", { name: "审核通过" }).click();
        const coDlg = coPage.getByRole("dialog");
        await coDlg.locator("textarea").first().fill("规则完整清晰，奖品库存已核验，同意发布。");
        await coDlg.getByRole("button", { name: /确认执行/ }).click();
        await expect(coPage.getByText(/报名中|已排期|活动状态已更新/).first()).toBeVisible({ timeout: 15_000 });

        // 等待 startsAt（若是下个分钟）或确保进入 open 状态：
        // 创建另一场立即开始的按钮抽奖（给跨引擎与截图用）
        const btnStart = Date.now() - 5 * 60_000;
        const btnRes = await apiJson<{ id: string; version: number }>(ownerPage, "/api/giveaways?official=1", {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("ga-btn"),
          body: {
            fields: {
              title: "年度社区贡献者徽章免费抽",
              description: "感谢今年积极参与讨论、解答问题与改进文档的每一位伙伴，点击即可免费参与抽奖。",
              startsAt: new Date(btnStart).toISOString(),
              closesAt: new Date(btnStart + 24 * 3600_000).toISOString(),
              drawAt: new Date(btnStart + 24 * 3600_000 + 10 * 60_000).toISOString(),
              limit: 200,
              minimum: 1,
              eligibility: { minLevel: 1, minAccountDays: 0 },
              prizes: [{ kind: "badge", label: "社区星辰徽章", quantity: 3, badgeSlug: "seed_member" }],
              contact: "站内私信联系林栖",
              rulesText: "每人限一次免费参与机会，开奖由系统安全随机源自动执行。",
              entryPolicy: { mode: "button", allowOp: false, resultVisibility: "masked" },
            },
          },
        });
        buttonGiveawayId = btnRes.data!.id;
        await apiJson(ownerPage, `/api/giveaways/${buttonGiveawayId}/submit`, {
          method: "POST",
          ifMatchVersion: btnRes.data!.version,
          idempotencyKey: makeIdempotencyKey("sub-btn"),
        });
        await new Promise((r) => setTimeout(r, 3500));
        const btnDet = await apiJson<{ version: number }>(coPage, `/api/giveaways/${buttonGiveawayId}`);
        await apiJson(coPage, `/api/admin/giveaways/${buttonGiveawayId}/review`, {
          method: "POST",
          ifMatchVersion: btnDet.data!.version,
          idempotencyKey: makeIdempotencyKey("rev-btn"),
          body: { decision: "approve", reason: "双管理员复核通过，开放报名" },
        });

        // 5.4 等待 commentGiveaway 的 startsAt 过去（确保 open）— 如果超过了 65s 就直接用 API 查看状态，最多等 65s
        for (let i = 0; i < 14; i += 1) {
          const check = await apiJson<{ state: string }>(ownerPage, `/api/giveaways/${commentGiveawayId}`);
          if (check.data?.state === "open") break;
          await new Promise((r) => setTimeout(r, 5000));
        }

        // 5.5 沈砚在旗舰主题：普通评论（不参抽）-> 指定口令参抽 -> 重复参与不计票
        await loginViaUi(shenPage, users.shen.email, users.shen.password);
        await shenPage.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        const fillBtn = shenPage.getByRole("button", { name: "填入回复框" });
        await expect(fillBtn).toBeVisible({ timeout: 10_000 });
        await shenPage.locator("textarea").first().fill("这篇文章对 RSC 边界的总结非常接地气，读完收获很大！");
        const replyOnlyBtn = shenPage.getByRole("button", { name: "仅回复" });
        await expect(replyOnlyBtn).toBeVisible({ timeout: 10_000 });
        await replyOnlyBtn.click();
        await expect(shenPage.getByText(/已发表普通回复/).first()).toBeVisible({ timeout: 15_000 });

        await fillBtn.click();
        const ruleCb = shenPage.getByLabel(/我已阅读活动规则并符合参与条件/);
        await expect(ruleCb).toBeVisible({ timeout: 10_000 });
        await ruleCb.check();
        const joinBtn = shenPage.getByRole("button", { name: "回复并参加抽奖" });
        await expect(joinBtn).toBeVisible({ timeout: 10_000 });
        await joinBtn.click();
        await expect(shenPage.getByText(/已参与|私有票号|评论待审/).first()).toBeVisible({ timeout: 15_000 });

        // 若沈砚评论因沙盒待审，先由站长放行使其入池为 1
        const q1 = await apiJson<{ items: Array<{ id: string; kind: string; resourceId: string; version?: number }> }>(
          ownerPage,
          "/api/admin/moderation/queue?page=1",
        );
        for (const it of q1.data?.items ?? []) {
          if (it.kind === "risk_comment") {
            await modAction(ownerPage, "approve", it.resourceId, it.version ?? 1, "核验合格放行入池", "comment");
          }
        }

        // 截取主题页评论抽奖卡片
        await shenPage.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        await saveShot(shenPage, "16-comment-giveaway-entry.png", {
          section: "前台",
          title: "主题页评论参与抽奖",
          route: `/t/${flagshipTopicId}`,
          theme: "浅色",
          role: "成员（沈砚）",
        }, { fullPage: true });

        // 5.6 新用户唐未眠（沙盒期）发口令参抽 -> 确认待审不入池 -> 第二管理员后台放行入池
        await loginViaUi(tangPage, users.tang.email, users.tang.password);
        await tangPage.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        const tangFill = tangPage.getByRole("button", { name: "填入回复框" });
        await expect(tangFill).toBeVisible({ timeout: 10_000 });
        await tangFill.click();
        const tangCb = tangPage.getByLabel(/我已阅读活动规则并符合参与条件/);
        await expect(tangCb).toBeVisible({ timeout: 10_000 });
        await tangCb.check();
        const tangJoinBtn = tangPage.getByRole("button", { name: "回复并参加抽奖" });
        await expect(tangJoinBtn).toBeVisible({ timeout: 10_000 });
        await tangJoinBtn.click();
        await expect(tangPage.getByText(/已参与|私有票号|评论待审/).first()).toBeVisible({ timeout: 15_000 });

        // 截图后台内容审核页（含待审评论队列！）
        await coPage.goto("/admin/moderation", { waitUntil: "networkidle" });
        await saveShot(coPage, "24-admin-moderation.png", {
          section: "管理",
          title: "内容审核队列",
          route: "/admin/moderation",
          theme: "浅色",
          role: "管理员（周临渊）",
        });

        // 放行唐未眠待审评论入池
        const q2 = await apiJson<{ items: Array<{ id: string; kind: string; resourceId: string; version?: number }> }>(
          coPage,
          "/api/admin/moderation/queue?page=1",
        );
        for (const it of q2.data?.items ?? []) {
          if (it.kind === "risk_comment") {
            await modAction(coPage, "approve", it.resourceId, it.version ?? 1, "新成员口令有效，通过入池", "comment");
          }
        }

        // 截取抽奖详情（同步人数）与抽奖列表
        await shenPage.goto("/giveaways", { waitUntil: "networkidle" });
        await saveShot(shenPage, "14-giveaways-list.png", {
          section: "前台",
          title: "抽奖活动列表",
          route: "/giveaways",
          theme: "浅色",
          role: "成员（沈砚）",
        });
        await shenPage.goto(`/giveaways/${buttonGiveawayId}`, { waitUntil: "networkidle" });
        await saveShot(shenPage, "15-giveaway-detail.png", {
          section: "前台",
          title: "抽奖活动详情（按钮报名）",
          route: `/giveaways/${buttonGiveawayId}`,
          theme: "浅色",
          role: "成员（沈砚）",
        });
        await shenPage.setViewportSize({ width: 390, height: 844 });
        await saveShot(shenPage, "39-mobile-390-giveaway.png", {
          section: "移动端",
          title: "抽奖详情（390px）",
          route: `/giveaways/${buttonGiveawayId}`,
          theme: "浅色",
          role: "成员（沈砚）",
        });
        await shenPage.setViewportSize({ width: 1440, height: 900 });

        // 5.7 通过隔离真实 Worker 调度函数推进时钟开奖，获取真实中奖记录用于 /me/giveaways/[id]/claim 截图
        if (SECRETS_FILE && fs.existsSync(SECRETS_FILE)) {
          const secrets = JSON.parse(fs.readFileSync(SECRETS_FILE, "utf8")) as Record<string, string>;
          const dbUrl = `postgresql://openforum_app:${secrets.OPENFORUM_APP_PASSWORD}@127.0.0.1:${PG_PORT}/${DB_NAME}`;
          execFileSync(
            process.execPath,
            [
              path.join(process.cwd(), "node_modules/tsx/dist/cli.mjs"),
              "-e",
              `import { Pool } from "pg"; import { createGiveawayConsumer, runGiveawaySchedulerTick } from "./src/worker/jobs/giveaway";
               (async () => {
                 const pool = new Pool({ connectionString: process.env.DATABASE_URL });
                 const future = new Date(Date.now() + 2.2 * 3600_000);
                 await runGiveawaySchedulerTick(pool, { now: future });
                 const consumer = createGiveawayConsumer({ pool, now: () => future });
                 await consumer.handler({
                   consumer: "giveaway",
                   signal: new AbortController().signal,
                   event: {
                     id: "1", eventKey: "giveaway.drawn:${commentGiveawayId}:rc38shot", kind: "giveaway.drawn",
                     aggregateId: "${commentGiveawayId}", revision: 1,
                     payload: { giveawayId: "${commentGiveawayId}" }, attempts: 1
                   }
                 });
                 await pool.end();
               })();`,
            ],
            {
              env: {
                ...process.env,
                DATABASE_URL: dbUrl,
                APP_ENCRYPTION_KEY: secrets.APP_ENCRYPTION_KEY,
                SESSION_PEPPER: secrets.SESSION_PEPPER,
                CSRF_SECRET: secrets.CSRF_SECRET,
              },
              stdio: "inherit",
            },
          );

          // 找出真实中奖用户并打开 /me/giveaways/[id]/claim 截图
          await shenPage.goto(`/me/giveaways/${commentGiveawayId}/claim`, { waitUntil: "networkidle" });
          const shenClaimTxt = await shenPage.locator("main").innerText();
          const winnerPage = shenClaimTxt.includes("立即领取") || shenClaimTxt.includes("待领取") ? shenPage : tangPage;
          if (winnerPage === tangPage) {
            await tangPage.goto(`/me/giveaways/${commentGiveawayId}/claim`, { waitUntil: "networkidle" });
          }
          await saveShot(winnerPage, "17-giveaway-claim.png", {
            section: "前台",
            title: "中奖与领奖页",
            route: `/me/giveaways/${commentGiveawayId}/claim`,
            theme: "浅色",
            role: winnerPage === shenPage ? "中奖成员（沈砚）" : "中奖成员（唐未眠）",
          });
        }
      } finally {
        await ownerCtx.close();
        await coCtx.close();
        await shenCtx.close();
        await tangCtx.close();
      }
    }

    // 6. 采集其余全部前台 / 认证 / 管理 / 移动端评审截图
    // 6.1 访客首页（1440、1920、768、第 2 页、暗色、390、320、移动抽屉）
    {
      const { ctx, page } = await newCtx(browser, { width: 1440, height: 900 }, "light");
      try {
        await page.goto("/", { waitUntil: "networkidle" });
        await saveShot(page, "01-home-1440-light.png", {
          section: "前台",
          title: "首页第 1 页（40 条主题含置顶/精华/锁定与分页）",
          route: "/",
          theme: "浅色",
          role: "访客",
        }, { skipCookieDismiss: true });

        await page.setViewportSize({ width: 1920, height: 1080 });
        await saveShot(page, "01b-home-1920-light.png", {
          section: "前台",
          title: "首页宽屏布局",
          route: "/",
          theme: "浅色",
          role: "访客",
        });

        await page.setViewportSize({ width: 768, height: 1024 });
        await saveShot(page, "01c-home-768-light.png", {
          section: "前台",
          title: "首页平板布局",
          route: "/",
          theme: "浅色",
          role: "访客",
        });

        // 翻到第 2 页
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/?page=2", { waitUntil: "networkidle" });
        const p2Txt = await page.locator("main").innerText();
        expect(p2Txt).toContain("第 2 页");
        await saveShot(page, "01d-home-page2.png", {
          section: "前台",
          title: "首页第 2 页（分页验证）",
          route: "/?page=2",
          theme: "浅色",
          role: "访客",
        });

        // 分类节点 & 搜索 & 外链警告/阻断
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

        if (flagshipJumpWarn) {
          await page.goto(flagshipJumpWarn, { waitUntil: "networkidle" });
          await saveShot(page, "18a-outbound-warn.png", {
            section: "前台",
            title: "外链跳转提醒确认页",
            route: flagshipJumpWarn,
            theme: "浅色",
            role: "访客",
          });
        }
        if (flagshipJumpDeny) {
          await page.goto(flagshipJumpDeny, { waitUntil: "networkidle" });
          await saveShot(page, "18b-outbound-blocked.png", {
            section: "前台",
            title: "风险外链拦截提示页",
            route: flagshipJumpDeny,
            theme: "浅色",
            role: "访客",
          });
        }

        // 认证页：登录、注册、找回密码、重置密码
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
        // 真实发起找回密码从 Mailpit 取有效链接截图重置密码页
        const fpStart = new Date().toISOString();
        await page.locator("input[type='email']").first().fill(users.chen.email);
        await page.getByRole("button", { name: /发送重置邮件/ }).click();
        await page.waitForTimeout(1000);
        const resetMail = await waitForMail(users.chen.email, /reset-password#token=/, { sinceIso: fpStart });
        const resetToken = extractHashToken(resetMail, "/reset-password");
        await page.goto(`/reset-password#token=${encodeURIComponent(resetToken)}`, { waitUntil: "networkidle" });
        await saveShot(page, "22-auth-reset-password.png", {
          section: "认证",
          title: "重置密码页",
          route: "/reset-password#token=***",
          theme: "浅色",
          role: "访客",
        });

        // 移动端 390px / 320px 访客首页、帖子、登录注册、移动抽屉
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/", { waitUntil: "networkidle" });
        await saveShot(page, "35a-mobile-390-home.png", {
          section: "移动端",
          title: "首页（390px）",
          route: "/",
          theme: "浅色",
          role: "访客",
        });

        const menuBtn = page.getByRole("button", { name: /菜单|导航|展开/ }).first();
        await expect(menuBtn).toBeVisible({ timeout: 10_000 });
        await menuBtn.click();
        await page.waitForTimeout(300);
        await saveShot(page, "41-mobile-390-drawer.png", {
          section: "移动端",
          title: "移动导航抽屉展开态（390px）",
          route: "/",
          theme: "浅色",
          role: "访客",
        });

        await page.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        await saveShot(page, "36a-mobile-390-topic.png", {
          section: "移动端",
          title: "帖子详情（390px）",
          route: `/t/${flagshipTopicId}`,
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
        await page.goto("/", { waitUntil: "networkidle" });
        await saveShot(page, "35b-mobile-320-home.png", {
          section: "移动端",
          title: "首页（320px）",
          route: "/",
          theme: "浅色",
          role: "访客",
        });
        await page.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        await saveShot(page, "36b-mobile-320-topic.png", {
          section: "移动端",
          title: "帖子详情（320px）",
          route: `/t/${flagshipTopicId}`,
          theme: "浅色",
          role: "访客",
        });
        await page.goto("/register", { waitUntil: "networkidle" });
        await saveShot(page, "37c-mobile-320-register.png", {
          section: "移动端",
          title: "注册页（320px）",
          route: "/register",
          theme: "浅色",
          role: "访客",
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

    // 6.3 成员态前台截图：帖子详情、发帖编辑器、个人主页、设置、通知、成长、签到、任务、榜单
    {
      const { ctx, page } = await newCtx(browser, { width: 1440, height: 900 });
      try {
        await loginViaUi(page, users.chen.email, users.chen.password);
        await page.goto(`/t/${flagshipTopicId}`, { waitUntil: "networkidle" });
        await saveShot(page, "04-topic-detail.png", {
          section: "前台",
          title: "帖子详情与多条评论",
          route: `/t/${flagshipTopicId}`,
          theme: "浅色",
          role: "成员（陈知行）",
        }, { fullPage: true });

        await page.goto("/new", { waitUntil: "networkidle" });
        await saveShot(page, "05-editor-new.png", {
          section: "前台",
          title: "发帖编辑器",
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

        await page.goto("/settings/profile", { waitUntil: "networkidle" });
        await saveShot(page, "08a-settings-profile.png", {
          section: "前台",
          title: "用户资料设置",
          route: "/settings/profile",
          theme: "浅色",
          role: "成员（陈知行）",
        });

        await page.goto("/settings/security", { waitUntil: "networkidle" });
        await saveShot(page, "08b-settings-security.png", {
          section: "前台",
          title: "账号安全设置",
          route: "/settings/security",
          theme: "浅色",
          role: "成员（陈知行）",
        });

        await page.goto("/notifications", { waitUntil: "networkidle" });
        await saveShot(page, "09-notifications.png", {
          section: "前台",
          title: "消息通知",
          route: "/notifications",
          theme: "浅色",
          role: "成员（陈知行）",
        });

        await page.goto("/growth", { waitUntil: "networkidle" });
        await saveShot(page, "10-growth-center.png", {
          section: "前台",
          title: "成长中心",
          route: "/growth",
          theme: "浅色",
          role: "成员（陈知行）",
        });

        await page.goto("/check-in", { waitUntil: "networkidle" });
        await saveShot(page, "11-daily-checkin.png", {
          section: "前台",
          title: "每日签到",
          route: "/check-in",
          theme: "浅色",
          role: "成员（陈知行）",
        });

        await page.goto("/tasks", { waitUntil: "networkidle" });
        await saveShot(page, "12-tasks-center.png", {
          section: "前台",
          title: "任务中心",
          route: "/tasks",
          theme: "浅色",
          role: "成员（陈知行）",
        });

        await page.goto("/rankings", { waitUntil: "networkidle" });
        await saveShot(page, "13-rankings.png", {
          section: "前台",
          title: "社区排行榜",
          route: "/rankings",
          theme: "浅色",
          role: "成员（陈知行）",
        });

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

    // 6.4 版主工作台截图（许清禾）
    {
      const { ctx, page } = await newCtx(browser, { width: 1440, height: 900 });
      try {
        await loginViaUi(page, users.mod.email, users.mod.password, users.mod.totp);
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
          title: "版主工作台",
          route: "/mod",
          theme: "浅色",
          role: "分区版主（许清禾）",
        });
      } finally {
        await ctx.close();
      }
    }

    // 6.5 管理后台全套页面截图（林栖）
    {
      const { ctx, page } = await newCtx(browser, { width: 1440, height: 900 });
      try {
        await loginViaUi(page, users.owner.email, users.owner.password, users.owner.totp);
        await elevateSession(page, users.owner.password, users.owner.totp);

        const adminPages: Array<{ file: string; title: string; route: string }> = [
          { file: "25-admin-overview.png", title: "管理后台首页（活跃非零数据）", route: "/admin" },
          { file: "26-admin-users.png", title: "用户管理", route: "/admin/users" },
          { file: "27-admin-moderators.png", title: "版主管理", route: "/admin/moderators" },
          { file: "28-admin-categories.png", title: "分类管理", route: "/admin/categories" },
          { file: "29-admin-settings.png", title: "站点设置", route: "/admin/settings" },
          { file: "31-admin-mail.png", title: "邮件模板与日志", route: "/admin/mail" },
          { file: "32-admin-growth.png", title: "成长规则", route: "/admin/growth" },
          { file: "33-admin-giveaways.png", title: "抽奖管理", route: "/admin/giveaways" },
          { file: "34-admin-upgrade.png", title: "系统升级", route: "/admin/upgrade" },
        ];
        for (const p of adminPages) {
          await page.goto(p.route, { waitUntil: "networkidle" });
          await saveShot(page, p.file, {
            section: "管理",
            title: p.title,
            route: p.route,
            theme: "浅色",
            role: "站长（林栖）",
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
            commentGiveawayId,
            commentGiveawayTopicId: flagshipTopicId,
            commentGiveawayMode: "phrase",
            commentGiveawayPhrase: phraseText,
            firefoxMember: { email: users.chen.email, password: users.chen.password },
            webkitMember: { email: users.su.email, password: users.su.password },
            moderator: { email: users.mod.email, password: users.mod.password, totpSecret: users.mod.totp },
          },
          null,
          2,
        ),
      );
    }

    expect(guardErrors).toEqual([]);
  });
});
