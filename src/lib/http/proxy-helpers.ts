/**
 * proxy.ts 使用的纯辅助函数（无 Node 专属依赖，便于单元测试与 Edge/Node 双兼容）。
 */

const MAINTENANCE_BYPASS_EXACT = new Set([
  "/api/healthz",
  "/api/readyz",
  "/maintenance",
  "/admin/upgrade",
  "/api/admin/upgrade",
]);

const MAINTENANCE_BYPASS_PREFIXES = [
  "/admin/upgrade/",
  "/api/admin/upgrade/",
  "/api/internal/",
];

export function isMaintenanceBypassPath(pathname: string): boolean {
  if (MAINTENANCE_BYPASS_EXACT.has(pathname)) return true;
  return MAINTENANCE_BYPASS_PREFIXES.some((prefix) =>
    pathname.startsWith(prefix),
  );
}

interface MediaRange {
  type: string;
  q: number;
  index: number;
}

function parseAcceptHeader(accept: string): MediaRange[] {
  return accept
    .split(",")
    .map((part, index) => {
      const segments = part.split(";").map((s) => s.trim());
      const type = (segments[0] ?? "").toLowerCase();
      let q = 1;
      for (let i = 1; i < segments.length; i += 1) {
        const seg = segments[i] ?? "";
        if (seg.toLowerCase().startsWith("q=")) {
          const parsed = Number.parseFloat(seg.slice(2));
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
            q = parsed;
          } else {
            q = 0;
          }
        }
      }
      return { type, q, index };
    })
    .filter((entry) => entry.type.length > 0);
}

function isWildcardMediaType(type: string): boolean {
  return type === "*/*" || type.endsWith("/*");
}

/**
 * 判断客户端是否首选 text/markdown：
 * - 必须是显式 text/markdown（非通配符匹配）且 q > 0（重复项取最大 q 与最早出现索引）；
 * - 在所有显式非通配类型中 q 最高；若与其它显式类型同权，text/markdown 必须排在更前位置。
 */
export function prefersMarkdown(acceptHeader: string | null): boolean {
  if (!acceptHeader) return false;
  const ranges = parseAcceptHeader(acceptHeader).filter(
    (r) => !isWildcardMediaType(r.type),
  );
  if (ranges.length === 0) return false;

  const byType = new Map<string, { q: number; index: number }>();
  for (const r of ranges) {
    const prev = byType.get(r.type);
    if (
      !prev ||
      r.q > prev.q ||
      (r.q === prev.q && r.index < prev.index)
    ) {
      byType.set(r.type, { q: r.q, index: r.index });
    }
  }

  const md = byType.get("text/markdown");
  if (!md || md.q <= 0) return false;

  for (const [type, other] of byType.entries()) {
    if (type === "text/markdown") continue;
    if (other.q > md.q) return false;
    if (other.q === md.q && other.index < md.index) return false;
  }
  return true;
}

export function isRscRequest(
  headers: Headers,
  searchParams: URLSearchParams,
): boolean {
  if (headers.get("rsc") === "1") return true;
  if (headers.has("next-router-state-tree")) return true;
  if (headers.has("next-router-prefetch")) return true;
  if (headers.has("next-router-segment-prefetch")) return true;
  const secPurpose = headers.get("sec-purpose")?.toLowerCase() ?? "";
  if (secPurpose.includes("prefetch")) return true;
  const purpose = headers.get("purpose")?.toLowerCase() ?? "";
  if (purpose.includes("prefetch")) return true;
  if (searchParams.has("_rsc")) return true;
  return false;
}

export interface TopicMarkdownRewrite {
  rewritePath: string;
  varyAccept: boolean;
}

const TOPIC_MD_SUFFIX_RE = /^\/t\/([A-Za-z0-9_-]{1,64})\.md$/;
const TOPIC_HTML_RE = /^\/t\/([A-Za-z0-9_-]{1,64})$/;

/**
 * 判断是否需要将 /t/{id}.md 或带 Accept: text/markdown 的 /t/{id} 重写到 /api/topics/{id}/md。
 */
export function resolveTopicMarkdownNegotiation(params: {
  method: string;
  pathname: string;
  headers: Headers;
  searchParams: URLSearchParams;
}): { rewritePath: string | null; appendVaryAccept: boolean } {
  const method = params.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return { rewritePath: null, appendVaryAccept: false };
  }

  const mdMatch = TOPIC_MD_SUFFIX_RE.exec(params.pathname);
  if (mdMatch && mdMatch[1]) {
    return {
      rewritePath: `/api/topics/${mdMatch[1]}/md`,
      appendVaryAccept: true,
    };
  }

  const htmlMatch = TOPIC_HTML_RE.exec(params.pathname);
  if (htmlMatch && htmlMatch[1]) {
    const rsc = isRscRequest(params.headers, params.searchParams);
    if (!rsc && prefersMarkdown(params.headers.get("accept"))) {
      return {
        rewritePath: `/api/topics/${htmlMatch[1]}/md`,
        appendVaryAccept: true,
      };
    }
    return {
      rewritePath: null,
      appendVaryAccept: true,
    };
  }

  return { rewritePath: null, appendVaryAccept: false };
}

export function appendVaryHeader(headers: Headers, value: string): void {
  const existing = headers.get("vary");
  if (!existing) {
    headers.set("Vary", value);
    return;
  }
  const tokens = existing
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (!tokens.includes(value.toLowerCase())) {
    headers.set("Vary", `${existing}, ${value}`);
  }
}
