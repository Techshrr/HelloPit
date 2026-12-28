import type { Pool } from "pg";

export const SEARCH_PAGE_SIZE = 35;
export const SEARCH_QUERY_MIN_LEN = 1;
export const SEARCH_QUERY_MAX_LEN = 80;
export const MEILI_DEFAULT_TIMEOUT_MS = 250;
export const PG_SEARCH_STATEMENT_TIMEOUT_MS = 1500;
export const DEFAULT_MEILI_INDEX_NAME = "topics";

/**
 * 写入 Meilisearch 的公开主题文档结构。
 * 铁律：只保存公开可见主题的公开字段，绝不包含隐藏/待审/删除内容、邮箱或私有字段。
 */
export interface MeiliTopicDocument {
  id: string;
  title: string;
  bodyText: string;
  categorySlug: string;
  categoryName: string;
  tagSlugs: string[];
  tagNames: string[];
  authorUsername: string;
  authorDisplayName: string;
  publishedAtMs: number;
  updatedAtMs: number;
  version: number;
}

export interface SearchFilterInput {
  q: string;
  category?: string;
  tag?: string;
  author?: string;
  page?: number;
}

export interface SearchResultCategory {
  id: string;
  slug: string;
  name: string;
  color: string;
  isQa: boolean;
}

export interface SearchResultAuthor {
  id: string;
  username: string;
  displayName: string;
}

export interface SearchResultTag {
  id: string;
  slug: string;
  name: string;
}

/**
 * 经 PG 实时回表复核后的公开搜索结果条目。
 */
export interface SearchResultItem {
  id: string;
  title: string;
  snippet: string;
  category: SearchResultCategory;
  author: SearchResultAuthor;
  tags: SearchResultTag[];
  publishedAt: string;
  updatedAt: string;
  replyCount: number;
  featured: boolean;
  locked: boolean;
  isQa: boolean;
  solved: boolean;
}

export type SearchEngine = "meilisearch" | "pg_fallback" | "site_private";

export interface SearchTopicsResult {
  items: SearchResultItem[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  /**
   * 仅当来源为精确 PG 实时查询时返回 total；
   * 走 Meilisearch 时若存在索引滞后风险，绝不返回未复核的 estimatedTotalHits，设为 null。
   */
  total: number | null;
  engine: SearchEngine;
  degraded: boolean;
  degradeReason?: "disabled" | "unconfigured" | "timeout" | "error" | "circuit_open";
}

export interface MeiliSearchCandidateResponse {
  ids: string[];
  estimatedTotalHits: number;
}

/**
 * 可注入的 Meilisearch 搜索接口（便于单元测试验证 250ms 超时与滞后隐藏主题零泄漏）。
 */
export interface MeiliSearchAdapter {
  searchTopicIds(params: {
    query: string;
    filter: string[];
    offset: number;
    limit: number;
    timeoutMs: number;
  }): Promise<MeiliSearchCandidateResponse>;
}

export interface SearchServiceOptions {
  pool?: Pool;
  meiliAdapter?: MeiliSearchAdapter | null;
  timeoutMs?: number;
  statementTimeoutMs?: number;
  /** 测试覆盖：强制关闭 Meilisearch */
  disableMeili?: boolean;
  /** 测试覆盖：跳过断路器状态 */
  bypassCircuitBreaker?: boolean;
  /** 测试覆盖：站点是否公开 */
  sitePublicOverride?: boolean;
  /** 测试覆盖：索引名 */
  indexName?: string;
}
