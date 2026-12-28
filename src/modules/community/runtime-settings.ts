import type { AllSettings, SettingsSection } from "@/contracts/settings";
import { getAppPool } from "@/db/client";
import { logger } from "@/lib/logger";
import { getDefaultSection } from "@/modules/site/defaults";
import { PgSiteRepository } from "@/modules/site/repository";
import { SiteSettingsService } from "@/modules/site/service";

const DEFAULT_CACHE_TTL_MS = 5_000;

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

const sectionCache = new Map<SettingsSection, CacheEntry<unknown>>();

function createService(): SiteSettingsService {
  return new SiteSettingsService(new PgSiteRepository(getAppPool()));
}

/**
 * 读取指定配置分区的当前生效值（带短 TTL 内存缓存，异常时安全回退冻结默认值）。
 * 禁止在需要实时一致性的写保护路径（如 giveaways 开关）跳过最新库校验时，传 `{ bypassCache: true }`。
 */
export async function getEffectiveRuntimeSection<K extends SettingsSection>(
  section: K,
  options: { bypassCache?: boolean; ttlMs?: number } = {},
): Promise<AllSettings[K]> {
  const nowMs = Date.now();
  if (!options.bypassCache) {
    const hit = sectionCache.get(section);
    if (hit && hit.expiresAtMs > nowMs) {
      return hit.value as AllSettings[K];
    }
  }

  try {
    const effective = await createService().getEffectiveSection(section);
    const ttl = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
    sectionCache.set(section, {
      value: effective.values,
      expiresAtMs: nowMs + ttl,
    });
    return effective.values;
  } catch (err) {
    logger.warn("community.runtime_settings_fallback", {
      section,
      error: err instanceof Error ? err.message : String(err),
    });
    return getDefaultSection(section) as AllSettings[K];
  }
}

/**
 * 清理运行时配置内存缓存（供测试或配置发布回调使用）。
 */
export function clearRuntimeSettingsCache(section?: SettingsSection): void {
  if (section) {
    sectionCache.delete(section);
    return;
  }
  sectionCache.clear();
}

/**
 * 事务内直读已发布 `settings.features`（绝不走缓存，用于抽奖开关与灾备冻结强拦截）。
 */
export async function readPublishedFeaturesInTx(
  queryable: { query: <R = Record<string, unknown>>(text: string, values?: unknown[]) => Promise<{ rows: R[] }> },
): Promise<AllSettings["features"]> {
  const fallback = getDefaultSection("features") as AllSettings["features"];
  const res = await queryable.query<{ value: unknown }>(
    `SELECT "value"
     FROM "settings"
     WHERE "config_key" = 'features' AND "state" = 'published'
     ORDER BY "revision" DESC
     LIMIT 1`,
  );
  const raw = res.rows[0]?.value;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fallback;
  }
  return {
    ...fallback,
    ...(raw as Partial<AllSettings["features"]>),
  };
}
