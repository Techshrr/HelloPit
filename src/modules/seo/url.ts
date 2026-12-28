/**
 * SEO 规范 URL、canonical 归一化与 robots 策略辅助函数（docs/09）。
 */

export function resolveSiteOrigin(appUrlOverride?: string): string {
  const raw = (appUrlOverride ?? process.env.APP_URL ?? "http://127.0.0.1:3000").trim();
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "http://127.0.0.1:3000";
    }
    return parsed.origin;
  } catch {
    return "http://127.0.0.1:3000";
  }
}

/**
 * 构建自引用规范 URL：
 * - page=1（或缺失/无效）自动归一，移除 `page` 参数
 * - 真实 page > 1 保留在 canonical 中（docs/09）
 * - 自动忽略跟踪/噪声参数，仅保留显式传入的 params
 */
export function buildCanonicalUrl(
  origin: string,
  pathname: string,
  options?: {
    page?: number;
    extraParams?: Record<string, string | undefined>;
  },
): string {
  const safePath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const url = new URL(safePath, origin);

  if (options?.extraParams) {
    const keys = Object.keys(options.extraParams).sort();
    for (const k of keys) {
      const v = options.extraParams[k];
      if (v !== undefined && v !== "") {
        url.searchParams.set(k, v);
      }
    }
  }

  const page = options?.page;
  if (page !== undefined && Number.isInteger(page) && page > 1) {
    url.searchParams.set("page", String(page));
  } else {
    url.searchParams.delete("page");
  }

  return url.toString();
}

/**
 * 判定列表/详情视图是否应当标记 noindex：
 * - sort（非默认 active）
 * - only_op=1
 * - 站内搜索页
 */
export function shouldNoIndexView(params: {
  sort?: string;
  onlyOp?: boolean;
  isSearch?: boolean;
  sitePublic?: boolean;
}): boolean {
  if (params.sitePublic === false) return true;
  if (params.isSearch) return true;
  if (params.onlyOp) return true;
  if (params.sort && params.sort !== "active") return true;
  return false;
}

/**
 * 构建分页 prev/next 链接。
 */
export function buildPaginationLinks(params: {
  origin: string;
  pathname: string;
  page: number;
  totalPages: number;
  extraParams?: Record<string, string | undefined>;
}): { prev: string | null; next: string | null } {
  const prev =
    params.page > 1
      ? buildCanonicalUrl(params.origin, params.pathname, {
          page: params.page - 1,
          extraParams: params.extraParams,
        })
      : null;
  const next =
    params.page < params.totalPages
      ? buildCanonicalUrl(params.origin, params.pathname, {
          page: params.page + 1,
          extraParams: params.extraParams,
        })
      : null;
  return { prev, next };
}
