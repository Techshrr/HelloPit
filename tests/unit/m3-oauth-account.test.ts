import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { sanitizeMailPrefs } from "@/modules/account/profile";
import {
  buildGitHubAuthorizationUrl,
  evaluateGitHubVeteran,
  fetchGitHubVerifiedPrimaryEmail,
} from "@/modules/identity/github";
import {
  GOOGLE_ALLOWED_ALGS,
  buildGoogleAuthorizationUrl,
  verifyGoogleIdToken,
} from "@/modules/identity/google";
import {
  generatePkcePair,
  maskEmail,
  normalizeEmailAddress,
  suggestUsername,
} from "@/modules/identity/oauth-common";

describe("M3-04/05/06/08 OAuth、One Tap 与资料偏好单元测试", () => {
  const clientId = "test-google-client-id.apps.googleusercontent.com";
  let privateKey: CryptoKey;
  let jwks: JSONWebKeySet;

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256", { modulusLength: 2048 });
    privateKey = pair.privateKey;
    const pubJwk = await exportJWK(pair.publicKey);
    pubJwk.kid = "test-key-1";
    pubJwk.alg = "RS256";
    pubJwk.use = "sig";
    jwks = { keys: [pubJwk] };
  });

  async function signGoogleToken(
    claims: Record<string, unknown>,
    opts: { alg?: string; kid?: string } = {},
  ): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    return new SignJWT({
      iss: "https://accounts.google.com",
      aud: clientId,
      sub: "109876543210",
      email: "alice.dev+tag@gmail.com",
      email_verified: true,
      nonce: "nonce-value-12345678",
      iat: nowSec,
      exp: nowSec + 600,
      ...claims,
    })
      .setProtectedHeader({ alg: opts.alg ?? "RS256", kid: opts.kid ?? "test-key-1" })
      .sign(privateKey);
  }

  it("邮箱规范化保留点号与加号、域名 IDNA 转 ASCII、拒绝非 ASCII 本地部分", () => {
    const n1 = normalizeEmailAddress("  Alice.Dev+1@EXAMPLE.COM ");
    expect(n1).toEqual({
      deliveryEmail: "Alice.Dev+1@example.com",
      emailKey: "alice.dev+1@example.com",
    });

    const idna = normalizeEmailAddress("user@bücher.example");
    expect(idna?.emailKey).toBe("user@xn--bcher-kva.example");

    expect(normalizeEmailAddress("中文@example.com")).toBeNull();
    expect(maskEmail("alice@example.com")).toBe("a***@example.com");
    expect(maskEmail("a@example.com")).toBe("*@example.com");
  });

  it("PKCE S256 与用户名建议符合规范", () => {
    const pkce = generatePkcePair();
    expect(pkce.method).toBe("S256");
    expect(pkce.codeVerifier.length).toBeGreaterThanOrEqual(43);
    const expectedChallenge = crypto
      .createHash("sha256")
      .update(pkce.codeVerifier, "ascii")
      .digest("base64url");
    expect(pkce.codeChallenge).toBe(expectedChallenge);

    expect(suggestUsername("admin")).not.toBe("admin");
    expect(suggestUsername("123-user@example.com")).toMatch(/^[a-z][a-z0-9_]{2,23}$/);
  });

  it("Google / GitHub 授权 URL 严格限定最小 scope 且不含离线刷新", () => {
    const gUrl = new URL(
      buildGoogleAuthorizationUrl({
        clientId,
        redirectUri: "https://forum.example/api/auth/oauth/google/callback",
        state: "state123",
        codeChallenge: "chal123",
        nonce: "nonce123",
        intent: "reauth",
      }),
    );
    expect(gUrl.searchParams.get("scope")).toBe("openid email profile");
    expect(gUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(gUrl.searchParams.get("access_type")).toBeNull();
    expect(gUrl.searchParams.get("prompt")).toBe("login");

    const ghUrl = new URL(
      buildGitHubAuthorizationUrl({
        clientId: "gh-client",
        redirectUri: "https://forum.example/api/auth/oauth/github/callback",
        state: "state123",
        codeChallenge: "chal123",
      }),
    );
    expect(ghUrl.searchParams.get("scope")).toBe("read:user user:email");
    expect(ghUrl.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("Q018: Google ID Token 验证 iss/aud/azp/exp/iat/nonce/sub/hd/email_verified", async () => {
    expect(GOOGLE_ALLOWED_ALGS).toEqual(["RS256"]);

    const okToken = await signGoogleToken({});
    const okClaims = await verifyGoogleIdToken(okToken, {
      clientId,
      expectedNonce: "nonce-value-12345678",
      jwks,
    });
    expect(okClaims.sub).toBe("109876543210");
    expect(okClaims.requiresSiteEmailVerification).toBe(false);

    // 另一合法 issuer 格式 accounts.google.com
    const altIssToken = await signGoogleToken({ iss: "accounts.google.com" });
    await expect(
      verifyGoogleIdToken(altIssToken, { clientId, expectedNonce: "nonce-value-12345678", jwks }),
    ).resolves.toMatchObject({ iss: "accounts.google.com" });

    // 错误 issuer
    const badIss = await signGoogleToken({ iss: "https://evil.example" });
    await expect(
      verifyGoogleIdToken(badIss, { clientId, jwks }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    // 错误 audience
    const badAud = await signGoogleToken({ aud: "other-client" });
    await expect(
      verifyGoogleIdToken(badAud, { clientId, jwks }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    // 多受众缺少或错误 azp
    const multiAudNoAzp = await signGoogleToken({ aud: [clientId, "second-client"] });
    await expect(
      verifyGoogleIdToken(multiAudNoAzp, { clientId, jwks }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const multiAudBadAzp = await signGoogleToken({
      aud: [clientId, "second-client"],
      azp: "second-client",
    });
    await expect(
      verifyGoogleIdToken(multiAudBadAzp, { clientId, jwks }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const multiAudGoodAzp = await signGoogleToken({
      aud: [clientId, "second-client"],
      azp: clientId,
    });
    await expect(
      verifyGoogleIdToken(multiAudGoodAzp, { clientId, jwks }),
    ).resolves.toMatchObject({ azp: clientId });

    // 过期 & 未来 iat
    const nowSec = Math.floor(Date.now() / 1000);
    const expired = await signGoogleToken({ iat: nowSec - 1000, exp: nowSec - 120 });
    await expect(verifyGoogleIdToken(expired, { clientId, jwks })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    const futureIat = await signGoogleToken({ iat: nowSec + 300, exp: nowSec + 900 });
    await expect(verifyGoogleIdToken(futureIat, { clientId, jwks })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });

    // nonce 缺失或不匹配
    const wrongNonce = await signGoogleToken({ nonce: "different-nonce" });
    await expect(
      verifyGoogleIdToken(wrongNonce, {
        clientId,
        expectedNonce: "nonce-value-12345678",
        jwks,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const emptyNonce = await signGoogleToken({ nonce: "" });
    await expect(verifyGoogleIdToken(emptyNonce, { clientId, jwks })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });

    // 空 sub
    const emptySub = await signGoogleToken({ sub: "   " });
    await expect(verifyGoogleIdToken(emptySub, { clientId, jwks })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });

    // 非 Gmail 无受信 hd -> 须站内补邮
    const customDomain = await signGoogleToken({
      email: "user@corp.example",
      email_verified: true,
      hd: "corp.example",
    });
    const untrustedClaims = await verifyGoogleIdToken(customDomain, {
      clientId,
      jwks,
      trustedHostedDomains: [],
    });
    expect(untrustedClaims.requiresSiteEmailVerification).toBe(true);

    // 非 Gmail 有受信 hd -> 直接信任
    const trustedClaims = await verifyGoogleIdToken(customDomain, {
      clientId,
      jwks,
      trustedHostedDomains: ["corp.example"],
    });
    expect(trustedClaims.requiresSiteEmailVerification).toBe(false);

    // email_verified=false -> 须站内补邮
    const unverified = await signGoogleToken({ email_verified: false });
    const unverifiedClaims = await verifyGoogleIdToken(unverified, { clientId, jwks });
    expect(unverifiedClaims.requiresSiteEmailVerification).toBe(true);
  });

  it("Q019: GitHub 分页 /user/emails 解析与权限拒绝处理", async () => {
    const fetchMock: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get("page") === "1") {
        return new Response(
          JSON.stringify([
            { email: "secondary@example.com", primary: false, verified: true },
            { email: "unverified@example.com", primary: true, verified: false },
          ]),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              Link: '<https://api.github.com/user/emails?per_page=100&page=2>; rel="next"',
            },
          },
        );
      }
      return new Response(
        JSON.stringify([
          { email: "primary@example.com", primary: true, verified: true },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const found = await fetchGitHubVerifiedPrimaryEmail("tok_test", { fetchImpl: fetchMock });
    expect(found).toEqual({ email: "primary@example.com", permissionDenied: false });

    const deniedFetch: typeof fetch = async () => new Response("Forbidden", { status: 403 });
    const denied = await fetchGitHubVerifiedPrimaryEmail("tok_test", { fetchImpl: deniedFetch });
    expect(denied).toEqual({ email: null, permissionDenied: true });
  });

  it("Q019: GitHub 老号豁免仅在 hybrid + githubVeteran 开启时判定 364 vs 365 天", () => {
    const now = new Date("2026-12-01T00:00:00.000Z");
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();

    // open 模式不评估
    const openRes = evaluateGitHubVeteran({
      createdAt: daysAgo(500),
      publicRepos: 10,
      registrationPolicy: {
        mode: "open",
        githubVeteran: true,
        minDays: 365,
        minPublicRepos: 1,
      },
      now,
    });
    expect(openRes.evaluated).toBe(false);
    expect(openRes.eligible).toBe(false);

    // hybrid 且开关关闭不评估
    const offRes = evaluateGitHubVeteran({
      createdAt: daysAgo(500),
      publicRepos: 10,
      registrationPolicy: {
        mode: "hybrid",
        githubVeteran: false,
        minDays: 365,
        minPublicRepos: 1,
      },
      now,
    });
    expect(offRes.evaluated).toBe(false);

    // hybrid + 开启：364 天拒绝
    const d364 = evaluateGitHubVeteran({
      createdAt: daysAgo(364),
      publicRepos: 2,
      registrationPolicy: {
        mode: "hybrid",
        githubVeteran: true,
        minDays: 365,
        minPublicRepos: 1,
      },
      now,
    });
    expect(d364.evaluated).toBe(true);
    expect(d364.eligible).toBe(false);
    expect(d364.bypassEvidence.passed).toBe(false);

    // hybrid + 开启：365 天 + 1 个公开仓库通过
    const d365 = evaluateGitHubVeteran({
      createdAt: daysAgo(365),
      publicRepos: 1,
      registrationPolicy: {
        mode: "hybrid",
        githubVeteran: true,
        minDays: 365,
        minPublicRepos: 1,
      },
      now,
    });
    expect(d365.evaluated).toBe(true);
    expect(d365.eligible).toBe(true);
    expect(d365.bypassEvidence.passed).toBe(true);

    // hybrid + 开启：365 天但 0 仓库拒绝
    const noRepos = evaluateGitHubVeteran({
      createdAt: daysAgo(365),
      publicRepos: 0,
      registrationPolicy: {
        mode: "hybrid",
        githubVeteran: true,
        minDays: 365,
        minPublicRepos: 1,
      },
      now,
    });
    expect(noRepos.eligible).toBe(false);
  });

  it("Q020: GoogleOneTap 组件不得调用已弃用的 use_fedcm_for_prompt", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/ui/auth/GoogleOneTap.tsx"),
      "utf8",
    );
    // 仅允许注释中提及，禁止作为配置属性传入 initialize()
    expect(src).not.toMatch(/use_fedcm_for_prompt\s*:/);
    expect(src).toContain("disableAutoSelect");
    expect(src).toContain("auto_select: false");
    expect(src).toContain("cancel_on_tap_outside: true");
  });

  it("邮件偏好清洗遵循严格白名单且可选通知默认 off", () => {
    const prefs = sanitizeMailPrefs({
      reply: "daily",
      growth: "instant",
      giveaway: "daily", // 非法：二态枚举只允许 off/instant
      evilKey: "yes",
    });
    expect(prefs).toEqual({
      reply: "daily",
      mention: "off",
      accepted: "off",
      featured: "off",
      subscribed: "off",
      growth: "instant",
      giveaway: "off",
      moderationUpdates: "off",
    });
    expect("evilKey" in prefs).toBe(false);
  });
});
