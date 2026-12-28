import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  digestDigitalCode,
  fisherYatesShuffle,
  fulfilmentAad,
  giveawayCodeAad,
  loadFulfilmentKeyRing,
  loadGiveawayCodeKeyRing,
  openFulfilmentContact,
  openGiveawayCode,
  sealFulfilmentContact,
  sealGiveawayCode,
} from "@/modules/giveaway-ops";
import { encryptEnvelope, decryptEnvelope, loadKeyRingFromEnv } from "@/lib/crypto";

const TEST_MASTER_KEY = crypto.randomBytes(32).toString("hex");
const TEST_ENV = {
  APP_KEY_ID: "k1",
  APP_ENCRYPTION_KEY: TEST_MASTER_KEY,
};

describe("M5 giveaway-ops 单元测试", () => {
  it("数字码与实物履约密钥环与主/SMTP 密钥严格域分离", () => {
    const masterRing = loadKeyRingFromEnv(TEST_ENV);
    const codeRing = loadGiveawayCodeKeyRing(TEST_ENV);
    const fulfilRing = loadFulfilmentKeyRing(TEST_ENV);

    expect(codeRing.keys.k1!.equals(masterRing.keys.k1!)).toBe(false);
    expect(fulfilRing.keys.k1!.equals(masterRing.keys.k1!)).toBe(false);
    expect(codeRing.keys.k1!.equals(fulfilRing.keys.k1!)).toBe(false);

    // 用主密钥信封无法被数字码密钥环解密
    const smtpStyle = encryptEnvelope("SECRET-VALUE", giveawayCodeAad("101"), masterRing);
    expect(() => decryptEnvelope(smtpStyle.envelope, giveawayCodeAad("101"), codeRing)).toThrow();
  });

  it("数字码加密绑定独立 AAD giveaway_code:${giveawayId}，防跨活动移植", () => {
    const codeRing = loadGiveawayCodeKeyRing(TEST_ENV);
    const { sealedCode, digest } = sealGiveawayCode("101", "PROMO-2026-ABCD", codeRing);

    expect(sealedCode).not.toContain("PROMO-2026-ABCD");
    expect(digest).toBe(digestDigitalCode("  PROMO-2026-ABCD  "));
    expect(digest).toHaveLength(64);
    expect(openGiveawayCode("101", sealedCode, codeRing)).toBe("PROMO-2026-ABCD");
    // 跨活动 AAD 解密必须失败
    expect(() => openGiveawayCode("102", sealedCode, codeRing)).toThrow();
  });

  it("实物收件资料加密绑定独立 AAD fulfilment:${awardId}，防跨奖品移植", () => {
    const fulfilRing = loadFulfilmentKeyRing(TEST_ENV);
    const addr = {
      recipient: "测试收件人",
      phone: "13800001234",
      region: "上海市浦东新区",
      postalCode: "200120",
      addressLine: "世纪大道 100 号",
    };
    const sealed = sealFulfilmentContact("501", addr, fulfilRing);
    expect(sealed).not.toContain("13800001234");
    expect(sealed).not.toContain("世纪大道");
    expect(openFulfilmentContact("501", sealed, fulfilRing)).toEqual(addr);
    expect(fulfilmentAad("501")).toBe("fulfilment:501");
    expect(() => openFulfilmentContact("502", sealed, fulfilRing)).toThrow();
  });

  it("Fisher-Yates 洗牌严格使用 crypto.randomInt，无偏且不调用 Math.random", () => {
    const mathRandomSpy = vi.spyOn(Math, "random").mockImplementation(() => {
      throw new Error("严禁使用 Math.random 进行抽奖洗牌");
    });
    const randomIntSpy = vi.spyOn(crypto, "randomInt");

    try {
      const input = Array.from({ length: 20 }, (_, i) => `entry-${i + 1}`);
      const shuffled = fisherYatesShuffle(input);

      expect(shuffled).toHaveLength(input.length);
      expect(new Set(shuffled).size).toBe(input.length);
      expect([...shuffled].sort()).toEqual([...input].sort());
      expect(randomIntSpy).toHaveBeenCalledTimes(input.length - 1);
      // 不修改原数组
      expect(input[0]).toBe("entry-1");

      // 粗略均匀性检查：3 元素 600 次排列，每个位置出现频率在合理区间
      const counts = [0, 0, 0];
      for (let t = 0; t < 600; t += 1) {
        const res = fisherYatesShuffle([0, 1, 2]);
        counts[res[0]!]! += 1;
      }
      for (const c of counts) {
        expect(c).toBeGreaterThan(130);
        expect(c).toBeLessThan(270);
      }
    } finally {
      mathRandomSpy.mockRestore();
      randomIntSpy.mockRestore();
    }
  });
});
