import { describe, expect, it, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { ZodError } from "zod";
import { formatLogEntry, redactString, redactValue } from "@/lib/logger";
import {
  AppError,
  ERROR_HTTP_STATUS,
  getHttpStatus,
} from "@/lib/http/errors";
import {
  apiError,
  apiOk,
  getRequestId,
  mapErrorToResponse,
  normalizeRequestId,
} from "@/lib/http/response";
import {
  assertIfMatch,
  createCsrfToken,
  extractClientIp,
  parseIfMatch,
  sanitizeReturnTo,
  validateIdempotencyKey,
  validateOriginAndFetchMetadata,
  verifyCsrfToken,
} from "@/lib/http/security";
import {
  appendVaryHeader,
  isMaintenanceBypassPath,
  prefersMarkdown,
  resolveTopicMarkdownNegotiation,
} from "@/lib/http/proxy-helpers";
import { proxy } from "@/proxy";

describe("logger 脱敏", () => {
  it("强制脱敏敏感键、query、Cookie、Authorization、连接串、恢复码与兑换码", () => {
    const entry = formatLogEntry("info", "auth.callback", {
      requestId: "req_test_0001",
      url: "https://example.com/auth/callback?code=secret_oauth&state=xyz#frag",
      path: "/jump?to=https%3A%2F%2Fevil.example%2F%3Ftoken%3Dabc",
      cookie: "of_session=super_secret_cookie",
      authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
      password: "plain-password",
      secret: "top-secret",
      token: "magic-token",
      recoveryCode: "ABCD-EFGH-1234",
      redeemCode: "GIFT-9999-XXXX",
      digital_code: "KEY-0001",
      verificationCode: "VERIFY-8899",
      verify_code: "VRF-7766",
      inviteCode: "INV-5544",
      emailBody: "<p>验证码 123456</p>",
      body: "邮件正文隐私",
      database_url: "postgresql://openforum_app:realpass@127.0.0.1:5434/openforum",
      note: "连接失败 redis://:redispass@127.0.0.1:6381/0 Bearer abc.def.ghi",
      nested: {
        csrf_token: "csrf-val",
        safeField: "ok-value",
      },
    });

    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("secret_oauth");
    expect(serialized).not.toContain("super_secret_cookie");
    expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(serialized).not.toContain("plain-password");
    expect(serialized).not.toContain("top-secret");
    expect(serialized).not.toContain("magic-token");
    expect(serialized).not.toContain("ABCD-EFGH-1234");
    expect(serialized).not.toContain("GIFT-9999-XXXX");
    expect(serialized).not.toContain("KEY-0001");
    expect(serialized).not.toContain("VERIFY-8899");
    expect(serialized).not.toContain("VRF-7766");
    expect(serialized).not.toContain("INV-5544");
    expect(serialized).not.toContain("123456");
    expect(serialized).not.toContain("邮件正文隐私");
    expect(serialized).not.toContain("realpass");
    expect(serialized).not.toContain("redispass");
    expect(serialized).not.toContain("abc.def.ghi");
    expect(serialized).not.toContain("csrf-val");
    expect(serialized).toContain("ok-value");
    expect(entry.url).toBe("https://example.com/auth/callback?[REDACTED]");
    expect(entry.path).toBe("/jump?[REDACTED]");
  });

  it("安全处理循环引用和 inline query/cookie 文本", () => {
    const obj: Record<string, unknown> = { ok: true };
    obj.self = obj;
    const redacted = redactValue(obj) as Record<string, unknown>;
    expect(redacted.self).toBe("[CIRCULAR]");

    const str = redactString(
      "failed GET /reset?token=abc123&foo=bar; of_session=sess_xyz",
    );
    expect(str).not.toContain("abc123");
    expect(str).not.toContain("sess_xyz");
    expect(str).toContain("foo=bar");
  });
});

describe("错误码与统一封套", () => {
  it("覆盖 docs/13, 20, 23 关键错误码与 HTTP 状态映射", () => {
    expect(getHttpStatus("VALIDATION_ERROR")).toBe(400);
    expect(getHttpStatus("UNAUTHORIZED")).toBe(401);
    expect(getHttpStatus("CSRF_INVALID")).toBe(403);
    expect(getHttpStatus("OUTBOUND_BLOCKED")).toBe(403);
    expect(getHttpStatus("SCOPE_DENIED")).toBe(403);
    expect(getHttpStatus("RECUSAL_REQUIRED")).toBe(403);
    expect(getHttpStatus("OP_NOT_ALLOWED")).toBe(403);
    expect(getHttpStatus("SOURCE_UNAVAILABLE")).toBe(404);
    expect(getHttpStatus("VERSION_CONFLICT")).toBe(409);
    expect(getHttpStatus("DRAW_ALREADY_COMMITTED")).toBe(409);
    expect(getHttpStatus("TOPIC_ACTIVITY_CONFLICT")).toBe(409);
    expect(getHttpStatus("LINK_EXPIRED")).toBe(410);
    expect(getHttpStatus("PHRASE_MISMATCH")).toBe(422);
    expect(getHttpStatus("KEYWORD_MISSING")).toBe(422);
    expect(getHttpStatus("REPLY_TOO_SHORT")).toBe(422);
    expect(getHttpStatus("PRECONDITION_REQUIRED")).toBe(428);
    expect(getHttpStatus("RATE_LIMITED")).toBe(429);
    expect(getHttpStatus("MAINTENANCE_MODE")).toBe(503);
    expect(getHttpStatus("POLICY_UNAVAILABLE")).toBe(503);
    expect(Object.keys(ERROR_HTTP_STATUS).length).toBeGreaterThanOrEqual(45);
  });

  it("生成标准 {ok:true,data} 与 {ok:false,error} 封套并透传 X-Request-Id", async () => {
    const okRes = apiOk({ id: "42" }, "req_ok_1234", { noStore: true });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("X-Request-Id")).toBe("req_ok_1234");
    expect(okRes.headers.get("Cache-Control")).toContain("no-store");
    expect(await okRes.json()).toEqual({ ok: true, data: { id: "42" } });

    const errRes = apiError("VERSION_CONFLICT", "req_err_1234", {
      details: { currentVersion: 4 },
    });
    expect(errRes.status).toBe(409);
    expect(await errRes.json()).toMatchObject({
      ok: false,
      error: {
        code: "VERSION_CONFLICT",
        requestId: "req_err_1234",
        details: { currentVersion: 4 },
      },
    });

    const zodRes = mapErrorToResponse(new ZodError([]), "req_zod_1234");
    expect(zodRes.status).toBe(400);
    expect((await zodRes.json()).error.code).toBe("VALIDATION_ERROR");

    const unknownRes = mapErrorToResponse(
      new Error("SELECT * FROM secret_table"),
      "req_int_1234",
    );
    expect(unknownRes.status).toBe(500);
    const body = await unknownRes.json();
    expect(body.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(body)).not.toContain("secret_table");
  });

  it("校验或生成合法 X-Request-Id", () => {
    const reqGood = new Request("http://127.0.0.1:3000/api/healthz", {
      headers: { "x-request-id": "req_valid_001" },
    });
    expect(getRequestId(reqGood)).toBe("req_valid_001");

    const reqBad = new Request("http://127.0.0.1:3000/api/healthz", {
      headers: { "x-request-id": "bad header!" },
    });
    expect(getRequestId(reqBad)).toMatch(/^req_[0-9a-f]{32}$/);
    expect(normalizeRequestId("bad\nheader")).toMatch(/^req_[0-9a-f]{32}$/);
  });
});

describe("安全校验工具", () => {
  it("returnTo 阻止开放跳转与编码绕过，放行合法站内路径", () => {
    expect(sanitizeReturnTo("/t/42?page=2#floor-31")).toBe(
      "/t/42?page=2#floor-31",
    );
    expect(sanitizeReturnTo("/c/tech")).toBe("/c/tech");
    expect(sanitizeReturnTo("https://evil.example/phish")).toBe("/");
    expect(sanitizeReturnTo("//evil.example/phish")).toBe("/");
    expect(sanitizeReturnTo("/\\evil.example")).toBe("/");
    expect(sanitizeReturnTo("/%2f%2fevil.example")).toBe("/");
    expect(sanitizeReturnTo("/t/1%5cevil")).toBe("/");
    expect(sanitizeReturnTo("javascript:alert(1)")).toBe("/");
    expect(sanitizeReturnTo("/jump/abc123")).toBe("/");
    expect(sanitizeReturnTo("/api/auth/logout")).toBe("/");
  });

  it("If-Match 缺失返回 428，版本不匹配返回 409", () => {
    expect(() => parseIfMatch(null)).toThrow(AppError);
    try {
      parseIfMatch(null);
    } catch (err) {
      expect((err as AppError).code).toBe("PRECONDITION_REQUIRED");
      expect((err as AppError).status).toBe(428);
    }

    expect(parseIfMatch('"3"')).toBe(3);
    expect(parseIfMatch('W/"7"')).toBe(7);

    try {
      assertIfMatch('"2"', 5);
      expect.unreachable("should throw VERSION_CONFLICT");
    } catch (err) {
      expect((err as AppError).code).toBe("VERSION_CONFLICT");
      expect((err as AppError).status).toBe(409);
    }
  });

  it("精确校验 Origin、Fetch Metadata、CSRF 与 Idempotency-Key", () => {
    const appUrl = "http://127.0.0.1:3000";
    const okReq = new Request(`${appUrl}/api/topics`, {
      method: "POST",
      headers: {
        origin: appUrl,
        "sec-fetch-site": "same-origin",
      },
    });
    expect(() => validateOriginAndFetchMetadata(okReq, appUrl)).not.toThrow();

    const evilReq = new Request(`${appUrl}/api/topics`, {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(() => validateOriginAndFetchMetadata(evilReq, appUrl)).toThrow(
      AppError,
    );

    const crossSiteReq = new Request(`${appUrl}/api/topics`, {
      method: "POST",
      headers: { origin: appUrl, "sec-fetch-site": "cross-site" },
    });
    expect(() =>
      validateOriginAndFetchMetadata(crossSiteReq, appUrl),
    ).toThrow(AppError);

    const secret = "a".repeat(64);
    const token = createCsrfToken(secret, "usr_1");
    expect(() =>
      verifyCsrfToken({
        secret,
        headerToken: token,
        cookieToken: token,
        subject: "usr_1",
      }),
    ).not.toThrow();
    expect(() =>
      verifyCsrfToken({
        secret,
        headerToken: token,
        cookieToken: token,
        subject: "usr_2",
      }),
    ).toThrow(AppError);

    const badAliasHeaders = new Headers({ "x-idempotency-key": "idem_12345678" });
    expect(() => validateIdempotencyKey(badAliasHeaders)).toThrow(AppError);
    const goodHeaders = new Headers({ "idempotency-key": "idem_12345678" });
    expect(validateIdempotencyKey(goodHeaders)).toBe("idem_12345678");
  });

  it("仅在直连节点位于 TRUSTED_PROXIES 时解析 X-Forwarded-For", () => {
    const req = new Request("http://127.0.0.1:3000/api/healthz", {
      headers: { "x-forwarded-for": "203.0.113.10, 10.0.0.1" },
    });
    expect(
      extractClientIp(req, {
        remoteAddress: "198.51.100.5",
        trustedProxies: ["10.0.0.1"],
      }),
    ).toBe("198.51.100.5");
    expect(
      extractClientIp(req, {
        remoteAddress: "10.0.0.1",
        trustedProxies: ["10.0.0.1"],
      }),
    ).toBe("203.0.113.10");
  });
});

describe("proxy 维护态与 Markdown 内容协商", () => {
  const originalMaintenance = process.env.MAINTENANCE_MODE;

  afterEach(() => {
    if (originalMaintenance === undefined) {
      delete process.env.MAINTENANCE_MODE;
    } else {
      process.env.MAINTENANCE_MODE = originalMaintenance;
    }
  });

  it("维护态返回 503 + Retry-After: 15 并放行探针与升级入口", async () => {
    process.env.MAINTENANCE_MODE = "1";

    expect(isMaintenanceBypassPath("/api/healthz")).toBe(true);
    expect(isMaintenanceBypassPath("/api/readyz")).toBe(true);
    expect(isMaintenanceBypassPath("/maintenance")).toBe(true);
    expect(isMaintenanceBypassPath("/admin/upgrade")).toBe(true);
    expect(isMaintenanceBypassPath("/api/admin/upgrade")).toBe(true);
    expect(isMaintenanceBypassPath("/api/admin/upgrade/check")).toBe(true);
    expect(isMaintenanceBypassPath("/api/topics")).toBe(false);

    const upgradeReq = new NextRequest("http://127.0.0.1:3000/api/admin/upgrade");
    const upgradeRes = proxy(upgradeReq);
    expect(upgradeRes.status).toBe(200);

    const apiReq = new NextRequest("http://127.0.0.1:3000/api/topics", {
      headers: { "x-request-id": "req_maint_001" },
    });
    const apiRes = proxy(apiReq);
    expect(apiRes.status).toBe(503);
    expect(apiRes.headers.get("Retry-After")).toBe("15");
    expect(apiRes.headers.get("X-Request-Id")).toBe("req_maint_001");
    const json = await apiRes.json();
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe("MAINTENANCE_MODE");

    const healthReq = new NextRequest("http://127.0.0.1:3000/api/healthz");
    const healthRes = proxy(healthReq);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("X-Request-Id")).toMatch(/^req_/);
  });

  it("Markdown 内容协商：.md 与首选 Accept 重写且追加 Vary: Accept，排除 RSC 与通配符", () => {
    expect(prefersMarkdown("text/markdown")).toBe(true);
    expect(prefersMarkdown("text/markdown;q=0.9, text/html;q=0.5")).toBe(true);
    expect(prefersMarkdown("text/markdown, text/html")).toBe(true);
    expect(
      prefersMarkdown("text/markdown;q=0.2, text/markdown;q=0.9, text/html;q=0.5"),
    ).toBe(true);
    expect(prefersMarkdown("text/html, text/markdown")).toBe(false);
    expect(prefersMarkdown("application/json, text/markdown;q=0.5")).toBe(false);
    expect(prefersMarkdown("text/html;q=1.0, text/markdown;q=0.5")).toBe(false);
    expect(prefersMarkdown("text/markdown;q=0")).toBe(false);
    expect(prefersMarkdown("*/*")).toBe(false);
    expect(prefersMarkdown("text/*")).toBe(false);

    const mdSuffix = resolveTopicMarkdownNegotiation({
      method: "GET",
      pathname: "/t/42.md",
      headers: new Headers(),
      searchParams: new URLSearchParams(),
    });
    expect(mdSuffix).toEqual({
      rewritePath: "/api/topics/42/md",
      appendVaryAccept: true,
    });

    const mdAccept = resolveTopicMarkdownNegotiation({
      method: "GET",
      pathname: "/t/42",
      headers: new Headers({ accept: "text/markdown, text/html;q=0.8" }),
      searchParams: new URLSearchParams(),
    });
    expect(mdAccept).toEqual({
      rewritePath: "/api/topics/42/md",
      appendVaryAccept: true,
    });

    const rscBypass = resolveTopicMarkdownNegotiation({
      method: "GET",
      pathname: "/t/42",
      headers: new Headers({ accept: "text/markdown", rsc: "1" }),
      searchParams: new URLSearchParams(),
    });
    expect(rscBypass).toEqual({
      rewritePath: null,
      appendVaryAccept: true,
    });

    for (const prefetchHeader of [
      ["sec-purpose", "prefetch"],
      ["purpose", "prefetch"],
      ["next-router-segment-prefetch", "/_tree"],
    ] as const) {
      const bypass = resolveTopicMarkdownNegotiation({
        method: "GET",
        pathname: "/t/42",
        headers: new Headers({
          accept: "text/markdown",
          [prefetchHeader[0]]: prefetchHeader[1],
        }),
        searchParams: new URLSearchParams(),
      });
      expect(bypass).toEqual({
        rewritePath: null,
        appendVaryAccept: true,
      });
    }

    const headers = new Headers({ Vary: "Origin" });
    appendVaryHeader(headers, "Accept");
    appendVaryHeader(headers, "accept");
    expect(headers.get("Vary")).toBe("Origin, Accept");

    const proxyMdRes = proxy(
      new NextRequest("http://127.0.0.1:3000/t/42.md"),
    );
    expect(proxyMdRes.headers.get("Vary")).toContain("Accept");
    expect(proxyMdRes.headers.get("x-middleware-rewrite")).toContain(
      "/api/topics/42/md",
    );
  });
});
