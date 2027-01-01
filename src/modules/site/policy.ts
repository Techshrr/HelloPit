import {
  SETTINGS_SECTION_SCHEMAS,
  type AllSettings,
  type BrandSection,
  type FeaturesSection,
  type ModerationSection,
  type SettingsSection,
  type SiteSection,
} from "@/contracts/settings";
import { AppError } from "@/lib/http/errors";

/**
 * 严禁在任何读接口/公开投影/审计 diff 中返回的敏感字段键名。
 */
const SECRET_KEY_PATTERN =
  /(secret|password|passwd|pwd|envelope|api[_-]?key|private[_-]?key|token|pepper|client[_-]?secret|master[_-]?key|index[_-]?key|search[_-]?key|credential|dsn|smtp[_-]?pass)/i;

export function isSensitiveSettingsKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

/**
 * 深度剥离任何疑似敏感键（纵深防御：即使脏数据写入 DB 也不泄漏给读接口）。
 */
export function stripSecretKeys<T>(input: T): T {
  if (Array.isArray(input)) {
    return input.map((item) => stripSecretKeys(item)) as unknown as T;
  }
  if (input && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (isSensitiveSettingsKey(k)) {
        continue;
      }
      out[k] = stripSecretKeys(v);
    }
    return out as T;
  }
  return input;
}

export interface SettingsDiffEntry {
  field: string;
  before: string;
  after: string;
}

function summarizeVal(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") return v.slice(0, 200);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v).slice(0, 200);
  } catch {
    return "[unserializable]";
  }
}

/**
 * 生成脱敏字段差异摘要预览（例如品牌改名、站名/简称变更）。
 */
export function buildSettingsDiff(
  before: unknown,
  after: unknown,
  prefix = "",
): SettingsDiffEntry[] {
  if (Object.is(before, after)) return [];
  const diffs: SettingsDiffEntry[] = [];

  if (
    before &&
    after &&
    typeof before === "object" &&
    typeof after === "object" &&
    !Array.isArray(before) &&
    !Array.isArray(after)
  ) {
    const beforeObj = before as Record<string, unknown>;
    const afterObj = after as Record<string, unknown>;
    const keys = new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]);
    for (const key of keys) {
      if (isSensitiveSettingsKey(key)) continue;
      const fieldPath = prefix ? `${prefix}.${key}` : key;
      const bVal = beforeObj[key];
      const aVal = afterObj[key];
      if (JSON.stringify(bVal) === JSON.stringify(aVal)) continue;
      diffs.push({
        field: fieldPath,
        before: summarizeVal(bVal),
        after: summarizeVal(aVal),
      });
    }
    return diffs.slice(0, 50);
  }

  diffs.push({
    field: prefix || "(value)",
    before: summarizeVal(before),
    after: summarizeVal(after),
  });
  return diffs;
}

/**
 * 校验并解析指定分区配置值（失败返回 null，供读取路径安全回退上一有效版本）。
 */
export function tryParseSectionValue<K extends SettingsSection>(
  section: K,
  raw: unknown,
): AllSettings[K] | null {
  const schema = SETTINGS_SECTION_SCHEMAS[section];
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  return parsed.data as AllSettings[K];
}

/**
 * 严格校验写入值；失败抛 400 VALIDATION_ERROR。
 */
export function validateSectionValue<K extends SettingsSection>(
  section: K,
  raw: unknown,
): AllSettings[K] {
  const schema = SETTINGS_SECTION_SCHEMAS[section];
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => ({
      path: i.path.join("."),
      message: i.message,
    }));
    throw new AppError("VALIDATION_ERROR", {
      message: `配置分区 ${section} 未通过校验`,
      details: { section, fields },
    });
  }
  return parsed.data as AllSettings[K];
}

/**
 * 审核/安全阈值取较严值（docs/02：配置解析失败回上个有效版本，安全限制取较严值）。
 * - 冷却时间、沙盒天数、所需赞数、最小举报折叠数、信任声誉、检查线取 max
 * - 每日回复上限取 min
 * - 审查触发阈值 reviewAbove / inspectFrom 取较严（更小值）
 */
export function applyStricterModerationThresholds(
  candidate: ModerationSection,
  baseline: ModerationSection,
): ModerationSection {
  const reviewAbove = Math.min(candidate.reviewAbove, baseline.reviewAbove);
  const inspectFrom = Math.min(candidate.inspectFrom, baseline.inspectFrom, reviewAbove);
  return {
    sandboxDays: Math.max(candidate.sandboxDays, baseline.sandboxDays),
    requiredLikes: Math.max(candidate.requiredLikes, baseline.requiredLikes),
    topicCooldownSeconds: Math.max(candidate.topicCooldownSeconds, baseline.topicCooldownSeconds),
    replyCooldownSeconds: Math.max(candidate.replyCooldownSeconds, baseline.replyCooldownSeconds),
    dailyReplies: Math.min(candidate.dailyReplies, baseline.dailyReplies),
    foldMinReports: Math.max(candidate.foldMinReports, baseline.foldMinReports),
    trustedReputation: Math.max(candidate.trustedReputation, baseline.trustedReputation),
    reviewAbove,
    inspectFrom,
  };
}

export interface PublicSiteConfigDto {
  site: Pick<
    SiteSection,
    "name" | "shortName" | "description" | "locale" | "timezone" | "public" | "icp" | "policeRecord"
  >;
  brand: BrandSection;
  registration: {
    enabled: boolean;
    mode: "open" | "hybrid" | "invite_only" | "closed";
  };
  features: Pick<
    FeaturesSection,
    | "google"
    | "github"
    | "oneTap"
    | "turnstile"
    | "growth"
    | "checkin"
    | "repair"
    | "tasks"
    | "rankings"
    | "giveaways"
    | "memberGiveaways"
    | "physicalPrizes"
    | "works"
    | "workSubmissions"
    | "workRuntime"
    | "workFeatured"
    | "workSampleGallery"
    | "workImageUpload"
  >;
  community: {
    topicsPerPage: number;
    repliesPerPage: number;
    maxTags: number;
    maxImageBytes: number;
  };
  outbound: {
    mode: "confirm";
    allowAutomaticRedirect: false;
  };
  seo: {
    markdown: boolean;
    feed: boolean;
  };
  revision: number;
}

/**
 * 公开非敏感配置投影：仅白名单暴露前台渲染必需字段，绝不包含 contactEmail 以外隐私或任何秘钥字段。
 */
export function projectPublicSiteConfig(
  settings: AllSettings,
  revision: number,
): PublicSiteConfigDto {
  return stripSecretKeys({
    site: {
      name: settings.site.name,
      shortName: settings.site.shortName,
      description: settings.site.description,
      locale: settings.site.locale,
      timezone: settings.site.timezone,
      public: settings.site.public,
      icp: settings.site.icp,
      policeRecord: settings.site.policeRecord,
    },
    brand: { ...settings.brand },
    registration: {
      enabled: settings.registration.enabled,
      mode: settings.registration.mode,
    },
    features: {
      google: settings.features.google,
      github: settings.features.github,
      oneTap: settings.features.oneTap,
      turnstile: settings.features.turnstile,
      growth: settings.features.growth,
      checkin: settings.features.checkin,
      repair: settings.features.repair,
      tasks: settings.features.tasks,
      rankings: settings.features.rankings,
      giveaways: settings.features.giveaways,
      memberGiveaways: settings.features.memberGiveaways,
      physicalPrizes: settings.features.physicalPrizes,
      works: settings.features.works,
      workSubmissions: settings.features.workSubmissions,
      workRuntime: settings.features.workRuntime,
      workFeatured: settings.features.workFeatured,
      workSampleGallery: settings.features.workSampleGallery,
      workImageUpload: settings.features.workImageUpload,
    },
    community: {
      topicsPerPage: settings.community.topicsPerPage,
      repliesPerPage: settings.community.repliesPerPage,
      maxTags: settings.community.maxTags,
      maxImageBytes: settings.community.maxImageBytes,
    },
    outbound: {
      mode: "confirm",
      allowAutomaticRedirect: false,
    },
    seo: {
      markdown: settings.seo.markdown,
      feed: settings.seo.feed,
    },
    revision,
  });
}
