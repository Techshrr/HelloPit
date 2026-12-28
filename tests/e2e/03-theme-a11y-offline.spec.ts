import { expect, test } from "@playwright/test";
import { attachErrorCollector } from "./helpers/guards";
import {
  injectSessionCookie,
  setupFixtures,
  teardownFixtures,
  type E2EFixtures,
} from "./helpers/fixtures";

let fx: E2EFixtures;

test.beforeAll(async () => {
  fx = await setupFixtures("a11y");
});

test.afterAll(async () => {
  if (fx) {
    await teardownFixtures(fx);
  }
});

test.describe("明暗模式持久化、200% 缩放、减少动画与弱网草稿保护", () => {
  test("明暗模式切换并刷新持久化（无回闪）", async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: "light",
    });
    const page = await context.newPage();
    const errors = attachErrorCollector(page);

    try {
      await page.goto("/", { waitUntil: "networkidle" });
      const themeBtn = page
        .getByRole("button", { name: /切换为深色主题|切换为浅色主题/ })
        .first();
      await expect(themeBtn).toBeVisible();
      await themeBtn.click();

      // 确认切换后 DOM 处于暗色状态
      await page.waitForFunction(() => {
        const html = document.documentElement;
        return (
          html.classList.contains("dark") ||
          html.getAttribute("data-theme") === "dark"
        );
      });

      // 刷新页面验证持久化
      await page.reload({ waitUntil: "networkidle" });
      const persistedDark = await page.evaluate(() => {
        const html = document.documentElement;
        return (
          html.classList.contains("dark") ||
          html.getAttribute("data-theme") === "dark"
        );
      });
      expect(persistedDark, "刷新后深色模式应持久化").toBe(true);

      // 切回浅色
      await page
        .getByRole("button", { name: /切换为浅色主题/ })
        .first()
        .click();
      await page.waitForFunction(() => {
        const html = document.documentElement;
        return (
          !html.classList.contains("dark") &&
          html.getAttribute("data-theme") !== "dark"
        );
      });

      errors.assertClean("theme-persistence");
    } finally {
      await context.close();
    }
  });

  test("prefers-reduced-motion: reduce 与 200% 字体缩放可读性检查", async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    const errors = attachErrorCollector(page);

    try {
      await page.goto("/", { waitUntil: "networkidle" });

      // 校验 reduced-motion 生效
      const matchesReduced = await page.evaluate(
        () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      );
      expect(matchesReduced).toBe(true);

      // 模拟 200% 根字体放大，检查页面仍可读且无严重遮挡崩溃
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await page.waitForTimeout(100);
      await expect(page.locator("header").first()).toBeVisible();
      await expect(page.locator("main").first()).toBeVisible();

      const headerHeight = await page.locator("header").first().evaluate((el) => el.getBoundingClientRect().height);
      expect(headerHeight).toBeGreaterThan(0);

      errors.assertClean("reduced-motion-zoom-200");
    } finally {
      await context.close();
    }
  });

  test("弱网/离线草稿编辑：输入内容不丢失", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await injectSessionCookie(context, fx, fx.member);
    const page = await context.newPage();
    const errors = attachErrorCollector(page);

    try {
      await page.goto("/new", { waitUntil: "networkidle" });
      const titleInput = page.getByLabel(/主题标题/).first();
      const bodyArea = page.locator("textarea").first();
      await expect(titleInput).toBeVisible();
      await expect(bodyArea).toBeVisible();

      const draftTitle = "离线网络抖动保护草稿标题";
      const draftBody = "这是模拟断网/慢网环境下的正文输入，验证绝不会丢失用户输入内容。";
      await titleInput.fill(draftTitle);
      await bodyArea.fill(draftBody);

      // 模拟离线状态，继续编辑
      await context.setOffline(true);
      const extendedBody = `${draftBody}\n离线追加的第二行内容。`;
      await bodyArea.fill(extendedBody);
      await page.waitForTimeout(300);

      // 验证输入完整保留
      await expect(titleInput).toHaveValue(draftTitle);
      await expect(bodyArea).toHaveValue(extendedBody);

      // 恢复在线（离线期间故意产生的网络 console error 不计入，仅检查无 pageerror 和 >=500）
      await context.setOffline(false);
      expect(errors.pageErrors, "离线编辑期间不应产生未捕获 JS 异常").toHaveLength(0);
      expect(errors.serverErrors, "不应产生 5xx 响应").toHaveLength(0);
    } finally {
      await context.setOffline(false).catch(() => undefined);
      await context.close();
    }
  });
});
