import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  OUTBOUND_SECURITY_HEADERS,
  classifyOutbound,
  matchesDomainRuleHost,
  normalizeRuleHost,
  parseLegacyJumpQuery,
  type DomainRuleEntry,
} from "@/modules/outbound";
import { computeErasureSubjectHash } from "@/modules/privacy";
import {
  applyUnsubscribePreference,
  createUnsubscribeToken,
  verifyUnsubscribeToken,
} from "@/modules/mail/unsubscribe";

interface OutboundFixture {
  origin: string;
  deny: Array<{ host: string; includeSubdomains: boolean }>;
  cases: Array<{ input: string; expected: string; reason: string }>;
}

describe("M6 · qa/outbound-cases.json 16/16 与外链纯函数测试", () => {
  const fixturePath = path.join(process.cwd(), "qa", "outbound-cases.json");
  const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as OutboundFixture;
  const rules: DomainRuleEntry[] = fixture.deny.map((d) => ({
    host: d.host,
    includeSubdomains: d.includeSubdomains,
    action: "deny",
    reason: "测试阻断规则",
  }));

  it("100% 通过 qa/outbound-cases.json 全部 16 组用例", () => {
    expect(fixture.cases).toHaveLength(16);
    for (const tc of fixture.cases) {
      const result = classifyOutbound(tc.input, {
        origin: fixture.origin,
        rules,
      });
      expect(
        result.decision,
        `输入 "${tc.input}"（${tc.reason}）预期 ${tc.expected}，实际 ${result.decision} (${result.reasonCode})`,
      ).toBe(tc.expected);
    }
  });

  it("X028：HTTP 明文 + 国际化域名同时触发双重警告，且 confirm 规则不可抹除提醒", () => {
    const res = classifyOutbound("http://例子.example.org/path?q=safe#top", {
      origin: fixture.origin,
      rules: [
        {
          host: "xn--fsqu00a.example.org",
          includeSubdomains: false,
          action: "confirm",
        },
      ],
    });
    expect(res.decision).toBe("warn");
    expect(res.isHttp).toBe(true);
    expect(res.isIdn).toBe(true);
    expect(res.hostUnicode).toBe("例子.example.org");
    expect(res.hostAscii).toContain("xn--");
    expect(res.reasons.length).toBeGreaterThanOrEqual(2);
    expect(res.hasQuery).toBe(true);
    expect(res.hasFragment).toBe(true);
    expect(res.displayPath).toBe("/path");
    expect(res.displayPath).not.toContain("safe");
  });

  it("X033：标签边界匹配（example.org 含子域匹配 a.example.org，不匹配 notexample.org）", () => {
    expect(matchesDomainRuleHost("a.example.org", "example.org", true)).toBe(true);
    expect(matchesDomainRuleHost("example.org", "example.org", true)).toBe(true);
    expect(matchesDomainRuleHost("notexample.org", "example.org", true)).toBe(false);
    expect(matchesDomainRuleHost("a.example.org", "example.org", false)).toBe(false);
  });

  it("阻断规则优先于 confirm/warn 规则，且禁止整段公共后缀规则", () => {
    const res = classifyOutbound("https://sub.blocked.example.org/", {
      origin: fixture.origin,
      rules: [
        { host: "sub.blocked.example.org", includeSubdomains: false, action: "confirm" },
        { host: "blocked.example.org", includeSubdomains: true, action: "deny" },
      ],
    });
    expect(res.decision).toBe("deny");
    expect(res.normalizedUrl).toBeUndefined();

    expect(normalizeRuleHost("org")).toBeNull();
    expect(normalizeRuleHost("com")).toBeNull();
    expect(normalizeRuleHost("127.0.0.1")).toBeNull();
    expect(normalizeRuleHost("https://example.org")).toBeNull();
    expect(normalizeRuleHost("*.example.org")).toBeNull();
    expect(normalizeRuleHost("BLOCKED.example.org.")).toBe("blocked.example.org");
  });

  it("拦截危险协议、反斜杠、控制/双向字符、非常规 IP、敏感参数与超长输入", () => {
    const badInputs = [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "https://notes.example.org/a\\b",
      "https://notes.example.org/\u202eabc",
      "https://notes.example.org/%ZZ",
      "https://0x7f000001/",
      "https://2130706433/",
      "https://[::1]/",
      "https://intranet/",
      "https://localhost/",
      "https://svc.internal/",
      "https://notes.example.org/?access_token=abc",
      "https://notes.example.org/?code=123",
      "https://notes.example.org/?signature=xyz",
      "https://notes.example.org/?password=pw",
      "https://notes.example.org/" + "a".repeat(2050),
    ];
    for (const bad of badInputs) {
      const res = classifyOutbound(bad, { origin: fixture.origin });
      expect(res.decision, `应当拒绝危险输入: ${bad.slice(0, 60)}`).toBe("invalid");
    }
  });

  it("短链接识别提示 warn", () => {
    const res = classifyOutbound("https://bit.ly/3abc123", { origin: fixture.origin });
    expect(res.decision).toBe("warn");
    expect(res.isShortener).toBe(true);
  });

  it("X029：旧式 ?to= 参数解析严控单键、禁重复、禁额外、禁空值，保留内层百分号编码", () => {
    expect(parseLegacyJumpQuery("").ok).toBe(false);
    expect(parseLegacyJumpQuery("?to=").ok).toBe(false);
    expect(parseLegacyJumpQuery("?to=https://a.example.org&extra=1").ok).toBe(false);
    expect(parseLegacyJumpQuery("?to=https://a.example.org&to=https://b.example.org").ok).toBe(false);

    const ok = parseLegacyJumpQuery(
      "?to=" + encodeURIComponent("https://notes.example.org/path%20with%20space?x=1%2F2"),
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.target).toBe("https://notes.example.org/path%20with%20space?x=1%2F2");
    }
  });

  it("严格外链安全响应头齐全", () => {
    expect(OUTBOUND_SECURITY_HEADERS["Cache-Control"]).toBe("private, no-store");
    expect(OUTBOUND_SECURITY_HEADERS["Referrer-Policy"]).toBe("no-referrer");
    expect(OUTBOUND_SECURITY_HEADERS["X-Robots-Tag"]).toContain("noindex");
    expect(OUTBOUND_SECURITY_HEADERS["X-Content-Type-Options"]).toBe("nosniff");
    const csp = OUTBOUND_SECURITY_HEADERS["Content-Security-Policy"] ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("object-src 'none'");
  });

  it("删除墓碑哈希确定且不含明文，退订令牌 HMAC 签名幂等", () => {
    const h1 = computeErasureSubjectHash("12345");
    const h2 = computeErasureSubjectHash("12345");
    const h3 = computeErasureSubjectHash("67890");
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).not.toContain("12345");

    const secret = "test-unsubscribe-secret-key-at-least-32-chars";
    const tok = createUnsubscribeToken({ userId: "42", category: "growth", secret });
    const payload = verifyUnsubscribeToken(tok, { secret });
    expect(payload.userId).toBe("42");
    expect(payload.category).toBe("growth");
    const nextPrefs = applyUnsubscribePreference({ growth: "instant", reply: "daily" }, "growth");
    expect(nextPrefs.growth).toBe("off");
    expect(nextPrefs.reply).toBe("daily");
  });
});
