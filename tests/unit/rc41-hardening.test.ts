import { describe, expect, it } from "vitest";
import {
  buildPaginationHref,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import {
  evaluatePasswordResetAvailability,
  evaluateRegistrationAvailability,
} from "@/modules/identity/registration-availability";
import {
  evaluateMailDeliveryStatus,
  isLocalMailpitTarget,
  isMailpitSelfServiceAllowed,
} from "@/modules/mail/delivery-status";
import {
  findUnresolvedLegalPlaceholders,
  validateLegalDocumentForPublish,
} from "@/modules/privacy/legal-admin";

function createMockDb(params: {
  throwError?: boolean;
  ownerExists?: boolean;
  registrationSetting?: unknown;
  legalDocs?: Array<{ slug: string; snapshot: unknown }>;
  mailProvider?: { host?: string; port?: number } | null;
}) {
  return {
    async query(sql: string) {
      if (params.throwError) {
        throw new Error("SIMULATED_DB_FAILURE");
      }
      if (sql.includes("FROM \"users\"")) {
        return { rows: [{ exists: params.ownerExists ?? true }], rowCount: 1 };
      }
      if (sql.includes("config_key") && sql.includes("registration")) {
        if (params.registrationSetting === undefined) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [{ value: params.registrationSetting }], rowCount: 1 };
      }
      if (sql.includes("FROM \"legal_documents\"")) {
        return {
          rows: params.legalDocs ?? [],
          rowCount: (params.legalDocs ?? []).length,
        };
      }
      if (sql.includes("FROM \"integrations\"") || sql.includes("FROM \"settings\"")) {
        if (params.mailProvider === undefined || params.mailProvider === null) {
          return { rows: [], rowCount: 0 };
        }
        return {
          rows: [{ config: params.mailProvider, state: "active", enabled: true }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

describe("RC.4.1 法律文档发布校验与占位符阻断", () => {
  it("提取正文中所有未解析 {{...}} 变量", () => {
    const vars = findUnresolvedLegalPlaceholders(
      "# 服务条款\n欢迎来到 {{siteName}}，运营方为 {{ operator }}，生效日 {{effectiveDate}}。",
    );
    expect(vars).toEqual(["effectiveDate", "operator", "siteName"]);
  });

  it("含未解析占位符时拒绝发布", () => {
    const res = validateLegalDocumentForPublish(
      "# 服务条款\n\n本协议由 {{operator}} 提供，适用于 {{siteName}}。",
      "terms",
      { effectiveAt: "2026-12-30T00:00:00Z", revision: 1 },
    );
    expect(res.valid).toBe(false);
    expect(res.unresolvedPlaceholders).toEqual(["operator", "siteName"]);
    expect(res.issues.some((i) => i.code === "UNRESOLVED_PLACEHOLDER")).toBe(true);
  });

  it("缺失一级标题或正文过短时拒绝发布", () => {
    const noHeading = validateLegalDocumentForPublish("这是没有一级标题的足够长正文内容说明文本。", "privacy");
    expect(noHeading.valid).toBe(false);
    expect(noHeading.issues.some((i) => i.code === "MISSING_HEADING")).toBe(true);

    const tooShort = validateLegalDocumentForPublish("# 标题\n短", "privacy");
    expect(tooShort.valid).toBe(false);
    expect(tooShort.issues.some((i) => i.code === "BODY_TOO_SHORT")).toBe(true);
  });

  it("合规中文正文可通过发布校验", () => {
    const res = validateLegalDocumentForPublish(
      "# 社区准则\n\n请友善交流、尊重他人并遵守适用法律法规。",
      "guidelines",
      { effectiveAt: "2026-12-30T00:00:00Z", revision: 1 },
    );
    expect(res.valid).toBe(true);
    expect(res.issues).toEqual([]);
  });
});

describe("RC.4.1 邮件投递状态与 Mailpit/SMTP 诚实区分", () => {
  it("准确识别本地 Mailpit 沙箱地址", () => {
    expect(isLocalMailpitTarget("mailpit", 1025, {})).toBe(true);
    expect(isLocalMailpitTarget("127.0.0.1", 1027, {})).toBe(true);
    expect(isLocalMailpitTarget("smtp.resend.com", 587, {})).toBe(false);
    expect(isLocalMailpitTarget("mailpit", 587, {})).toBe(false);
  });

  it("staging/production 默认禁止向访客承诺 Mailpit 自助发信，显式开关可放行", () => {
    expect(isMailpitSelfServiceAllowed({ APP_ENV: "staging", NODE_ENV: "production" })).toBe(false);
    expect(isMailpitSelfServiceAllowed({ APP_ENV: "production", NODE_ENV: "production" })).toBe(false);
    expect(
      isMailpitSelfServiceAllowed({
        APP_ENV: "staging",
        NODE_ENV: "production",
        ALLOW_MAILPIT_SELF_SERVICE: "1",
      }),
    ).toBe(true);
    expect(isMailpitSelfServiceAllowed({ APP_ENV: "development", NODE_ENV: "development" })).toBe(true);
  });

  it("evaluateMailDeliveryStatus 区分 local_mailpit / unconfigured / real_smtp", async () => {
    const db = createMockDb({});
    const sandboxBlocked = await evaluateMailDeliveryStatus({
      pool: db as never,
      env: {
        APP_ENV: "staging",
        NODE_ENV: "production",
        BOOTSTRAP_SMTP_URL: "smtp://mailpit:1025",
      },
    });
    expect(sandboxBlocked.kind).toBe("local_mailpit");
    expect(sandboxBlocked.canSendPublicSelfService).toBe(false);

    const realSmtp = await evaluateMailDeliveryStatus({
      pool: db as never,
      env: {
        APP_ENV: "staging",
        NODE_ENV: "production",
        BOOTSTRAP_SMTP_URL: "smtps://user:pass@smtp.example.org:465",
      },
    });
    expect(realSmtp.kind).toBe("real_smtp");
    expect(realSmtp.canSendPublicSelfService).toBe(true);

    const unconfigured = await evaluateMailDeliveryStatus({
      pool: db as never,
      env: { APP_ENV: "staging", NODE_ENV: "production" },
    });
    expect(unconfigured.kind).toBe("unconfigured");
    expect(unconfigured.canSendPublicSelfService).toBe(false);
  });
});

describe("RC.4.1 统一注册与找回密码可用性判定（fail-closed）", () => {
  const fullLegalDocs = [
    { slug: "terms", snapshot: { bodyMd: "# 服务条款\n\n正式条款正文内容。" } },
    { slug: "privacy", snapshot: { bodyMd: "# 隐私政策\n\n正式隐私正文内容。" } },
    { slug: "guidelines", snapshot: { bodyMd: "# 社区准则\n\n正式准则正文内容。" } },
  ];

  it("数据库读取失败时严格 fail-closed", async () => {
    const db = createMockDb({ throwError: true });
    const res = await evaluateRegistrationAvailability({
      pool: db as never,
      env: { APP_ENV: "staging", NODE_ENV: "production" },
    });
    expect(res.available).toBe(false);
    expect(res.reason).toBe("config_unavailable");
    expect(res.effectiveMode).toBe("closed");
  });

  it("缺少任一必选法律文档（如缺少 guidelines）时阻断注册", async () => {
    const db = createMockDb({
      ownerExists: true,
      registrationSetting: { enabled: true, mode: "open" },
      legalDocs: fullLegalDocs.slice(0, 2),
    });
    const res = await evaluateRegistrationAvailability({
      pool: db as never,
      env: {
        APP_ENV: "staging",
        NODE_ENV: "production",
        BOOTSTRAP_SMTP_URL: "smtps://user:pass@smtp.example.org:465",
      },
    });
    expect(res.available).toBe(false);
    expect(res.reason).toBe("legal_incomplete");
    expect(res.missingLegalSlugs).toEqual(["guidelines"]);
  });

  it("staging 下连接 Mailpit 且未开自测开关时阻断自助注册与找回密码", async () => {
    const db = createMockDb({
      ownerExists: true,
      registrationSetting: { enabled: true, mode: "open" },
      legalDocs: fullLegalDocs,
    });
    const env = {
      APP_ENV: "staging",
      NODE_ENV: "production",
      BOOTSTRAP_SMTP_URL: "smtp://mailpit:1025",
    };
    const reg = await evaluateRegistrationAvailability({ pool: db as never, env });
    expect(reg.available).toBe(false);
    expect(reg.reason).toBe("mail_test_sandbox_only");

    const reset = await evaluatePasswordResetAvailability({ pool: db as never, env });
    expect(reset.available).toBe(false);
    expect(reset.reason).toBe("mail_test_sandbox_only");
  });

  it("条件完备且开启 ALLOW_MAILPIT_SELF_SERVICE=1 时允许受控自测注册", async () => {
    const db = createMockDb({
      ownerExists: true,
      registrationSetting: { enabled: true, mode: "open" },
      legalDocs: fullLegalDocs,
    });
    const env = {
      APP_ENV: "staging",
      NODE_ENV: "production",
      BOOTSTRAP_SMTP_URL: "smtp://mailpit:1025",
      ALLOW_MAILPIT_SELF_SERVICE: "1",
    };
    const reg = await evaluateRegistrationAvailability({ pool: db as never, env });
    expect(reg.available).toBe(true);
    expect(reg.effectiveMode).toBe("open");
  });
});

describe("RC.4.1 分页参数工具", () => {
  it("非法页码统一归一化为第 1 页", () => {
    expect(parsePageParam(undefined)).toBe(1);
    expect(parsePageParam("")).toBe(1);
    expect(parsePageParam("0")).toBe(1);
    expect(parsePageParam("-5")).toBe(1);
    expect(parsePageParam("abc")).toBe(1);
    expect(parsePageParam("2.7")).toBe(1);
    expect(parsePageParam("3")).toBe(3);
  });

  it("超范围页码准确标记并保留筛选参数", () => {
    const state = resolvePaginationState({ page: 5, total: 42, pageSize: 20 });
    expect(state.totalPages).toBe(3);
    expect(state.isOutOfRange).toBe(true);

    const href = buildPaginationHref("/giveaways", 2, { state: "open", tab: "entries" });
    expect(href).toBe("/giveaways?state=open&tab=entries&page=2");
    expect(buildPaginationHref("/giveaways", 1, { state: "open" })).toBe("/giveaways?state=open");
  });
});
