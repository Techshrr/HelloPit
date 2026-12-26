import crypto from "node:crypto";
import MarkdownIt from "markdown-it";
import sanitizeHtml from "sanitize-html";
import { createHighlighter, type Highlighter, type ThemedToken } from "shiki";
import { parse as parseDomain } from "tldts";
import { encryptEnvelope } from "@/lib/crypto";
import type { DbQueryable } from "@/modules/identity/session";

export const RENDER_VERSION = 1;
export const MAX_HIGHLIGHT_BLOCKS = 20;
export const MAX_CODE_BLOCK_BYTES = 20 * 1024;
export const MAX_OUTBOUND_URL_BYTES = 2048;

const OUTBOUND_REF_BYTES = 24; // 192-bit CSPRNG (> 128-bit requirement in docs/19)

/** 仅允许白名单语言走 Shiki 高亮，避免恶意语言名触发加载或资源耗尽。 */
export const HIGHLIGHT_LANG_WHITELIST = [
  "typescript",
  "javascript",
  "tsx",
  "jsx",
  "json",
  "bash",
  "shellscript",
  "sql",
  "python",
  "go",
  "rust",
  "html",
  "css",
  "yaml",
  "markdown",
  "diff",
  "xml",
  "toml",
  "ini",
  "c",
  "cpp",
  "java",
  "dockerfile",
] as const;

const LANG_ALIASES: Record<string, (typeof HIGHLIGHT_LANG_WHITELIST)[number]> = {
  ts: "typescript",
  typescript: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  javascript: "javascript",
  tsx: "tsx",
  jsx: "jsx",
  json: "json",
  jsonc: "json",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  shell: "shellscript",
  shellscript: "shellscript",
  sql: "sql",
  postgres: "sql",
  pgsql: "sql",
  py: "python",
  python: "python",
  go: "go",
  golang: "go",
  rs: "rust",
  rust: "rust",
  html: "html",
  htm: "html",
  css: "css",
  yml: "yaml",
  yaml: "yaml",
  md: "markdown",
  markdown: "markdown",
  diff: "diff",
  patch: "diff",
  xml: "xml",
  toml: "toml",
  ini: "ini",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  java: "java",
  docker: "dockerfile",
  dockerfile: "dockerfile",
};

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "code",
  "signature",
  "password",
]);

const BIDI_AND_CONTROL_RE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const IPV4_DOTTED_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV4_INT_OR_HEX_RE = /^(?:0x[0-9a-f]+|0[0-7]+|\d+)(?:\.(?:0x[0-9a-f]+|0[0-7]+|\d+)){0,3}$/i;
const RESERVED_LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".invalid", ".test", ".example"];

/** 禁止生成 DOM clobbering 常见属性名对应的裸锚点。 */
const DOM_CLOBBER_NAMES = new Set([
  "constructor",
  "prototype",
  "__proto__",
  "tostring",
  "valueof",
  "hasownproperty",
  "location",
  "document",
  "window",
  "self",
  "top",
  "parent",
  "frames",
  "navigator",
  "history",
  "screen",
  "id",
  "name",
  "length",
  "content",
  "body",
  "head",
  "forms",
  "images",
  "links",
  "scripts",
]);

/** 双主题 Shiki 颜色映射为有限受控 CSS 类集合（无任何内联 style 属性）。 */
const LIGHT_COLOR_CLASS_MAP: Record<string, string> = {
  "#d73a49": "tok-kw",
  "#cf222e": "tok-kw",
  "#032f62": "tok-str",
  "#0a3069": "tok-str",
  "#6a737d": "tok-cmt",
  "#6e7781": "tok-cmt",
  "#005cc5": "tok-num",
  "#0550ae": "tok-num",
  "#6f42c1": "tok-fn",
  "#8250df": "tok-fn",
  "#e36209": "tok-var",
  "#953800": "tok-var",
  "#22863a": "tok-tag",
  "#116329": "tok-tag",
  "#b31d28": "tok-del",
  "#82071e": "tok-del",
  "#24292e": "tok-plain",
  "#24292f": "tok-plain",
};

const DARK_COLOR_CLASS_MAP: Record<string, string> = {
  "#f97583": "tok-d-kw",
  "#ff7b72": "tok-d-kw",
  "#9ecbff": "tok-d-str",
  "#a5d6ff": "tok-d-str",
  "#6a737d": "tok-d-cmt",
  "#8b949e": "tok-d-cmt",
  "#79b8ff": "tok-d-num",
  "#79c0ff": "tok-d-num",
  "#b392f0": "tok-d-fn",
  "#d2a8ff": "tok-d-fn",
  "#ffab70": "tok-d-var",
  "#ffa657": "tok-d-var",
  "#85e89d": "tok-d-tag",
  "#7ee787": "tok-d-tag",
  "#fdaeb7": "tok-d-del",
  "#e1e4e8": "tok-d-plain",
  "#c9d1d9": "tok-d-plain",
};

const ALLOWED_TOKEN_CLASSES = new Set([
  "tok-kw",
  "tok-str",
  "tok-cmt",
  "tok-num",
  "tok-fn",
  "tok-var",
  "tok-tag",
  "tok-del",
  "tok-plain",
  "tok-d-kw",
  "tok-d-str",
  "tok-d-cmt",
  "tok-d-num",
  "tok-d-fn",
  "tok-d-var",
  "tok-d-tag",
  "tok-d-del",
  "tok-d-plain",
  "tok-b",
  "tok-i",
]);

let highlighterPromise: Promise<Highlighter> | null = null;

async function getShikiHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: ["github-light", "github-dark"],
      langs: [...HIGHLIGHT_LANG_WHITELIST],
    }).catch((err) => {
      highlighterPromise = null;
      throw err;
    });
  }
  return highlighterPromise;
}

export interface TocItem {
  level: 2 | 3;
  text: string;
  slug: string;
}

export interface OutboundLinkCandidate {
  url: string;
  hostAscii: string;
  index: number;
}

export type NormalizedUrlResult =
  | { kind: "internal"; href: string }
  | { kind: "outbound"; href: string; hostAscii: string }
  | { kind: "rejected"; reason: string };

export interface RenderMarkdownOptions {
  appUrl?: string;
  isPreview?: boolean;
  /** 若提供，用于将外链候选映射为最终 href（如 /jump/{ref}）。 */
  resolveOutboundHref?: (url: string, hostAscii: string, index: number) => string;
}

export interface RenderMarkdownResult {
  html: string;
  toc: TocItem[];
  outboundLinks: OutboundLinkCandidate[];
  plainText: string;
  highlightStats: {
    totalBlocks: number;
    highlightedBlocks: number;
    plainFallbackBlocks: number;
  };
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function normalizeAppOrigin(appUrl?: string): string | null {
  const candidate = appUrl?.trim() || process.env.APP_URL?.trim() || "http://127.0.0.1:3000";
  try {
    return new URL(candidate).origin;
  } catch {
    return null;
  }
}

/**
 * 纯函数 URL 规范化与安全检查（对照 docs/09 与 docs/19）。
 * - 站内安全相对路径或与 APP_URL 完全同源 → internal
 * - 合规绝对 http/https 外链 → outbound（规范 ASCII host，不含敏感参数、无非默认端口/用户信息/IP/内网后缀）
 * - 其余危险或违规地址 → rejected
 */
export function normalizeOutboundUrl(
  rawUrl: string,
  appUrl?: string,
): NormalizedUrlResult {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { kind: "rejected", reason: "empty" };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { kind: "rejected", reason: "empty" };
  }
  if (Buffer.byteLength(trimmed, "utf8") > MAX_OUTBOUND_URL_BYTES) {
    return { kind: "rejected", reason: "too_long" };
  }
  if (BIDI_AND_CONTROL_RE.test(trimmed)) {
    return { kind: "rejected", reason: "control_char" };
  }
  if (trimmed.includes("\\")) {
    return { kind: "rejected", reason: "backslash" };
  }
  // 拒绝协议相对地址
  if (trimmed.startsWith("//")) {
    return { kind: "rejected", reason: "protocol_relative" };
  }

  // 安全站内相对地址
  if (trimmed.startsWith("/")) {
    const lowered = trimmed.toLowerCase();
    if (lowered.includes("%5c") || lowered.startsWith("/%2f")) {
      return { kind: "rejected", reason: "encoded_bypass" };
    }
    try {
      const sentinel = "https://openforum.invalid";
      const parsed = new URL(trimmed, sentinel);
      if (parsed.origin !== sentinel) {
        return { kind: "rejected", reason: "invalid_relative" };
      }
      if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) {
        return { kind: "rejected", reason: "invalid_relative" };
      }
      // 禁止 UGC 嵌套跳转 /jump
      if (parsed.pathname === "/jump" || parsed.pathname.startsWith("/jump/")) {
        return { kind: "rejected", reason: "nested_jump" };
      }
      return { kind: "internal", href: `${parsed.pathname}${parsed.search}${parsed.hash}` };
    } catch {
      return { kind: "rejected", reason: "invalid_relative" };
    }
  }

  // 必须为显式 http:// 或 https://
  if (!/^https?:\/\//i.test(trimmed)) {
    return { kind: "rejected", reason: "disallowed_scheme" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { kind: "rejected", reason: "malformed_url" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { kind: "rejected", reason: "disallowed_scheme" };
  }

  // 禁止用户信息
  if (parsed.username || parsed.password) {
    return { kind: "rejected", reason: "userinfo_disallowed" };
  }

  // 完全同源判定（先比较原 URL origin 与 APP_URL）
  const appOrigin = normalizeAppOrigin(appUrl);
  if (appOrigin && parsed.origin === appOrigin) {
    if (parsed.pathname === "/jump" || parsed.pathname.startsWith("/jump/")) {
      return { kind: "rejected", reason: "nested_jump" };
    }
    return {
      kind: "internal",
      href: `${parsed.pathname}${parsed.search}${parsed.hash}` || "/",
    };
  }

  // 拒绝非默认端口（WHATWG URL 会自动清空默认端口 80/443）
  if (parsed.port !== "") {
    return { kind: "rejected", reason: "non_default_port" };
  }

  // 主机名规范化：小写并剥离末尾单点
  let hostAscii = parsed.hostname.toLowerCase();
  if (hostAscii.endsWith(".")) {
    hostAscii = hostAscii.slice(0, -1);
  }
  if (!hostAscii || hostAscii.length > 253) {
    return { kind: "rejected", reason: "invalid_host" };
  }

  // 拒绝 IPv6 字面量
  if (hostAscii.startsWith("[") || hostAscii.includes(":")) {
    return { kind: "rejected", reason: "ip_literal" };
  }
  // 拒绝 IPv4 与非常规整数/十六进制/八进制 IP
  if (IPV4_DOTTED_RE.test(hostAscii) || IPV4_INT_OR_HEX_RE.test(hostAscii)) {
    return { kind: "rejected", reason: "ip_literal" };
  }
  // 拒绝单标签主机
  if (!hostAscii.includes(".")) {
    return { kind: "rejected", reason: "single_label_host" };
  }
  // 拒绝 localhost 及保留后缀
  if (
    hostAscii === "localhost" ||
    RESERVED_LOCAL_SUFFIXES.some((suffix) => hostAscii.endsWith(suffix))
  ) {
    return { kind: "rejected", reason: "reserved_host" };
  }

  // 借助 tldts 校验公共后缀与可注册域名
  const parsedDomain = parseDomain(hostAscii, { allowPrivateDomains: false });
  if (!parsedDomain.domain || !parsedDomain.publicSuffix) {
    return { kind: "rejected", reason: "invalid_public_suffix" };
  }

  // 禁止明显敏感查询参数（docs/19）
  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      return { kind: "rejected", reason: "sensitive_param" };
    }
  }

  // 拒绝嵌套跳板路径
  if (parsed.pathname === "/jump" || parsed.pathname.startsWith("/jump/")) {
    const hasTo = parsed.searchParams.has("to");
    if (hasTo) {
      return { kind: "rejected", reason: "nested_jump" };
    }
  }

  // 按规范序列化结果重新拼装
  parsed.hostname = hostAscii;
  return {
    kind: "outbound",
    href: parsed.toString(),
    hostAscii,
  };
}

/**
 * 加密封装外链目标 URL（绑定 ref 作为 AAD）。
 */
export function sealOutboundUrl(url: string, ref: string): string {
  return encryptEnvelope(url, `outbound_link:${ref}`).envelope;
}

/**
 * 生成 ≥128 位（默认 192 位）不可预测随机外链引用。
 */
export function generateOutboundRef(): string {
  return crypto.randomBytes(OUTBOUND_REF_BYTES).toString("base64url");
}

/**
 * 将已发布内容中的外链候选写入 outbound_links 并返回 url -> /jump/{ref} 映射。
 */
export async function createOutboundLinks(
  client: DbQueryable,
  params: {
    sourceType: "topic" | "comment" | "announcement" | "update";
    sourceId: string;
    sourceVersion: number;
    links: readonly OutboundLinkCandidate[];
  },
): Promise<Map<string, string>> {
  const urlToJump = new Map<string, string>();
  if (params.links.length === 0) return urlToJump;

  // 同 URL 在同一版本内复用同一个 ref
  const seen = new Map<string, string>();
  for (const link of params.links) {
    if (seen.has(link.url)) {
      urlToJump.set(link.url, seen.get(link.url)!);
      continue;
    }
    const ref = generateOutboundRef();
    const sealedUrl = sealOutboundUrl(link.url, ref);
    await client.query(
      `INSERT INTO "outbound_links"
         ("ref", "source_type", "source_id", "source_version", "sealed_url", "host_ascii", "expires_at", "state")
       VALUES ($1, $2, $3, $4, $5, $6, NULL, 'active')`,
      [
        ref,
        params.sourceType,
        params.sourceId,
        String(params.sourceVersion),
        sealedUrl,
        link.hostAscii,
      ],
    );
    const jumpPath = `/jump/${ref}`;
    seen.set(link.url, jumpPath);
    urlToJump.set(link.url, jumpPath);
  }
  return urlToJump;
}

/**
 * 撤回某来源旧版本的外链引用（编辑或撤回时调用）。
 */
export async function revokeOutboundLinks(
  client: DbQueryable,
  params: {
    sourceType: "topic" | "comment" | "announcement" | "update";
    sourceId: string;
  },
): Promise<void> {
  await client.query(
    `UPDATE "outbound_links"
     SET "state" = 'revoked', "updated_at" = now()
     WHERE "source_type" = $1 AND "source_id" = $2 AND "state" = 'active'`,
    [params.sourceType, params.sourceId],
  );
}

/**
 * 将已渲染 HTML 中的预览占位外链替换为持久化后的真实 /jump/{ref} 地址。
 */
export function applyOutboundJumpMap(
  html: string,
  jumpMap: Map<string, string>,
): string {
  if (jumpMap.size === 0) return html;
  return html.replace(
    /data-outbound-token="([^"]+)"/g,
    (fullMatch, encodedUrl: string) => {
      try {
        const originalUrl = Buffer.from(encodedUrl, "base64url").toString("utf8");
        const jumpPath = jumpMap.get(originalUrl);
        if (jumpPath) {
          return `href="${escapeHtmlAttr(jumpPath)}"`;
        }
      } catch {
        // Ignore malformed token
      }
      return fullMatch;
    },
  );
}

/**
 * 生成安全的 H2/H3 锚点 slug（统一 h- 前缀防 DOM clobbering，并按文档内去重）。
 */
export function createHeadingSlugger() {
  const used = new Map<string, number>();

  return (rawText: string): string => {
    const cleaned = rawText
      .normalize("NFKC")
      .trim()
      .toLowerCase()
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64);

    let base = cleaned || "section";
    if (DOM_CLOBBER_NAMES.has(base)) {
      base = `sec-${base}`;
    }
    // 统一加安全前缀 h- 彻底隔离 DOM 全局属性命名空间
    const prefixed = `h-${base}`;
    const count = used.get(prefixed) ?? 0;
    used.set(prefixed, count + 1);
    if (count === 0) {
      return prefixed;
    }
    return `${prefixed}-${count + 1}`;
  };
}

function mapTokenClasses(token: ThemedToken): string[] {
  const classes: string[] = [];
  const lightHex = token.color?.toLowerCase();
  const darkHex = (token as { htmlStyle?: Record<string, string> }).htmlStyle?.["--shiki-dark"]?.toLowerCase();

  const lightCls = lightHex ? (LIGHT_COLOR_CLASS_MAP[lightHex] ?? "tok-plain") : "tok-plain";
  classes.push(lightCls);

  if (darkHex) {
    const darkCls = DARK_COLOR_CLASS_MAP[darkHex];
    if (darkCls) classes.push(darkCls);
  }

  if (token.fontStyle) {
    if ((token.fontStyle & 1) !== 0) classes.push("tok-i");
    if ((token.fontStyle & 2) !== 0) classes.push("tok-b");
  }
  return classes;
}

function renderPlainCodeBlock(code: string, langLabel: string, fallbackReason?: string): string {
  const normalizedCode = code.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const lines = normalizedCode.split("\n");
  const linesHtml = lines
    .map(
      (line, idx) =>
        `<span class="code-line" data-line="${idx + 1}">${escapeHtmlText(line)}</span>`,
    )
    .join("\n");
  const extraAttr = fallbackReason ? ` data-highlight-fallback="${escapeHtmlAttr(fallbackReason)}"` : "";
  const safeLang = escapeHtmlAttr(langLabel || "text");
  return (
    `<div class="code-block" data-lang="${safeLang}"${extraAttr}>` +
    `<pre class="shiki" data-lang="${safeLang}" data-code="${escapeHtmlAttr(normalizedCode)}">` +
    `<code class="language-${safeLang}">${linesHtml}</code>` +
    `</pre></div>\n`
  );
}

async function renderHighlightedCodeBlock(
  code: string,
  lang: (typeof HIGHLIGHT_LANG_WHITELIST)[number],
): Promise<string> {
  const normalizedCode = code.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const highlighter = await getShikiHighlighter();
  const result = highlighter.codeToTokens(normalizedCode, {
    lang,
    themes: {
      light: "github-light",
      dark: "github-dark",
    },
    defaultColor: "light",
  });

  const linesHtml = result.tokens
    .map((line, lineIdx) => {
      const inner = line
        .map((token) => {
          const classes = mapTokenClasses(token);
          const safeText = escapeHtmlText(token.content);
          if (classes.length === 0) return safeText;
          return `<span class="${classes.join(" ")}">${safeText}</span>`;
        })
        .join("");
      return `<span class="code-line" data-line="${lineIdx + 1}">${inner}</span>`;
    })
    .join("\n");

  return (
    `<div class="code-block" data-lang="${lang}">` +
    `<pre class="shiki" data-lang="${lang}" data-code="${escapeHtmlAttr(normalizedCode)}">` +
    `<code class="language-${lang}">${linesHtml}</code>` +
    `</pre></div>\n`
  );
}

function isAllowedLocalUploadSrc(src: string): boolean {
  if (!src.startsWith("/api/uploads/")) return false;
  return /^\/api\/uploads\/[1-9][0-9]*$/.test(src);
}

function sanitizeRenderedHtml(rawHtml: string): string {
  return sanitizeHtml(rawHtml, {
    allowedTags: [
      "p",
      "br",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "strong",
      "em",
      "del",
      "s",
      "code",
      "pre",
      "blockquote",
      "ul",
      "ol",
      "li",
      "hr",
      "a",
      "img",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "div",
      "span",
    ],
    allowedAttributes: {
      a: [
        "href",
        "title",
        "rel",
        "target",
        "referrerpolicy",
        "data-outbound-host",
        "data-outbound-token",
        "data-outbound-preview",
      ],
      img: ["src", "alt", "title", "loading", "decoding"],
      h2: ["id"],
      h3: ["id"],
      div: ["class", "data-lang", "data-highlight-fallback"],
      pre: ["class", "data-lang", "data-code"],
      code: ["class"],
      span: ["class", "data-line", "data-reason"],
      th: ["colspan", "rowspan"],
      td: ["colspan", "rowspan"],
    },
    allowedClasses: {
      div: ["code-block"],
      pre: ["shiki"],
      code: HIGHLIGHT_LANG_WHITELIST.map((l) => `language-${l}`).concat(["language-text"]),
      span: [...ALLOWED_TOKEN_CLASSES, "code-line", "unsafe-link-removed", "remote-img-blocked"],
    },
    allowedSchemes: ["http", "https"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      h1: "h2",
      img: (tagName, attribs): sanitizeHtml.Tag => {
        const src = attribs.src ?? "";
        if (!isAllowedLocalUploadSrc(src)) {
          return {
            tagName: "span",
            attribs: { class: "remote-img-blocked" } as sanitizeHtml.Attributes,
          };
        }
        return {
          tagName,
          attribs: {
            src,
            alt: (attribs.alt ?? "").slice(0, 200),
            loading: "lazy",
            decoding: "async",
          } as sanitizeHtml.Attributes,
        };
      },
      a: (tagName, attribs) => {
        const href = attribs.href ?? "";
        const isJump = href.startsWith("/jump/") || attribs["data-outbound-preview"] === "1" || Boolean(attribs["data-outbound-token"]);
        if (isJump) {
          const outAttribs: Record<string, string> = {
            rel: "ugc nofollow noopener noreferrer",
            target: "_blank",
            referrerpolicy: "no-referrer",
          };
          if (href.startsWith("/jump/")) outAttribs.href = href;
          if (attribs["data-outbound-host"]) outAttribs["data-outbound-host"] = attribs["data-outbound-host"];
          if (attribs["data-outbound-token"]) outAttribs["data-outbound-token"] = attribs["data-outbound-token"];
          if (attribs["data-outbound-preview"]) outAttribs["data-outbound-preview"] = attribs["data-outbound-preview"];
          return { tagName, attribs: outAttribs };
        }
        // 只保留安全的站内相对链接
        if (href.startsWith("/") && !href.startsWith("//") && !href.includes("\\")) {
          return { tagName, attribs: { href } };
        }
        return {
          tagName: "span",
          attribs: { class: "unsafe-link-removed", "data-reason": "invalid_href" },
        };
      },
    },
  });
}

function stripTagsToPlainText(html: string): string {
  return html
    .replace(/<\/?(?:span|strong|em|code|a|del|s|b|i)\b[^>]*>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 统一的 Markdown 服务端渲染器（预览与正式发布共用同一渲染链）。
 * - 禁原始 HTML / 内联事件 / 脚本协议 / iframe / 远端图片
 * - 服务端 Shiki 双主题高亮（白名单语言，单块 ≤20 KiB，全文 ≤20 块，其余降级纯文本）
 * - 复制源文本放 data-code，行号仅存 data-line 属性，不进入复制文本
 * - H2/H3 生成去重且防 DOM clobbering 的 h-* 锚点 TOC
 * - 最终经过 sanitize-html 严格白名单消毒（无 style、on*、SVG、危险 URL）
 */
export async function renderMarkdown(
  markdown: string,
  options: RenderMarkdownOptions = {},
): Promise<RenderMarkdownResult> {
  const safeInput = typeof markdown === "string" ? markdown : "";
  const slugger = createHeadingSlugger();
  const toc: TocItem[] = [];
  const outboundLinks: OutboundLinkCandidate[] = [];
  const codePlaceholders: Array<{ token: string; html: string }> = [];
  const codeTasks: Array<{ token: string; code: string; rawLang: string }> = [];

  let totalBlocks = 0;
  let highlightedBlocks = 0;
  let plainFallbackBlocks = 0;

  const md = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: false,
    breaks: true,
  });

  // 禁止 linkify 自动将邮箱或模糊域变成危险协议链接
  md.linkify.set({ fuzzyEmail: false, fuzzyLink: false, fuzzyIP: false });

  // 拦截远端图片：仅允许 /api/uploads/{id}
  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return "";
    const src = String(token.attrGet("src") ?? "");
    const alt = String(token.content || token.attrGet("alt") || "");
    if (!isAllowedLocalUploadSrc(src)) {
      return `<span class="remote-img-blocked">${escapeHtmlText(alt ? `[外部图片已拦截: ${alt}]` : "[外部图片已拦截]")}</span>`;
    }
    return `<img src="${escapeHtmlAttr(src)}" alt="${escapeHtmlAttr(alt.slice(0, 200))}" loading="lazy" decoding="async" />`;
  };

  // 处理代码块：先占位，渲染完成后并行/顺序执行 Shiki 高亮
  const registerCodeBlock = (code: string, info: string): string => {
    totalBlocks += 1;
    const rawLang = (info.trim().split(/\s+/)[0] ?? "").toLowerCase();
    const marker = `OF_CODE_PLACEHOLDER_${totalBlocks}_${crypto.randomBytes(6).toString("hex")}`;
    codeTasks.push({ token: marker, code, rawLang });
    return `<div data-code-placeholder="${marker}"></div>\n`;
  };

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return "";
    return registerCodeBlock(token.content, token.info);
  };

  md.renderer.rules.code_block = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return "";
    return registerCodeBlock(token.content, "");
  };

  // 解析链接并统一规范化
  const linkStack: Array<{ mode: "internal" | "outbound" | "rejected"; reason?: string }> = [];

  md.renderer.rules.link_open = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return "";
    const rawHref = String(token.attrGet("href") ?? "");
    const normalized = normalizeOutboundUrl(rawHref, options.appUrl);

    if (normalized.kind === "internal") {
      linkStack.push({ mode: "internal" });
      return `<a href="${escapeHtmlAttr(normalized.href)}">`;
    }

    if (normalized.kind === "outbound") {
      const index = outboundLinks.length;
      outboundLinks.push({ url: normalized.href, hostAscii: normalized.hostAscii, index });
      linkStack.push({ mode: "outbound" });

      if (options.resolveOutboundHref) {
        const resolved = options.resolveOutboundHref(normalized.href, normalized.hostAscii, index);
        return `<a href="${escapeHtmlAttr(resolved)}" data-outbound-host="${escapeHtmlAttr(normalized.hostAscii)}" rel="ugc nofollow noopener noreferrer" target="_blank" referrerpolicy="no-referrer">`;
      }

      if (options.isPreview) {
        return `<a href="/jump?preview=1" data-outbound-preview="1" data-outbound-host="${escapeHtmlAttr(normalized.hostAscii)}" rel="ugc nofollow noopener noreferrer" target="_blank" referrerpolicy="no-referrer">`;
      }

      // 发布态先放 base64url token，待 DB 插入 outbound_links 生成真实 /jump/{ref} 后回填
      const encoded = Buffer.from(normalized.href, "utf8").toString("base64url");
      return `<a data-outbound-token="${encoded}" data-outbound-host="${escapeHtmlAttr(normalized.hostAscii)}" rel="ugc nofollow noopener noreferrer" target="_blank" referrerpolicy="no-referrer">`;
    }

    linkStack.push({ mode: "rejected", reason: normalized.reason });
    return `<span class="unsafe-link-removed" data-reason="${escapeHtmlAttr(normalized.reason)}">`;
  };

  md.renderer.rules.link_close = () => {
    const entry = linkStack.pop();
    if (!entry || entry.mode === "rejected") {
      return "</span>";
    }
    return "</a>";
  };

  // 处理 H2/H3 锚点与 TOC（防 DOM clobbering，去重）
  const headingLevelStack: number[] = [];
  md.renderer.rules.heading_open = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return "";
    const levelNum = Number.parseInt(token.tag.slice(1), 10);
    const effectiveLevel = levelNum === 1 ? 2 : levelNum;
    headingLevelStack.push(effectiveLevel);

    if (effectiveLevel === 2 || effectiveLevel === 3) {
      const inlineToken = tokens[idx + 1];
      const headingText = inlineToken && inlineToken.type === "inline" ? inlineToken.content.trim() : "";
      const plainHeading = headingText.replace(/`([^`]*)`/g, "$1").trim().slice(0, 200);
      const slug = slugger(plainHeading);
      toc.push({ level: effectiveLevel, text: plainHeading || slug, slug });
      return `<h${effectiveLevel} id="${escapeHtmlAttr(slug)}">`;
    }
    return `<h${Math.min(6, Math.max(2, effectiveLevel))}>`;
  };

  md.renderer.rules.heading_close = () => {
    const effectiveLevel = headingLevelStack.pop() ?? 2;
    return `</h${Math.min(6, Math.max(2, effectiveLevel))}>\n`;
  };

  let html = md.render(safeInput);

  // 执行代码块高亮（限前 20 块且每块 ≤20 KiB 且语言在白名单）
  for (const task of codeTasks) {
    const byteLen = Buffer.byteLength(task.code, "utf8");
    const canonicalLang = LANG_ALIASES[task.rawLang];

    if (highlightedBlocks >= MAX_HIGHLIGHT_BLOCKS) {
      plainFallbackBlocks += 1;
      codePlaceholders.push({
        token: task.token,
        html: renderPlainCodeBlock(task.code, task.rawLang || "text", "block_limit"),
      });
      continue;
    }

    if (byteLen > MAX_CODE_BLOCK_BYTES) {
      plainFallbackBlocks += 1;
      codePlaceholders.push({
        token: task.token,
        html: renderPlainCodeBlock(task.code, task.rawLang || "text", "size_limit"),
      });
      continue;
    }

    if (!canonicalLang) {
      plainFallbackBlocks += 1;
      codePlaceholders.push({
        token: task.token,
        html: renderPlainCodeBlock(task.code, task.rawLang || "text", task.rawLang ? "unsupported_lang" : undefined),
      });
      continue;
    }

    try {
      const highlighted = await renderHighlightedCodeBlock(task.code, canonicalLang);
      highlightedBlocks += 1;
      codePlaceholders.push({ token: task.token, html: highlighted });
    } catch {
      plainFallbackBlocks += 1;
      codePlaceholders.push({
        token: task.token,
        html: renderPlainCodeBlock(task.code, canonicalLang, "highlight_error"),
      });
    }
  }

  // 替换占位符（消毒前替换，确保最终 HTML 完整经过 sanitize-html！）
  for (const item of codePlaceholders) {
    const marker = `<div data-code-placeholder="${item.token}"></div>`;
    html = html.replace(marker, () => item.html);
  }

  // 最终严格白名单消毒（先保留 data-outbound-token 用于发布后回填 /jump/{ref}）
  const sanitized = sanitizeRenderedHtml(html);

  return {
    html: sanitized,
    toc,
    outboundLinks,
    plainText: stripTagsToPlainText(sanitized),
    highlightStats: {
      totalBlocks,
      highlightedBlocks,
      plainFallbackBlocks,
    },
  };
}

/**
 * 快捷方法：提取 Markdown 纯文本（供摘要/搜索使用）。
 */
export async function extractMarkdownPlainText(markdown: string, maxLength = 400): Promise<string> {
  const rendered = await renderMarkdown(markdown, { isPreview: true });
  return rendered.plainText.slice(0, maxLength);
}
