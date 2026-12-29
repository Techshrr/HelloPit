/**
 * RC.3.8 / RC.3.15 跨浏览器（Chromium / Firefox / WebKit）真实登录态业务闭环复验：
 * - 严格无 Cookie 注入、无直接写库伪造结果、无共用夹具或条件跳过
 * - 读取 rc312-community-full-verification.spec.ts 写入的 engines[engine] 独立夹具
 * - 覆盖：
 *   1. 访客品牌图解码、Cookie 不遮挡、320/390px 移动注册入口
 *   2. 独立非沙盒成员 -> 按钮抽奖报名（waitForResponse 200、人数+1、唯一票号仅 1 次）-> 退出报名（waitForResponse 200、人数回退）
 *   3. 活动关联主题 [data-testid="giveaway-reply-textarea"] 普通评论（不参抽不入池）-> 指定口令评论参抽（入池 + 唯一票号 + 人数+1）
 *   4. 带 TOTP MFA 的分区版主 -> /mod 版主工作台 -> 精确定位 [data-case-id="${targetCaseId}"] 领取 15 分钟并驳回 -> 验证列表移除与 API status === "dismissed"
 */

import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { generateSync } from "otplib";
import { attachErrorCollector } from "./helpers/guards";

type EngineKey = "chromium" | "firefox" | "webkit";

interface EngineFixture {
  member: { email: string; password: string };
  reportCaseId: string;
}

interface CrossEngineFixtures {
  baseUrl: string;
  buttonGiveawayId: string;
  commentGiveawayId: string;
  commentGiveawayTopicId: string;
  commentGiveawayMode: string;
  commentGiveawayPhrase?: string;
  moderator: { email: string; password: string; totpSecret: string };
  engines: Record<EngineKey, EngineFixture>;
}

const FIXTURES_PATH = process.env.RC38_FIXTURES_FILE ?? "";

const NORMAL_REPLY_BY_ENGINE: Record<EngineKey, string> = {
  chromium: "阅读体验很顺畅，表格与代码对比清晰直观，收藏起来作为团队技术评审的参考资料。",
  firefox: "这套架构拆解对我们在生产环境排查并发与缓存边界问题很有启发，感谢详实整理。",
  webkit: "整体排版在宽屏与移动端都十分克制清爽，实操步骤条理分明，期待后续更多实践总结。",
};

function loadFixtures(): CrossEngineFixtures {
  if (!FIXTURES_PATH || !fs.existsSync(FIXTURES_PATH)) {
    throw new Error(`缺少 RC38_FIXTURES_FILE: ${FIXTURES_PATH}`);
  }
  return JSON.parse(fs.readFileSync(FIXTURES_PATH, "utf8")) as CrossEngineFixtures;
}

function resolveEngine(projectName: string): EngineKey {
  if (projectName === "chromium" || projectName === "firefox" || projectName === "webkit") {
    return projectName;
  }
  throw new Error(`不支持的跨引擎测试项目名称: ${projectName}（仅支持 chromium / firefox / webkit）`);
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
  // 等待 Next.js 首屏链接的 _rsc 预取流在 Firefox 中消费完毕，避免紧随其后的硬导航触发 Error in input stream
  await page.waitForTimeout(500);
}

async function dismissCookieIfVisible(page: Page): Promise<void> {
  const btn = page.getByRole("button", { name: "全部拒绝" });
  if (await btn.isVisible().catch(() => false)) {
    await btn.click();
    await page.waitForTimeout(200);
  }
}

test.describe("RC.3.8 / RC.3.15 三引擎独立登录态业务闭环", () => {
  test("访客换标 + 成员抽奖报名/退出 + 普通/指定口令评论参抽 + 版主工作台精准审案", async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    const fx = loadFixtures();
    const engine = resolveEngine(testInfo.project.name);
    const engineFx = fx.engines?.[engine];
    if (!engineFx?.member?.email || !engineFx?.member?.password || !engineFx?.reportCaseId) {
      throw new Error(
        `RC38_FIXTURES_FILE 缺少 engines.${engine} 独立夹具（需包含 member.email / member.password / reportCaseId）`,
      );
    }
    const { member, reportCaseId: targetCaseId } = engineFx;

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

    // 2. 登录独立非沙盒成员：按钮抽奖报名与退出 -> 主题页普通评论（不入池）与指定口令参抽（入池+唯一票号+人数+1）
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
      await dismissCookieIfVisible(memPage);

      // 2.1 按钮抽奖报名与退出（waitForResponse 强断言）
      await memPage.goto(`/giveaways/${fx.buttonGiveawayId}`, { waitUntil: "networkidle" });
      const beforeText = await memPage.locator("main").innerText();
      expect(beforeText).not.toMatch(/\bopen\b|\bbutton\b/);
      const entryCountLoc = memPage.getByTestId("giveaway-entry-count");
      await expect(entryCountLoc).toBeVisible({ timeout: 10_000 });
      const beforeCountText = await entryCountLoc.innerText();
      const beforeMatch = beforeCountText.match(/已参与\s*(\d+)\s*\//);
      expect(beforeMatch, `无法解析按钮抽奖初始参与人数: ${beforeCountText}`).toBeTruthy();
      const countBefore = Number(beforeMatch![1]);

      const ruleCb = memPage.locator("input[type='checkbox']").first();
      await ruleCb.check();
      await expect(ruleCb).toBeChecked();

      const enterBtn = memPage.getByRole("button", { name: /立即报名|免费报名|确认报名/ });
      await expect(enterBtn).toBeVisible({ timeout: 10_000 });
      const [enterResp] = await Promise.all([
        memPage.waitForResponse(
          (r) =>
            r.url().includes(`/api/giveaways/${fx.buttonGiveawayId}/enter`) &&
            r.request().method() === "POST",
          { timeout: 15_000 },
        ),
        enterBtn.click(),
      ]);
      expect(enterResp.status(), `按钮抽奖报名应返回 HTTP 200`).toBe(200);
      const enterJson = (await enterResp.json()) as { ok?: boolean; data?: { ticket?: string; state?: string } };
      expect(enterJson.ok).toBe(true);
      expect(enterJson.data?.ticket ?? "").toMatch(/^T-[A-Z0-9]+$/);

      await expect(entryCountLoc).toContainText(new RegExp(`已参与\\s*${countBefore + 1}\\s*/`), {
        timeout: 15_000,
      });
      await expect(memPage.getByTestId("my-private-ticket")).toContainText(enterJson.data!.ticket!, {
        timeout: 15_000,
      });
      const enteredBody = await memPage.locator("main").innerText();
      const ticketCount = enteredBody.split(enterJson.data!.ticket!).length - 1;
      expect(ticketCount, "同一私有票号在详情页只能出现一次").toBe(1);

      // 退出报名（waitForResponse 强断言）
      const withdrawBtn = memPage.getByRole("button", { name: /退出报名|取消报名/ }).first();
      await expect(withdrawBtn).toBeVisible({ timeout: 10_000 });
      const [withdrawResp] = await Promise.all([
        memPage.waitForResponse(
          (r) =>
            r.url().includes(`/api/giveaways/${fx.buttonGiveawayId}/enter`) &&
            r.request().method() === "DELETE",
          { timeout: 15_000 },
        ),
        withdrawBtn.click(),
      ]);
      expect(withdrawResp.status(), "退出按钮抽奖应返回 HTTP 200").toBe(200);
      await expect(entryCountLoc).toContainText(new RegExp(`已参与\\s*${countBefore}\\s*/`), {
        timeout: 15_000,
      });
      await expect(memPage.getByText(/已退出报名/).first()).toBeVisible({ timeout: 10_000 });
      // 等待退出报名触发的 router.refresh() 及页面链接 _rsc 响应流在 Firefox 中完整读完，避免硬导航中止流触发 Error in input stream
      await memPage
        .waitForResponse(
          (r) =>
            r.url().includes(`/giveaways/${fx.buttonGiveawayId}`) &&
            r.url().includes("_rsc="),
          { timeout: 3_000 },
        )
        .catch(() => null);
      await memPage.waitForTimeout(800);

      // 2.2 关联主题页：[data-testid="giveaway-reply-textarea"] 普通评论（不入池）-> 指定口令参抽（入池+唯一票号+人数+1）
      await memPage.goto(`/t/${fx.commentGiveawayTopicId}`, { waitUntil: "networkidle" });
      const entryCard = memPage.locator(
        `[data-testid="giveaway-entry-card"][data-giveaway-id="${fx.commentGiveawayId}"]`,
      );
      await expect(entryCard, `主题页应展示活动卡片 ${fx.commentGiveawayId}`).toBeVisible({ timeout: 15_000 });

      const cardCountLoc = entryCard.getByTestId("giveaway-card-entry-count");
      await expect(cardCountLoc).toBeVisible({ timeout: 10_000 });
      const cardCountBeforeText = await cardCountLoc.innerText();
      const commentBeforeMatch = cardCountBeforeText.match(/已参与\s*(\d+)\s*\//);
      expect(commentBeforeMatch, `无法解析活动卡片当前参与人数: ${cardCountBeforeText}`).toBeTruthy();
      const commentCountBefore = Number(commentBeforeMatch![1]);

      const cardTextarea = entryCard.getByTestId("giveaway-reply-textarea");
      await expect(cardTextarea).toBeVisible({ timeout: 10_000 });

      // 先仅发表普通回复（不参抽，不得入池）
      const normalReply = NORMAL_REPLY_BY_ENGINE[engine];
      await cardTextarea.fill(normalReply);
      await expect(cardTextarea).toHaveValue(normalReply);

      const replyOnlyBtn = entryCard.getByRole("button", { name: "仅回复", exact: true });
      await expect(replyOnlyBtn).toBeVisible({ timeout: 10_000 });
      const [plainResp] = await Promise.all([
        memPage.waitForResponse(
          (r) =>
            r.url().includes(`/api/topics/${fx.commentGiveawayTopicId}/comments`) &&
            r.request().method() === "POST",
          { timeout: 15_000 },
        ),
        replyOnlyBtn.click(),
      ]);
      expect(plainResp.status(), "发表普通回复应返回 2xx").toBeGreaterThanOrEqual(200);
      expect(plainResp.status()).toBeLessThan(300);
      const plainJson = (await plainResp.json()) as {
        ok?: boolean;
        data?: { id?: string; status?: string; participation?: unknown };
      };
      expect(plainJson.ok).toBe(true);
      expect(plainJson.data?.id).toBeTruthy();
      expect(plainJson.data?.participation, "普通回复不得返回参抽入池记录").toBeUndefined();
      await expect(entryCard.getByText(/已发表普通回复/).first()).toBeVisible({ timeout: 15_000 });
      await expect(cardCountLoc).toContainText(new RegExp(`已参与\\s*${commentCountBefore}\\s*/`));

      // 等待非沙盒普通回复冷却（15s）
      await memPage.waitForTimeout(16_000);

      // 再发表指定口令评论并明确参抽
      const expectedPhrase =
        fx.commentGiveawayPhrase || `参与社区交流活动，感谢分享这份详实的整理（${engine}）。`;
      if (fx.commentGiveawayMode === "phrase") {
        const fillBtn = entryCard.getByRole("button", { name: "填入回复框", exact: true });
        await expect(fillBtn).toBeVisible({ timeout: 10_000 });
        await fillBtn.click();
        await expect(cardTextarea).toHaveValue(expectedPhrase);
      } else {
        await cardTextarea.fill(expectedPhrase);
        await expect(cardTextarea).toHaveValue(expectedPhrase);
      }

      const entryCb = entryCard.getByLabel(/我已阅读活动规则并符合参与条件|我已阅读规则/);
      await expect(entryCb).toBeVisible({ timeout: 10_000 });
      await entryCb.check();
      await expect(entryCb).toBeChecked();

      const replyAndEnterBtn = entryCard.getByRole("button", { name: "回复并参加抽奖", exact: true });
      await expect(replyAndEnterBtn).toBeVisible({ timeout: 10_000 });
      const [joinResp] = await Promise.all([
        memPage.waitForResponse(
          (r) =>
            r.url().includes(`/api/topics/${fx.commentGiveawayTopicId}/comments`) &&
            r.request().method() === "POST",
          { timeout: 15_000 },
        ),
        replyAndEnterBtn.click(),
      ]);
      expect(joinResp.status(), "指定口令参抽回复应返回 2xx").toBeGreaterThanOrEqual(200);
      expect(joinResp.status()).toBeLessThan(300);
      const joinJson = (await joinResp.json()) as {
        ok?: boolean;
        data?: {
          id?: string;
          status?: string;
          participation?: { state?: string; ticket?: string };
        };
      };
      expect(joinJson.ok).toBe(true);
      expect(joinJson.data?.status, "非沙盒成员口令回复应直接发布入池").toBe("published");
      expect(joinJson.data?.participation?.state, "指定口令评论应立即入池 entered").toBe("entered");
      const phraseTicket = joinJson.data?.participation?.ticket ?? "";
      expect(phraseTicket, "入池后应签发唯一私有票号").toMatch(/^T-[A-Z0-9]+$/);

      await expect(entryCard).toContainText(phraseTicket, { timeout: 15_000 });
      const cardTextAfterJoin = await entryCard.innerText();
      expect(cardTextAfterJoin.split(phraseTicket).length - 1, "活动卡片中同一私有票号只能出现一次").toBe(1);
      await expect(cardCountLoc).toContainText(new RegExp(`已参与\\s*${commentCountBefore + 1}\\s*/`), {
        timeout: 15_000,
      });

      memGuard.assertClean(`rc38-member-${engine}`);
    } finally {
      await memCtx.close();
    }

    // 3. 登录带 TOTP MFA 的分区版主：/mod 版主工作台精确定位并处理当前引擎专属举报案件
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
      await dismissCookieIfVisible(modPage);
      await modPage.goto("/mod", { waitUntil: "networkidle" });
      const modText = await modPage.locator("main").innerText();
      expect(modText).toContain("版主工作台");
      expect(modText).not.toMatch(/\brisk_topic\b|\breport_topic\b|\brisk_comment\b|\bopen\b/);

      // 切换「举报」选项卡（ARIA role="tab"）
      const reportTab = modPage.getByRole("tab", { name: /举报/ }).first();
      await expect(reportTab).toBeVisible({ timeout: 10_000 });
      await Promise.all([
        modPage.waitForResponse(
          (r) => r.url().includes("/api/moderation/workbench") && r.url().includes("tab=reports") && r.status() === 200,
          { timeout: 15_000 },
        ),
        reportTab.click(),
      ]);
      await expect(reportTab).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });

      // 精确定位专属举报案件行（绝不使用 .first()）
      const caseRow = modPage.locator(`[data-case-id="${targetCaseId}"]`);
      await expect(caseRow, `版主工作台举报队列应存在专属案件 #${targetCaseId}`).toBeVisible({ timeout: 15_000 });
      await expect(caseRow).toHaveAttribute("data-testid", `workbench-item-case-${targetCaseId}`);
      await expect(caseRow).toHaveAttribute("data-case-status", "open");
      await expect(caseRow).toContainText("待处理");

      // 点击该行「查看案件」并等待详情接口返回 200
      const viewBtn = caseRow.getByRole("button", { name: "查看案件", exact: true });
      await expect(viewBtn).toBeVisible({ timeout: 10_000 });
      const [detailResp] = await Promise.all([
        modPage.waitForResponse(
          (r) =>
            r.url().endsWith(`/api/admin/cases/${targetCaseId}`) &&
            r.request().method() === "GET",
          { timeout: 15_000 },
        ),
        viewBtn.click(),
      ]);
      expect(detailResp.status(), `加载案件 #${targetCaseId} 详情应返回 200`).toBe(200);

      // 断言右侧详情面板精准绑定 targetCaseId
      const detailPanel = modPage.locator(
        `[data-testid="workbench-case-detail"][data-selected-case-id="${targetCaseId}"]`,
      );
      await expect(detailPanel).toBeVisible({ timeout: 10_000 });
      await expect(detailPanel).toHaveAttribute("data-selected-case-status", "open");

      // 点击「领取 15 分钟」等待 /claim 200，验证 status 横幅保留且详情变为 claimed（「处理中」）
      const claimBtn = detailPanel.getByRole("button", { name: "领取 15 分钟", exact: true });
      await expect(claimBtn).toBeVisible({ timeout: 10_000 });
      const [claimResp] = await Promise.all([
        modPage.waitForResponse(
          (r) =>
            r.url().includes(`/api/admin/cases/${targetCaseId}/claim`) &&
            r.request().method() === "POST",
          { timeout: 15_000 },
        ),
        claimBtn.click(),
      ]);
      expect(claimResp.status(), `领取案件 #${targetCaseId} 应返回 200`).toBe(200);
      await expect(modPage.getByRole("status")).toBeVisible({ timeout: 10_000 });
      await expect(detailPanel).toHaveAttribute("data-selected-case-status", "claimed", { timeout: 10_000 });
      await expect(detailPanel).toContainText("处理中");

      // 填写 #mod-reason 并点击「驳回」等待 /decision 200
      const reasonInput = detailPanel.locator("#mod-reason");
      await expect(reasonInput).toBeVisible({ timeout: 10_000 });
      const dismissReason = `${engine} 跨浏览器版主工作台精准核验案件 #${targetCaseId}，内容符合社区规范。`;
      await reasonInput.fill(dismissReason);
      await expect(reasonInput).toHaveValue(dismissReason);

      const dismissBtn = detailPanel.getByRole("button", { name: "驳回", exact: true });
      await expect(dismissBtn).toBeVisible({ timeout: 10_000 });
      const [decisionResp] = await Promise.all([
        modPage.waitForResponse(
          (r) =>
            r.url().includes(`/api/admin/cases/${targetCaseId}/decision`) &&
            r.request().method() === "POST",
          { timeout: 15_000 },
        ),
        dismissBtn.click(),
      ]);
      expect(decisionResp.status(), `驳回案件 #${targetCaseId} 应返回 200`).toBe(200);
      await expect(modPage.getByRole("status")).toBeVisible({ timeout: 10_000 });
      await expect(modPage.locator(`[data-case-id="${targetCaseId}"]`)).toHaveCount(0, { timeout: 15_000 });

      // 服务端权威核验案件终态为 dismissed
      const caseFinal = await modPage.evaluate(async (cid) => {
        const res = await fetch(`/api/admin/cases/${encodeURIComponent(cid)}`, {
          credentials: "same-origin",
          cache: "no-store",
        });
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: { status?: string; decision?: string };
        } | null;
        return { status: res.status, json };
      }, targetCaseId);
      expect(caseFinal.status, `查询案件 #${targetCaseId} 最终状态应返回 200`).toBe(200);
      expect(caseFinal.json?.ok).toBe(true);
      expect(caseFinal.json?.data?.status).toBe("dismissed");

      modGuard.assertClean(`rc38-mod-${engine}`);
    } finally {
      await modCtx.close();
    }
  });
});
