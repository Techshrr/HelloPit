import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { attachErrorCollector } from "./helpers/guards";
import {
  E2E_BASE_URL,
  injectSessionCookie,
  REBRAND_LONG_40_NAME,
  REBRAND_SHORT_NAME,
  restoreOriginalSiteName,
  setSiteBrandName,
  setupFixtures,
  teardownFixtures,
  type E2EFixtures,
} from "./helpers/fixtures";

const SHOT_DIR = path.join(process.cwd(), "artifacts", "2026-12-28");

let fx: E2EFixtures;

test.beforeAll(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fx = await setupFixtures("shot");
});

test.afterAll(async () => {
  if (fx) {
    await teardownFixtures(fx);
  }
});

test.describe("全站改名实测与 14 张真实浏览器视觉截图存证", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "截图与改名实测仅在 Chromium 执行一次");

  test("采集 12 张基础截图（亮/暗首页、320px、详情、编辑器、登录、X038、版主、后台）", async ({
    browser,
  }) => {
    // 1. 访客桌面亮色 / 暗色 + 登录页 + 首页 320px + 主题详情
    const guestCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "light",
    });
    const guestPage = await guestCtx.newPage();
    const guestErrors = attachErrorCollector(guestPage);

    try {
      // 01-home-desktop-light.png
      await guestPage.goto("/", { waitUntil: "networkidle" });
      await guestPage.screenshot({
        path: path.join(SHOT_DIR, "01-home-desktop-light.png"),
        fullPage: false,
      });

      // 02-home-desktop-dark.png
      await guestPage
        .getByRole("button", { name: /切换为深色主题/ })
        .first()
        .click();
      await guestPage.waitForFunction(() => {
        const html = document.documentElement;
        return html.classList.contains("dark") || html.getAttribute("data-theme") === "dark";
      });
      await guestPage.waitForTimeout(200);
      await guestPage.screenshot({
        path: path.join(SHOT_DIR, "02-home-desktop-dark.png"),
        fullPage: false,
      });

      // 切回亮色继续拍剩余截图
      await guestPage
        .getByRole("button", { name: /切换为浅色主题/ })
        .first()
        .click();
      await guestPage.waitForFunction(() => {
        const html = document.documentElement;
        return !html.classList.contains("dark") && html.getAttribute("data-theme") !== "dark";
      });

      // 04-topic-detail-desktop.png
      await guestPage.goto(`/t/${fx.topicId}`, { waitUntil: "networkidle" });
      await guestPage.screenshot({
        path: path.join(SHOT_DIR, "04-topic-detail-desktop.png"),
        fullPage: true,
      });

      // 06-login-desktop.png
      await guestPage.goto("/login", { waitUntil: "networkidle" });
      await guestPage.screenshot({
        path: path.join(SHOT_DIR, "06-login-desktop.png"),
        fullPage: false,
      });

      // 03-home-mobile-320.png（R5 A4/A8：320px 下登录按钮直接可见；仅当注册实际开放时才展示注册按钮）
      await guestPage.setViewportSize({ width: 320, height: 720 });
      await guestPage.goto("/", { waitUntil: "networkidle" });
      await expect(guestPage.locator("header a[href='/login']")).toBeVisible();
      const canRegCheck = await guestPage.evaluate(async () => {
        const res = await fetch("/api/auth/context").catch(() => null);
        if (!res || !res.ok) return false;
        const json = (await res.json()) as { data?: { registrationAvailable?: boolean } };
        return json?.data?.registrationAvailable === true;
      });
      if (canRegCheck) {
        await expect(guestPage.locator("header a[href='/register']")).toBeVisible();
      } else {
        await expect(guestPage.locator("header a[href='/register']")).toHaveCount(0);
      }
      await guestPage.screenshot({
        path: path.join(SHOT_DIR, "03-home-mobile-320.png"),
        fullPage: false,
      });

      // 08-jump-long-host-mobile-320.png
      await guestPage.goto(`/jump/${fx.longHostRef}`, { waitUntil: "networkidle" });
      await guestPage.screenshot({
        path: path.join(SHOT_DIR, "08-jump-long-host-mobile-320.png"),
        fullPage: true,
      });

      // 09-jump-warn-blocked-mobile-320.png（警告态完整页面 + 校验阻断页可读）
      await guestPage.goto(`/jump/${fx.warnRef}`, { waitUntil: "networkidle" });
      await guestPage.screenshot({
        path: path.join(SHOT_DIR, "09-jump-warn-blocked-mobile-320.png"),
        fullPage: true,
      });

      guestErrors.assertClean("guest-screenshots");
    } finally {
      await guestCtx.close();
    }

    // 2. 成员：编辑器并排预览、签到月历 320px、领奖页 320px
    const memCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await injectSessionCookie(memCtx, fx, fx.member);
    const memPage = await memCtx.newPage();
    const memErrors = attachErrorCollector(memPage);

    try {
      // 05-editor-new-desktop.png
      await memPage.goto("/new", { waitUntil: "networkidle" });
      const titleInput = memPage.getByLabel(/主题标题/).first();
      const bodyArea = memPage.locator("textarea").first();
      await titleInput.fill("山野同行周末徒步装备清单（并排预览示例）");
      await bodyArea.fill(
        "## 核心装备\n\n- 冲锋衣（防风防水）\n- 登山杖一对\n\n```bash\necho \"Check weather before leaving\"\n```",
      );
      const previewTab = memPage.getByRole("button", { name: /并排|分屏|预览/ }).first();
      if (await previewTab.isVisible()) {
        await previewTab.click().catch(() => undefined);
      }
      await expect(memPage.locator(".of-prose").getByText("冲锋衣（防风防水）")).toBeVisible({
        timeout: 8000,
      });
      await memPage.screenshot({
        path: path.join(SHOT_DIR, "05-editor-new-desktop.png"),
        fullPage: false,
      });

      // 07-checkin-mobile-320.png
      await memPage.setViewportSize({ width: 320, height: 720 });
      await memPage.goto("/check-in", { waitUntil: "networkidle" });
      await memPage.screenshot({
        path: path.join(SHOT_DIR, "07-checkin-mobile-320.png"),
        fullPage: true,
      });

      // 10-giveaway-claim-mobile-320.png
      await memPage.goto(`/me/giveaways/${fx.claimGiveawayId}/claim`, { waitUntil: "networkidle" });
      await memPage.screenshot({
        path: path.join(SHOT_DIR, "10-giveaway-claim-mobile-320.png"),
        fullPage: true,
      });

      memErrors.assertClean("member-screenshots");
    } finally {
      await memCtx.close();
    }

    // 3. 版主工作台 1440px
    const modCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await injectSessionCookie(modCtx, fx, fx.mod);
    const modPage = await modCtx.newPage();
    const modErrors = attachErrorCollector(modPage);
    try {
      await modPage.goto("/mod", { waitUntil: "networkidle" });
      await modPage.screenshot({
        path: path.join(SHOT_DIR, "11-mod-workbench-desktop.png"),
        fullPage: false,
      });
      modErrors.assertClean("mod-screenshot");
    } finally {
      await modCtx.close();
    }

    // 4. 管理后台 1440px
    const ownCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await injectSessionCookie(ownCtx, fx, fx.owner);
    const ownPage = await ownCtx.newPage();
    const ownErrors = attachErrorCollector(ownPage);
    try {
      await ownPage.goto("/admin", { waitUntil: "networkidle" });
      await ownPage.screenshot({
        path: path.join(SHOT_DIR, "12-admin-dashboard-desktop.png"),
        fullPage: false,
      });
      ownErrors.assertClean("admin-screenshot");
    } finally {
      await ownCtx.close();
    }
  });

  test("全站改名实测（「山野同行」+ 40 字无图标长名）并采集 2 张改名截图", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await injectSessionCookie(context, fx, fx.owner);
    const page = await context.newPage();
    const errors = attachErrorCollector(page);

    try {
      // 先获取改名前 OG PNG 做对照
      const ogBeforeRes = await fetch(`${E2E_BASE_URL}/api/og/topic/${fx.topicId}`);
      expect(ogBeforeRes.status).toBe(200);
      const ogBeforeBuf = Buffer.from(await ogBeforeRes.arrayBuffer());
      expect(ogBeforeBuf.subarray(0, 4).toString("hex")).toBe("89504e47");

      // === 第一阶段：改名为「山野同行」 ===
      await setSiteBrandName(fx, REBRAND_SHORT_NAME, REBRAND_SHORT_NAME);

      // 首页标题/顶栏/页脚
      await page.goto("/", { waitUntil: "networkidle" });
      await expect(page).toHaveTitle(new RegExp(REBRAND_SHORT_NAME));
      await expect(page.locator("header").first()).toContainText(REBRAND_SHORT_NAME);
      await expect(page.locator("footer").first()).toContainText(REBRAND_SHORT_NAME);
      await page.screenshot({
        path: path.join(SHOT_DIR, "13-rebrand-shanyetongxing-desktop.png"),
        fullPage: false,
      });

      // 登录页
      await page.goto("/login", { waitUntil: "networkidle" });
      await expect(page).toHaveTitle(new RegExp(REBRAND_SHORT_NAME));
      await expect(page.locator("body")).toContainText(REBRAND_SHORT_NAME);

      // 404 页（预期返回 404，浏览器会记录资源 404 的 console message，仅核查无 pageerror 与 >=500）
      errors.assertClean("rebrand-before-404");
      const notFoundRes = await page.goto("/this-route-definitely-does-not-exist-e2e", {
        waitUntil: "networkidle",
      });
      expect(notFoundRes!.status()).toBe(404);
      await expect(page.locator("body")).toContainText(REBRAND_SHORT_NAME);
      expect(errors.pageErrors, "404 页不应有 pageerror").toHaveLength(0);
      expect(errors.serverErrors, "404 页不应有 >=500").toHaveLength(0);
      errors.reset();

      // /jump/[ref]
      await page.goto(`/jump/${fx.longHostRef}`, { waitUntil: "networkidle" });
      await expect(page.locator("h1")).toContainText(`即将离开 ${REBRAND_SHORT_NAME}`);

      // /admin
      await page.goto("/admin", { waitUntil: "networkidle" });
      await expect(page).toHaveTitle(new RegExp(REBRAND_SHORT_NAME));

      // /site.webmanifest, /feed.xml, /llms.txt
      const manifestRes = await fetch(`${E2E_BASE_URL}/site.webmanifest`);
      expect(manifestRes.status).toBe(200);
      const manifestJson = (await manifestRes.json()) as { name: string; short_name: string };
      expect(manifestJson.name).toBe(REBRAND_SHORT_NAME);
      expect(manifestJson.short_name).toBe(REBRAND_SHORT_NAME);

      const feedRes = await fetch(`${E2E_BASE_URL}/feed.xml`);
      expect(feedRes.status).toBe(200);
      const feedText = await feedRes.text();
      expect(feedText).toContain(REBRAND_SHORT_NAME);

      const llmsRes = await fetch(`${E2E_BASE_URL}/llms.txt`);
      expect(llmsRes.status).toBe(200);
      const llmsText = await llmsRes.text();
      expect(llmsText).toContain(REBRAND_SHORT_NAME);

      // /api/og/topic/[id] 验证重渲染 PNG 与改名前不同
      const ogAfterRes = await fetch(`${E2E_BASE_URL}/api/og/topic/${fx.topicId}`);
      expect(ogAfterRes.status).toBe(200);
      const ogAfterBuf = Buffer.from(await ogAfterRes.arrayBuffer());
      expect(ogAfterBuf.subarray(0, 4).toString("hex")).toBe("89504e47");
      expect(Buffer.compare(ogBeforeBuf, ogAfterBuf), "改名后 OG 图应重新渲染新站名").not.toBe(0);

      // === 第二阶段：40 字无图标长名 320px 顶栏防溢出验收 ===
      await setSiteBrandName(fx, REBRAND_LONG_40_NAME, "山野同行");
      await page.setViewportSize({ width: 320, height: 720 });
      await page.goto("/", { waitUntil: "networkidle" });
      await expect(page).toHaveTitle(new RegExp("山野同行"));

      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(
        metrics.scrollWidth,
        `40字长名在 320px 下横向溢出: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
      ).toBeLessThanOrEqual(metrics.innerWidth + 1);

      await page.screenshot({
        path: path.join(SHOT_DIR, "14-rebrand-40chars-mobile-320.png"),
        fullPage: false,
      });

      errors.assertClean("rebrand-tests");
    } finally {
      await restoreOriginalSiteName(fx).catch(() => undefined);
      await context.close();
    }
  });
});
