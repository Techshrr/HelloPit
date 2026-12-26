import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Pool, PoolClient } from "pg";

interface SettingsContract {
  growth: {
    levels: Array<{
      level: number;
      name: string;
      minXp: number;
      benefits: Record<string, unknown>;
    }>;
  };
  taskSeeds: Array<{
    slug: string;
    event: string;
    type: "once" | "day" | "lifetime";
    target: number;
    xp: number;
    badgeSlug: string | null;
  }>;
  [section: string]: unknown;
}

export interface SeedSummary {
  categories: number;
  badges: number;
  systemWallet: number;
  levelRules: number;
  taskDefinitions: number;
  settings: number;
  legalDocuments: number;
}

const DEFAULT_CATEGORIES = [
  {
    slug: "general",
    name: "综合讨论",
    description: "日常交流、话题探讨与社区动态。",
    icon: "MessagesSquare",
    color: "#64748b",
    position: 1,
    isQa: false,
  },
  {
    slug: "share",
    name: "经验分享",
    description: "沉淀实用方法、实践总结与心得记录。",
    icon: "Compass",
    color: "#2563eb",
    position: 2,
    isQa: false,
  },
  {
    slug: "qa",
    name: "问答求助",
    description: "提出具体问题，标记并采纳可用答案。",
    icon: "CircleHelp",
    color: "#059669",
    position: 3,
    isQa: true,
  },
  {
    slug: "resources",
    name: "资源推荐",
    description: "推荐优质工具、开源项目与参考资料。",
    icon: "BookOpen",
    color: "#d97706",
    position: 4,
    isQa: false,
  },
  {
    slug: "meta",
    name: "站务反馈",
    description: "功能建议、规则讨论与社区反馈。",
    icon: "Megaphone",
    color: "#7c3aed",
    position: 5,
    isQa: false,
  },
] as const;

const DEFAULT_BADGES = [
  {
    slug: "seed_member",
    name: "种子用户",
    icon: "Star",
    color: "#059669",
    priority: 100,
    system: false,
  },
  {
    slug: "helper",
    name: "热心助人",
    icon: "Heart",
    color: "#2563eb",
    priority: 80,
    system: false,
  },
  {
    slug: "regular",
    name: "常驻成员",
    icon: "CalendarCheck",
    color: "#d97706",
    priority: 70,
    system: false,
  },
  {
    slug: "admin",
    name: "管理员",
    icon: "ShieldCheck",
    color: "#e11d48",
    priority: 990,
    system: true,
  },
  {
    slug: "moderator",
    name: "版主",
    icon: "ShieldAlert",
    color: "#0d9488",
    priority: 900,
    system: true,
  },
] as const;

const TASK_TITLES: Record<string, string> = {
  profile: "完善个人资料",
  first_topic: "发布首个主题",
  check_today: "今日签到",
  save_today: "每日收藏",
  useful_answers: "热心解答",
  days_30: "坚持签到 30 天",
};

const LEVEL_ICONS = [
  "User",
  "Compass",
  "Flame",
  "Activity",
  "Award",
  "Users",
  "Bookmark",
  "ShieldCheck",
  "Trophy",
  "Star",
] as const;

const LEVEL_COLORS = [
  "#64748b",
  "#52525b",
  "#059669",
  "#0d9488",
  "#2563eb",
  "#4f46e5",
  "#7c3aed",
  "#d97706",
  "#ea580c",
  "#e11d48",
] as const;

const SETTINGS_SECTION_KEYS = [
  "site",
  "brand",
  "registration",
  "seed",
  "features",
  "community",
  "moderation",
  "seo",
  "privacy",
  "mail",
  "growth",
  "taskSeeds",
  "giveaways",
  "outbound",
  "moderators",
  "topicAuthor",
] as const;

const LEGAL_SLUGS = [
  "about",
  "cookies",
  "disclaimer",
  "dmca",
  "guidelines",
  "privacy",
  "terms",
] as const;

const MANDATORY_LEGAL_SLUGS = new Set(["terms", "privacy", "guidelines"]);

function loadSettingsContract(repoRoot: string): SettingsContract {
  const filePath = path.join(repoRoot, "contracts", "settings.json");
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as SettingsContract;
}

function extractMarkdownTitle(markdown: string, fallback: string): string {
  const firstHeading = markdown
    .split(/\r?\n/)
    .find((line) => line.trim().startsWith("# "));
  return firstHeading ? firstHeading.trim().replace(/^#\s+/, "") : fallback;
}

export async function runSeedWithClient(
  client: PoolClient,
  repoRoot: string = process.cwd(),
): Promise<SeedSummary> {
  const contract = loadSettingsContract(repoRoot);
  const summary: SeedSummary = {
    categories: 0,
    badges: 0,
    systemWallet: 0,
    levelRules: 0,
    taskDefinitions: 0,
    settings: 0,
    legalDocuments: 0,
  };

  // 1. 5 个默认分类
  for (const cat of DEFAULT_CATEGORIES) {
    const res = await client.query(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active')
       ON CONFLICT ("slug") DO NOTHING`,
      [cat.slug, cat.name, cat.description, cat.icon, cat.color, cat.position, cat.isQa],
    );
    summary.categories += res.rowCount ?? 0;
  }

  // 2. 默认徽章（含系统派生标识徽章）
  for (const badge of DEFAULT_BADGES) {
    const res = await client.query(
      `INSERT INTO "badges" ("slug", "name", "icon", "color", "priority", "system")
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT ("slug") DO NOTHING`,
      [badge.slug, badge.name, badge.icon, badge.color, badge.priority, badge.system],
    );
    summary.badges += res.rowCount ?? 0;
  }

  // 3. 系统发行钱包（单行部分唯一，允许负数余额）
  const walletRes = await client.query(
    `INSERT INTO "wallets" ("user_id", "balance", "frozen", "kind")
     VALUES (NULL, 0, 0, 'system')
     ON CONFLICT ("kind") WHERE "kind" = 'system' DO NOTHING`,
  );
  summary.systemWallet += walletRes.rowCount ?? 0;

  // 4. Lv.1–10 level_rules（revision=1）
  for (const lv of contract.growth.levels) {
    const icon = LEVEL_ICONS[lv.level - 1] ?? "Star";
    const color = LEVEL_COLORS[lv.level - 1] ?? "slate";
    const res = await client.query(
      `INSERT INTO "level_rules" ("revision", "level", "name", "min_xp", "benefits", "icon", "color")
       VALUES (1, $1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT ("revision", "level") DO NOTHING`,
      [lv.level, lv.name, String(lv.minXp), JSON.stringify(lv.benefits), icon, color],
    );
    summary.levelRules += res.rowCount ?? 0;
  }

  // 5. 6 条 task_definitions（revision=1）
  const badgeRows = await client.query<{ id: string; slug: string }>(
    `SELECT "id"::text, "slug" FROM "badges"`,
  );
  const badgeIdBySlug = new Map(badgeRows.rows.map((r) => [r.slug, r.id]));

  for (const task of contract.taskSeeds) {
    const badgeId = task.badgeSlug ? (badgeIdBySlug.get(task.badgeSlug) ?? null) : null;
    const title = TASK_TITLES[task.slug] ?? task.slug;
    const res = await client.query(
      `INSERT INTO "task_definitions"
         ("slug", "revision", "title", "period_type", "event", "target", "xp", "badge_id", "starts_at", "ends_at", "state")
       VALUES ($1, 1, $2, $3, $4, $5, $6, $7, '2026-01-01T00:00:00Z'::timestamptz, NULL, 'published')
       ON CONFLICT ("slug", "revision") DO NOTHING`,
      [task.slug, title, task.type, task.event, task.target, task.xp, badgeId],
    );
    summary.taskDefinitions += res.rowCount ?? 0;
  }

  // 6. 初始 settings（仅当 config_key 完全不存在任何记录时写入，绝不覆盖人工改动或已发布新版）
  for (const sectionKey of SETTINGS_SECTION_KEYS) {
    if (!(sectionKey in contract)) continue;
    const value = contract[sectionKey];
    const res = await client.query(
      `INSERT INTO "settings" ("config_key", "value", "state", "editor_id", "revision")
       SELECT $1::text, $2::jsonb, 'published', NULL, 1
       WHERE NOT EXISTS (
         SELECT 1 FROM "settings" WHERE "config_key" = $1::text
       )`,
      [sectionKey, JSON.stringify(value)],
    );
    summary.settings += res.rowCount ?? 0;
  }

  // 7. 7 对中英文法律文档草稿模板（status='draft', revision=1，不覆盖已有版本）
  for (const locale of ["zh-CN", "en"] as const) {
    for (const slug of LEGAL_SLUGS) {
      const filePath = path.join(repoRoot, "legal", locale, `${slug}.md`);
      if (!fs.existsSync(filePath)) {
        throw new Error(`[seed] 缺少法律模板文件: legal/${locale}/${slug}.md`);
      }
      const bodyMd = fs.readFileSync(filePath, "utf8");
      const title = extractMarkdownTitle(bodyMd, slug);
      const checksum = crypto.createHash("sha256").update(bodyMd, "utf8").digest("hex");
      const snapshot = {
        slug,
        locale,
        title,
        bodyMd,
      };
      const mandatory = MANDATORY_LEGAL_SLUGS.has(slug);
      const res = await client.query(
        `INSERT INTO "legal_documents"
           ("slug", "locale", "revision", "snapshot", "checksum", "status", "effective_at", "published_at", "mandatory")
         VALUES ($1, $2, 1, $3::jsonb, $4, 'draft', NULL, NULL, $5)
         ON CONFLICT ("slug", "locale", "revision") DO NOTHING`,
        [slug, locale, JSON.stringify(snapshot), checksum, mandatory],
      );
      summary.legalDocuments += res.rowCount ?? 0;
    }
  }

  return summary;
}

export async function runSeed(
  pool: Pool,
  repoRoot: string = process.cwd(),
): Promise<SeedSummary> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const summary = await runSeedWithClient(client, repoRoot);
    await client.query("COMMIT");
    return summary;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
