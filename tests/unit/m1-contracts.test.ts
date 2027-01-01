import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ActivityFieldsSchema,
  AdminModerationActionRequestSchema,
  AdminUserActionRequestSchema,
  AdminUserRoleRequestSchema,
  AllSettingsSchema,
  AssetSchema,
  CONTRACT_REGISTRY,
  CreateCommentRequestSchema,
  CreateTopicRequestSchema,
  DraftContentSchema,
  EditorSignalsSchema,
  EntryPolicySchema,
  HealthSchema,
  ProfilePrefsSchema,
  SearchQuerySchema,
  UpdateSettingsRequestSchema,
  getRegistryStats,
} from "@/contracts";

describe("M1-01 全域契约与 Zod 细化 (Q005)", () => {
  it("registry 精确覆盖 196 路径 / 229 操作 / 229 唯一 operationId（含 RC.4.1 MFA 重绑与 RC.4.2 R5 作品接口）", () => {
    const stats = getRegistryStats();
    expect(stats.uniquePaths).toBe(196);
    expect(stats.operations).toBe(229);
    expect(stats.uniqueOperationIds).toBe(229);
    expect(CONTRACT_REGISTRY.length).toBe(229);
  });

  it("contracts/settings.json 通过 AllSettingsSchema 全量 strict 校验", () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "contracts", "settings.json"), "utf8"),
    );
    const parsed = AllSettingsSchema.safeParse(raw);
    expect(parsed.success).toBe(true);
  });

  it("EntryPolicy 判别联合严格区分四种模式并拒绝跨模式字段", () => {
    expect(
      EntryPolicySchema.safeParse({
        mode: "button",
        allowOp: false,
        resultVisibility: "masked",
      }).success,
    ).toBe(true);

    // button 禁止传 minChars 或 phrase
    expect(
      EntryPolicySchema.safeParse({
        mode: "button",
        minChars: 5,
        allowOp: false,
        resultVisibility: "masked",
      }).success,
    ).toBe(false);

    expect(
      EntryPolicySchema.safeParse({
        mode: "comment",
        minChars: 5,
        allowOp: false,
        resultVisibility: "masked",
      }).success,
    ).toBe(true);

    expect(
      EntryPolicySchema.safeParse({
        mode: "phrase",
        phrase: "祝社区越来越好",
        allowOp: false,
        resultVisibility: "public_floor",
      }).success,
    ).toBe(true);

    expect(
      EntryPolicySchema.safeParse({
        mode: "keyword",
        keywords: ["开源", "分享"],
        match: "any",
        minChars: 5,
        allowOp: false,
        resultVisibility: "masked",
      }).success,
    ).toBe(true);

    // keyword 禁止重复词
    expect(
      EntryPolicySchema.safeParse({
        mode: "keyword",
        keywords: ["开源", "开源"],
        match: "all",
        minChars: 5,
        allowOp: false,
        resultVisibility: "masked",
      }).success,
    ).toBe(false);
  });

  it("评论写入兼容无 participation 与带 participation，并拒绝未知字段", () => {
    expect(
      CreateCommentRequestSchema.safeParse({
        body: "这是一条普通评论",
        aiAssisted: false,
      }).success,
    ).toBe(true);

    expect(
      CreateCommentRequestSchema.safeParse({
        body: "祝社区越来越好",
        aiAssisted: false,
        participation: {
          giveawayId: "81",
          rulesRevision: 3,
          accept: true,
          eligible: true,
        },
      }).success,
    ).toBe(true);

    expect(
      CreateCommentRequestSchema.safeParse({
        body: "越权尝试",
        aiAssisted: false,
        isOp: true,
      }).success,
    ).toBe(false);
  });

  it("ActivityFields 评论模式强制要求 topicId 且限制奖品总数 <= 100", () => {
    const base = {
      title: "十周年社区抽奖活动",
      description: "这是一个用于验证活动契约的完整描述文本。",
      startsAt: "2026-12-26T10:00:00Z",
      closesAt: "2026-12-28T10:00:00Z",
      drawAt: "2026-12-28T12:00:00Z",
      limit: 100,
      minimum: 1,
      eligibility: { minLevel: 1, minAccountDays: 0 },
      prizes: [{ kind: "code", label: "测试礼品卡", quantity: 2 }],
      contact: "support@example.invalid",
      rulesText: "活动完全免费，每个账号仅限参与一次。",
      entryPolicy: {
        mode: "comment",
        minChars: 5,
        allowOp: false,
        resultVisibility: "masked",
      },
    };
    expect(ActivityFieldsSchema.safeParse(base).success).toBe(false);
    expect(ActivityFieldsSchema.safeParse({ ...base, topicId: "42" }).success).toBe(true);
    expect(
      ActivityFieldsSchema.safeParse({
        ...base,
        topicId: "42",
        prizes: [{ kind: "code", label: "超限", quantity: 100 }, { kind: "code", label: "多一份", quantity: 1 }],
      }).success,
    ).toBe(false);
  });

  it("开放对象严格拒绝未知属性", () => {
    expect(ProfilePrefsSchema.safeParse({ reply: "instant", unknownKey: "x" }).success).toBe(false);
    expect(DraftContentSchema.safeParse({ baseVersion: 0, title: "草稿标题", extra: 1 }).success).toBe(false);
    expect(EditorSignalsSchema.safeParse({ pasteRatio: 0.5, editCount: 10 }).success).toBe(true);
    expect(EditorSignalsSchema.safeParse({ pasteRatio: 1.5 }).success).toBe(false);
    expect(
      AdminModerationActionRequestSchema.safeParse({
        action: "approve",
        ids: ["10"],
        versions: { "10": 1 },
        reason: "内容符合社区规范予以通过",
        unexpected: true,
      }).success,
    ).toBe(false);
    expect(
      AdminUserActionRequestSchema.safeParse({
        action: "ban",
        reason: "严重违规且经多次警告无效",
        params: { caseId: "99" },
      }).success,
    ).toBe(true);
    // 全局角色接口禁止传 scopeIds
    expect(
      AdminUserRoleRequestSchema.safeParse({
        role: "admin",
        scopeIds: ["1"],
        reason: "禁止经旧接口授版主范围",
      }).success,
    ).toBe(false);
    // 生产固定限制不可放宽
    expect(
      UpdateSettingsRequestSchema.safeParse({
        section: "outbound",
        mode: "publish",
        reason: "尝试放宽外链自动跳转应该失败",
        fields: {
          mode: "confirm",
          allowAutomaticRedirect: true,
          maxUrlBytes: 2048,
          challengeSeconds: 300,
          legacyRefSeconds: 600,
          reportRetentionDays: 30,
        },
      }).success,
    ).toBe(false);
  });

  it("HealthSchema 对齐真实 /api/healthz 与 /api/readyz 响应，媒体与字数上限对齐 docs/05、09", () => {
    expect(
      HealthSchema.safeParse({
        status: "ok",
        version: "0.1.0-m0",
        requestId: "req_health_001",
      }).success,
    ).toBe(true);
    expect(
      HealthSchema.safeParse({
        status: "ready",
        version: "0.1.0-m0",
        checks: {
          database: { status: "ok", latencyMs: 3 },
          redis: { status: "ok", latencyMs: 1 },
        },
      }).success,
    ).toBe(true);

    // 禁止动图 GIF
    expect(
      AssetSchema.safeParse({
        id: "1",
        url: "/api/uploads/1",
        mime: "image/gif",
        bytes: 1024,
      }).success,
    ).toBe(false);
    expect(
      AssetSchema.safeParse({
        id: "1",
        url: "/api/uploads/1",
        mime: "image/webp",
        bytes: 1024,
      }).success,
    ).toBe(true);

    // 标题 120、主题最多 10 图、回复 10000 字且最多 4 图、搜索 q 最多 80 字
    expect(
      CreateTopicRequestSchema.safeParse({
        title: "a".repeat(121),
        body: "合规长度的正文内容示例文本。",
        categoryId: "1",
        tagIds: [],
        aiAssisted: false,
      }).success,
    ).toBe(false);
    expect(
      CreateTopicRequestSchema.safeParse({
        title: "合规标题示例",
        body: "合规长度的正文内容示例文本。",
        categoryId: "1",
        tagIds: [],
        assetIds: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"],
        aiAssisted: false,
      }).success,
    ).toBe(false);
    expect(
      CreateCommentRequestSchema.safeParse({
        body: "a".repeat(10_001),
        aiAssisted: false,
      }).success,
    ).toBe(false);
    expect(
      CreateCommentRequestSchema.safeParse({
        body: "合法回复",
        assetIds: ["1", "2", "3", "4", "5"],
        aiAssisted: false,
      }).success,
    ).toBe(false);
    expect(SearchQuerySchema.safeParse({ q: "a".repeat(81) }).success).toBe(false);
  });
});
