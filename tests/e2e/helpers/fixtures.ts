import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BrowserContext } from "@playwright/test";
import { Pool } from "pg";
import { encryptEnvelope, generateToken, hashPassword, hashToken } from "@/lib/crypto";
import {
  applyOutboundJumpMap,
  createOutboundLinks,
  renderMarkdown,
} from "@/modules/community/render";

export const E2E_BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
export const LONG_HOST_DOMAIN =
  "a-very-long-subdomain-segment-for-mobile-wrap-check.sub-two.example.org";
export const LONG_HOST_URL = `https://${LONG_HOST_DOMAIN}/docs/mobile-wrap-check/reference-guide?source=e2e#section-top`;
export const WARN_URL = "http://xn--fsqu00a.example.org/security-notice?from=forum";
export const NORMAL_EXTERNAL_URL = "https://example.org/guides/openforum-demo";

export const REBRAND_SHORT_NAME = "山野同行";
export const REBRAND_LONG_40_NAME =
  "山野同行户外徒步摄影装备交流社区论坛年度路线分享与安全互助经验记录核心平台总站站";

export interface FixtureUser {
  id: string;
  username: string;
  displayName: string;
  email: string;
  password: string;
  role: "owner" | "moderator" | "user";
  sessionToken: string;
  sessionId: string;
}

export interface E2EFixtures {
  tag: string;
  pool: Pool;
  cookieName: string;
  owner: FixtureUser;
  mod: FixtureUser;
  member: FixtureUser;
  categoryId: string;
  categorySlug: string;
  topicId: string;
  topicTitle: string;
  activeGiveawayId: string;
  claimGiveawayId: string;
  awardId: string;
  longHostRef: string;
  warnRef: string;
  blockedRef: string;
  blockedHost: string;
  normalJumpRef: string;
  createdAtIds: {
    userIds: string[];
    topicIds: string[];
    commentIds: string[];
    topicUpdateIds: string[];
    giveawayIds: string[];
    outboundRefs: string[];
    domainRuleIds: string[];
    moderatorScopeIds: string[];
    badgeSourceKeys: string[];
    settingsInsertedIds: string[];
    settingsSavedStates: Array<{ id: string; state: string }>;
  };
  linkTotalsSnapshot: Map<string, string>;
  rateWindowsSnapshot: string[];
  originalSiteValue: Record<string, unknown>;
  originalFeaturesValue: Record<string, unknown>;
}

let envLoaded = false;

export function loadDotEnvIfPresent(repoRoot = process.cwd()): void {
  if (envLoaded) return;
  const envPath = path.join(repoRoot, ".env");
  if (fs.existsSync(envPath)) {
    for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (process.env[key] !== undefined) continue;
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  }
  envLoaded = true;
}

function getSessionCookieName(): string {
  const appEnv = (process.env.APP_ENV ?? "development").trim().toLowerCase();
  const appUrl = (process.env.APP_URL ?? E2E_BASE_URL).trim();
  try {
    const parsed = new URL(appUrl);
    if (appEnv === "production" || parsed.protocol === "https:") {
      return "__Host-of_session";
    }
  } catch {
    // ignore
  }
  return "of_session";
}

function getAppOrigin(): string {
  try {
    return new URL(process.env.APP_URL ?? E2E_BASE_URL).origin;
  } catch {
    return "http://127.0.0.1:3000";
  }
}

export async function injectSessionCookie(
  context: BrowserContext,
  fixture: E2EFixtures,
  user: FixtureUser,
): Promise<void> {
  const baseUrl = new URL(E2E_BASE_URL);
  await context.addCookies([
    {
      name: fixture.cookieName,
      value: user.sessionToken,
      domain: baseUrl.hostname,
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure: baseUrl.protocol === "https:",
    },
  ]);
}

async function createUserWithSession(
  pool: Pool,
  tag: string,
  suffix: string,
  displayName: string,
  role: "owner" | "moderator" | "user",
  options: { withMfa?: boolean; elevated?: boolean } = {},
): Promise<{ user: FixtureUser; id: string }> {
  const username = `${tag}_${suffix}`.toLowerCase().slice(0, 24);
  const email = `${tag}_${suffix}@example.invalid`;
  const password = `E2e!${crypto.randomBytes(8).toString("hex")}`;
  const passwordHash = await hashPassword(password);
  const oldDate = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000);

  const res = await pool.query<{ id: string; auth_epoch: number }>(
    `INSERT INTO "users"
       ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until", "password_hash", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $6, $6)
     RETURNING "id"::text, "auth_epoch"`,
    [username, email, email, displayName, role, oldDate, passwordHash],
  );
  const userId = res.rows[0]!.id;
  const authEpoch = res.rows[0]!.auth_epoch;

  if (options.withMfa) {
    const fakeTotpSecret = crypto.randomBytes(20).toString("hex");
    const sealed = encryptEnvelope(fakeTotpSecret, `mfa_factor:${userId}`).envelope;
    await pool.query(
      `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
       VALUES ($1, $2, 0, now())`,
      [userId, sealed],
    );
  }

  const now = new Date();
  const isStaff = role === "owner" || role === "moderator";
  const idleMs = isStaff ? 20 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
  const absMs = isStaff ? 8 * 60 * 60 * 1000 : 30 * 24 * 60 * 60 * 1000;
  const expiresAt = new Date(now.getTime() + idleMs);
  const absoluteAt = new Date(now.getTime() + absMs);
  const sessionToken = generateToken(32);
  const digest = hashToken(sessionToken);

  const sessRes = await pool.query<{ id: string }>(
    `INSERT INTO "user_sessions"
       ("user_id", "digest", "epoch", "seen_at", "expires_at", "absolute_at",
        "revoked_at", "agent_label", "elevated_at", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5, $6, NULL, 'Playwright E2E', $7, $4, $4)
     RETURNING "id"::text`,
    [userId, digest, authEpoch, now, expiresAt, absoluteAt, options.elevated ? now : null],
  );

  return {
    id: userId,
    user: {
      id: userId,
      username,
      displayName,
      email,
      password,
      role,
      sessionToken,
      sessionId: sessRes.rows[0]!.id,
    },
  };
}

async function overrideSettingsSection(
  fixture: E2EFixtures,
  configKey: string,
  nextValue: Record<string, unknown>,
): Promise<void> {
  const { pool, createdAtIds } = fixture;
  const pubRes = await pool.query<{ id: string; state: string; revision: string }>(
    `SELECT "id"::text, "state", "revision"::text
     FROM "settings"
     WHERE "config_key" = $1 AND "state" = 'published'
     ORDER BY "revision" DESC
     LIMIT 1`,
    [configKey],
  );
  const currentPub = pubRes.rows[0];
  if (currentPub) {
    if (!createdAtIds.settingsSavedStates.some((s) => s.id === currentPub.id)) {
      createdAtIds.settingsSavedStates.push({ id: currentPub.id, state: currentPub.state });
    }
    await pool.query(`UPDATE "settings" SET "state" = 'archived' WHERE "id" = $1`, [currentPub.id]);
  }

  const maxRevRes = await pool.query<{ max_rev: string }>(
    `SELECT COALESCE(MAX("revision"), 0)::text AS max_rev FROM "settings" WHERE "config_key" = $1`,
    [configKey],
  );
  const nextRev = Number(maxRevRes.rows[0]!.max_rev) + 1;

  const insRes = await pool.query<{ id: string }>(
    `INSERT INTO "settings" ("config_key", "value", "state", "editor_id", "revision", "version")
     VALUES ($1, $2::jsonb, 'published', $3, $4, $4)
     RETURNING "id"::text`,
    [configKey, JSON.stringify(nextValue), fixture.owner.id, nextRev],
  );
  createdAtIds.settingsInsertedIds.push(insRes.rows[0]!.id);
}

export async function setSiteBrandName(
  fixture: E2EFixtures,
  name: string,
  shortName: string,
): Promise<void> {
  await overrideSettingsSection(fixture, "site", {
    ...fixture.originalSiteValue,
    public: true,
    name,
    shortName,
  });
}

export async function restoreOriginalSiteName(fixture: E2EFixtures): Promise<void> {
  await overrideSettingsSection(fixture, "site", {
    ...fixture.originalSiteValue,
    public: true,
  });
}

function getSiteTodayDay(timezone = "Asia/Shanghai"): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

function shiftDay(dayStr: string, deltaDays: number): string {
  const [y, m, d] = dayStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export async function setupFixtures(scopeName = "e2e"): Promise<E2EFixtures> {
  loadDotEnvIfPresent();
  const dbUrl = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error("缺少 MIGRATION_DATABASE_URL 或 DATABASE_URL，无法初始化 E2E 夹具");
  }

  const tag = `${scopeName.replace(/[^a-z0-9]/gi, "").slice(0, 6)}_${crypto.randomBytes(3).toString("hex")}`.toLowerCase();
  const pool = new Pool({ connectionString: dbUrl });

  const cookieName = getSessionCookieName();
  const origin = getAppOrigin();

  // 快照现有 link_totals 与 rate_windows id
  const linkTotalsSnapRes = await pool.query<{ id: string; total: string }>(
    `SELECT "id"::text, "total"::text FROM "link_totals"`,
  );
  const linkTotalsSnapshot = new Map<string, string>(
    linkTotalsSnapRes.rows.map((r) => [r.id, r.total]),
  );
  const rateSnapRes = await pool.query<{ id: string }>(`SELECT "id"::text FROM "rate_windows"`);
  const rateWindowsSnapshot = rateSnapRes.rows.map((r) => r.id);

  // 快照原始 site 与 features 配置
  const siteRes = await pool.query<{ id: string; state: string; value: Record<string, unknown> }>(
    `SELECT "id"::text, "state", "value" FROM "settings" WHERE "config_key" = 'site' AND "state" = 'published' ORDER BY "revision" DESC LIMIT 1`,
  );
  const featRes = await pool.query<{ id: string; state: string; value: Record<string, unknown> }>(
    `SELECT "id"::text, "state", "value" FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published' ORDER BY "revision" DESC LIMIT 1`,
  );
  const originalSiteValue = siteRes.rows[0]?.value ?? {
    name: "OpenForum",
    shortName: "OpenForum",
    public: false,
    locale: "zh-CN",
    timezone: "Asia/Shanghai",
    description: "分享经验、提出问题，一起找到可用的答案。",
    contactEmail: null,
    icp: null,
    policeRecord: null,
  };
  const originalFeaturesValue = featRes.rows[0]?.value ?? {};

  // 获取 general 分类
  const catRes = await pool.query<{ id: string; slug: string }>(
    `SELECT "id"::text, "slug" FROM "categories" WHERE "slug" = 'general' LIMIT 1`,
  );
  if (!catRes.rows[0]) {
    await pool.end();
    throw new Error("未找到 general 分类种子数据");
  }
  const categoryId = catRes.rows[0].id;
  const categorySlug = catRes.rows[0].slug;

  const createdAtIds: E2EFixtures["createdAtIds"] = {
    userIds: [],
    topicIds: [],
    commentIds: [],
    topicUpdateIds: [],
    giveawayIds: [],
    outboundRefs: [],
    domainRuleIds: [],
    moderatorScopeIds: [],
    badgeSourceKeys: [],
    settingsInsertedIds: [],
    settingsSavedStates: [],
  };

  // 创建 3 位虚构用户
  const ownerCreated = await createUserWithSession(pool, tag, "own", "虚构站长", "owner", {
    withMfa: true,
    elevated: true,
  });
  const modCreated = await createUserWithSession(pool, tag, "mod", "虚构版主", "moderator", {
    withMfa: true,
    elevated: true,
  });
  const memberCreated = await createUserWithSession(pool, tag, "mem", "虚构成员", "user", {
    withMfa: false,
    elevated: false,
  });
  createdAtIds.userIds.push(ownerCreated.id, modCreated.id, memberCreated.id);

  const blockedHost = `blocked-${tag}.example.org`.toLowerCase();
  const blockedUrl = `https://${blockedHost}/restricted-path`;

  const fixture: E2EFixtures = {
    tag,
    pool,
    cookieName,
    owner: ownerCreated.user,
    mod: modCreated.user,
    member: memberCreated.user,
    categoryId,
    categorySlug,
    topicId: "",
    topicTitle: "",
    activeGiveawayId: "",
    claimGiveawayId: "",
    awardId: "",
    longHostRef: "",
    warnRef: "",
    blockedRef: "",
    blockedHost,
    normalJumpRef: "",
    createdAtIds,
    linkTotalsSnapshot,
    rateWindowsSnapshot,
    originalSiteValue,
    originalFeaturesValue,
  };

  try {
    // 临时开启 site.public 与 features.giveaways（afterAll 必还原）
    await overrideSettingsSection(fixture, "site", {
      ...originalSiteValue,
      public: true,
    });
    await overrideSettingsSection(fixture, "features", {
      ...originalFeaturesValue,
      giveaways: true,
    });

    // 为版主创建 general 分类生效任期
    const now = new Date();
    const startsAt = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const endsAt = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
    const acceptUntil = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const scopeRes = await pool.query<{ id: string }>(
      `INSERT INTO "moderator_scopes"
         ("user_id", "category_id", "state", "permissions", "starts_at", "ends_at", "accept_until", "assigned_by", "accepted_at", "public_note", "reason")
       VALUES ($1, $2, 'active', $3::jsonb, $4, $5, $6, $7, $4, '综合讨论区值守', 'E2E 演示任命')
       RETURNING "id"::text`,
      [
        fixture.mod.id,
        categoryId,
        JSON.stringify(["review", "lock", "report", "pin", "move", "feature", "resolve"]),
        startsAt,
        endsAt,
        acceptUntil,
        fixture.owner.id,
      ],
    );
    createdAtIds.moderatorScopeIds.push(scopeRes.rows[0]!.id);

    await pool.query(
      `INSERT INTO "moderator_history" ("scope_id", "action", "actor_id", "prior", "current", "reason")
       VALUES ($1, 'accepted', $2, '{}'::jsonb, '{"state":"active"}'::jsonb, 'E2E 接受任命')`,
      [scopeRes.rows[0]!.id, fixture.mod.id],
    );

    // 成长账号与签到记录
    for (const [uid, xp, lvl, streak, longest] of [
      [fixture.owner.id, 1200, 6, 12, 12],
      [fixture.mod.id, 600, 5, 9, 9],
      [fixture.member.id, 320, 4, 3, 5],
    ] as const) {
      await pool.query(
        `INSERT INTO "growth_accounts"
           ("user_id", "xp", "level", "rules_revision", "actual_total", "actual_streak", "display_streak", "longest", "show_level", "join_ranking")
         VALUES ($1, $2, $3, 1, $4::bigint, $4::int, $4::int, $5, true, true)`,
        [uid, xp, lvl, streak, longest],
      );
    }

    const todayDay = getSiteTodayDay("Asia/Shanghai");
    const dayYesterday = shiftDay(todayDay, -1);
    const dayTwoAgo = shiftDay(todayDay, -2);
    // 给成员写入前天、昨天已实签，留出大前天可补签状态 + 今天可操作
    for (const d of [dayTwoAgo, dayYesterday]) {
      await pool.query(
        `INSERT INTO "checkins" ("user_id", "day", "kind", "action_month", "outcome", "rules_revision")
         VALUES ($1, $2, 'actual', $3, '{"xp":5}'::jsonb, 1)`,
        [fixture.member.id, d, d.slice(0, 7)],
      );
    }
    await pool.query(
      `UPDATE "growth_accounts" SET "last_day" = $2 WHERE "user_id" = $1`,
      [fixture.member.id, dayYesterday],
    );

    // 域名阻断规则（用于阻断态 /jump/[ref] 验收）
    const ruleRes = await pool.query<{ id: string }>(
      `INSERT INTO "domain_rules"
         ("host_ascii", "include_subdomains", "revision", "action", "reason", "status", "editor_id")
       VALUES ($1, true, 1, 'deny', 'E2E 演示阻断域名，禁止跳转', 'published', $2)
       RETURNING "id"::text`,
      [blockedHost, fixture.owner.id],
    );
    createdAtIds.domainRuleIds.push(ruleRes.rows[0]!.id);

    // 构建包含长代码块、Markdown 表格、正常/警告/阻断外链的演示主题
    const topicTitle = `E2E 综合验收：代码块、表格、外链确认与抽奖联动 [${tag}]`;
    const topicMd = [
      "## 概述与代码块排版验收",
      "",
      "这是一篇用于验证 **三引擎兼容性**、**320px 响应式换行** 与 **OP/版主双身份** 的虚构演示主题。",
      "",
      "```typescript",
      "export interface OutboundPolicyCheckResult {",
      "  readonly decision: 'confirm' | 'warn' | 'deny' | 'invalid';",
      "  readonly hostAscii: string;",
      "  readonly registrableDomain: string;",
      "  readonly longVerificationTokenExampleForHorizontalScrollCheck: string;",
      "}",
      "```",
      "",
      "## Markdown 表格验收",
      "",
      "| 检查项 | 预期行为 | 覆盖视口 |",
      "| --- | --- | --- |",
      "| 长代码横向滚动 | 容器内滚动，不撑破整页 | 320 / 390 / 768 |",
      "| 外链安全确认 | 默认焦点在返回，GET 不外跳 | 320 / 1440 |",
      "| 双身份展示 | OP 与版主独立呈现不合并 | 1440 |",
      "",
      "## 外链场景集合",
      "",
      `- 正常 HTTPS 外链：[查看示例文档](${NORMAL_EXTERNAL_URL})`,
      `- 警告外链（HTTP + IDN）：[核对风险提示](${WARN_URL})`,
      `- 阻断域名外链：[访问受限域名](${blockedUrl})`,
    ].join("\n");

    const renderedTopic = await renderMarkdown(topicMd, { appUrl: origin });
    const topicInsRes = await pool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "toc", "kind", "status",
          "published_at", "last_bump_at", "views", "likes", "last_floor", "reply_count")
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'discussion', 'published', now(), now(), 42, 6, 0, 0)
       RETURNING "id"::text`,
      [
        categoryId,
        fixture.mod.id,
        topicTitle,
        topicMd,
        renderedTopic.html,
        JSON.stringify(renderedTopic.toc),
      ],
    );
    const topicId = topicInsRes.rows[0]!.id;
    fixture.topicId = topicId;
    fixture.topicTitle = topicTitle;
    createdAtIds.topicIds.push(topicId);

    const topicJumpMap = await createOutboundLinks(pool, {
      sourceType: "topic",
      sourceId: topicId,
      sourceVersion: 1,
      links: renderedTopic.outboundLinks,
    });
    const finalTopicHtml = applyOutboundJumpMap(renderedTopic.html, topicJumpMap);
    await pool.query(`UPDATE "topics" SET "body_html" = $2 WHERE "id" = $1`, [
      topicId,
      finalTopicHtml,
    ]);

    for (const jumpPath of topicJumpMap.values()) {
      createdAtIds.outboundRefs.push(jumpPath.replace(/^\/jump\//, ""));
    }
    const normalJumpPath = topicJumpMap.get(NORMAL_EXTERNAL_URL);
    if (normalJumpPath) {
      fixture.normalJumpRef = normalJumpPath.replace(/^\/jump\//, "");
    }

    // OP 追加说明
    const updateMd = "补充说明：本文全部链接与活动数据均为虚构 E2E 测试夹具，测试完成后会自动清除。";
    const renderedUpdate = await renderMarkdown(updateMd, { appUrl: origin });
    const updRes = await pool.query<{ id: string }>(
      `INSERT INTO "topic_updates" ("topic_id", "author_id", "body_md", "body_html", "status", "published_at")
       VALUES ($1, $2, $3, $4, 'published', now())
       RETURNING "id"::text`,
      [topicId, fixture.mod.id, updateMd, renderedUpdate.html],
    );
    createdAtIds.topicUpdateIds.push(updRes.rows[0]!.id);

    // 评论 1：OP + 版主双身份评论
    const c1Md = "作为楼主兼本分区版主补充一条回复：请在确认页核对完整域名后再点击继续访问。";
    const c1Rendered = await renderMarkdown(c1Md, { appUrl: origin });
    const c1Res = await pool.query<{ id: string }>(
      `INSERT INTO "comments"
         ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "likes", "published_at")
       VALUES ($1, $2, 1, $3, $4, 'published', 3, now())
       RETURNING "id"::text`,
      [topicId, fixture.mod.id, c1Md, c1Rendered.html],
    );
    createdAtIds.commentIds.push(c1Res.rows[0]!.id);

    // 评论 2：普通成员有效评论
    const c2Md = "参与活动体验反馈：表格与代码块在移动端展示清晰，参与口令 #山野同行#。";
    const c2Rendered = await renderMarkdown(c2Md, { appUrl: origin });
    const c2Res = await pool.query<{ id: string }>(
      `INSERT INTO "comments"
         ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "likes", "published_at")
       VALUES ($1, $2, 2, $3, $4, 'published', 2, now())
       RETURNING "id"::text`,
      [topicId, fixture.member.id, c2Md, c2Rendered.html],
    );
    createdAtIds.commentIds.push(c2Res.rows[0]!.id);

    await pool.query(
      `UPDATE "topics" SET "last_floor" = 2, "reply_count" = 2, "last_visible_floor" = 2 WHERE "id" = $1`,
      [topicId],
    );

    // 活动 1：关联该主题的活跃官方评论抽奖（用于主题详情页抽奖卡展示）
    const activeStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const activeClose = new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000);
    const activeDraw = new Date(now.getTime() + 6 * 24 * 60 * 60 * 1000);
    const activeSnapshot = {
      title: `社区体验评论抽奖 [${tag}]`,
      official: true,
      entryPolicy: { mode: "comment", allowOp: false, minChars: 5 },
      eligibility: { minLevel: 1, minAccountDays: 0 },
      limit: 50,
      minimum: 1,
      resultVisibility: "masked",
    };
    const agRes = await pool.query<{ id: string }>(
      `INSERT INTO "giveaways"
         ("owner_id", "reviewer_id", "topic_id", "official", "entry_mode", "allow_op", "result_visibility",
          "title", "description", "starts_at", "closes_at", "draw_at", "rules_revision", "rules_snapshot",
          "max_entries", "minimum", "state")
       VALUES ($1, $2, $3, true, 'comment', false, 'masked',
               $4, '在本主题发表有效评论即可免费参与，每人一份机会。', $5, $6, $7, 1, $8::jsonb,
               50, 1, 'open')
       RETURNING "id"::text`,
      [
        fixture.owner.id,
        fixture.mod.id,
        topicId,
        activeSnapshot.title,
        activeStart,
        activeClose,
        activeDraw,
        JSON.stringify(activeSnapshot),
      ],
    );
    const activeGiveawayId = agRes.rows[0]!.id;
    fixture.activeGiveawayId = activeGiveawayId;
    createdAtIds.giveawayIds.push(activeGiveawayId);

    const badgeRes = await pool.query<{ id: string }>(
      `SELECT "id"::text FROM "badges" WHERE "slug" = 'seed_member' LIMIT 1`,
    );
    await pool.query(
      `INSERT INTO "prize_units" ("giveaway_id", "ordinal", "kind", "label", "badge_id", "state")
       VALUES ($1, 1, 'badge', '纪念徽章夹具', $2, 'available')`,
      [activeGiveawayId, badgeRes.rows[0]?.id ?? null],
    );

    const activeTicket = `E2E-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    await pool.query(
      `INSERT INTO "giveaway_entries"
         ("giveaway_id", "user_id", "ticket", "source_comment_id", "source_version",
          "entered_at", "rules_revision", "accepted_at", "state", "eligible")
       VALUES ($1, $2, $3, $4, 1, now(), 1, now(), 'eligible', true)`,
      [activeGiveawayId, fixture.member.id, activeTicket, c2Res.rows[0]!.id],
    );

    // 活动 2：已开奖待领奖的 button 抽奖（用于 /me/giveaways/[id]/claim 领奖页 X038 验收）
    const claimStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const claimClose = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
    const claimDraw = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const claimExpire = new Date(now.getTime() + 6 * 24 * 60 * 60 * 1000);
    const claimSnapshot = {
      title: `待领奖演示活动 [${tag}]`,
      official: true,
      entryPolicy: { mode: "button", allowOp: false },
      eligibility: { minLevel: 1, minAccountDays: 0 },
      limit: 20,
      minimum: 1,
      resultVisibility: "masked",
    };
    const cgRes = await pool.query<{ id: string }>(
      `INSERT INTO "giveaways"
         ("owner_id", "reviewer_id", "topic_id", "official", "entry_mode", "allow_op", "result_visibility",
          "title", "description", "starts_at", "closes_at", "draw_at", "rules_revision", "rules_snapshot",
          "max_entries", "minimum", "state")
       VALUES ($1, $2, NULL, true, 'button', false, 'masked',
               $3, '虚构已中奖待领奖活动，用于移动端 320px 领奖表单验收。', $4, $5, $6, 1, $7::jsonb,
               20, 1, 'fulfilling')
       RETURNING "id"::text`,
      [
        fixture.owner.id,
        fixture.mod.id,
        claimSnapshot.title,
        claimStart,
        claimClose,
        claimDraw,
        JSON.stringify(claimSnapshot),
      ],
    );
    const claimGiveawayId = cgRes.rows[0]!.id;
    fixture.claimGiveawayId = claimGiveawayId;
    createdAtIds.giveawayIds.push(claimGiveawayId);

    const sealedDemoCode = encryptEnvelope(
      "DEMO-CODE-0000-TEST",
      `prize_unit:${claimGiveawayId}:1`,
    ).envelope;
    const unitRes = await pool.query<{ id: string }>(
      `INSERT INTO "prize_units" ("giveaway_id", "ordinal", "kind", "label", "digital_digest", "sealed_code", "state")
       VALUES ($1, 1, 'code', '虚构数字体验码', $2, $3, 'offered')
       RETURNING "id"::text`,
      [claimGiveawayId, hashToken("DEMO-CODE-0000-TEST"), sealedDemoCode],
    );

    const claimTicket = `WIN-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const entryRes = await pool.query<{ id: string }>(
      `INSERT INTO "giveaway_entries"
         ("giveaway_id", "user_id", "ticket", "source_comment_id", "source_version",
          "entered_at", "rules_revision", "accepted_at", "state", "eligible")
       VALUES ($1, $2, $3, NULL, NULL, $4, 1, $4, 'eligible', true)
       RETURNING "id"::text`,
      [claimGiveawayId, fixture.member.id, claimTicket, claimStart],
    );

    const snapRes = await pool.query<{ id: string }>(
      `INSERT INTO "giveaway_snapshots" ("giveaway_id", "revision", "cutoff_at", "status")
       VALUES ($1, 1, $2, 'frozen')
       RETURNING "id"::text`,
      [claimGiveawayId, claimClose],
    );
    await pool.query(
      `INSERT INTO "giveaway_candidates" ("snapshot_id", "entry_id")
       VALUES ($1, $2)`,
      [snapRes.rows[0]!.id, entryRes.rows[0]!.id],
    );
    await pool.query(
      `INSERT INTO "draws" ("giveaway_id", "snapshot_id", "rules_revision", "frozen_at", "eligible_count", "state", "committed_at", "next_position")
       VALUES ($1, $2, 1, $3, 1, 'committed', $4, 1)`,
      [claimGiveawayId, snapRes.rows[0]!.id, claimClose, claimDraw],
    );
    await pool.query(
      `INSERT INTO "draw_order" ("giveaway_id", "entry_id", "position")
       VALUES ($1, $2, 1)`,
      [claimGiveawayId, entryRes.rows[0]!.id],
    );
    const awardRes = await pool.query<{ id: string }>(
      `INSERT INTO "awards" ("giveaway_id", "unit_id", "entry_id", "round", "status", "expires_at")
       VALUES ($1, $2, $3, 1, 'offered', $4)
       RETURNING "id"::text`,
      [claimGiveawayId, unitRes.rows[0]!.id, entryRes.rows[0]!.id, claimExpire],
    );
    fixture.awardId = awardRes.rows[0]!.id;

    // 3 个临时 /jump/[ref] 引用（超长主机 X038、警告态、阻断态）
    const insertTempRef = async (rawUrl: string, hostAscii: string): Promise<string> => {
      const ref = crypto.randomBytes(24).toString("base64url");
      const sealedUrl = encryptEnvelope(rawUrl, `outbound_link:${ref}`).envelope;
      const exp = new Date(Date.now() + 60 * 60 * 1000);
      await pool.query(
        `INSERT INTO "outbound_links"
           ("ref", "source_type", "source_id", "source_version", "sealed_url", "host_ascii", "expires_at", "state")
         VALUES ($1, 'legacy', NULL, NULL, $2, $3, $4, 'active')`,
        [ref, sealedUrl, hostAscii, exp],
      );
      createdAtIds.outboundRefs.push(ref);
      return ref;
    };

    fixture.longHostRef = await insertTempRef(LONG_HOST_URL, LONG_HOST_DOMAIN);
    fixture.warnRef = await insertTempRef(WARN_URL, "xn--fsqu00a.example.org");
    fixture.blockedRef = await insertTempRef(blockedUrl, blockedHost);

    return fixture;
  } catch (err) {
    await teardownFixtures(fixture).catch(() => undefined);
    throw err;
  }
}

export async function teardownFixtures(fixture: E2EFixtures): Promise<void> {
  const { pool, createdAtIds } = fixture;
  const {
    userIds,
    topicIds,
    commentIds,
    topicUpdateIds,
    giveawayIds,
    outboundRefs,
    domainRuleIds,
    moderatorScopeIds,
    settingsInsertedIds,
    settingsSavedStates,
  } = createdAtIds;

  try {
    // 1. 抽奖领域表逆序删除
    if (giveawayIds.length > 0) {
      await pool.query(
        `DELETE FROM "fulfilments" WHERE "award_id" IN (SELECT "id" FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[]))`,
        [giveawayIds],
      );
      await pool.query(`DELETE FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]);
      await pool.query(`DELETE FROM "draw_order" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]);
      await pool.query(`DELETE FROM "draws" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]);
      await pool.query(
        `DELETE FROM "giveaway_candidates" WHERE "snapshot_id" IN (SELECT "id" FROM "giveaway_snapshots" WHERE "giveaway_id" = ANY($1::bigint[]))`,
        [giveawayIds],
      );
      await pool.query(`DELETE FROM "giveaway_snapshots" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]);
      await pool.query(`DELETE FROM "entry_events" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]);
      await pool.query(`DELETE FROM "entry_intents" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]);
      await pool.query(`DELETE FROM "topic_permissions" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]);
      await pool.query(`DELETE FROM "giveaway_entries" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]);
      await pool.query(`DELETE FROM "prize_units" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]);
      await pool.query(`DELETE FROM "giveaways" WHERE "id" = ANY($1::bigint[])`, [giveawayIds]);
    }

    // 2. 外链与挑战
    if (outboundRefs.length > 0) {
      await pool.query(`DELETE FROM "outbound_links" WHERE "ref" = ANY($1::text[])`, [outboundRefs]);
    }
    if (userIds.length > 0) {
      await pool.query(`DELETE FROM "auth_challenges" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
    }
    // 清理测试过程中匿名访问 /jump/[ref] 生成的 outbound_confirm 挑战
    await pool.query(
      `DELETE FROM "auth_challenges" WHERE "kind" = 'outbound_confirm' AND "user_id" IS NULL`,
    );

    // 3. 主题与评论（先解除循环引用）
    if (topicIds.length > 0) {
      await pool.query(
        `UPDATE "topics" SET "accepted_id" = NULL, "recommended_id" = NULL WHERE "id" = ANY($1::bigint[])`,
        [topicIds],
      );
      await pool.query(`DELETE FROM "topic_requests" WHERE "topic_id" = ANY($1::bigint[])`, [topicIds]);
      await pool.query(`DELETE FROM "topic_updates" WHERE "topic_id" = ANY($1::bigint[])`, [topicIds]);
      await pool.query(`DELETE FROM "revisions" WHERE "topic_id" = ANY($1::bigint[])`, [topicIds]);
      await pool.query(`DELETE FROM "votes" WHERE "kind" = 'topic' AND "resource_id" = ANY($1::bigint[])`, [topicIds]);
      await pool.query(`DELETE FROM "bookmarks" WHERE "kind" = 'topic' AND "resource_id" = ANY($1::bigint[])`, [topicIds]);
      await pool.query(`DELETE FROM "follows" WHERE "kind" = 'topic' AND "resource_id" = ANY($1::bigint[])`, [topicIds]);
    }
    if (topicUpdateIds.length > 0) {
      await pool.query(`DELETE FROM "topic_updates" WHERE "id" = ANY($1::bigint[])`, [topicUpdateIds]);
    }
    if (commentIds.length > 0) {
      await pool.query(`DELETE FROM "revisions" WHERE "comment_id" = ANY($1::bigint[])`, [commentIds]);
      await pool.query(`DELETE FROM "votes" WHERE "kind" = 'comment' AND "resource_id" = ANY($1::bigint[])`, [commentIds]);
      await pool.query(`DELETE FROM "bookmarks" WHERE "kind" = 'comment' AND "resource_id" = ANY($1::bigint[])`, [commentIds]);
      await pool.query(`DELETE FROM "comments" WHERE "id" = ANY($1::bigint[])`, [commentIds]);
    }
    if (topicIds.length > 0) {
      await pool.query(`DELETE FROM "comments" WHERE "topic_id" = ANY($1::bigint[])`, [topicIds]);
      await pool.query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [topicIds]);
    }

    // 4. 域名规则
    if (domainRuleIds.length > 0) {
      await pool.query(`DELETE FROM "domain_rules" WHERE "id" = ANY($1::bigint[])`, [domainRuleIds]);
    }

    // 5. 还原 settings（删除测试插入的修订并恢复原有 published 行状态）
    if (settingsInsertedIds.length > 0) {
      await pool.query(`DELETE FROM "settings" WHERE "id" = ANY($1::bigint[])`, [settingsInsertedIds]);
    }
    for (const saved of settingsSavedStates) {
      await pool.query(`UPDATE "settings" SET "state" = $2 WHERE "id" = $1`, [saved.id, saved.state]);
    }

    // 6. 清理版主、成长、草稿、会话、MFA 与用户
    if (moderatorScopeIds.length > 0) {
      await pool.query(`DELETE FROM "moderator_history" WHERE "scope_id" = ANY($1::bigint[])`, [moderatorScopeIds]);
      await pool.query(`DELETE FROM "moderator_scopes" WHERE "id" = ANY($1::bigint[])`, [moderatorScopeIds]);
    }
    if (userIds.length > 0) {
      await pool.query(
        `DELETE FROM "progress_events" WHERE "instance_id" IN (SELECT "id" FROM "task_instances" WHERE "user_id" = ANY($1::bigint[]))`,
        [userIds],
      );
      await pool.query(`DELETE FROM "task_instances" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(`DELETE FROM "checkins" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(`DELETE FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(`DELETE FROM "badge_sources" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(`DELETE FROM "drafts" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(`DELETE FROM "user_sessions" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(`DELETE FROM "recovery_codes" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [userIds]);
      await pool.query(
        `DELETE FROM "idempotency" WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) AS uid WHERE "scope" LIKE ('u:' || uid || ':%'))`,
        [userIds],
      );
      await pool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [userIds]);
    }

    // 7. 还原 link_totals 与 rate_windows 至测试前快照
    const currentTotalsRes = await pool.query<{ id: string }>(`SELECT "id"::text FROM "link_totals"`);
    for (const row of currentTotalsRes.rows) {
      if (fixture.linkTotalsSnapshot.has(row.id)) {
        await pool.query(`UPDATE "link_totals" SET "total" = $2 WHERE "id" = $1`, [
          row.id,
          fixture.linkTotalsSnapshot.get(row.id),
        ]);
      } else {
        await pool.query(`DELETE FROM "link_totals" WHERE "id" = $1`, [row.id]);
      }
    }
    if (fixture.rateWindowsSnapshot.length > 0) {
      await pool.query(`DELETE FROM "rate_windows" WHERE NOT ("id"::text = ANY($1::text[]))`, [
        fixture.rateWindowsSnapshot,
      ]);
    } else {
      await pool.query(`DELETE FROM "rate_windows"`);
    }
  } finally {
    await pool.end();
  }
}
