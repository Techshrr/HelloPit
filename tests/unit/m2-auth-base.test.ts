import crypto from "node:crypto";
import { generate } from "otplib";
import { describe, expect, it } from "vitest";
import {
  ADMIN_ABSOLUTE_TIMEOUT_MS,
  ADMIN_IDLE_TIMEOUT_MS,
  DEV_SESSION_COOKIE,
  ELEVATION_WINDOW_MS,
  RECOVERY_CODE_COUNT,
  SECURE_SESSION_COOKIE,
  SESSION_SLIDE_GRANULARITY_MS,
  USER_ABSOLUTE_TIMEOUT_MS,
  USER_IDLE_TIMEOUT_MS,
  authorizeSync,
  buildClearSessionCookieHeader,
  buildSessionSetCookieHeader,
  computeSessionWindow,
  deriveIsOp,
  generateRecoveryCodes,
  generateSessionToken,
  generateTotpSetup,
  hashRecoveryCode,
  hashSessionToken,
  isRecentlyElevated,
  mfaAadForUser,
  normalizeRecoveryCode,
  readSessionCookie,
  requireAdminMfa,
  resolveSessionCookiePolicy,
  shouldSlideSession,
  verifyTotpCode,
  type AuthActor,
  type ModeratorScopeGrant,
} from "@/modules/identity";
import { decryptEnvelope, type KeyRing } from "@/lib/crypto";

const TEST_KEY_RING: KeyRing = {
  activeKeyId: "k1",
  keys: {
    k1: crypto.randomBytes(32),
  },
};

function makeScope(overrides: Partial<ModeratorScopeGrant> = {}): ModeratorScopeGrant {
  const now = new Date("2026-06-01T12:00:00.000Z");
  return {
    categoryId: "10",
    state: "active",
    permissions: ["review", "lock", "report"],
    startsAt: new Date(now.getTime() - 60_000),
    endsAt: new Date(now.getTime() + 86_400_000),
    ...overrides,
  };
}

describe("M2-05 Cookie 策略与会话窗口", () => {
  it("生产环境强制 __Host-of_session 且拒绝 HTTP", () => {
    const policy = resolveSessionCookiePolicy({
      appEnv: "production",
      appUrl: "https://forum.example.com",
    });
    expect(policy).toEqual({
      name: SECURE_SESSION_COOKIE,
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    });

    expect(() =>
      resolveSessionCookiePolicy({
        appEnv: "production",
        appUrl: "http://forum.example.com",
      }),
    ).toThrow(/HTTPS/);
  });

  it("开发 HTTP 回退 of_session，开发 HTTPS 启用 __Host-of_session", () => {
    const httpDev = resolveSessionCookiePolicy({
      appEnv: "development",
      appUrl: "http://127.0.0.1:3000",
    });
    expect(httpDev.name).toBe(DEV_SESSION_COOKIE);
    expect(httpDev.secure).toBe(false);

    const httpsDev = resolveSessionCookiePolicy({
      appEnv: "development",
      appUrl: "https://localhost:3443",
    });
    expect(httpsDev.name).toBe(SECURE_SESSION_COOKIE);
    expect(httpsDev.secure).toBe(true);
  });

  it("生产读取 Cookie 不回退非 __Host- 前缀，Set-Cookie 无 Domain 且含安全属性", () => {
    const prodPolicy = resolveSessionCookiePolicy({
      appEnv: "production",
      appUrl: "https://forum.example.com",
    });
    const token = generateSessionToken();
    expect(token.length).toBeGreaterThanOrEqual(43);

    // 仅携带开发 Cookie 名时生产必须拒绝
    expect(readSessionCookie(`${DEV_SESSION_COOKIE}=${token}`, prodPolicy)).toBeNull();
    expect(readSessionCookie(`${SECURE_SESSION_COOKIE}=${token}`, prodPolicy)).toBe(token);

    const now = new Date("2026-06-01T12:00:00.000Z");
    const expiresAt = new Date(now.getTime() + 3600_000);
    const setCookie = buildSessionSetCookieHeader(token, {
      policy: prodPolicy,
      expiresAt,
      now,
    });
    expect(setCookie).toContain(`${SECURE_SESSION_COOKIE}=${token}`);
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Secure");
    expect(setCookie).not.toMatch(/Domain=/i);

    const clearCookie = buildClearSessionCookieHeader(prodPolicy);
    expect(clearCookie).toContain(`${SECURE_SESSION_COOKIE}=`);
    expect(clearCookie).toContain("Max-Age=0");
    expect(clearCookie).toContain("Secure");

    expect(hashSessionToken(token)).toBe(
      crypto.createHash("sha256").update(token, "utf8").digest("hex"),
    );
  });

  it("普通会话 7d/30d，管理或已提权会话 20m/8h，且绝不越过 absoluteAt", () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    const userWin = computeSessionWindow({ role: "user", elevated: false, now });
    expect(userWin.idleMs).toBe(USER_IDLE_TIMEOUT_MS);
    expect(userWin.absoluteMs).toBe(USER_ABSOLUTE_TIMEOUT_MS);
    expect(userWin.expiresAt.getTime() - now.getTime()).toBe(USER_IDLE_TIMEOUT_MS);
    expect(userWin.absoluteAt.getTime() - now.getTime()).toBe(USER_ABSOLUTE_TIMEOUT_MS);

    for (const role of ["moderator", "admin", "owner"] as const) {
      const privWin = computeSessionWindow({ role, elevated: false, now });
      expect(privWin.idleMs).toBe(ADMIN_IDLE_TIMEOUT_MS);
      expect(privWin.absoluteMs).toBe(ADMIN_ABSOLUTE_TIMEOUT_MS);
    }

    const elevatedUser = computeSessionWindow({ role: "user", elevated: true, now });
    expect(elevatedUser.idleMs).toBe(ADMIN_IDLE_TIMEOUT_MS);
    expect(elevatedUser.absoluteMs).toBe(ADMIN_ABSOLUTE_TIMEOUT_MS);

    // 接近绝对截止时，expiresAt 被截断到 absoluteAt
    const nearEnd = new Date(now.getTime() + 60_000);
    const capped = computeSessionWindow({
      role: "user",
      elevated: false,
      now,
      existingAbsoluteAt: nearEnd,
    });
    expect(capped.expiresAt.getTime()).toBe(nearEnd.getTime());

    // 5 分钟滑动粒度
    expect(
      shouldSlideSession({
        seenAt: now,
        expiresAt: userWin.expiresAt,
        absoluteAt: userWin.absoluteAt,
        now: new Date(now.getTime() + SESSION_SLIDE_GRANULARITY_MS - 1),
      }),
    ).toBe(false);
    expect(
      shouldSlideSession({
        seenAt: now,
        expiresAt: userWin.expiresAt,
        absoluteAt: userWin.absoluteAt,
        now: new Date(now.getTime() + SESSION_SLIDE_GRANULARITY_MS),
      }),
    ).toBe(true);
  });

  it("isRecentlyElevated 严格校验 5 分钟窗口", () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    expect(isRecentlyElevated({ elevatedAt: null }, now)).toBe(false);
    expect(
      isRecentlyElevated({ elevatedAt: new Date(now.getTime() - ELEVATION_WINDOW_MS) }, now),
    ).toBe(true);
    expect(
      isRecentlyElevated({ elevatedAt: new Date(now.getTime() - ELEVATION_WINDOW_MS - 1) }, now),
    ).toBe(false);
    expect(
      isRecentlyElevated({ elevatedAt: new Date(now.getTime() + 10_000) }, now),
    ).toBe(false);
  });
});

describe("M2-05 TOTP 与恢复码纯逻辑", () => {
  it("TOTP 密文使用 AAD 绑定 userId，允许 ±1 步并拒绝 ±2 步与复用步", async () => {
    const bundle = await generateTotpSetup({
      userId: "42",
      accountLabel: "alice@example.test",
      issuer: "OpenForum",
      keyRing: TEST_KEY_RING,
    });
    expect(bundle.otpauthUrl.startsWith("otpauth://totp/")).toBe(true);
    expect(bundle.qrCodeDataUrl.startsWith("data:image/png;base64,")).toBe(true);

    // 正确 AAD 解密成功，错误 AAD 失败
    expect(
      decryptEnvelope(bundle.sealedSecret, mfaAadForUser("42"), TEST_KEY_RING),
    ).toBe(bundle.secret);
    expect(() =>
      decryptEnvelope(bundle.sealedSecret, mfaAadForUser("99"), TEST_KEY_RING),
    ).toThrow();

    const baseEpoch = 1_780_000_020; // 秒
    const baseNow = new Date(baseEpoch * 1000);
    const token = await generate({
      secret: bundle.secret,
      epoch: baseEpoch,
      period: 30,
      digits: 6,
    });

    // 当前步通过
    const okNow = await verifyTotpCode({ secret: bundle.secret, token, now: baseNow });
    expect(okNow.valid).toBe(true);
    expect(okNow.delta).toBe(0);

    // 相邻 +1 / -1 步通过
    const okPrev = await verifyTotpCode({
      secret: bundle.secret,
      token,
      now: new Date((baseEpoch + 30) * 1000),
    });
    expect(okPrev.valid).toBe(true);
    const okNext = await verifyTotpCode({
      secret: bundle.secret,
      token,
      now: new Date((baseEpoch - 30) * 1000),
    });
    expect(okNext.valid).toBe(true);

    // 相差 2 步拒绝
    const far = await verifyTotpCode({
      secret: bundle.secret,
      token,
      now: new Date((baseEpoch + 60) * 1000),
    });
    expect(far.valid).toBe(false);

    // 传入 lastStep >= 当前 timeStep 拒绝重放
    const replay = await verifyTotpCode({
      secret: bundle.secret,
      token,
      now: new Date((baseEpoch + 30) * 1000),
      lastStep: okNow.timeStep,
    });
    expect(replay.valid).toBe(false);

    // 非 6 位数字拒绝
    expect((await verifyTotpCode({ secret: bundle.secret, token: "12ab56", now: baseNow })).valid).toBe(false);
  });

  it("生成 10 枚唯一高熵可读恢复码且归一化哈希稳定", () => {
    const codes = generateRecoveryCodes();
    expect(codes.length).toBe(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const c of codes) {
      expect(c).toMatch(/^[A-Z2-9]{4}(?:-[A-Z2-9]{4}){4}$/);
      expect(hashRecoveryCode(c.toLowerCase().replaceAll("-", " "))).toBe(
        hashRecoveryCode(c),
      );
      expect(normalizeRecoveryCode(c).length).toBe(20);
    }
  });

  it("管理角色未启用 MFA 时 requireAdminMfa 拒绝", () => {
    expect(() => requireAdminMfa({ role: "user", mfaEnabled: false })).not.toThrow();
    expect(() => requireAdminMfa({ role: "moderator", mfaEnabled: false })).toThrow(/二步验证/);
    expect(() => requireAdminMfa({ role: "admin", mfaEnabled: false })).toThrow(/二步验证/);
    expect(() => requireAdminMfa({ role: "owner", mfaEnabled: false })).toThrow(/二步验证/);
    expect(() => requireAdminMfa({ role: "admin", mfaEnabled: true })).not.toThrow();
  });
});

describe("M2-05 authorizeSync 统一权限矩阵", () => {
  const now = new Date("2026-06-01T12:00:00.000Z");

  const guest: AuthActor = { id: null, role: "guest" };
  const highLevelUser: AuthActor = {
    id: "1",
    role: "user",
    status: "active",
    mfaEnabled: true,
    recentlyElevated: true,
    level: 99,
  };
  const modCat10: AuthActor = {
    id: "2",
    role: "moderator",
    status: "active",
    mfaEnabled: true,
    recentlyElevated: true,
    moderatorScopes: [
      makeScope({ categoryId: "10", permissions: ["review", "lock", "report", "move"] }),
    ],
  };
  const admin: AuthActor = {
    id: "3",
    role: "admin",
    status: "active",
    mfaEnabled: true,
    recentlyElevated: true,
  };
  const owner: AuthActor = {
    id: "4",
    role: "owner",
    status: "active",
    mfaEnabled: true,
    recentlyElevated: true,
  };

  it("访客仅公开阅读；高等级普通用户绝不获得任何管理/版主权限", () => {
    expect(authorizeSync(guest, "topic:read", { isPublic: true }, now).allowed).toBe(true);
    expect(authorizeSync(guest, "topic:read", { isPublic: false }, now).code).toBe("UNAUTHORIZED");
    expect(authorizeSync(guest, "topic:create", {}, now).code).toBe("UNAUTHORIZED");

    expect(authorizeSync(highLevelUser, "admin:access", {}, now).code).toBe("FORBIDDEN");
    expect(authorizeSync(highLevelUser, "mod:review", { categoryId: "10" }, now).code).toBe("SCOPE_DENIED");
    expect(authorizeSync(highLevelUser, "moderator:manage", {}, now).code).toBe("FORBIDDEN");
    expect(authorizeSync(highLevelUser, "site:upgrade", {}, now).code).toBe("FORBIDDEN");
  });

  it("楼主身份严格由 authorId === actor.id 派生", () => {
    expect(deriveIsOp(highLevelUser, { authorId: "1" })).toBe(true);
    expect(deriveIsOp(highLevelUser, { authorId: "999" })).toBe(false);

    expect(authorizeSync(highLevelUser, "topic:edit", { authorId: "1" }, now).identity).toBe("op");
    expect(authorizeSync(highLevelUser, "topic:edit", { authorId: "1" }, now).allowed).toBe(true);
    expect(authorizeSync(highLevelUser, "topic:edit", { authorId: "999" }, now).code).toBe("FORBIDDEN");

    // 楼主默认不得参抽，显式 allowOp 才可
    expect(
      authorizeSync(highLevelUser, "giveaway:enter", { authorId: "1", allowOp: false }, now).code,
    ).toBe("OP_NOT_ALLOWED");
    expect(
      authorizeSync(highLevelUser, "giveaway:enter", { authorId: "1", allowOp: true }, now).allowed,
    ).toBe(true);
    // 发起人无论如何不能参抽
    expect(
      authorizeSync(highLevelUser, "giveaway:enter", { organizerId: "1", allowOp: true }, now).code,
    ).toBe("ENTRY_INELIGIBLE");
  });

  it("版主任期到点即失效、跨区拒绝、移区须双区 move 权限、活动期间禁移区", () => {
    // 有效辖区基础权限通过
    expect(authorizeSync(modCat10, "mod:review", { categoryId: "10", authorId: "9" }, now).allowed).toBe(true);
    // 可选权限未授予拒绝
    expect(authorizeSync(modCat10, "mod:pin", { categoryId: "10", authorId: "9" }, now).code).toBe("SCOPE_DENIED");
    // 跨区拒绝
    expect(authorizeSync(modCat10, "mod:review", { categoryId: "20", authorId: "9" }, now).code).toBe("SCOPE_DENIED");
    // 跨区 move 目标无权限拒绝
    expect(
      authorizeSync(modCat10, "mod:move", { categoryId: "10", targetCategoryId: "20", authorId: "9" }, now).code,
    ).toBe("SCOPE_DENIED");

    // 双区均授 move 允许移区
    const dualMod: AuthActor = {
      ...modCat10,
      moderatorScopes: [
        makeScope({ categoryId: "10", permissions: ["review", "lock", "report", "move"] }),
        makeScope({ categoryId: "20", permissions: ["review", "move"] }),
      ],
    };
    expect(
      authorizeSync(dualMod, "mod:move", { categoryId: "10", targetCategoryId: "20", authorId: "9" }, now).allowed,
    ).toBe(true);
    // 挂载进行中活动拒绝移区
    expect(
      authorizeSync(
        dualMod,
        "mod:move",
        { categoryId: "10", targetCategoryId: "20", authorId: "9", hasActiveGiveaway: true },
        now,
      ).code,
    ).toBe("TOPIC_ACTIVITY_CONFLICT");

    // 任期精确到期瞬间即失效（[startsAt, endsAt)）
    const expiredAt = new Date(now.getTime() + 86_400_000);
    expect(
      authorizeSync(modCat10, "mod:review", { categoryId: "10", authorId: "9" }, expiredAt).code,
    ).toBe("SCOPE_EXPIRED");

    // 版主不可处罚其他在任管理人员
    expect(
      authorizeSync(
        {
          ...modCat10,
          moderatorScopes: [makeScope({ categoryId: "10", permissions: ["mute"] })],
        },
        "mod:mute",
        { categoryId: "10", targetUserId: "3", targetRole: "admin" },
        now,
      ).code,
    ).toBe("FORBIDDEN");
  });

  it("利益冲突回避 403 RECUSAL_REQUIRED 强制约束包括 admin 和 owner 在内的所有角色", () => {
    // admin 与 owner 在管理/复议/活动审查动作上同样强制回避
    for (const actor of [admin, owner]) {
      const id = actor.id!;
      // 本人主题作者
      expect(
        authorizeSync(actor, "mod:review", { categoryId: "10", authorId: id }, now).code,
      ).toBe("RECUSAL_REQUIRED");
      // 举报人
      expect(
        authorizeSync(actor, "case:decide", { categoryId: "10", reporterIds: [id] }, now).code,
      ).toBe("RECUSAL_REQUIRED");
      // 被举报人
      expect(
        authorizeSync(actor, "case:decide", { categoryId: "10", reportedUserId: id }, now).code,
      ).toBe("RECUSAL_REQUIRED");
      // 原裁决者（复议时）
      expect(
        authorizeSync(actor, "appeal:decide", { categoryId: "10", originalDeciderId: id }, now).code,
      ).toBe("RECUSAL_REQUIRED");
      // 活动主办人 / 参抽人
      expect(
        authorizeSync(actor, "giveaway:review", { organizerId: id }, now).code,
      ).toBe("RECUSAL_REQUIRED");
      expect(
        authorizeSync(actor, "giveaway:draw_manage", { participantIds: [id] }, now).code,
      ).toBe("RECUSAL_REQUIRED");
    }

    // 版主在自身授权动作上命中本人/举报人/被举报人/原裁决者/主办人/参抽人同样强制 RECUSAL_REQUIRED
    const modId = modCat10.id!;
    expect(
      authorizeSync(modCat10, "mod:lock", { categoryId: "10", authorId: modId }, now).code,
    ).toBe("RECUSAL_REQUIRED");
    expect(
      authorizeSync(modCat10, "mod:review", { categoryId: "10", reporterIds: [modId] }, now).code,
    ).toBe("RECUSAL_REQUIRED");
    expect(
      authorizeSync(modCat10, "mod:report", { categoryId: "10", reportedUserId: modId }, now).code,
    ).toBe("RECUSAL_REQUIRED");
    expect(
      authorizeSync(modCat10, "mod:review", { categoryId: "10", originalDeciderId: modId }, now).code,
    ).toBe("RECUSAL_REQUIRED");
    expect(
      authorizeSync(modCat10, "mod:review", { categoryId: "10", organizerId: modId }, now).code,
    ).toBe("RECUSAL_REQUIRED");
    expect(
      authorizeSync(modCat10, "mod:review", { categoryId: "10", participantIds: [modId] }, now).code,
    ).toBe("RECUSAL_REQUIRED");
    // 版主无全局 case:decide 权限
    expect(
      authorizeSync(modCat10, "case:decide", { categoryId: "10", reporterIds: [modId] }, now).code,
    ).toBe("FORBIDDEN");
  });

  it("MFA、近期认证、单人站点官方发布例外与最后一位 owner 保护", () => {
    expect(authorizeSync({ ...admin, mfaEnabled: false }, "admin:access", {}, now).code).toBe("MFA_REQUIRED");
    expect(authorizeSync({ ...modCat10, mfaEnabled: false }, "mod:access", {}, now).code).toBe("MFA_REQUIRED");

    expect(authorizeSync({ ...owner, recentlyElevated: false }, "moderator:manage", {}, now).code).toBe("REAUTH_REQUIRED");
    expect(authorizeSync(admin, "moderator:manage", {}, now).code).toBe("FORBIDDEN");
    expect(authorizeSync(owner, "moderator:manage", {}, now).allowed).toBe(true);

    // 官方活动发布例外：仅 owner + 近期二步 + official=true
    expect(
      authorizeSync(owner, "giveaway:publish_official", { isOfficialGiveaway: true }, now).allowed,
    ).toBe(true);
    expect(
      authorizeSync(owner, "giveaway:publish_official", { isOfficialGiveaway: false }, now).code,
    ).toBe("FORBIDDEN");
    expect(
      authorizeSync({ ...owner, recentlyElevated: false }, "giveaway:publish_official", { isOfficialGiveaway: true }, now).code,
    ).toBe("REAUTH_REQUIRED");
    expect(
      authorizeSync(admin, "giveaway:publish_official", { isOfficialGiveaway: true }, now).code,
    ).toBe("FORBIDDEN");

    // 最后一位 owner 保护
    expect(
      authorizeSync(
        owner,
        "user:role_change",
        { targetUserId: owner.id, targetRole: "owner", nextRole: "admin", ownerCount: 1 },
        now,
      ).code,
    ).toBe("FORBIDDEN");
    expect(
      authorizeSync(
        owner,
        "user:ban",
        { targetUserId: owner.id, targetRole: "owner", ownerCount: 1 },
        now,
      ).code,
    ).toBe("FORBIDDEN");
    expect(
      authorizeSync(
        owner,
        "user:mfa_disable",
        { targetUserId: owner.id, targetRole: "owner", isLastOwner: true },
        now,
      ).code,
    ).toBe("FORBIDDEN");
    // 多位 owner 时允许降级
    expect(
      authorizeSync(
        owner,
        "user:role_change",
        { targetUserId: "99", targetRole: "owner", nextRole: "admin", ownerCount: 2 },
        now,
      ).allowed,
    ).toBe(true);
  });
});
