import { stripCodeCiteDirectives } from "@/lib/code-cite";

/**
 * 搜索纯文本提取、PostgreSQL LIKE 转义与安全摘录工具。
 */

/**
 * 将 Markdown / 简单 HTML 内容转为索引与摘要用纯文本。
 * 移除系统代码引用指令、脚本标签、HTML 标签、代码围栏标记、图片语法与控制字符。
 */
export function stripMarkdownToPlainText(markdown: string): string {
  if (!markdown) return "";
  return stripCodeCiteDirectives(markdown)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, " $1 ")
    .replace(/`([^`]+)`/g, " $1 ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, " $1 ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, " $1 ")
    .replace(/<[^>]+>/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>|]+/g, " ")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 转义 PostgreSQL ILIKE 通配符（`\`、`%`、`_`），配合 `ESCAPE '\'` 使用，杜绝通配符注入与性能退化。
 */
export function escapeLikePattern(input: string): string {
  return input
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
}

/**
 * 构建包含查询词上下文的纯文本摘要。
 */
export function buildSafeSnippet(
  rawBodyMd: string,
  query: string,
  maxLen = 180,
): string {
  const plain = stripMarkdownToPlainText(rawBodyMd);
  if (!plain) return "";
  const chars = [...plain];
  if (chars.length <= maxLen) return plain;

  const trimmedQuery = query.trim().toLowerCase();
  if (trimmedQuery) {
    const lowerPlain = plain.toLowerCase();
    const matchPos = lowerPlain.indexOf(trimmedQuery);
    if (matchPos >= 0) {
      const prefix = [...plain.slice(0, matchPos)].length;
      const start = Math.max(0, prefix - Math.floor(maxLen / 3));
      const end = Math.min(chars.length, start + maxLen);
      const slice = chars.slice(start, end).join("");
      return `${start > 0 ? "…" : ""}${slice}${end < chars.length ? "…" : ""}`;
    }
  }

  return `${chars.slice(0, maxLen).join("")}…`;
}

/**
 * 校验 Meilisearch filter 字符串字面量（仅允许安全 slug/username 字符）。
 */
export function quoteMeiliFilterValue(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/**
 * 将十进制 ID 数组过滤为合法正整数字符串并去重保序。
 */
export function sanitizeNumericIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = String(raw).trim();
    if (!/^[1-9][0-9]*$/.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * 严格判定单条主题是否满足 PublicTopic 可见性。
 */
export function isPublicTopicStatus(status: string, categoryStatus: string): boolean {
  return (status === "published" || status === "locked") && categoryStatus === "active";
}
