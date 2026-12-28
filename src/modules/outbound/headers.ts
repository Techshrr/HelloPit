/**
 * /jump 独立外链跳转页与 /jump/[ref]/continue 严格安全响应头（docs/19）。
 * - 禁缓存、禁 Referer、禁爬虫索引、禁 iframe 嵌入、禁第三方资源
 * - 不限制 form-action 以确保浏览器完成同源 POST -> 303 外跳链
 */
export const OUTBOUND_CSP =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";

export const OUTBOUND_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": OUTBOUND_CSP,
});

export function applyOutboundSecurityHeaders(headers: Headers): void {
  for (const [k, v] of Object.entries(OUTBOUND_SECURITY_HEADERS)) {
    headers.set(k, v);
  }
}
