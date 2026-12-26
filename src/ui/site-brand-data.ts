import { getAppPool } from "@/db/client";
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
  config: PublicSiteConfigDto;
}

export function withAssetVersion(url: string, version: number): string {
  const safeVersion = Number.isFinite(version) && version >= 0 ? Math.trunc(version) : 0;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}v=${safeVersion}`;
}

export function buildBrandViewModel(config: PublicSiteConfigDto): SiteBrandViewModel {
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
    config,
  };
}

export function getFallbackSiteBrand(): SiteBrandViewModel {
  const defaults = loadDefaultSettings();
  return buildBrandViewModel(projectPublicSiteConfig(defaults, 0));
}

/**
 * 服务端读取公开站点品牌信息。
 * - 优先从数据库读取已发布的站点配置；
 * - 若数据库未配置、未连接或尚未迁移，优雅回退至 contracts/settings.json 默认值，不阻断页面渲染。
 */
export async function getPublicSiteBrand(): Promise<SiteBrandViewModel> {
  if (!process.env.DATABASE_URL?.trim()) {
    return getFallbackSiteBrand();
  }

  try {
    const repo = new PgSiteRepository(getAppPool());
    const service = new SiteSettingsService(repo);
    const config = await service.getPublicConfig();
    return buildBrandViewModel(config);
  } catch {
    return getFallbackSiteBrand();
  }
}
