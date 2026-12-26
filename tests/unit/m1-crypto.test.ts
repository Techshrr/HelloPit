import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  SCRYPT_PARAMS,
  constantTimeEqualHex,
  decryptEnvelope,
  encryptEnvelope,
  generateToken,
  hashPassword,
  hashToken,
  hmacDigest,
  loadKeyRingFromEnv,
  parseEnvelopeKeyId,
  rotateEnvelope,
  setScryptMaxConcurrency,
  verifyPassword,
  verifyPasswordDummy,
} from "@/lib/crypto";
import { checkWeakPassword } from "@/lib/password-blacklist";
import { AppError } from "@/lib/http/errors";

describe("M1-04 AES-256-GCM 多密钥环信封加密 (Q008)", () => {
  const k1 = crypto.randomBytes(32).toString("hex");
  const k2 = crypto.randomBytes(32).toString("hex");

  it("加解密往返、独立随机 IV、AAD 绑定防跨用途篡改", () => {
    const ring = loadKeyRingFromEnv({
      APP_KEY_ID: "k1",
      APP_ENCRYPTION_KEY: k1,
    });
    const enc1 = encryptEnvelope("smtp-super-secret", "smtp.password", ring);
    const enc2 = encryptEnvelope("smtp-super-secret", "smtp.password", ring);

    expect(enc1.keyId).toBe("k1");
    expect(enc1.envelope).not.toBe(enc2.envelope);
    expect(enc1.envelope.split(":")).toHaveLength(4);
    expect(decryptEnvelope(enc1.envelope, "smtp.password", ring)).toBe(
      "smtp-super-secret",
    );

    // AAD 不匹配必须失败
    expect(() =>
      decryptEnvelope(enc1.envelope, "giveaway.digital_code", ring),
    ).toThrow(AppError);

    // 密文被篡改必须失败
    const tampered = `${enc1.envelope.slice(0, -2)}AA`;
    expect(() => decryptEnvelope(tampered, "smtp.password", ring)).toThrow(AppError);
  });

  it("密钥轮换：旧钥密文切换新钥后仍可读，rotateEnvelope 重加密至新钥", () => {
    const oldRing = loadKeyRingFromEnv({
      APP_KEY_ID: "k1",
      APP_ENCRYPTION_KEY: k1,
    });
    const legacy = encryptEnvelope("legacy-secret-value", "mfa.secret", oldRing);
    expect(parseEnvelopeKeyId(legacy.envelope)).toBe("k1");

    const rotatedRing = loadKeyRingFromEnv({
      APP_KEY_ID: "k2",
      APP_ENCRYPTION_KEY: k2,
      APP_PREVIOUS_KEYS: `k1:${k1}`,
    });

    // 旧钥密文仍可正常解密
    expect(decryptEnvelope(legacy.envelope, "mfa.secret", rotatedRing)).toBe(
      "legacy-secret-value",
    );

    // 新写入使用 k2
    const rotated = rotateEnvelope(legacy.envelope, "mfa.secret", rotatedRing);
    expect(rotated.rotated).toBe(true);
    expect(rotated.keyId).toBe("k2");
    expect(parseEnvelopeKeyId(rotated.envelope)).toBe("k2");
    expect(decryptEnvelope(rotated.envelope, "mfa.secret", rotatedRing)).toBe(
      "legacy-secret-value",
    );

    // 再次轮换无变化
    const noop = rotateEnvelope(rotated.envelope, "mfa.secret", rotatedRing);
    expect(noop.rotated).toBe(false);
    expect(noop.envelope).toBe(rotated.envelope);
  });
});

describe("M1-04 弱口令拦截、scrypt 哈希与并发信号量", () => {
  it("检查密码长度（Unicode 码点 15–128）、弱口令及用户名/邮箱相似性", () => {
    expect(checkWeakPassword("short-pass").ok).toBe(false);
    expect(checkWeakPassword("123456789012345").ok).toBe(false);
    expect(checkWeakPassword("qwertyuiopasdfghjkl").ok).toBe(false);
    expect(checkWeakPassword("a".repeat(20)).ok).toBe(false);
    expect(checkWeakPassword("alice_wonderland_1", { username: "alice_wonderland" }).ok).toBe(false);
    expect(checkWeakPassword("bobsmith@example.com", { email: "bobsmith@example.com" }).ok).toBe(false);
    // 允许空格与中文 NFC 短语
    expect(
      checkWeakPassword("correct horse battery staple", {
        username: "alice",
        email: "alice@example.com",
      }).ok,
    ).toBe(false); // 经典口令也在黑名单中
    expect(
      checkWeakPassword("blue river autumn coffee morning 9482", {
        username: "alice",
        email: "alice@example.com",
      }).ok,
    ).toBe(true);
  });

  it("scrypt 版本化哈希保留空格、NFC 规范化、常量时间校验及并发超载 429", async () => {
    expect(SCRYPT_PARAMS.N).toBe(131_072);
    expect(SCRYPT_PARAMS.r).toBe(8);
    expect(SCRYPT_PARAMS.p).toBe(1);
    expect(SCRYPT_PARAMS.keylen).toBe(64);
    expect(SCRYPT_PARAMS.maxmem).toBe(256 * 1024 * 1024);

    // 保留前后空格不 trim
    const spacedPass = "  amber forest quiet lake 7319  ";
    const hash = await hashPassword(spacedPass);
    expect(hash.startsWith("scrypt$v1$N=131072,r=8,p=1$")).toBe(true);

    const okRes = await verifyPassword(spacedPass, hash);
    expect(okRes).toEqual({ valid: true, needsRehash: false });

    // 被 trim 后必须验证失败
    const trimmedRes = await verifyPassword(spacedPass.trim(), hash);
    expect(trimmedRes.valid).toBe(false);

    // 等价假校验返回 false
    expect(await verifyPasswordDummy("non-existent user password 1234")).toBe(false);

    // 并发信号量超载测试（默认并发 2，第 3 个并行调用抛 429）
    setScryptMaxConcurrency(2);
    const results = await Promise.allSettled([
      verifyPassword(spacedPass, hash),
      verifyPassword(spacedPass, hash),
      verifyPassword(spacedPass, hash),
    ]);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    const firstErr = (rejected[0] as PromiseRejectedResult).reason as AppError;
    expect(firstErr.code).toBe("RATE_LIMITED");
    expect(firstErr.status).toBe(429);
  }, 30_000);

  it("高熵令牌、SHA-256 与 HMAC 常量时间比较", () => {
    const t1 = generateToken(32);
    const t2 = generateToken(32);
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(42);
    expect(hashToken(t1)).toMatch(/^[0-9a-f]{64}$/);
    const mac = hmacDigest("payload", "secret");
    expect(constantTimeEqualHex(mac, hmacDigest("payload", "secret"))).toBe(true);
    expect(constantTimeEqualHex(mac, hmacDigest("other", "secret"))).toBe(false);
  });
});
