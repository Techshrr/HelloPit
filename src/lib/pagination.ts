/**
 * 统一全站分页解析与状态判定工具。
 * - 非数字 / NaN / <= 0 / 小数均安全回退为 fallback（默认 1）
 * - 显式判定 totalPages 与 isOutOfRange（totalPages > 0 && page > totalPages）
 * - 生成保留筛选参数的 URL，确保刷新与浏览器前进后退状态一致
 */

const POSITIVE_INT_RE = /^[0-9]+$/;

export function firstSearchParam(
  raw: string | string[] | number | undefined | null,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "number") return Number.isFinite(raw) ? String(raw) : undefined;
  const val = Array.isArray(raw) ? raw[0] : raw;
  return typeof val === "string" ? val.trim() : undefined;
}

export function parsePageParam(
  raw: string | string[] | number | undefined | null,
  fallback = 1,
  max = 10_000,
): number {
  const safeFallback = Math.max(1, Math.min(max, Math.trunc(fallback)));
  const str = firstSearchParam(raw);
  if (!str || !POSITIVE_INT_RE.test(str)) {
    return safeFallback;
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 1) {
    return safeFallback;
  }
  return Math.min(max, num);
}

export function parsePageSizeParam(
  raw: string | string[] | number | undefined | null,
  fallback = 20,
  max = 100,
): number {
  const safeFallback = Math.max(1, Math.min(max, Math.trunc(fallback)));
  const str = firstSearchParam(raw);
  if (!str || !POSITIVE_INT_RE.test(str)) {
    return safeFallback;
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 1) {
    return safeFallback;
  }
  return Math.min(max, num);
}

export interface PaginationState {
  page: number;
  pageSize: number;
  total: number;
  /** 实际总页数：total === 0 时为 0，否则为 ceil(total / pageSize) */
  totalPages: number;
  /** 供分页控件展示的总页数，至少为 1 */
  displayTotalPages: number;
  /** 当前请求页码超过实际总页数（且存在至少 1 条数据） */
  isOutOfRange: boolean;
  hasPrev: boolean;
  hasNext: boolean;
}

export function resolvePaginationState(params: {
  page: number;
  pageSize: number;
  total: number;
}): PaginationState {
  const pageSize = Math.max(1, Math.trunc(params.pageSize));
  const total = Math.max(0, Math.trunc(params.total));
  const page = Math.max(1, Math.trunc(params.page));
  const totalPages = total > 0 ? Math.ceil(total / pageSize) : 0;
  const displayTotalPages = Math.max(1, totalPages);
  const isOutOfRange = totalPages > 0 && page > totalPages;
  return {
    page,
    pageSize,
    total,
    totalPages,
    displayTotalPages,
    isOutOfRange,
    hasPrev: page > 1 && totalPages > 0,
    hasNext: totalPages > 0 && page < totalPages,
  };
}

export function buildPaginationHref(
  basePath: string,
  targetPage: number,
  query?: Record<string, string | number | undefined | null>,
  pageParamName = "page",
): string {
  const params = new URLSearchParams();
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === "" || key === pageParamName) {
        continue;
      }
      params.set(key, String(value));
    }
  }
  if (targetPage > 1) {
    params.set(pageParamName, String(Math.trunc(targetPage)));
  }
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}
