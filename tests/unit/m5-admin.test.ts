import { describe, expect, it } from "vitest";
import {
  AdminUserRoleRequestSchema,
  AdminCreateInvitesRequestSchema,
} from "@/contracts/console";
import { AdjustGrowthRequestSchema } from "@/contracts/growth";
import { GrowthLevelsArraySchema } from "@/contracts/settings";
import {
  buildFakePreviewVariables,
  sanitizeAuditDiff,
} from "@/modules/admin";
import { MAIL_TEMPLATE_IDS, renderMailTemplate } from "@/modules/mail";

describe("M5 管理后台单元测试 (Q032, Q037–Q040, Q060)", () => {
  it("Mail 后台预览可无错渲染全部 41 个封闭枚举模板且不含真实凭据", () => {
    expect(MAIL_TEMPLATE_IDS).toHaveLength(41);
    const fakeVars = buildFakePreviewVariables(new Date("2026-12-28T08:00:00Z"));

    for (const template of MAIL_TEMPLATE_IDS) {
      const rendered = renderMailTemplate({
        template,
        variables: fakeVars,
        appUrl: "https://example.invalid",
        siteName: "OpenForum 测试站",
        contactEmail: "support@example.invalid",
        timezone: "Asia/Shanghai",
      });
      expect(rendered.subject.length).toBeGreaterThan(0);
      expect(rendered.html).not.toContain("<script");
      expect(rendered.html).not.toContain("<img");
      expect(rendered.url.startsWith("https://example.invalid/")).toBe(true);
      expect(rendered.text.length).toBeGreaterThan(0);
    }
  });

  it("审计差异脱敏移除密钥、密码、令牌与完整正文", () => {
    const cleaned = sanitizeAuditDiff({
      host: "smtp.example.invalid",
      password: "super-secret-password-123",
      api_key: "sk-live-secret",
      envelope: "k1:iv:tag:cipher",
      body: "very long private body text",
      nested: {
        token: "raw-reset-token",
        safeField: "ok",
      },
    });
    expect(cleaned.host).toBe("smtp.example.invalid");
    expect(cleaned.password).toBeUndefined();
    expect(cleaned.api_key).toBeUndefined();
    expect(cleaned.envelope).toBeUndefined();
    expect(cleaned.body).toBe("[REDACTED](len=27)");
    expect((cleaned.nested as Record<string, unknown>).token).toBeUndefined();
    expect((cleaned.nested as Record<string, unknown>).safeField).toBe("ok");
  });

  it("全局角色 Schema 强制 scopeIds 为空数组（版主任命只走 /admin/moderators）", () => {
    const ok = AdminUserRoleRequestSchema.safeParse({
      role: "admin",
      scopeIds: [],
      reason: "晋升为全站管理员负责审核与设置",
    });
    expect(ok.success).toBe(true);

    const withScope = AdminUserRoleRequestSchema.safeParse({
      role: "admin",
      scopeIds: ["1"],
      reason: "尝试传入分区范围",
    });
    expect(withScope.success).toBe(false);

    const modRole = AdminUserRoleRequestSchema.safeParse({
      role: "moderator",
      scopeIds: [],
      reason: "尝试通过通用角色接口设置版主",
    });
    expect(modRole.success).toBe(false);
  });

  it("批量邀请码 Schema 严格限制单批 1–100 项", () => {
    expect(
      AdminCreateInvitesRequestSchema.safeParse({
        count: 100,
        maxUses: 1,
        expiresAt: "2027-01-01T00:00:00Z",
      }).success,
    ).toBe(true);
    expect(
      AdminCreateInvitesRequestSchema.safeParse({
        count: 101,
        maxUses: 1,
        expiresAt: "2027-01-01T00:00:00Z",
      }).success,
    ).toBe(false);
  });

  it("成长规则阈值校验拒绝不连续、非递增或权益倒退", () => {
    const baseBenefit = {
      maxDrafts: 10,
      signatureMax: 0,
      pins: 0,
      frame: false,
      customColor: false,
      applyGiveaway: false,
    };
    // 合法连续递增
    expect(
      GrowthLevelsArraySchema.safeParse([
        { level: 1, name: "初来", minXp: 0, benefits: baseBenefit },
        { level: 2, name: "常来", minXp: 30, benefits: { ...baseBenefit, maxDrafts: 15 } },
      ]).success,
    ).toBe(true);
    // 首档非 0
    expect(
      GrowthLevelsArraySchema.safeParse([
        { level: 1, name: "初来", minXp: 10, benefits: baseBenefit },
      ]).success,
    ).toBe(false);
    // 阈值未严格递增
    expect(
      GrowthLevelsArraySchema.safeParse([
        { level: 1, name: "初来", minXp: 0, benefits: baseBenefit },
        { level: 2, name: "常来", minXp: 0, benefits: baseBenefit },
      ]).success,
    ).toBe(false);
    // 等级编号跳号
    expect(
      GrowthLevelsArraySchema.safeParse([
        { level: 1, name: "初来", minXp: 0, benefits: baseBenefit },
        { level: 3, name: "热心", minXp: 100, benefits: baseBenefit },
      ]).success,
    ).toBe(false);
    // 权益上限倒退
    expect(
      GrowthLevelsArraySchema.safeParse([
        { level: 1, name: "初来", minXp: 0, benefits: { ...baseBenefit, maxDrafts: 20 } },
        { level: 2, name: "常来", minXp: 30, benefits: { ...baseBenefit, maxDrafts: 10 } },
      ]).success,
    ).toBe(false);
  });

  it("手工 XP 调账 Schema 拒绝 0、超 ±1000 或缺少 caseId", () => {
    expect(
      AdjustGrowthRequestSchema.safeParse({
        userId: "1",
        quantity: 100,
        caseId: "10",
        reason: "复核申诉通过补发经验",
      }).success,
    ).toBe(true);
    expect(
      AdjustGrowthRequestSchema.safeParse({
        userId: "1",
        quantity: 0,
        caseId: "10",
        reason: "零值应当拒绝",
      }).success,
    ).toBe(false);
    expect(
      AdjustGrowthRequestSchema.safeParse({
        userId: "1",
        quantity: 1001,
        caseId: "10",
        reason: "超上限应当拒绝",
      }).success,
    ).toBe(false);
    expect(
      AdjustGrowthRequestSchema.safeParse({
        userId: "1",
        quantity: -50,
        reason: "缺少案件号应当拒绝",
      }).success,
    ).toBe(false);
  });
});
