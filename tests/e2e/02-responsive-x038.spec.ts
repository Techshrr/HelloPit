import { expect, test } from "@playwright/test";
import { attachErrorCollector } from "./helpers/guards";
import {
  injectSessionCookie,
  LONG_HOST_DOMAIN,
  setupFixtures,
  teardownFixtures,
  type E2EFixtures,
} from "./helpers/fixtures";

const VIEWPORTS = [
  { width: 320, height: 720 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
] as const;

let fx: E2EFixtures;

test.beforeAll(async () => {
  fx = await setupFixtures("x038");
});

test.afterAll(async () => {
  if (fx) {
    await teardownFixtures(fx);
  }
});

async function assertNoHorizontalOverflow(page: import("@playwright/test").Page, label: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label} 横向溢出: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

test.describe("5 视口响应式零横滚与 X038 专项（320px + 纯键盘）", () => {
  test("核心公开页在 320/390/768/1024/1440 下无整页横向滚动", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = attachErrorCollector(page);

    try {
      const publicPaths = ["/", `/t/${fx.topicId}`, "/login", `/jump/${fx.longHostRef}`];
      for (const routePath of publicPaths) {
        await page.goto(routePath, { waitUntil: "networkidle" });
        for (const vp of VIEWPORTS) {
          await page.setViewportSize(vp);
          await page.waitForTimeout(100);
          await assertNoHorizontalOverflow(page, `${routePath} @ ${vp.width}x${vp.height}`);
        }
      }
      errors.assertClean("5-viewport-public");
    } finally {
      await context.close();
    }
  });

  test("X038 · 320px 与纯键盘验收超长域名 /jump/[ref] 与警告态拦截", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 320, height: 720 } });
    const page = await context.newPage();
    const errors = attachErrorCollector(page);

    try {
      // 1. 超长主机名外链确认页
      const res = await page.goto(`/jump/${fx.longHostRef}`, { waitUntil: "networkidle" });
      expect(res!.status()).toBe(200);
      expect(new URL(page.url()).pathname).toBe(`/jump/${fx.longHostRef}`);
      await assertNoHorizontalOverflow(page, "jump-long-host @ 320");

      // 主机完整可读（无被截断消失）
      const bodyText = await page.locator("body").innerText();
      expect(bodyText).toContain(LONG_HOST_DOMAIN);

      // 默认焦点在返回按钮/链接上（GET 不外跳）
      const activeElInfo = await page.evaluate(() => {
        const el = document.activeElement;
        return {
          tag: el?.tagName ?? "",
          text: el?.textContent?.trim() ?? "",
          href: el instanceof HTMLAnchorElement ? el.getAttribute("href") : null,
        };
      });
      expect(activeElInfo.tag, "默认焦点应位于返回链接").toBe("A");
      expect(activeElInfo.text).toMatch(/返回/);

      // 纯键盘 Tab 可到达「继续访问」按钮（不点击外跳）
      await page.keyboard.press("Tab");
      const focusedTexts: string[] = [];
      for (let i = 0; i < 6; i++) {
        const t = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
        focusedTexts.push(t);
        if (t.includes("继续访问")) break;
        await page.keyboard.press("Tab");
      }
      expect(focusedTexts.some((t) => t.includes("继续访问")), "Tab 应能聚焦继续访问按钮").toBe(true);

      // 2. 警告态（HTTP + IDN）未预勾复选框且不可绕过继续
      await page.goto(`/jump/${fx.warnRef}`, { waitUntil: "networkidle" });
      await assertNoHorizontalOverflow(page, "jump-warn @ 320");
      const ackBox = page.locator('input[type="checkbox"][name="acknowledged"]');
      await expect(ackBox).toBeVisible();
      await expect(ackBox).not.toBeChecked();
      await expect(ackBox).toHaveAttribute("required", "");

      // 3. 阻断态不渲染继续访问按钮且无横滚
      await page.goto(`/jump/${fx.blockedRef}`, { waitUntil: "networkidle" });
      await assertNoHorizontalOverflow(page, "jump-blocked @ 320");
      await expect(page.getByRole("button", { name: "继续访问" })).toHaveCount(0);
      await expect(page.locator("h1")).toContainText("此链接已被限制");

      errors.assertClean("x038-jump");
    } finally {
      await context.close();
    }
  });

  test("X038 · 320px 与纯键盘验收 /check-in 7列月历与领奖页 /me/giveaways/[id]/claim", async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 320, height: 720 } });
    await injectSessionCookie(context, fx, fx.member);
    const page = await context.newPage();
    const errors = attachErrorCollector(page);

    try {
      // /check-in 5 视口与 320px 键盘方向键验收
      await page.goto("/check-in", { waitUntil: "networkidle" });
      for (const vp of VIEWPORTS) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(80);
        await assertNoHorizontalOverflow(page, `/check-in @ ${vp.width}x${vp.height}`);
      }
      await page.setViewportSize({ width: 320, height: 720 });
      await page.waitForTimeout(80);

      const grid = page.getByRole("grid");
      await expect(grid).toBeVisible();
      const cells = grid.getByRole("gridcell");
      const cellCount = await cells.count();
      expect(cellCount).toBeGreaterThanOrEqual(28);

      // 验证星期一到星期日 7 列齐备
      const gridCols = await grid.evaluate(
        (el) => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length,
      );
      expect(gridCols, "月历应保持 7 列布局").toBe(7);

      // 纯键盘方向键移动焦点
      const selectedCell = grid.locator('button[tabindex="0"]').first();
      await selectedCell.focus();
      const beforeLabel = await selectedCell.getAttribute("aria-label");
      await page.keyboard.press("ArrowLeft");
      let afterLabel = await page.evaluate(
        () => document.activeElement?.getAttribute("aria-label") ?? "",
      );
      if (afterLabel === beforeLabel) {
        await page.keyboard.press("ArrowRight");
        afterLabel = await page.evaluate(
          () => document.activeElement?.getAttribute("aria-label") ?? "",
        );
      }
      expect(afterLabel, "方向键应能在月历日期间移动焦点").not.toBe(beforeLabel);

      // /me/giveaways/[id]/claim 5 视口无横滚且核心交互可达
      await page.goto(`/me/giveaways/${fx.claimGiveawayId}/claim`, { waitUntil: "networkidle" });
      for (const vp of VIEWPORTS) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(80);
        await assertNoHorizontalOverflow(
          page,
          `/me/giveaways/${fx.claimGiveawayId}/claim @ ${vp.width}x${vp.height}`,
        );
      }
      await page.setViewportSize({ width: 320, height: 720 });
      const actionBtn = page.locator("main button, main a").first();
      await expect(actionBtn).toBeVisible();

      errors.assertClean("x038-checkin-claim");
    } finally {
      await context.close();
    }
  });
});
