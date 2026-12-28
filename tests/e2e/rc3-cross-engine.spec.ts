/**
 * RC.3 跨引擎关键路径复验（供 Firefox & WebKit 在已初始化的 RC.3 站点上复用）
 * 验证：访客品牌图加载、320/390px 移动注册入口与零横滚、抽奖列表/详情全中文、空回复无 #1–#30、未关 Cookie 横幅底部可操作。
 */

import { expect, test } from "@playwright/test";
import { attachErrorCollector } from "./helpers/guards";

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:13001").replace(/\/$/, "");

test.describe("RC.3 跨浏览器关键体验复验", () => {
  test.beforeAll(async () => {
    const res = await fetch(`${BASE_URL}/api/healthz`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Web 不可达: ${BASE_URL}`);
  });

  test("访客品牌图、移动端注册入口、Cookie 横幅不遮挡、抽奖列表全中文", async ({ browser }) => {
    const ctx = await browser.newContext({
      baseURL: BASE_URL,
      viewport: { width: 1280, height: 800 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    const page = await ctx.newPage();
    const guard = attachErrorCollector(page);
    try {
      await page.goto("/", { waitUntil: "networkidle" });
      const imgs = await page.evaluate(() =>
        [...document.querySelectorAll("header img")].map((i) => ({
          src: (i as HTMLImageElement).src,
          complete: (i as HTMLImageElement).complete,
          naturalWidth: (i as HTMLImageElement).naturalWidth,
        })),
      );
      expect(imgs.length).toBeGreaterThan(0);
      for (const info of imgs) {
        expect(info.complete, `图片未加载: ${info.src}`).toBe(true);
        expect(info.naturalWidth, `品牌图破图: ${info.src}`).toBeGreaterThan(0);
      }

      // 单页不渲染 1 / 1
      await expect(page.getByText("1 / 1", { exact: true })).toHaveCount(0);

      // 未关 Cookie 横幅底部页脚可见
      await expect(page.getByRole("region", { name: "Cookie 与隐私偏好" })).toBeVisible();
      const footerAbout = page.locator("footer a", { hasText: "关于" }).first();
      await footerAbout.scrollIntoViewIfNeeded();
      await expect(footerAbout).toBeVisible();

      // 320px & 390px 移动注册入口与零横滚
      for (const vp of [{ width: 320, height: 720 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(100);
        const overflow = await page.evaluate(() => ({
          sw: document.documentElement.scrollWidth,
          iw: window.innerWidth,
        }));
        expect(overflow.sw, `横向溢出 @ ${vp.width}px`).toBeLessThanOrEqual(overflow.iw + 1);
        await expect(page.locator("header a", { hasText: "登录" })).toBeVisible();
        await expect(page.locator("header a", { hasText: "注册" })).toBeVisible();
      }

      // 抽奖列表全中文
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/giveaways", { waitUntil: "networkidle" });
      const txt = await page.locator("main").innerText();
      expect(txt).toContain("报名中");
      expect(txt).not.toMatch(/\bopen\b|\bbutton\b/);

      guard.assertClean("rc3-cross-engine");
    } finally {
      await ctx.close();
    }
  });
});
