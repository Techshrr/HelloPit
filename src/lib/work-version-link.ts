const DECIMAL_ID_RE = /^[1-9][0-9]*$/;

export interface WorkVersionLinkItem {
  id: string;
  label: string;
}

export interface BuildWorkVersionHrefTarget {
  versionId?: string | number | null;
  label?: string | null;
  anchor?: string | null;
}

export interface ResolveWorkVersionQuery {
  versionId?: string | null;
  version?: string | null;
  currentVersionId?: string | null;
}

export type WorkVersionResolution<T extends WorkVersionLinkItem = WorkVersionLinkItem> =
  | { status: "default"; version: T | null }
  | { status: "matched"; version: T; matchedBy: "versionId" | "label" | "legacyId" }
  | { status: "ambiguous"; raw: string; candidates: T[] }
  | { status: "unavailable"; raw: string; reason: "not_found" | "invalid_id" };

function normalizeParam(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeAnchor(anchor: string | null | undefined): string | null {
  if (typeof anchor !== "string") return null;
  const trimmed = anchor.trim().replace(/^#+/, "");
  if (!trimmed) return null;
  return trimmed;
}

/**
 * 统一构造作品版本链接：
 * - 新链接优先并统一使用 `?versionId=<id>`（避免与纯数字 label 发生歧义）
 * - 仅在未提供 versionId 且显式提供 label 时回退 `?version=<label>`
 * - 若包含 anchor，保留 `#<anchor>`
 */
export function buildWorkVersionHref(
  topicId: string | number,
  target: BuildWorkVersionHrefTarget = {},
): string {
  const basePath = `/t/${encodeURIComponent(String(topicId).trim())}`;
  const params = new URLSearchParams();
  const versionId = normalizeParam(target.versionId);
  const label = normalizeParam(target.label);

  if (versionId) {
    params.set("versionId", versionId);
  } else if (label) {
    params.set("version", label);
  }

  const query = params.toString();
  const anchor = normalizeAnchor(target.anchor);
  return `${basePath}${query ? `?${query}` : ""}${anchor ? `#${anchor}` : ""}`;
}

/**
 * 在当前查看者有权查看的版本列表中解析请求的目标版本：
 * 1. `versionId` 优先级最高，严格按 ID 精确匹配；未找到或非法一律返回 `unavailable`，不回退 current。
 * 2. 兼容旧格式 `?version=<label|id>`：
 *    - 若同时命中某个版本的 `label` 和另一个版本的纯数字 `id`（或命中多条候选），返回 `ambiguous`，严禁静默猜测；
 *    - 仅命中唯一版本时返回 `matched`；
 *    - 未命中则返回 `unavailable`。
 * 3. 未指定任何参数时返回 `default`（优先 `currentVersionId`，否则列表首项或 null）。
 */
export function resolveRequestedWorkVersion<T extends WorkVersionLinkItem>(
  versions: readonly T[],
  query: ResolveWorkVersionQuery = {},
): WorkVersionResolution<T> {
  const versionId = normalizeParam(query.versionId);
  if (versionId !== null) {
    if (!DECIMAL_ID_RE.test(versionId)) {
      return { status: "unavailable", raw: versionId, reason: "invalid_id" };
    }
    const found = versions.find((v) => v.id === versionId);
    if (!found) {
      return { status: "unavailable", raw: versionId, reason: "not_found" };
    }
    return { status: "matched", version: found, matchedBy: "versionId" };
  }

  const legacyVersion = normalizeParam(query.version);
  if (legacyVersion !== null) {
    const byLabel = versions.filter((v) => v.label === legacyVersion);
    const byId = DECIMAL_ID_RE.test(legacyVersion)
      ? versions.filter((v) => v.id === legacyVersion)
      : [];

    const uniqueById = new Map<string, T>();
    for (const item of byLabel) {
      uniqueById.set(item.id, item);
    }
    for (const item of byId) {
      uniqueById.set(item.id, item);
    }

    const candidates = Array.from(uniqueById.values());
    if (candidates.length > 1) {
      return { status: "ambiguous", raw: legacyVersion, candidates };
    }
    if (candidates.length === 1) {
      const only = candidates[0]!;
      return {
        status: "matched",
        version: only,
        matchedBy: byLabel.some((v) => v.id === only.id) ? "label" : "legacyId",
      };
    }
    return { status: "unavailable", raw: legacyVersion, reason: "not_found" };
  }

  const currentId = normalizeParam(query.currentVersionId);
  const current = currentId ? versions.find((v) => v.id === currentId) ?? null : null;
  return { status: "default", version: current ?? versions[0] ?? null };
}
