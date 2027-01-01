import { describe, expect, it } from "vitest";
import {
  DEFAULT_SANDBOX_POLICY,
  computeDuplicateScore,
  computeSimHash64,
  computeTemplateScore,
  computeWeightedScore,
  evaluatePostingRateLimit,
  evaluateSandboxStatus,
  hammingDistance64,
  sanitizeEditorSignals,
  scoreContentRiskV1,
  shouldRequireTurnstile,
  signReadToken,
  verifyReadToken,
  verifyTurnstileToken,
} from "@/modules/moderation";
import { authorizeSync } from "@/modules/identity/authorize";

describe("M5 社区治理核心与防 AI 单元测试 (Q033–Q036, R020)", () => {
  it("新成员沙盒退出需要双条件：注册满 7 天 AND 有效获赞 ≥ 3", () => {
    const now = new Date("2026-12-28T00:00:00Z");
    const day6 = new Date(now.getTime() - 6 * 86_400_000);
    const day8 = new Date(now.getTime() - 8 * 86_400_000);

    // 仅注册满 8 天，获赞 2 -> 仍为沙盒
    expect(
      evaluateSandboxStatus({ role: "user", createdAt: day8, receivedLikes: 2 }, now).inSandbox,
    ).toBe(true);
    // 仅获赞 5，注册 6 天 -> 仍为沙盒
    expect(
      evaluateSandboxStatus({ role: "user", createdAt: day6, receivedLikes: 5 }, now).inSandbox,
    ).toBe(true);
    // 双条件均达标 -> 退出沙盒
    expect(
      evaluateSandboxStatus({ role: "user", createdAt: day8, receivedLikes: 3 }, now).inSandbox,
    ).toBe(false);
    // 版主不自动跳过沙盒（docs/21）
    expect(
      evaluateSandboxStatus({ role: "moderator", createdAt: day6, receivedLikes: 10 }, now).inSandbox,
    ).toBe(true);
    // 管理员免除普通沙盒
    expect(
      evaluateSandboxStatus({ role: "admin", createdAt: day6, receivedLikes: 0 }, now).inSandbox,
    ).toBe(false);
  });

  it("沙盒限频（主题 30m / 回复 3m / 日限 10 条）与普通用户限频（60s / 15s）", () => {
    const now = new Date("2026-12-28T12:00:00Z");

    const sbTopicDeny = evaluatePostingRateLimit({
      kind: "topic",
      inSandbox: true,
      lastCreatedAt: new Date(now.getTime() - 10 * 60_000),
      now,
      policy: DEFAULT_SANDBOX_POLICY,
    });
    expect(sbTopicDeny.allowed).toBe(false);
    expect(sbTopicDeny.retryAfterSeconds).toBe(20 * 60);

    const sbReplyDailyDeny = evaluatePostingRateLimit({
      kind: "comment",
      inSandbox: true,
      lastCreatedAt: new Date(now.getTime() - 10 * 60_000),
      dailyRepliesCount: 10,
      now,
    });
    expect(sbReplyDailyDeny.allowed).toBe(false);
    expect(sbReplyDailyDeny.dailyLimit).toBe(10);

    const normalTopicAllow = evaluatePostingRateLimit({
      kind: "topic",
      inSandbox: false,
      lastCreatedAt: new Date(now.getTime() - 61_000),
      now,
    });
    expect(normalTopicAllow.allowed).toBe(true);

    const normalReplyDeny = evaluatePostingRateLimit({
      kind: "comment",
      inSandbox: false,
      lastCreatedAt: new Date(now.getTime() - 5_000),
      now,
    });
    expect(normalReplyDeny.allowed).toBe(false);
    expect(normalReplyDeny.retryAfterSeconds).toBe(10);
  });

  it("四维评分 v1 精确加权公式、文档算例（66）与纯模板上限 30 分", () => {
    expect(
      computeWeightedScore({ behavior: 70, template: 50, duplicate: 100, account: 30 }),
    ).toBe(66);

    // 仅纯模板得分最高 30，不会单独触发降权或待审
    const templateBody = [
      "非常感谢楼主分享这个非常值得探讨的实践经验话题，我结合自己的理解整理了以下几点参考内容，希望对大家都有帮助。",
      "- **第一要点**：这是一个用于验证模板识别能力的同构加粗列表项目，包含足够的长度说明。",
      "- **第二要点**：这是一个用于验证模板识别能力的同构加粗列表项目，包含足够的长度说明。",
      "- **第三要点**：这是一个用于验证模板识别能力的同构加粗列表项目，包含足够的长度说明。",
      "",
      "这是一段专门用来触发重复段落检测规则的自然文内容，长度超过二十个字符以便被完整识别。",
      "",
      "这是一段专门用来触发重复段落检测规则的自然文内容，长度超过二十个字符以便被完整识别。",
      "",
      "希望以上内容对你有所帮助。",
    ].join("\n");

    const tScore = computeTemplateScore(templateBody);
    expect(tScore.score).toBe(100);

    const res = scoreContentRiskV1({
      body: templateBody,
      inSandbox: false,
      authorId: "1",
    });
    expect(res.scores.template).toBe(100);
    expect(res.scores.total).toBe(30);
    expect(res.decision).toBe("normal");
  });

  it("SimHash64 忽略代码与引用、长度不足 80 跳过、支持同/跨账号汉明距离分层", () => {
    expect(computeSimHash64("短文本")).toBeNull();
    expect(computeSimHash64("```ts\n" + "a".repeat(200) + "\n```\n> " + "引用".repeat(60))).toBeNull();

    const base =
      "我们在本地 Docker 环境运行 PostgreSQL 和 Next.js 服务时，首先校验所有表的外键和触发器约束，然后再运行完整的集成测试，最后检查日志中是否包含敏感凭证或明文口令，整个流程保证可复现且不污染生产资源。";
    const fp1 = computeSimHash64(base);
    const fp2 = computeSimHash64(base);
    expect(fp1).not.toBeNull();
    expect(fp1).toMatch(/^[0-9a-f]{16}$/);
    expect(hammingDistance64(fp1!, fp2!)).toBe(0);

    const sameAccountDup = computeDuplicateScore({
      fingerprint: fp1,
      authorId: "10",
      recentFingerprints: [{ fingerprint: fp2!, authorId: "10", resourceId: "99" }],
    });
    expect(sameAccountDup.score).toBe(100);

    const crossAccountDup = computeDuplicateScore({
      fingerprint: fp1,
      authorId: "20",
      recentFingerprints: [{ fingerprint: fp2!, authorId: "10", resourceId: "99" }],
    });
    expect(crossAccountDup.score).toBe(25);
  });

  it("纯口令楼层（isActivityPhrase=true）仅豁免模板与重复分，保留行为与账号风控 (R020)", () => {
    const phrase =
      "非常感谢楼主分享开源精神祝社区越来越好！".repeat(6) +
      "\n希望以上内容对你有所帮助。";
    const fp = computeSimHash64(phrase);
    expect(fp).not.toBeNull();

    const res = scoreContentRiskV1({
      body: phrase,
      inSandbox: false,
      isActivityPhrase: true,
      crossCategoryLongReplies5m: 6, // B = 70
      recentConfirmedSpam: true, // A = 70
      recentFingerprints: [{ fingerprint: fp!, authorId: "1", resourceId: "2" }],
      authorId: "1",
    });
    expect(res.scores.template).toBe(0);
    expect(res.scores.duplicate).toBe(0);
    expect(res.scores.behavior).toBe(70);
    expect(res.scores.account).toBe(70);
    expect(res.scores.total).toBe(35);
    expect(res.reasons).toContain("ACTIVITY_PHRASE_TEMPLATE_EXEMPT");
    expect(res.reasons).toContain("ACTIVITY_PHRASE_DUPLICATE_EXEMPT");
  });

  it("Turnstile 触发条件、校验与未配置/服务异常转人工队列", async () => {
    expect(shouldRequireTurnstile({ inSandbox: false, body: "a".repeat(500), turnstileEnabled: true })).toBe(false);
    expect(shouldRequireTurnstile({ inSandbox: true, body: "a".repeat(301), turnstileEnabled: true })).toBe(true);
    expect(shouldRequireTurnstile({ inSandbox: true, body: "见 https://example.com", turnstileEnabled: true })).toBe(true);

    // 未配置 secret -> 转人工队列
    const unconfigured = await verifyTurnstileToken({
      token: "tok",
      expectedHostname: "forum.example.com",
      expectedAction: "create_topic",
      secretKey: "",
    });
    expect(unconfigured.ok).toBe(false);
    expect(unconfigured.outcome).toBe("manual_queue");

    // 正常通过
    const okRes = await verifyTurnstileToken({
      token: "valid",
      expectedHostname: "forum.example.com",
      expectedAction: "create_topic",
      secretKey: "test-secret-key",
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ success: true, hostname: "forum.example.com", action: "create_topic" }),
      }),
    });
    expect(okRes).toEqual({ ok: true, outcome: "passed" });

    // hostname 或 action 不匹配 -> rejected
    const badAction = await verifyTurnstileToken({
      token: "bad",
      expectedHostname: "forum.example.com",
      expectedAction: "create_topic",
      secretKey: "test-secret-key",
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ success: true, hostname: "forum.example.com", action: "other" }),
      }),
    });
    expect(badAction.ok).toBe(false);
    expect(badAction.outcome).toBe("rejected");

    // 外部服务抛错 -> manual_queue（不放行也不崩溃）
    const downRes = await verifyTurnstileToken({
      token: "tok",
      expectedHostname: "forum.example.com",
      expectedAction: "create_topic",
      secretKey: "test-secret-key",
      fetcher: async () => {
        throw new Error("network timeout");
      },
    });
    expect(downRes.ok).toBe(false);
    expect(downRes.outcome).toBe("manual_queue");
  });

  it("编辑遥测白名单严格拒收键击/剪贴板/原文，且支持 HMAC 短期阅读凭证", () => {
    expect(sanitizeEditorSignals({ keystrokes: [1, 2] }, { telemetryEnabled: false })).toEqual({});
    expect(() =>
      sanitizeEditorSignals({ keystrokes: [1, 2] }, { telemetryEnabled: true }),
    ).toThrow();
    expect(() =>
      sanitizeEditorSignals({ clipboard: "secret" }, { telemetryEnabled: true }),
    ).toThrow();
    expect(
      sanitizeEditorSignals({ pasteRatio: 0.9, editCount: 1 }, { telemetryEnabled: true }),
    ).toEqual({ pasteRatio: 0.9, editCount: 1 });

    const secret = "0123456789abcdef0123456789abcdef";
    const t0 = 1_700_000_000_000;
    const token = signReadToken({ userId: "1", topicId: "42", topicChars: 1800 }, { secret, nowMs: t0 });
    expect(verifyReadToken(token, { userId: "1", topicId: "42" }, { secret, nowMs: t0 + 3000 })).toEqual({
      topicChars: 1800,
      dwellSeconds: 3,
    });
    expect(verifyReadToken(token, { userId: "2", topicId: "42" }, { secret, nowMs: t0 + 3000 })).toBeNull();
  });

  it("利益冲突强制回避与双区 move 权限纯逻辑校验 (R025, R027, R028)", () => {
    const owner = {
      id: "1",
      role: "owner" as const,
      status: "active" as const,
      mfaEnabled: true,
      recentlyElevated: true,
    };
    // 所有者本人是参抽人 / 原裁决者 / 作者，也必须 403 RECUSAL_REQUIRED
    expect(
      authorizeSync(owner, "case:decide", { participantIds: ["1", "2"] }).code,
    ).toBe("RECUSAL_REQUIRED");
    expect(
      authorizeSync(owner, "appeal:decide", { originalDeciderId: "1" }).code,
    ).toBe("RECUSAL_REQUIRED");

    const now = new Date("2026-12-28T00:00:00Z");
    const mod = {
      id: "9",
      role: "moderator" as const,
      status: "active" as const,
      mfaEnabled: true,
      moderatorScopes: [
        {
          categoryId: "1",
          state: "active" as const,
          permissions: ["review", "move"],
          startsAt: new Date(now.getTime() - 86_400_000),
          endsAt: new Date(now.getTime() + 86_400_000),
        },
        {
          categoryId: "2",
          state: "active" as const,
          permissions: ["review"], // 缺少目标区 move 权限
          startsAt: new Date(now.getTime() - 86_400_000),
          endsAt: new Date(now.getTime() + 86_400_000),
        },
      ],
    };
    expect(
      authorizeSync(mod, "mod:move", { categoryId: "1", targetCategoryId: "2" }, now).code,
    ).toBe("SCOPE_DENIED");
    expect(
      authorizeSync(mod, "mod:move", { categoryId: "1", targetCategoryId: "2", hasActiveGiveaway: true }, now).code,
    ).toBe("TOPIC_ACTIVITY_CONFLICT");
  });

  it("mod:access 传入 categoryId 时严格限定本区生效任期（防跨版主越权读取/移交案件）", () => {
    const now = new Date("2026-12-28T00:00:00Z");
    const mod = {
      id: "12",
      role: "moderator" as const,
      status: "active" as const,
      mfaEnabled: true,
      moderatorScopes: [
        {
          categoryId: "10",
          state: "active" as const,
          permissions: ["review", "report"],
          startsAt: new Date(now.getTime() - 86_400_000),
          endsAt: new Date(now.getTime() + 86_400_000),
        },
        {
          categoryId: "20",
          state: "expired" as const,
          permissions: ["review", "report"],
          startsAt: new Date(now.getTime() - 10 * 86_400_000),
          endsAt: new Date(now.getTime() - 86_400_000),
        },
      ],
    };

    // 无 categoryId：允许进入版主工作台总入口
    expect(authorizeSync(mod, "mod:access", {}, now).allowed).toBe(true);
    // 管辖内生效分类：允许
    expect(authorizeSync(mod, "mod:access", { categoryId: "10" }, now).allowed).toBe(true);
    // 非管辖分类：严格拒绝 SCOPE_DENIED
    const denied = authorizeSync(mod, "mod:access", { categoryId: "30" }, now);
    expect(denied.allowed).toBe(false);
    expect(denied.code).toBe("SCOPE_DENIED");
    // 已到期分类：严格拒绝 SCOPE_EXPIRED
    const expired = authorizeSync(mod, "mod:access", { categoryId: "20" }, now);
    expect(expired.allowed).toBe(false);
    expect(expired.code).toBe("SCOPE_EXPIRED");
  });
});
