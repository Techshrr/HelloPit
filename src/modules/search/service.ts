import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { logger } from "@/lib/logger";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";
import {
  buildMeiliFilters,
  createHttpMeiliSearchAdapter,
  getMeiliConfig,
  isMeiliCircuitOpen,
  MeiliTimeoutError,
  recordMeiliFailure,
  recordMeiliSuccess,
  withHardTimeout,
} from "./meili";
import { fetchVerifiedPublicTopicsByIds, searchTopicsInPg } from "./pg-fallback";
import {
  MEILI_DEFAULT_TIMEOUT_MS,
  SEARCH_PAGE_SIZE,
  SEARCH_QUERY_MAX_LEN,
  SEARCH_QUERY_MIN_LEN,
  type SearchFilterInput,
  type SearchResultItem,
  type SearchServiceOptions,
  type SearchTopicsResult,
} from "./types";

/**
 * 校验并归一化搜索关键词（1–80 字）。
 */
export function normalizeSearchQuery(raw: string): string {
  const trimmed = raw.trim();
  const len = [...trimmed].length;
  if (len < SEARCH_QUERY_MIN_LEN) {
    throw new AppError("VALIDATION_ERROR", {
      message: "请输入至少 1 个字符的搜索关键词",
      details: { field: "q" },
    });
  }
  if (len > SEARCH_QUERY_MAX_LEN) {
    throw new AppError("VALIDATION_ERROR", {
      message: `搜索关键词最多 ${SEARCH_QUERY_MAX_LEN} 个字符`,
      details: { field: "q", maxLength: SEARCH_QUERY_MAX_LEN },
    });
  }
  return trimmed;
}

async function resolveSiteFlags(
  options: SearchServiceOptions,
): Promise<{ sitePublic: boolean; meiliEnabledBySetting: boolean }> {
  if (options.sitePublicOverride !== undefined && options.disableMeili !== undefined) {
    return {
      sitePublic: options.sitePublicOverride,
      meiliEnabledBySetting: !options.disableMeili,
    };
  }
  try {
    const pool = options.pool ?? getAppPool();
    const service = new SiteSettingsService(new PgSiteRepository(pool));
    const [site, features] = await Promise.all([
      service.getEffectiveSection("site"),
      service.getEffectiveSection("features"),
    ]);
    return {
      sitePublic: options.sitePublicOverride ?? site.values.public,
      meiliEnabledBySetting: options.disableMeili ? false : features.values.meilisearch,
    };
  } catch {
    return {
      sitePublic: options.sitePublicOverride ?? true,
      meiliEnabledBySetting: !options.disableMeili,
    };
  }
}

/**
 * 站内公开主题检索主入口（M6-01）：
 * 1. `site.public = false` 时绝不返回任何公开主题。
 * 2. 优先走 Meilisearch（250ms 硬超时 + 断路器）。
 * 3. **防泄漏核心**：Meili 仅取候选 ID，每次返回前均回 PG 实时核验 `PublicTopic` 可见性；
 *    若索引滞后命中隐藏主题，彻底丢弃并向后补足本页，且绝不输出未复核的估算总数。
 * 4. Meili 关闭/未配置/超时/异常/断路时，自动降级 PG 参数化 ILIKE + `pg_trgm`（带 `statement_timeout`），
 *    返回 `degraded: true`。
 */
export async function searchTopics(
  input: SearchFilterInput,
  options: SearchServiceOptions = {},
): Promise<SearchTopicsResult> {
  const q = normalizeSearchQuery(input.q);
  const page = Math.max(1, Math.trunc(input.page ?? 1));
  const pageSize = SEARCH_PAGE_SIZE;
  const pool = options.pool ?? getAppPool();

  const { sitePublic, meiliEnabledBySetting } = await resolveSiteFlags(options);
  if (!sitePublic) {
    return {
      items: [],
      page,
      pageSize,
      hasMore: false,
      total: 0,
      engine: "site_private",
      degraded: false,
    };
  }

  let degradeReason: SearchTopicsResult["degradeReason"] | undefined;
  const cfg = getMeiliConfig();
  const timeoutMs = options.timeoutMs ?? MEILI_DEFAULT_TIMEOUT_MS;

  const adapter =
    options.meiliAdapter !== undefined
      ? options.meiliAdapter
      : cfg.url
        ? createHttpMeiliSearchAdapter({
            host: cfg.url,
            apiKey: cfg.searchKey,
            indexName: options.indexName ?? cfg.indexName,
          })
        : null;

  if (!meiliEnabledBySetting || options.disableMeili) {
    degradeReason = "disabled";
  } else if (!adapter) {
    degradeReason = "unconfigured";
  } else if (!options.bypassCircuitBreaker && isMeiliCircuitOpen()) {
    degradeReason = "circuit_open";
  } else {
    try {
      const filters = buildMeiliFilters({
        category: input.category,
        tag: input.tag,
        author: input.author,
      });

      const targetStart = (page - 1) * pageSize;
      const targetNeed = targetStart + pageSize + 1; // 多取 1 条判定 hasMore
      const verifiedItems: SearchResultItem[] = [];
      let meiliOffset = 0;
      const batchLimit = Math.max(pageSize + 10, 50);
      let exhausted = false;
      let rounds = 0;
      const maxRounds = 5;

      // 循环拉取候选并逐批回表核验可见性，直到凑齐当前页 + hasMore 哨兵或候选耗尽
      while (verifiedItems.length < targetNeed && !exhausted && rounds < maxRounds) {
        rounds += 1;
        const candidateRes = await withHardTimeout(
          adapter.searchTopicIds({
            query: q,
            filter: filters,
            offset: meiliOffset,
            limit: batchLimit,
            timeoutMs,
          }),
          timeoutMs,
        );

        if (candidateRes.ids.length === 0) {
          exhausted = true;
          break;
        }

        const verifiedBatch = await fetchVerifiedPublicTopicsByIds({
          pool,
          candidateIds: candidateRes.ids,
          query: q,
          category: input.category,
          tag: input.tag,
          author: input.author,
        });
        verifiedItems.push(...verifiedBatch);

        meiliOffset += candidateRes.ids.length;
        if (candidateRes.ids.length < batchLimit) {
          exhausted = true;
        }
      }

      if (!options.bypassCircuitBreaker) {
        recordMeiliSuccess();
      }

      const pageItems = verifiedItems.slice(targetStart, targetStart + pageSize);
      const hasMore = verifiedItems.length > targetStart + pageSize || !exhausted;

      // 铁律：不返回未经 PG 全量复核的 Meilisearch estimatedTotalHits
      return {
        items: pageItems,
        page,
        pageSize,
        hasMore,
        total: null,
        engine: "meilisearch",
        degraded: false,
      };
    } catch (err) {
      if (!options.bypassCircuitBreaker) {
        recordMeiliFailure();
      }
      degradeReason = err instanceof MeiliTimeoutError ? "timeout" : "error";
      logger.warn("search.meili_fallback", {
        reason: degradeReason,
        errorName: err instanceof Error ? err.name : "Unknown",
      });
    }
  }

  // 自动降级 PG 参数化 ILIKE + pg_trgm
  const pgResult = await searchTopicsInPg({
    pool,
    query: q,
    category: input.category,
    tag: input.tag,
    author: input.author,
    page,
    pageSize,
    statementTimeoutMs: options.statementTimeoutMs,
  });

  return {
    items: pgResult.items,
    page,
    pageSize,
    hasMore: pgResult.hasMore,
    total: pgResult.total,
    engine: "pg_fallback",
    degraded: true,
    degradeReason,
  };
}
