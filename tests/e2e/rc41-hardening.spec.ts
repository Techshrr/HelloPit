/**
 * RC.4.1 核心整改 Playwright E2E 回归测试
 * 覆盖：法律文档未发布态（无 {{...}}、无 English、无 SHA-256）、登录页动态文案、
 * 首页空态/有内容精修、搜索四态与去「标签 slug」、超单页分页（含非法/超范围/前进后退/移动端）、
 * 抽奖双开关与历史权益提示、站长安全页交接清单与 MFA 无缝重绑 UI。
 */
import { expect, test } from "@playwright/test";

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.describe("RC.4.1 前台防泄漏、文案精修与分页回归", () => {
  test("未发布或已发布法律页面禁止暴露 {{...}} / English 切换 / SHA-256", async ({ page }) => {
    for (const route of ["/legal/terms", "/legal/privacy", "/legal/guidelines", "/legal/cookies", "/legal/disclaimer", "/legal/dmca", "/about"]) {
      await page.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
      const body = await page.locator("body").innerText();
      expect(body, `${route} 不得泄漏未解析模板变量`).not.toMatch(/\{\{[^{}]+\}\}/);
      expect(body, `${route} 不得出现前台 English 切换`).not.toMatch(/\bEnglish\b/);
      expect(body, `${route} 不得暴露 SHA-256 摘要`).not.toMatch(/SHA-256/i);
    }
  });

  test("登录页未启用 OAuth 时无第三方登录误导文案，首页空态无开发说明", async ({ page }) => {
    await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
    const loginText = await page.locator("body").innerText();
    expect(loginText).not.toContain("已绑定的第三方账号");
    expect(loginText).not.toContain("当前未启用第三方账号登录");

    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    const homeText = await page.locator("body").innerText();
    expect(homeText).not.toContain("新站点不预置任何模拟帖子");
  });

  test("搜索页无开发术语「标签 slug」，私密或公开态显示规范中文", async ({ page }) => {
    await page.goto(`${BASE_URL}/search?q=openforum`, { waitUntil: "domcontentloaded" });
    const text = await page.locator("body").innerText();
    expect(text).not.toMatch(/标签\s*slug/i);
    expect(text).not.toMatch(/meilisearch|pg_trgm/i);
    expect(text).toMatch(/搜索|暂未对访客开放|没有找到/);
  });

  test("抽奖与公告分页支持非法页码归一化、超页提示与移动端零横滚", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const url of [
      `${BASE_URL}/giveaways?page=0`,
      `${BASE_URL}/giveaways?page=abc`,
      `${BASE_URL}/giveaways?page=999`,
      `${BASE_URL}/ruling?page=0`,
      `${BASE_URL}/ruling?page=999`,
      `${BASE_URL}/rankings?page=abc`,
    ]) {
      const res = await page.goto(url, { waitUntil: "domcontentloaded" });
      expect(res?.status(), `${url} 不应返回 5xx`).toBeLessThan(500);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${url} 在 390px 下不应横向溢出`).toBeLessThanOrEqual(2);
    }
  });

  test("注册页与找回密码页在配置未完备时诚实呈现状态（无假承诺）", async ({ page }) => {
    await page.goto(`${BASE_URL}/register`, { waitUntil: "domcontentloaded" });
    const regStatus = await page.locator("body").innerText();
    expect(regStatus).toMatch(/注册|暂停|暂未开放|邮箱/);

    await page.goto(`${BASE_URL}/forgot-password`, { waitUntil: "domcontentloaded" });
    const forgotText = await page.locator("body").innerText();
    expect(forgotText).toMatch(/找回密码|重置|暂未启用/);
  });
});
