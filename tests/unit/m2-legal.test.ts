import { describe, expect, it } from "vitest";
import {
  isMajorLegalChange,
  LEGAL_LOCALES,
  LEGAL_SLUGS,
  loadAllLegalTemplates,
  loadOperatorConfig,
  OPERATOR_FIELD_KEYS,
  renderLegalDocument,
  validateLegalPublicationReadiness,
  type OperatorConfig,
} from "@/modules/legal";

function createCompleteOperatorFixture(overrides: Partial<OperatorConfig> = {}): OperatorConfig {
  return {
    address: "示例市示例区示例路 1 号",
    ageRule: "年满 16 周岁",
    contact: "contact@community.org",
    copyrightContact: "copyright@community.org",
    copyrightProcess: "请提交权利证明至版权邮箱，我们将在 7 个工作日内核验处理。",
    creditsUrl: "https://community.org/credits",
    description: "面向独立爱好者的通用讨论社区。",
    disputes: "协商不成提交运营者所在地有管辖权法院解决。",
    effectiveDate: "2027-01-01",
    operator: "示例社区运营工作室",
    privacyContact: "privacy@community.org",
    processingBases: "履行服务协议、安全风控正当利益及用户明确同意。",
    processors: "PostgreSQL 自托管、Google OAuth 登录、GitHub OAuth 登录、Cloudflare Turnstile 人机验证。",
    regions: "中国大陆与亚太地区",
    registrations: null,
    retention: "账号数据至注销冷静期届满，审计日志 180 天。",
    rights: "可查询、更正、导出、撤回同意与申请注销账号。",
    siteName: "山野同行",
    siteUrl: "https://community.org",
    storageList: "必要会话 Cookie、偏好设置 Cookie，不含默认分析跟踪。",
    transfers: "默认在主服务器所在区域处理。",
    version: "1.0.0",
    ...overrides,
  };
}

describe("M2-04 法律政策模板与运营主体校验", () => {
  it("7 对中英文法律模板全部存在且仅引用 22 项 operator.json 变量", () => {
    const templates = loadAllLegalTemplates();
    expect(templates).toHaveLength(LEGAL_SLUGS.length * LEGAL_LOCALES.length);
    expect(OPERATOR_FIELD_KEYS).toHaveLength(22);

    const allowedKeys = new Set<string>(OPERATOR_FIELD_KEYS);
    for (const tpl of templates) {
      expect(tpl.title.length).toBeGreaterThan(0);
      expect(tpl.bodyMd.length).toBeGreaterThan(100);
      for (const placeholder of tpl.placeholders) {
        expect(allowedKeys.has(placeholder)).toBe(true);
      }
    }
  });

  it("仓库默认 legal/operator.json 保持空项为 null，且缺主体时阻断公开并保持私有", () => {
    const shippedOperator = loadOperatorConfig();
    for (const key of OPERATOR_FIELD_KEYS) {
      expect(shippedOperator[key]).toBeNull();
    }

    const readiness = validateLegalPublicationReadiness({
      operator: shippedOperator,
      isProduction: true,
    });
    expect(readiness.allowedToPublishPublic).toBe(false);
    expect(readiness.keepPrivate).toBe(true);
    expect(readiness.issues.length).toBeGreaterThanOrEqual(21);

    const rendered = renderLegalDocument({
      slug: "privacy",
      locale: "zh-CN",
      operator: shippedOperator,
    });
    expect(rendered.missingVariables.length).toBeGreaterThan(0);
    // 绝不冒填虚假主体
    expect(rendered.bodyMd).toContain("{{operator}}");
  });

  it("完整运营主体配置可解析全部 14 份文档，启用未披露服务则阻断公开", () => {
    const op = createCompleteOperatorFixture();

    const ready = validateLegalPublicationReadiness({
      operator: op,
      enabledServices: { google: true, github: true, turnstile: true, analytics: false },
      isProduction: true,
    });
    expect(ready.allowedToPublishPublic).toBe(true);
    expect(ready.keepPrivate).toBe(false);
    expect(ready.issues).toEqual([]);

    for (const locale of LEGAL_LOCALES) {
      for (const slug of LEGAL_SLUGS) {
        const rendered = renderLegalDocument({ slug, locale, operator: op });
        expect(rendered.missingVariables).toEqual([]);
        expect(rendered.bodyMd).not.toMatch(/\{\{[a-zA-Z]+\}\}/);
      }
    }

    // 开启可选分析但 storageList 未披露 -> 阻断公开
    const mismatch = validateLegalPublicationReadiness({
      operator: createCompleteOperatorFixture({ storageList: "仅包含必要会话 Cookie。" }),
      enabledServices: { analytics: true },
      isProduction: true,
    });
    expect(mismatch.allowedToPublishPublic).toBe(false);
    expect(mismatch.issues.some((i) => i.code === "SERVICE_DISCLOSURE_MISMATCH")).toBe(true);
  });

  it("生产环境拒绝 example.invalid 联系邮箱与非 HTTPS siteUrl", () => {
    const op = createCompleteOperatorFixture({
      contact: "contact@example.invalid",
      siteUrl: "http://community.org",
    });
    const readiness = validateLegalPublicationReadiness({
      operator: op,
      isProduction: true,
    });
    expect(readiness.allowedToPublishPublic).toBe(false);
    expect(readiness.issues.some((i) => i.code === "INVALID_CONTACT_EMAIL")).toBe(true);
    expect(readiness.issues.some((i) => i.code === "INVALID_SITE_URL")).toBe(true);
  });

  it("重大变更判定仅针对必签文档且摘要变化", () => {
    expect(isMajorLegalChange({ slug: "terms", previousChecksum: "aaa", nextChecksum: "bbb" })).toBe(true);
    expect(isMajorLegalChange({ slug: "terms", previousChecksum: "aaa", nextChecksum: "aaa" })).toBe(false);
    expect(isMajorLegalChange({ slug: "about", previousChecksum: "aaa", nextChecksum: "bbb" })).toBe(false);
    expect(isMajorLegalChange({ slug: "privacy", previousChecksum: "aaa", nextChecksum: "bbb", explicitMandatory: false })).toBe(false);
  });
});
