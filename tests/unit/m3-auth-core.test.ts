import { describe, expect, it } from "vitest";
import {
  maskEmailForDisplay,
  normalizeEmailAddress,
} from "@/modules/identity/pending";
import {
  RESERVED_USERNAMES,
  isWithinSeedWindow,
  validateAndNormalizeUsername,
} from "@/modules/identity/registration";
import {
  currentMonthKeyInTimezone,
  generateInviteCode,
  hashInviteCode,
} from "@/modules/invites";
import { isAppError } from "@/lib/http/errors";

describe("M3 auth-core 单元测试", () => {
  describe("邮箱规范化与脱敏", () => {
    it("trim、域名 IDNA 转 ASCII、大小写折叠且保留原始本地部分大小写与加号/点", () => {
      const res = normalizeEmailAddress("  Alice.Smith+Tag@EXAMPLE.COM  ");
      expect(res.original).toBe("Alice.Smith+Tag@EXAMPLE.COM");
      expect(res.key).toBe("alice.smith+tag@example.com");
      expect(res.emailHash).toMatch(/^[0-9a-f]{64}$/);

      // IDNA 域名转换
      const idna = normalizeEmailAddress("user@bücher.example");
      expect(idna.key).toBe("user@xn--bcher-kva.example");
    });

    it("拒绝非 ASCII 本地部分与非法格式", () => {
      expect(() => normalizeEmailAddress("张三@example.com")).toThrow();
      expect(() => normalizeEmailAddress("not-an-email")).toThrow();
      expect(() => normalizeEmailAddress("a@b")).toThrow();
      expect(() => normalizeEmailAddress("a b@example.com")).toThrow();
    });

    it("掩码展示不泄露完整本地部分", () => {
      expect(maskEmailForDisplay("alice@example.com")).toBe("al***@example.com");
      expect(maskEmailForDisplay("a@example.com")).toBe("a***@example.com");
    });
  });

  describe("用户名校验与保留字", () => {
    it("合法用户名转小写归一化", () => {
      expect(validateAndNormalizeUsername("Alice_01")).toBe("alice_01");
      expect(validateAndNormalizeUsername("abc")).toBe("abc");
      expect(validateAndNormalizeUsername("a" + "1".repeat(23))).toBe("a" + "1".repeat(23));
    });

    it("拒绝数字或下划线开头、过短或过长、非法字符", () => {
      for (const bad of ["1abc", "_abc", "ab", "a".repeat(25), "alice-01", "中文名"]) {
        try {
          validateAndNormalizeUsername(bad);
          expect.unreachable(`应当拒绝用户名: ${bad}`);
        } catch (err) {
          expect(isAppError(err)).toBe(true);
        }
      }
    });

    it("拒绝全部保留字与一级路由", () => {
      for (const reserved of [
        "admin",
        "api",
        "support",
        "system",
        "root",
        "moderator",
        "login",
        "register",
        "settings",
        "giveaways",
        "rankings",
        "waitlist",
        "install",
      ]) {
        expect(RESERVED_USERNAMES.has(reserved)).toBe(true);
        expect(() => validateAndNormalizeUsername(reserved.toUpperCase())).toThrow();
      }
    });
  });

  describe("种子用户时间窗口 [launch_at, deadline_at)", () => {
    const launchAt = "2026-01-01T00:00:00.000Z";
    const launchMs = Date.parse(launchAt);
    const deadlineMs = launchMs + 30 * 24 * 60 * 60 * 1000;

    it("左闭右开精确边界判定", () => {
      // 启动前 1ms -> false
      expect(
        isWithinSeedWindow({
          enabled: true,
          launchAt,
          windowDays: 30,
          now: new Date(launchMs - 1),
        }),
      ).toBe(false);

      // 启动瞬间 -> true
      expect(
        isWithinSeedWindow({
          enabled: true,
          launchAt,
          windowDays: 30,
          now: new Date(launchMs),
        }),
      ).toBe(true);

      // 截止前 1ms -> true
      expect(
        isWithinSeedWindow({
          enabled: true,
          launchAt,
          windowDays: 30,
          now: new Date(deadlineMs - 1),
        }),
      ).toBe(true);

      // 截止瞬间 -> false
      expect(
        isWithinSeedWindow({
          enabled: true,
          launchAt,
          windowDays: 30,
          now: new Date(deadlineMs),
        }),
      ).toBe(false);

      // 关闭开关 -> false
      expect(
        isWithinSeedWindow({
          enabled: false,
          launchAt,
          windowDays: 30,
          now: new Date(launchMs + 1000),
        }),
      ).toBe(false);
    });
  });

  describe("邀请码生成与自然月键", () => {
    it("生成 >=128 位随机邀请码且摘要唯一稳定", () => {
      const code1 = generateInviteCode();
      const code2 = generateInviteCode();
      expect(code1).not.toBe(code2);
      // 16 bytes base64url = 22 chars
      expect(code1.length).toBeGreaterThanOrEqual(22);
      expect(hashInviteCode(code1)).toBe(hashInviteCode(`  ${code1}  `));
      expect(hashInviteCode(code1)).toMatch(/^[0-9a-f]{64}$/);
    });

    it("按站点时区计算自然月键", () => {
      // UTC 2026-12-31T18:00:00Z = Asia/Shanghai 2027-01-01T02:00:00+08:00
      const dt = new Date("2026-12-31T18:00:00.000Z");
      expect(currentMonthKeyInTimezone(dt, "UTC")).toBe("2026-12");
      expect(currentMonthKeyInTimezone(dt, "Asia/Shanghai")).toBe("2027-01");
    });
  });
});
