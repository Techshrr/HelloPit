import { describe, expect, it } from "vitest";
import {
  applyUnsubscribePreference,
  classifySmtpError,
  computeMailRetryAt,
  createUnsubscribeToken,
  generateMailMessageId,
  isBlockedIpAddress,
  isTemplateAllowedByPrefs,
  loadMailAssets,
  MAIL_RETRY_BACKOFF_MINUTES,
  MAIL_TEMPLATE_IDS,
  MailTemplateError,
  maskRecipientEmail,
  renderMailTemplate,
  validateSmtpTarget,
  verifyUnsubscribeToken,
  type MailTemplateId,
  type MailVariables,
} from "@/modules/mail";

const SAMPLE_VARS: Record<string, string | number> = {
  token: "tok_sample_1234567890abcdef",
  time: "2026-12-26T10:30:00Z",
  action: "绑定二步验证",
  siteName: "山野同行",
  username: "lin_zhou",
  badge: "种子用户",
  inviter: "chen_yu",
  expiresAt: "2026-12-27T10:30:00Z",
  code: "INVITE_9876",
  actor: "zhou_min",
  title: "冬季徒步装备清单",
  floor: 12,
  id: 42,
  page: 2,
  count: 5,
  decision: "维持原判",
  effectiveDate: "2027-01-15T00:00:00Z",
  slug: "privacy",
  version: "1.2.1",
  result: "成功",
  level: 3,
};

function buildVarsForTemplate(templateId: MailTemplateId): MailVariables {
  const { catalog } = loadMailAssets();
  const entry = catalog[templateId];
  const vars: MailVariables = {};
  for (const key of entry.variables) {
    vars[key] = SAMPLE_VARS[key] ?? `val_${key}`;
  }
  return vars;
}

describe("M2-03 邮件模板渲染与安全", () => {
  it("封闭枚举覆盖 mail/catalog.json 全部 41 个业务场景且均可双格式渲染", () => {
    const assets = loadMailAssets();
    expect(MAIL_TEMPLATE_IDS).toHaveLength(41);
    expect(Object.keys(assets.catalog)).toHaveLength(41);

    for (const id of MAIL_TEMPLATE_IDS) {
      const rendered = renderMailTemplate({
        template: id,
        variables: buildVarsForTemplate(id),
        appUrl: "https://forum.example.invalid",
        siteName: "山野同行",
        contactEmail: "support@example.invalid",
        timezone: "Asia/Shanghai",
      });

      expect(rendered.subject.length).toBeGreaterThan(0);
      expect(rendered.subject).not.toMatch(/[\r\n]/);
      expect(rendered.html).toContain("<!doctype html>");
      expect(rendered.html.toLowerCase()).not.toContain("<script");
      expect(rendered.html.toLowerCase()).not.toContain("<img");
      expect(rendered.html.toLowerCase()).not.toContain("fonts.googleapis.com");
      expect(rendered.html).toContain("support@example.invalid");
      expect(rendered.text).toContain("support@example.invalid");
      expect(rendered.text).toContain(rendered.url);
      expect(rendered.url.startsWith("https://forum.example.invalid/")).toBe(true);
      // 不得遗留未渲染占位符
      expect(rendered.html).not.toMatch(/\{\{[a-zA-Z]+\}\}/);
      expect(rendered.text).not.toMatch(/\{\{[a-zA-Z]+\}\}/);
      expect(rendered.subject).not.toMatch(/\{[a-zA-Z]+\}/);
      expect(rendered.text).not.toMatch(/\{[a-zA-Z]+\}/);

      if (assets.catalog[id].optional) {
        expect(rendered.text).toContain("https://forum.example.invalid/settings/notifications");
        expect(rendered.html).toContain("https://forum.example.invalid/settings/notifications");
      }
    }
  });

  it("HTML 全面转义，纯文本保持未 HTML 编码的安全文本", () => {
    const rendered = renderMailTemplate({
      template: "notification_reply",
      variables: {
        actor: `A&B <script>alert("x")</script>`,
        title: `标题 '单引号' & <b>粗体</b>`,
        floor: 3,
        id: 8,
        page: 1,
      },
      appUrl: "https://forum.example.invalid",
      siteName: `山野 & <同行>`,
      contactEmail: "support@example.invalid",
    });

    expect(rendered.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(rendered.html).toContain("&#39;单引号&#39;");
    expect(rendered.html).toContain("山野 &amp; &lt;同行&gt;");
    expect(rendered.text).toContain(`A&B <script>alert("x")</script>`);
    expect(rendered.text).toContain(`标题 '单引号' & <b>粗体</b>`);
    expect(rendered.text).not.toContain("&lt;script&gt;");
  });

  it("严禁二次模板解释：变量值中的花括号占位符原样保留", () => {
    const rendered = renderMailTemplate({
      template: "notification_reply",
      variables: {
        actor: "{title}",
        title: "{{footer}} {{url}} {actor}",
        floor: 1,
        id: 9,
        page: 1,
      },
      appUrl: "https://forum.example.invalid",
      siteName: "山野同行",
      contactEmail: "support@example.invalid",
    });

    expect(rendered.text).toContain("{title} 在《{{footer}} {{url}} {actor}》中回复了你。");
    expect(rendered.html).toContain("{title} 在《{{footer}} {{url}} {actor}》中回复了你。");
  });

  it("主题与头部字段拒绝 CRLF 注入，且路径变量进行 URL 编码", () => {
    expect(() =>
      renderMailTemplate({
        template: "welcome",
        variables: { siteName: "恶意\r\nBcc: evil@example.invalid", username: "bob" },
        appUrl: "https://forum.example.invalid",
        siteName: "山野同行",
        contactEmail: "support@example.invalid",
      }),
    ).toThrow(MailTemplateError);

    expect(() =>
      renderMailTemplate({
        template: "existing_login",
        variables: {},
        appUrl: "https://forum.example.invalid",
        siteName: "山野\n换行",
        contactEmail: "support@example.invalid",
      }),
    ).toThrow(MailTemplateError);

    const encoded = renderMailTemplate({
      template: "legal_update",
      variables: { effectiveDate: "2027-01-01", slug: "../admin?x=1" },
      appUrl: "https://forum.example.invalid",
      siteName: "山野同行",
      contactEmail: "support@example.invalid",
    });
    expect(encoded.url).toBe("https://forum.example.invalid/legal/..%2Fadmin%3Fx%3D1");

    // 异源 preferencesUrl 直接拒绝，严禁静默截取 pathname
    expect(() =>
      renderMailTemplate({
        template: "level_up",
        variables: { level: 2 },
        appUrl: "https://forum.example.invalid",
        siteName: "山野同行",
        contactEmail: "support@example.invalid",
        preferencesUrl: "https://evil.example.net/settings/notifications",
      }),
    ).toThrow(MailTemplateError);
  });

  it("缺失必填变量立即抛出模板错误", () => {
    expect(() =>
      renderMailTemplate({
        template: "site_claim",
        variables: {},
        appUrl: "https://forum.example.invalid",
        siteName: "山野同行",
        contactEmail: "support@example.invalid",
      }),
    ).toThrow(MailTemplateError);

    expect(() =>
      renderMailTemplate({
        template: "notification_reply",
        variables: { actor: "a", title: "b", id: 1, page: 1 },
        appUrl: "https://forum.example.invalid",
        siteName: "山野同行",
        contactEmail: "support@example.invalid",
      }),
    ).toThrow(MailTemplateError);
  });

  it("退避阶梯严格为 1, 5, 30, 120 分钟，超限或到期返回 null", () => {
    expect(MAIL_RETRY_BACKOFF_MINUTES).toEqual([1, 5, 30, 120]);
    const now = new Date("2026-12-26T12:00:00Z");
    const farExpiry = new Date("2026-12-27T12:00:00Z");

    expect(computeMailRetryAt(1, now, farExpiry)?.getTime()).toBe(now.getTime() + 1 * 60_000);
    expect(computeMailRetryAt(2, now, farExpiry)?.getTime()).toBe(now.getTime() + 5 * 60_000);
    expect(computeMailRetryAt(3, now, farExpiry)?.getTime()).toBe(now.getTime() + 30 * 60_000);
    expect(computeMailRetryAt(4, now, farExpiry)?.getTime()).toBe(now.getTime() + 120 * 60_000);
    expect(computeMailRetryAt(5, now, farExpiry)).toBeNull();

    // 若下一次重试将超过 expiresAt，不得重试
    const tightExpiry = new Date(now.getTime() + 3 * 60_000);
    expect(computeMailRetryAt(1, now, tightExpiry)).not.toBeNull();
    expect(computeMailRetryAt(2, now, tightExpiry)).toBeNull();
  });

  it("SSRF 防护与生产 TLS 策略阻断内网、元数据、明文与未批准主机", async () => {
    expect(isBlockedIpAddress("169.254.169.254")).toBe(true);
    expect(isBlockedIpAddress("10.0.0.5")).toBe(true);
    expect(isBlockedIpAddress("172.16.1.2")).toBe(true);
    expect(isBlockedIpAddress("192.168.1.10")).toBe(true);
    expect(isBlockedIpAddress("127.0.0.1")).toBe(true);
    expect(isBlockedIpAddress("fd00:ec2::254")).toBe(true);
    // IPv6 展开形态与 IPv4-mapped 十六进制/点分绕过防护
    expect(isBlockedIpAddress("0:0:0:0:0:ffff:169.254.169.254")).toBe(true);
    expect(isBlockedIpAddress("0:0:0:0:0:ffff:a9fe:a9fe")).toBe(true);
    expect(isBlockedIpAddress("0000:0000:0000:0000:0000:0000:0000:0001")).toBe(true);
    expect(isBlockedIpAddress("0:0:0:0:0:0:0:0")).toBe(true);
    expect(isBlockedIpAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedIpAddress("64:ff9b::169.254.169.254")).toBe(true);
    expect(isBlockedIpAddress("203.0.113.20")).toBe(false);
    expect(isBlockedIpAddress("2001:4860:4860::8888")).toBe(false);

    // 生产拒绝明文
    await expect(
      validateSmtpTarget(
        { host: "smtp.example.net", port: 25, tlsMode: "plain", fromName: "A", fromEmail: "a@example.net" },
        { appEnv: "production", allowedHostsRaw: "smtp.example.net" },
      ),
    ).rejects.toThrow();

    // 生产拒绝不在白名单主机
    await expect(
      validateSmtpTarget(
        { host: "evil.example.net", port: 587, tlsMode: "starttls", fromName: "A", fromEmail: "a@example.net" },
        { appEnv: "production", allowedHostsRaw: "smtp.example.net" },
      ),
    ).rejects.toThrow();

    // 阻断 DNS 解析到云元数据 IP
    await expect(
      validateSmtpTarget(
        { host: "rebind.example.net", port: 465, tlsMode: "implicit_tls", fromName: "A", fromEmail: "a@example.net" },
        {
          appEnv: "production",
          allowedHostsRaw: "rebind.example.net",
          dnsLookup: async () => [{ address: "169.254.169.254", family: 4 }],
        },
      ),
    ).rejects.toThrow();

    // 合法生产 587 STARTTLS 且解析到公网 IP 通过
    const okProd = await validateSmtpTarget(
      { host: "smtp.example.net", port: 587, tlsMode: "starttls", fromName: "A", fromEmail: "a@example.net" },
      {
        appEnv: "production",
        allowedHostsRaw: "smtp.example.net",
        dnsLookup: async () => [{ address: "203.0.113.25", family: 4 }],
      },
    );
    expect(okProd.resolvedAddresses).toEqual(["203.0.113.25"]);

    // 开发模式允许连接 Mailpit 127.0.0.1:1027
    const okDev = await validateSmtpTarget(
      { host: "127.0.0.1", port: 1027, tlsMode: "plain", fromName: "OpenForum", fromEmail: "noreply@openforum.local" },
      { appEnv: "development", allowedHostsRaw: "127.0.0.1,localhost,mailpit" },
    );
    expect(okDev.resolvedHost).toBe("127.0.0.1");
  });

  it("SMTP 错误分类准确区分 4xx 临时、5xx 永久与 DATA 后断线", () => {
    expect(classifySmtpError({ responseCode: 421, message: "Try again" }).kind).toBe("retryable_4xx");
    expect(classifySmtpError({ responseCode: 450, message: "Mailbox busy" }).kind).toBe("retryable_4xx");
    expect(classifySmtpError({ responseCode: 550, message: "No such user" }).kind).toBe("permanent_5xx");
    expect(classifySmtpError({ command: "DATA", code: "ECONNRESET", message: "socket hang up" }).kind).toBe("unknown_after_data");
  });

  it("退订 HMAC 签名校验、必要邮件不可退订与默认偏好拦截", () => {
    const secret = "unit-test-hmac-secret-0123456789abcdef";
    const nowMs = Date.parse("2026-12-26T12:00:00Z");

    const token = createUnsubscribeToken({
      userId: "101",
      category: "growth",
      secret,
      nowMs,
      ttlSeconds: 3600,
    });
    const verified = verifyUnsubscribeToken(token, { secret, nowMs: nowMs + 1000 });
    expect(verified.userId).toBe("101");
    expect(verified.category).toBe("growth");

    // 篡改签名拒绝
    const tampered = `${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;
    expect(() => verifyUnsubscribeToken(tampered, { secret, nowMs })).toThrow();

    // 过期拒绝
    expect(() => verifyUnsubscribeToken(token, { secret, nowMs: nowMs + 4000 * 1000 })).toThrow();

    // 必要邮件不允许退订
    expect(isTemplateAllowedByPrefs("security_changed", { growth: "off", giveaway: "off" })).toBe(true);
    expect(isTemplateAllowedByPrefs("site_claim", {})).toBe(true);
    expect(isTemplateAllowedByPrefs("moderator_invite", {})).toBe(true);

    // 可选类别默认 off
    expect(isTemplateAllowedByPrefs("level_up", {})).toBe(false);
    expect(isTemplateAllowedByPrefs("award_offer", {})).toBe(false);
    expect(isTemplateAllowedByPrefs("topic_request_result", {})).toBe(false);
    expect(isTemplateAllowedByPrefs("level_up", { growth: "instant" })).toBe(true);

    // 退订幂等更新
    const nextPrefs = applyUnsubscribePreference({ growth: "instant" }, "growth");
    expect(nextPrefs.growth).toBe("off");
    expect(applyUnsubscribePreference(nextPrefs, "growth").growth).toBe("off");
  });

  it("脱敏收件人与固定 Message-ID 生成", () => {
    expect(maskRecipientEmail("Alice@Example.Invalid")).toBe("a***@example.invalid");
    const id1 = generateMailMessageId("evt:1:u1:welcome", "https://forum.example.invalid");
    const id2 = generateMailMessageId("evt:1:u1:welcome", "https://forum.example.invalid");
    const id3 = generateMailMessageId("evt:2:u1:welcome", "https://forum.example.invalid");
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
    expect(id1).toMatch(/^<of-[a-f0-9]{32}@forum\.example\.invalid>$/);
  });
});
