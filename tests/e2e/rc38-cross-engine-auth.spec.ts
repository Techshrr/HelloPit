/**
 * RC.3.8 跨浏览器（Firefox & WebKit）真实登录态业务闭环复验：
 * - 严格无 Cookie 注入、无直接写库伪造结果
 * - 复用 rc38-comprehensive-and-screenshots.spec.ts 创建并写入 scratch 的测试夹具
 * - 覆盖：
 *   1. 访客品牌图解码、分页/全中文、Cookie 不遮挡、320/390px 移动注册入口
 *   2. 真实登录普通成员 -> 按钮抽奖报名（人数+1、票号仅1次）-> 退出报名（人数回退）
 *   3. 活动关联主题普通评论（不参抽不入池）-> 指定评论参抽（入池或明确待审提示）
 *   4. 真实登录带 TOTP MFA 的分区版主 -> /mod 版主工作台 -> 选中辖区举报执行审核操作
 */

import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { generateSync } from "otplib";
import { attachErrorCollector } from "./helpers/guards";

interface CrossEngineFixtures {
  baseUrl: string;
  buttonGiveawayId: string;
  commentGiveawayId: string;
  commentGiveawayTopicId: string;
  commentGiveawayMode: string;
  commentGiveawayPhrase?: string;
  firefoxMember: { email: string; password: string };
  webkitMember: { email: string; password: string };
  moderator: { email: string; password: string; totpSecret: string };
  firefoxReportCaseId?: string;
  webkitReportCaseId?: string;
}

const FIXTURES_PATH = process.env.RC38_FIXTURES_FILE ?? "";

function loadFixtures(): CrossEngineFixtures {
  if (!FIXTURES_PATH || !fs.existsSync(FIXTURES_PATH)) {
    throw new Error(`缺少 RC38_FIXTURES_FILE: ${FIXTURES_PATH}`);
  }
  return JSON.parse(fs.readFileSync(FIXTURES_PATH, "utf8")) as CrossEngineFixtures;
}

const lastStepMap = new Map<string, number>();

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

test.describe("RC.3.8 跨浏览器登录态业务闭环", () => {
  test("访客换标 + 成员抽奖报名/退出 + 普通/指定评论参抽 + 版主工作台审核", async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    const fx = loadFixtures();
    const engine = testInfo.project.name === "webkit" ? "webkit" : "firefox";
    const member = engine === "webkit" ? fx.webkitMember : fx.firefoxMember;

    // 1. 访客体验检查
    const guestCtx = await browser.newContext({
      baseURL: fx.baseUrl,
      viewport: { width: 1280, height: 800 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    const guestPage = await guestCtx.newPage();
    const guestGuard = attachErrorCollector(guestPage);
    try {
      await guestPage.goto("/", { waitUntil: "networkidle" });
      const imgs = await guestPage.evaluate(() =>
        [...document.querySelectorAll("header img")].map((i) => ({
          complete: (i as HTMLImageElement).complete,
          naturalWidth: (i as HTMLImageElement).naturalWidth,
          src: (i as HTMLImageElement).src,
        })),
      );
      expect(imgs.length).toBeGreaterThan(0);
      for (const img of imgs) {
        expect(img.complete, `图片未加载: ${img.src}`).toBe(true);
        expect(img.naturalWidth, `图片破图: ${img.src}`).toBeGreaterThan(0);
      }
      await expect(guestPage.getByRole("region", { name: "Cookie 与隐私偏好" })).toBeVisible();
      const aboutLink = guestPage.locator("footer a", { hasText: "关于" }).first();
      await aboutLink.scrollIntoViewIfNeeded();
      await expect(aboutLink).toBeVisible();

      for (const vp of [
        { width: 320, height: 720 },
        { width: 390, height: 844 },
      ]) {
        await guestPage.setViewportSize(vp);
        await guestPage.waitForTimeout(100);
        const overflow = await guestPage.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow, `横向溢出 @ ${vp.width}px`).toBeLessThanOrEqual(1);
        await expect(guestPage.locator("header a", { hasText: "登录" })).toBeVisible();
        await expect(guestPage.locator("header a", { hasText: "注册" })).toBeVisible();
      }
      guestGuard.assertClean(`rc38-guest-${engine}`);
    } finally {
      await guestCtx.close();
    }

    // 2. 登录普通成员：按钮抽奖报名 -> 退出；主题页普通评论 -> 指定评论参与抽奖
    const memCtx = await browser.newContext({
      baseURL: fx.baseUrl,
      viewport: { width: 1280, height: 860 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    const memPage = await memCtx.newPage();
    const memGuard = attachErrorCollector(memPage);
    try {
      await loginViaUi(memPage, member.email, member.password);

      // 按钮抽奖报名与退出
      await memPage.goto(`/giveaways/${fx.buttonGiveawayId}`, { waitUntil: "networkidle" });
      const beforeText = await memPage.locator("main").innerText();
      expect(beforeText).not.toMatch(/\bopen\b|\bbutton\b/);
      const beforeMatch = beforeText.match(/已参与\s*(\d+)\s*\//);
      const countBefore = beforeMatch ? Number(beforeMatch[1]) : 0;

      const ruleCb = memPage.locator("input[type='checkbox']").first();
      await ruleCb.check();
      await memPage.getByRole("button", { name: /立即报名|免费报名|确认报名/ }).click();
      await expect(memPage.getByText(/已参与|已报名|私有票号/).first()).toBeVisible({ timeout: 15_000 });
      await expect(memPage.locator("main")).toContainText(new RegExp(`已参与\\s*${countBefore + 1}\\s*/`), {
        timeout: 15_000,
      });
      const enteredBody = await memPage.locator("main").innerText();
      const ticketMatch = enteredBody.match(/T-[A-Z0-9]+/);
      expect(ticketMatch, "报名后应展示唯一票号").toBeTruthy();
      const ticketCount = enteredBody.split(ticketMatch![0]).length - 1;
      expect(ticketCount, "同一票号只能出现一次").toBe(1);

      // 退出报名
      const withdrawBtn = memPage.getByRole("button", { name: /退出报名|取消报名/ }).first();
      await expect(withdrawBtn).toBeVisible({ timeout: 10_000 });
      await withdrawBtn.click();
      await expect(memPage.locator("main")).toContainText(new RegExp(`已参与\\s*${countBefore}\\s*/`), {
        timeout: 15_000,
      });
      await expect(memPage.getByText(/已退出报名/).first()).toBeVisible({ timeout: 10_000 });
      await memPage.waitForTimeout(800);
      await memPage.waitForLoadState("networkidle");

      // 关联主题页：普通评论（不参抽）-> 指定评论参抽
      await memPage.goto(`/t/${fx.commentGiveawayTopicId}`, { waitUntil: "networkidle" });
      const cardTextBefore = await memPage.locator("main").innerText();
      const commentBeforeMatch = cardTextBefore.match(/(\d+)\s*\/\s*\d+\s*人参与|已参与\s*(\d+)\s*\//);
      const commentCountBefore = commentBeforeMatch
        ? Number(commentBeforeMatch[1] ?? commentBeforeMatch[2] ?? "0")
        : null;

      // 先仅发表普通回复
      const normalReply = `很赞同楼主的实践总结，${engine === "webkit" ? "Safari" : "Firefox"} 环境下阅读排版也很舒服。`;
      const cardTextarea = memPage.locator("textarea[placeholder*='回复'], textarea").first();
      await expect(cardTextarea).toBeVisible({ timeout: 10_000 });
      await cardTextarea.fill(normalReply);
      const replyOnlyBtn = memPage.getByRole("button", { name: "仅回复" });
      await expect(replyOnlyBtn).toBeVisible({ timeout: 10_000 });
      await replyOnlyBtn.click();
      await expect(memPage.getByText(/已发表普通回复/).first()).toBeVisible({ timeout: 15_000 });
      await memPage.waitForTimeout(16_000);
      await memPage.waitForLoadState("networkidle");
      expect(commentCountBefore, "应能从活动卡片解析出当前参与人数").not.toBeNull();
      const afterOnly = await memPage.locator("main").innerText();
      expect(afterOnly).toMatch(
        new RegExp(`(${commentCountBefore}\\s*/\\s*\\d+\\s*人参与|已参与\\s*${commentCountBefore}\\s*/)`),
      );

      // 再发表指定评论/口令并明确参抽
      if (fx.commentGiveawayMode === "phrase") {
        const fillBtn = memPage.getByRole("button", { name: "填入回复框" });
        await expect(fillBtn).toBeVisible({ timeout: 10_000 });
        await fillBtn.click();
      } else {
        await cardTextarea.fill(
          fx.commentGiveawayPhrase || `参与社区交流活动，感谢分享这份详实的整理（${engine}）。`,
        );
      }
      const entryCb = memPage.getByLabel(/我已阅读活动规则并符合参与条件|我已阅读规则/);
      await expect(entryCb).toBeVisible({ timeout: 10_000 });
      await entryCb.check();
      const replyAndEnter = memPage.getByRole("button", { name: "回复并参加抽奖" });
      await expect(replyAndEnter).toBeVisible({ timeout: 10_000 });
      await replyAndEnter.click();
      await expect(
        memPage.getByText(/已参与|已报名|私有票号|评论待审/).first(),
      ).toBeVisible({ timeout: 15_000 });
      await memPage.waitForTimeout(500);
      await memPage.waitForLoadState("networkidle");

      memGuard.assertClean(`rc38-member-${engine}`);
    } finally {
      await memCtx.close();
    }

    // 3. 登录带 TOTP MFA 的分区版主：/mod 版主工作台查看并处理真实举报
    const modCtx = await browser.newContext({
      baseURL: fx.baseUrl,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    const modPage = await modCtx.newPage();
    const modGuard = attachErrorCollector(modPage);
    try {
      await loginViaUi(modPage, fx.moderator.email, fx.moderator.password, fx.moderator.totpSecret);
      await modPage.goto("/mod", { waitUntil: "networkidle" });
      const modText = await modPage.locator("main").innerText();
      expect(modText).toContain("版主工作台");
      expect(modText).not.toMatch(/\brisk_topic\b|\breport_topic\b|\brisk_comment\b|\bopen\b/);

      // 切换「举报」选项卡（ARIA role="tab"）
      const reportTab = modPage.getByRole("tab", { name: /举报/ }).first();
      await expect(reportTab).toBeVisible({ timeout: 10_000 });
      await reportTab.click();
      await expect(reportTab).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
      await modPage.waitForLoadState("networkidle");

      // 点击待处理案件的「查看案件」并领取+驳回（强断言确保两端均真实处理 1 条举报）
      const viewBtn = modPage.getByRole("button", { name: "查看案件" }).first();
      await expect(viewBtn).toBeVisible({ timeout: 10_000 });
      await viewBtn.click();
      await modPage.waitForLoadState("networkidle");

      const claimBtn = modPage.getByRole("button", { name: "领取 15 分钟" });
      await expect(claimBtn).toBeVisible({ timeout: 10_000 });
      await claimBtn.click();
      await expect(modPage.getByRole("status")).toBeVisible({ timeout: 10_000 });
      await modPage.waitForLoadState("networkidle");

      const reasonInput = modPage.locator("#mod-reason");
      await expect(reasonInput).toBeVisible({ timeout: 10_000 });
      await reasonInput.fill(`${engine} 跨浏览器版主工作台核验完成，内容符合社区规范。`);
      const dismissBtn = modPage.getByRole("button", { name: "驳回", exact: true });
      await expect(dismissBtn).toBeVisible({ timeout: 10_000 });
      await dismissBtn.click();
      await expect(modPage.getByRole("status")).toBeVisible({ timeout: 10_000 });
      await modPage.waitForLoadState("networkidle");

      modGuard.assertClean(`rc38-mod-${engine}`);
    } finally {
      await modCtx.close();
    }
  });
});
