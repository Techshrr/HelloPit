/**
 * proxy.ts 使用的纯辅助函数（无 Node 专属依赖，便于单元测试与 Edge/Node 双兼容）。
 */

const MAINTENANCE_BYPASS_EXACT = new Set([
  "/api/healthz",
  "/api/readyz",
  "/maintenance",
  "/admin/upgrade",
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
}

function parseAcceptHeader(accept: string): MediaRange[] {
  return accept
    .split(",")
    .map((part) => {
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
      return { type, q };
    })
    .filter((entry) => entry.type.length > 0);
}

/**
 * 判断客户端是否首选 text/markdown（q > 0，非通配符匹配，且不低于 text/html 等显式类型）。
 */
export function prefersMarkdown(acceptHeader: string | null): boolean {
  if (!acceptHeader) return false;
  const ranges = parseAcceptHeader(acceptHeader);
  const md = ranges.find((r) => r.type === "text/markdown");
  if (!md || md.q <= 0) return false;

  const html = ranges.find((r) => r.type === "text/html");
  const xhtml = ranges.find((r) => r.type === "application/xhtml+xml");
  const maxHtmlQ = Math.max(html?.q ?? 0, xhtml?.q ?? 0);

  return md.q >= maxHtmlQ;
}

export function isRscRequest(headers: Headers, searchParams: URLSearchParams): boolean {
  if (headers.get("rsc") === "1") return true;
  if (headers.has("next-router-state-tree")) return true;
  if (headers.has("next-router-prefetch")) return true;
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
