/**
 * XML 1.0 安全转义与控制字符清洗工具（供 sitemap.xml 与 feed.xml 共用）。
 */

const XML_INVALID_CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

export function stripInvalidXmlChars(input: string): string {
  return input.replace(XML_INVALID_CTRL_RE, "");
}

export function escapeXml(input: string): string {
  return stripInvalidXmlChars(input)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function formatW3cDate(date: Date | string): string {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    return new Date(0).toISOString();
  }
  return d.toISOString();
}

export function formatRfc822Date(date: Date | string): string {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    return new Date(0).toUTCString();
  }
  return d.toUTCString();
}
