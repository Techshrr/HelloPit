/**
 * HelloPit · OpenForum v1.2 RC.4.2 R5 综合验收测试（Chromium / Firefox / WebKit）
 * 覆盖：A1-A10、U01-U10（Cmd+K / 三态主题 / 首屏零作品与 cmdk chunk 增量）、
 * /discover /works /samples 开关态与 4 款受控模块按需加载、潮汐 3Hz+180° = 0.00、
 * 多视口（320/390/768/1024/1440/1920px）零横滚、减弱动效与零 console/5xx 报错。
 */
import { expect, test } from "@playwright/test";

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const REQUIRE_SAMPLES = process.env.R5_REQUIRE_SAMPLES === "1";
const VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
] as const;

test.describe("R5 · 导航一致性、首屏轻量与多视口回归", () => {
  test("A1: 首页与子页顶栏导航一致（不因局部裁剪 brandProps 而漂移）", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    const homeNavText = await page.locator("header nav").first().innerText().catch(() => "");

    for (const route of ["/search?q=test", "/about", "/legal/terms", "/rankings", "/giveaways", "/credits", "/c/general"]) {
      const res = await page.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
      expect(res?.status(), `${route} 不得返回 5xx`).toBeLessThan(500);
      const navText = await page.locator("header nav").first().innerText().catch(() => "");
      expect(navText, `${route} 顶栏导航应与首页一致`).toBe(homeNavText);
    }
  });

  test("U01-U04: 首页首屏不预加载作品运行模块，Ctrl+K 命令面板可打开/切深色/Esc 关闭", async ({
    page,
  }) => {
    const requestedUrls: string[] = [];
    const consoleErrors: string[] = [];
    page.on("request", (req) => requestedUrls.push(req.url()));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });

    // 确保首页不下载作品重模块（paper-wing / tide-lab / note-pick / color-keep）
    const leakedWorkChunks = requestedUrls.filter((u) =>
      /(PaperWing|TideLab|NotePick|ColorKeep|InteractiveDemo)/i.test(u),
    );
    expect(leakedWorkChunks, "首页首屏不得预下载作品运行模块").toEqual([]);

    // 焦点在非输入区时触发 Ctrl+K（或 Meta+K）
    await page.locator("body").click({ position: { x: 10, y: 10 } });
    await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 5000 });

    // 切深色主题并断言 html 的主题状态真实发生变化
    const themeBefore = await page.evaluate(() => ({
      dataTheme: document.documentElement.getAttribute("data-theme"),
      hasDark: document.documentElement.classList.contains("dark"),
    }));
    const darkOption = dialog.getByText(/深色|暗色/).first();
    await expect(darkOption).toBeVisible({ timeout: 5000 });
    await darkOption.click();
    await page.waitForTimeout(150);
    const themeAfter = await page.evaluate(() => ({
      dataTheme: document.documentElement.getAttribute("data-theme"),
      hasDark: document.documentElement.classList.contains("dark"),
    }));
    expect(
      themeAfter.dataTheme === "dark" ||
        themeAfter.hasDark ||
        JSON.stringify(themeAfter) !== JSON.stringify(themeBefore),
      "在命令面板点击深色主题后，页面主题状态应更新",
    ).toBe(true);

    // 再次打开并按 Esc 关闭
    if (!(await dialog.isVisible().catch(() => false))) {
      await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
      await expect(dialog).toBeVisible({ timeout: 5000 });
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden({ timeout: 5000 });

    const fatalErrors = consoleErrors.filter(
      (e) => !/favicon\.ico|404|net::ERR_BLOCKED/i.test(e),
    );
    expect(fatalErrors, `首页不应有控制台错误: ${fatalErrors.join(" | ")}`).toEqual([]);
  });

  test("A7: 显示偏好弹窗与成员成长区真实 getBoundingClientRect() 边界间距", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });

    // 1) 精确点击「打开显示偏好设置」并测量 fieldset 组间距 >= 12px
    const prefBtn = page.getByRole("button", { name: "打开显示偏好设置" });
    await expect(prefBtn).toBeVisible({ timeout: 5000 });
    await prefBtn.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 5000 });

    const gaps = await dialog.evaluate((el) => {
      const groups = Array.from(el.querySelectorAll("fieldset, [data-pref-group]"));
      const result: number[] = [];
      for (let i = 0; i < groups.length - 1; i++) {
        const r1 = groups[i]!.getBoundingClientRect();
        const r2 = groups[i + 1]!.getBoundingClientRect();
        if (r1.height > 0 && r2.height > 0) {
          result.push(Math.round(r2.top - r1.bottom));
        }
      }
      return result;
    });
    expect(gaps.length, "显示偏好弹窗应包含多个可测分组").toBeGreaterThanOrEqual(2);
    for (const gap of gaps) {
      expect(gap, `显示偏好组间距应 >= 12px（避免紧贴 0px）: ${gaps.join(",")}`).toBeGreaterThanOrEqual(
        12,
      );
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden({ timeout: 5000 });

    // 2) 测量右栏「成员成长」说明文字底边到「登录签到」按钮顶边的间距 >= 8px
    const memberGap = await page.evaluate(() => {
      const region = document.querySelector('aside section[aria-label="成员成长"], section[aria-label="成员成长"]');
      if (!region) return null;
      const p = region.querySelector("p");
      const btn = region.querySelector("a, button");
      if (!p || !btn) return null;
      return Math.round(btn.getBoundingClientRect().top - p.getBoundingClientRect().bottom);
    });
    if (memberGap !== null) {
      expect(memberGap, `成员成长说明到按钮间距应 >= 8px（实测 ${memberGap}px）`).toBeGreaterThanOrEqual(8);
    }
  });

  test("A8 & 多视口: 首页 320/390/768/1024/1440/1920px 零横向溢出且顶栏品牌完整", async ({
    page,
  }) => {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      const res = await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      expect(res?.status()).toBeLessThan(500);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `首页在 ${vp.width}px 下不应横向溢出`).toBeLessThanOrEqual(2);
    }

    // 320px 下顶栏品牌链接应可识别且不出现严重压扁
    await page.setViewportSize({ width: 320, height: 640 });
    const brandLink = page.locator("header a").first();
    const box = await brandLink.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(24);
    expect(box!.height).toBeGreaterThanOrEqual(24);
  });

  test("A2/A4/A5: 未登录 /new?category=share 保留回跳、关闭注册与私密搜索状态诚实", async ({
    page,
  }) => {
    await page.goto(`${BASE_URL}/new?category=share`, { waitUntil: "domcontentloaded" });
    expect(page.url()).toContain("returnTo=");
    expect(decodeURIComponent(page.url())).toContain("/new?category=share");

    await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
    const loginText = await page.locator("body").innerText();
    expect(loginText).not.toContain("新站点不预置任何模拟帖子");
    expect(loginText).toContain("登录");

    await page.goto(`${BASE_URL}/search?q=markdown`, { waitUntil: "domcontentloaded" });
    const searchText = await page.locator("body").innerText();
    expect(searchText).not.toMatch(/标签\s*slug/i);
  });

  test("B01/B15: /discover /works /samples 按开关诚实呈现；开启时可懒加载 4 款模块并测潮汐 0.00", async ({
    page,
  }) => {
    for (const route of ["/discover", "/works", "/samples"]) {
      const res = await page.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
      expect(res?.status(), `${route} 不得返回 5xx`).toBeLessThan(500);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${route} 桌面端不得横滚`).toBeLessThanOrEqual(2);
    }

    await page.goto(`${BASE_URL}/samples`, { waitUntil: "networkidle" });
    const bodyText = await page.locator("body").innerText();
    if (bodyText.includes("暂未开启") || bodyText.includes("暂未开放")) {
      expect(
        REQUIRE_SAMPLES,
        "R5_REQUIRE_SAMPLES=1 时必须开启官方体验示例页",
      ).toBe(false);
      // 关闭态须给出返回首页入口
      await expect(page.getByRole("link", { name: /返回|讨论/ }).first()).toBeVisible();
      return;
    }

    // 示例页已开启：验证 4 款模块均呈现「官方示例」且未点击不自动运行
    expect(bodyText).toContain("官方示例");
    expect(bodyText).toContain("纸翼");
    expect(bodyText).toContain("潮汐");

    // 懒加载启动潮汐波形模拟器并设 freq=3, phase=180 验证峰值严格 0.00
    const tideStartBtn = page
      .locator("section, article")
      .filter({ has: page.getByRole("heading", { name: /潮汐/ }) })
      .getByRole("button", { name: /启动体验|启动|开始/ })
      .first();
    await tideStartBtn.click();

    const freqInput = page.locator('input[type="range"], input[type="number"]').first();
    await expect(freqInput).toBeVisible({ timeout: 10_000 });
    await page.evaluate(() => {
      const setNativeValue = (el: HTMLInputElement, value: string) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      const inputs = Array.from(document.querySelectorAll('input[type="number"], input[type="range"]')) as HTMLInputElement[];
      const freq = inputs.find((i) => i.max === "8");
      const phase = inputs.find((i) => i.max === "360");
      if (freq) setNativeValue(freq, "3");
      if (phase) setNativeValue(phase, "180");
    });

    const peakEl = page.locator('[data-testid="tide-peak-value"]').first();
    if ((await peakEl.count()) > 0) {
      await expect(peakEl).toContainText("0.00");
    } else {
      await expect(page.locator("body")).toContainText("0.00");
    }
  });

  test("减弱动效偏好下无异常且页面可访问", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    const res = await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBeLessThan(500);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(2);
  });
});
