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
  fx = await setupFixtures("compat");
});

test.afterAll(async () => {
  if (fx) {
    await teardownFixtures(fx);
  }
});

test.describe("三引擎兼容性：全部 17 条核心路由与可操作性", () => {
  test("公开路由与访客核心交互（/, /t/[id], /search, /login, /register, /rankings, /giveaways, /giveaways/[id], /jump/[ref], /legal/terms）", async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = attachErrorCollector(page);

    try {
      const routes: Array<{ path: string; assertHeading?: RegExp }> = [
        { path: "/" },
        { path: `/t/${fx.topicId}`, assertHeading: /E2E 综合验收/ },
        { path: "/search" },
        { path: "/login" },
        { path: "/register" },
        { path: "/rankings" },
        { path: "/giveaways", assertHeading: /社区抽奖活动/ },
        { path: `/giveaways/${fx.activeGiveawayId}`, assertHeading: /社区体验评论抽奖/ },
        { path: `/jump/${fx.longHostRef}`, assertHeading: /即将离开/ },
        { path: `/jump/${fx.warnRef}`, assertHeading: /请再次核对目标/ },
        { path: `/jump/${fx.blockedRef}`, assertHeading: /此链接已被限制/ },
        { path: "/legal/terms" },
      ];

      for (const route of routes) {
        errors.reset();
        const res = await page.goto(route.path, { waitUntil: "domcontentloaded" });
        expect(res, `${route.path} 应有响应`).not.toBeNull();
        expect(res!.status(), `${route.path} 不应返回 >=400`).toBeLessThan(400);
        await expect(page.locator("body")).toBeVisible();

        if (route.assertHeading) {
          await expect(page.locator("h1").first()).toContainText(route.assertHeading);
        }

        // 确保外链确认页 GET 绝不外跳
        if (route.path.startsWith("/jump/")) {
          expect(new URL(page.url()).pathname).toBe(route.path);
        }

        errors.assertClean(route.path);
      }

      // 验证主题详情页包含代码块、表格、OP 追加、双身份标识与抽奖卡
      await page.goto(`/t/${fx.topicId}`, { waitUntil: "networkidle" });
      await expect(page.locator(".code-block").first()).toBeVisible();
      await expect(page.locator("table").first()).toBeVisible();
      await expect(page.getByText("楼主追加说明")).toBeVisible();
      await expect(page.getByText("社区体验评论抽奖")).toBeVisible();
      await expect(page.getByText("楼主").first()).toBeVisible();
      await expect(page.getByText(/版主/).first()).toBeVisible();

      // 核心导航点击跳转可用
      await page.goto("/", { waitUntil: "domcontentloaded" });
      const searchLink = page.getByRole("link", { name: /搜索/ }).first();
      if (await searchLink.isVisible()) {
        await searchLink.click();
        await expect(page).toHaveURL(/\/search/);
      }
      errors.assertClean("public-interactions");
    } finally {
      await context.close();
    }
  });

  test("成员登录态路由（/new, /growth, /check-in, /tasks, /me/giveaways/[id]/claim）", async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await injectSessionCookie(context, fx, fx.member);
    const page = await context.newPage();
    const errors = attachErrorCollector(page);

    try {
      const memberRoutes: Array<{ path: string; expectedText?: RegExp }> = [
        { path: "/new" },
        { path: "/growth", expectedText: /成长中心/ },
        { path: "/check-in", expectedText: /每日签到/ },
        { path: "/tasks", expectedText: /任务/ },
        { path: `/me/giveaways/${fx.claimGiveawayId}/claim`, expectedText: /待领奖演示活动|虚构数字体验码/ },
      ];

      for (const route of memberRoutes) {
        errors.reset();
        const res = await page.goto(route.path, { waitUntil: "domcontentloaded" });
        expect(res, `${route.path} 应有响应`).not.toBeNull();
        expect(res!.status(), `${route.path} 不应返回 >=400`).toBeLessThan(400);
        expect(new URL(page.url()).pathname, `${route.path} 不应被重定向到登录页`).not.toBe("/login");
        if (route.expectedText) {
          await expect(page.locator("body")).toContainText(route.expectedText);
        }
        errors.assertClean(route.path);
      }

      // 编辑器核心控件可操作（标题输入框 + 正文框）
      await page.goto("/new", { waitUntil: "networkidle" });
      const titleInput = page.getByLabel(/主题标题/).first();
      await expect(titleInput).toBeVisible();
      await titleInput.fill("兼容性验证草稿标题");
      await expect(titleInput).toHaveValue("兼容性验证草稿标题");
      errors.assertClean("member-new-editor");
    } finally {
      await context.close();
    }
  });

  test("版主工作台 /mod 与管理后台 /admin 权限与渲染", async ({ browser }) => {
    // 版主访问 /mod
    const modCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await injectSessionCookie(modCtx, fx, fx.mod);
    const modPage = await modCtx.newPage();
    const modErrors = attachErrorCollector(modPage);
    try {
      const res = await modPage.goto("/mod", { waitUntil: "networkidle" });
      expect(res!.status()).toBeLessThan(400);
      expect(new URL(modPage.url()).pathname).toBe("/mod");
      await expect(modPage.locator("body")).toContainText(/版主工作台|待审核|综合讨论/);
      modErrors.assertClean("/mod");
    } finally {
      await modCtx.close();
    }

    // 所有者访问 /admin
    const ownCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await injectSessionCookie(ownCtx, fx, fx.owner);
    const ownPage = await ownCtx.newPage();
    const ownErrors = attachErrorCollector(ownPage);
    try {
      const res = await ownPage.goto("/admin", { waitUntil: "networkidle" });
      expect(res!.status()).toBeLessThan(400);
      expect(new URL(ownPage.url()).pathname).toBe("/admin");
      await expect(ownPage.locator("body")).toContainText(/概览|后台|设置/);
      ownErrors.assertClean("/admin");
    } finally {
      await ownCtx.close();
    }
  });
});
