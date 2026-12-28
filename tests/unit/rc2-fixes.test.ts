import { afterEach, describe, expect, it } from "vitest";
import { isMajorLegalChange } from "@/modules/legal/service";
import { parseBootstrapSmtpConfig, validateSmtpTarget } from "@/modules/mail/smtp";

describe("RC.2.1 单元测试：SMTP 引导解析、Mailpit 端口放行与必选法律首次发布", () => {
  const originalMailpitPort = process.env.MAILPIT_SMTP_PORT;

  afterEach(() => {
    if (originalMailpitPort === undefined) {
      delete process.env.MAILPIT_SMTP_PORT;
    } else {
      process.env.MAILPIT_SMTP_PORT = originalMailpitPort;
    }
  });

  it("RC2-OPS-01: parseBootstrapSmtpConfig 支持 RFC 5322 显示名与裸邮箱格式", () => {
    const withDisplay = parseBootstrapSmtpConfig({
      smtpUrl: "smtp://127.0.0.1:1027",
      fromEmail: "OpenForum Test <noreply@example.invalid>",
      appEnv: "development",
    });
    expect(withDisplay.fromName).toBe("OpenForum Test");
    expect(withDisplay.fromEmail).toBe("noreply@example.invalid");

    const quotedDisplay = parseBootstrapSmtpConfig({
      smtpUrl: "smtp://127.0.0.1:1027",
      fromEmail: '"山野同行 社区" <hello@example.invalid>',
      appEnv: "development",
    });
    expect(quotedDisplay.fromName).toBe("山野同行 社区");
    expect(quotedDisplay.fromEmail).toBe("hello@example.invalid");

    const bare = parseBootstrapSmtpConfig({
      smtpUrl: "smtp://127.0.0.1:1027",
      fromEmail: "noreply@example.invalid",
      appEnv: "development",
    });
    expect(bare.fromName).toBe("OpenForum");
    expect(bare.fromEmail).toBe("noreply@example.invalid");
  });

  it("RC2-OPS-02: 非生产环境放行 MAILPIT_SMTP_PORT，生产环境仍严禁明文", async () => {
    process.env.MAILPIT_SMTP_PORT = "11028";
    const devRes = await validateSmtpTarget(
      {
        host: "127.0.0.1",
        port: 11028,
        tlsMode: "plain",
        fromName: "OpenForum",
        fromEmail: "noreply@example.invalid",
        timeoutMs: 5000,
      },
      { appEnv: "development" },
    );
    expect(devRes.resolvedHost).toBe("127.0.0.1");

    await expect(
      validateSmtpTarget(
        {
          host: "127.0.0.1",
          port: 11028,
          tlsMode: "plain",
          fromName: "OpenForum",
          fromEmail: "noreply@example.invalid",
          timeoutMs: 5000,
        },
        { appEnv: "production" },
      ),
    ).rejects.toThrow(/生产环境严禁使用明文 SMTP/);
  });

  it("RC2-F004: 首次发布必选法律条款强制 mandatory=true，后续无变化或显式非重大修订遵循原规则", () => {
    expect(
      isMajorLegalChange({
        slug: "terms",
        previousChecksum: null,
        nextChecksum: "abc123",
        explicitMandatory: false,
      }),
    ).toBe(true);

    expect(
      isMajorLegalChange({
        slug: "privacy",
        previousChecksum: null,
        nextChecksum: "def456",
        explicitMandatory: false,
      }),
    ).toBe(true);

    expect(
      isMajorLegalChange({
        slug: "guidelines",
        previousChecksum: null,
        nextChecksum: "ghi789",
        explicitMandatory: false,
      }),
    ).toBe(true);

    expect(
      isMajorLegalChange({
        slug: "terms",
        previousChecksum: "abc123",
        nextChecksum: "xyz999",
        explicitMandatory: false,
      }),
    ).toBe(false);

    expect(
      isMajorLegalChange({
        slug: "cookies",
        previousChecksum: null,
        nextChecksum: "ck123",
        explicitMandatory: true,
      }),
    ).toBe(false);
  });
});
