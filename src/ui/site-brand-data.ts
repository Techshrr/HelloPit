import { getAppPool } from "@/db/client";
import { evaluateRegistrationAvailability } from "@/modules/identity/registration-availability";
import { findUnresolvedLegalPlaceholders } from "@/modules/privacy/legal-admin";
import {
  PgSiteRepository,
  SiteSettingsService,
  loadDefaultSettings,
  projectPublicSiteConfig,
  type PublicSiteConfigDto,
} from "@/modules/site";

export interface SiteBrandViewModel {
  name: string;
  shortName: string;
  description: string;
  locale: string;
  timezone: string;
  isPublic: boolean;
  icp: string | null;
  policeRecord: string | null;
  brandVersion: number;
  logoUrl: string | null;
  darkLogoUrl: string | null;
  iconUrl: string | null;
  /** 中文已发布且无未解析占位符的关于页（/about）是否存在 */
  aboutPublished: boolean;
  /** 综合评估后的实时注册可用性（fail-closed） */
  registrationAvailable: boolean;
  config: PublicSiteConfigDto;
}

export interface SiteBrandExtras {
  aboutPublished?: boolean;
  registrationAvailable?: boolean;
}

export function withAssetVersion(url: string, version: number): string {
  const safeVersion = Number.isFinite(version) && version >= 0 ? Math.trunc(version) : 0;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}v=${safeVersion}`;
}

export function buildBrandViewModel(
  config: PublicSiteConfigDto,
  extras?: SiteBrandExtras,
): SiteBrandViewModel {
  const brandVersion = Math.max(0, config.revision);
  const logoUrl = config.brand.logoId
    ? withAssetVersion(`/api/uploads/${encodeURIComponent(config.brand.logoId)}`, brandVersion)
    : null;
  const darkLogoUrl = config.brand.darkLogoId
    ? withAssetVersion(`/api/uploads/${encodeURIComponent(config.brand.darkLogoId)}`, brandVersion)
    : null;
  const iconUrl = config.brand.iconId
    ? withAssetVersion(`/api/uploads/${encodeURIComponent(config.brand.iconId)}`, brandVersion)
    : withAssetVersion("/favicon.svg", brandVersion);

  return {
    name: config.site.name,
    shortName: config.site.shortName,
    description: config.site.description,
    locale: config.site.locale,
    timezone: config.site.timezone,
    isPublic: config.site.public,
    icp: config.site.icp,
    policeRecord: config.site.policeRecord,
    brandVersion,
    logoUrl,
    darkLogoUrl,
    iconUrl,
    aboutPublished: extras?.aboutPublished === true,
    registrationAvailable: extras?.registrationAvailable === true,
    config,
  };
}

export function getFallbackSiteBrand(): SiteBrandViewModel {
  const defaults = loadDefaultSettings();
  return buildBrandViewModel(projectPublicSiteConfig(defaults, 0), {
    aboutPublished: false,
    registrationAvailable: false,
  });
}

async function readAboutPublished(): Promise<boolean> {
  try {
    const pool = getAppPool();
    const res = await pool.query<{ snapshot: unknown }>(
      `SELECT "snapshot"
       FROM "legal_documents"
       WHERE "slug" = 'about'
         AND "locale" = 'zh-CN'
         AND "status" = 'published'
       ORDER BY "revision" DESC
       LIMIT 1`,
    );
    const snapshot = res.rows[0]?.snapshot;
    if (!snapshot || typeof snapshot !== "object") return false;
    const bodyMd = (snapshot as { bodyMd?: unknown }).bodyMd;
    if (typeof bodyMd !== "string" || bodyMd.trim().length === 0) return false;
    return findUnresolvedLegalPlaceholders(bodyMd).length === 0;
  } catch {
    return false;
  }
}

/**
 * 服务端读取公开站点品牌与公开导航所需状态。
 * - 优先从数据库读取已发布的站点配置、关于页发布态与注册可用性；
 * - 若数据库未配置、未连接或尚未迁移，优雅回退至 contracts/settings.json 默认值，注册严格 fail-closed 为 false。
 */
export async function getPublicSiteBrand(): Promise<SiteBrandViewModel> {
  if (!process.env.DATABASE_URL?.trim()) {
    return getFallbackSiteBrand();
  }

  try {
    const repo = new PgSiteRepository(getAppPool());
    const service = new SiteSettingsService(repo);
    const [config, aboutPublished, regAvailability] = await Promise.all([
      service.getPublicConfig(),
      readAboutPublished(),
      evaluateRegistrationAvailability().catch(() => ({ available: false })),
    ]);
    return buildBrandViewModel(config, {
      aboutPublished,
      registrationAvailable: regAvailability.available === true,
    });
  } catch {
    return getFallbackSiteBrand();
  }
}
