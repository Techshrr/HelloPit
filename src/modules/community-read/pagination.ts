import { getEffectiveRuntimeSection } from "@/modules/community/runtime-settings";
import type { PageParseResult, TopicSort } from "./types";

export const TOPIC_PAGE_SIZE = 35;
export const COMMENT_PAGE_SIZE = 30;
export const MAX_GLOBAL_PINS = 3;
export const MAX_CATEGORY_PINS = 3;
export const HOT_COMMENT_THRESHOLD = 5;
export const HOT_COMMENT_LIMIT = 3;
export const MAX_PAGE_NUMBER = 10_000;

/**
 * 读取社区分页与置顶动态配置（settings.community，缺省回退冻结常量）。
 */
export async function getCommunityReadLimits() {
  const cfg = await getEffectiveRuntimeSection("community");
  return {
    topicsPerPage: cfg.topicsPerPage ?? TOPIC_PAGE_SIZE,
    repliesPerPage: cfg.repliesPerPage ?? COMMENT_PAGE_SIZE,
    maxTags: cfg.maxTags ?? 3,
    hotThreshold: cfg.hotThreshold ?? HOT_COMMENT_THRESHOLD,
    hotLimit: cfg.hotLimit ?? HOT_COMMENT_LIMIT,
    maxPinCount: cfg.maxPinCount ?? MAX_CATEGORY_PINS,
    maxImageBytes: cfg.maxImageBytes ?? 5 * 1024 * 1024,
  };
}

/**
 * 严格解析列表/详情页的 page 查询参数：
 * - 缺省（undefined / 空）返回 1
 * - 仅接受纯十进制正整数 [1, 10000]（无前导符号、无小数、无字母）
 * - 非法值返回 ok: false（调用方应返 400）
 */
export function parseStrictPageParam(
  raw: string | string[] | undefined,
): PageParseResult {
  if (raw === undefined) return { ok: true, page: 1 };
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (val === undefined || val === "") return { ok: true, page: 1 };
  if (!/^[1-9][0-9]*$/.test(val.trim())) {
    return { ok: false, reason: "invalid" };
  }
  const num = Number.parseInt(val.trim(), 10);
  if (!Number.isSafeInteger(num) || num < 1 || num > MAX_PAGE_NUMBER) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, page: num };
}

export function normalizeTopicSort(
  raw: string | string[] | undefined,
): TopicSort {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (val === "latest" || val === "hot" || val === "featured") {
    return val;
  }
  return "active";
}

export function floorToPage(floor: number, pageSize = COMMENT_PAGE_SIZE): number {
  if (!Number.isFinite(floor) || floor < 1) return 1;
  return Math.floor((Math.trunc(floor) - 1) / pageSize) + 1;
}

export function pageFloorRange(
  page: number,
  pageSize = COMMENT_PAGE_SIZE,
): { start: number; end: number } {
  const safePage = Math.max(1, Math.trunc(page));
  return {
    start: pageSize * (safePage - 1) + 1,
    end: pageSize * safePage,
  };
}

/**
 * 合并全站置顶（≤3）与分区置顶（≤3）并按 ID 去重。
 */
export function mergePinnedIds(
  globalPinIds: readonly string[],
  categoryPinIds: readonly string[],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of globalPinIds.slice(0, MAX_GLOBAL_PINS)) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  for (const id of categoryPinIds.slice(0, MAX_CATEGORY_PINS)) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}
