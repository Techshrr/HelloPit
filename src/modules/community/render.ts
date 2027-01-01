import crypto from "node:crypto";
import MarkdownItCtor, { type MarkdownIt } from "markdown-it";
import sanitizeHtml from "sanitize-html";
import {
  buildCodeCiteHref,
  encodeCodeCiteDataAttr,
  formatCodeCiteRangeLabel,
  formatCodeCiteSourceLabel,
  isSafeCodeCiteDataAttr,
  isSafeCodeCiteHref,
  parseCodeCiteDirectiveLine,
} from "@/lib/code-cite";
import { encryptEnvelope } from "@/lib/crypto";
import type { DbQueryable } from "@/modules/identity/session";
import { parse as parseDomain } from "tldts";
import {
  ALLOWED_TOKEN_CLASSES,
  CODE_LANGUAGES,
  HIGHLIGHT_LANG_WHITELIST,
  LANG_ALIASES,
  UNSUPPORTED_REQUESTED_LANGS,
  UNSUPPORTED_REQUESTED_LANG_NOTES,
  getCodeLanguageLabel,
  getLoadedCodeLanguages,
  isShikiInitialized,
  loadLanguage,
  mapTokenClasses,
  resolveCodeLanguage,
  type SupportedCodeLanguageId,
} from "./code-languages";
import {
  KATEX_ALLOWED_TAGS,
  registerMathPlugin,
  renderMathExpression,
} from "./math-render";
import { renderStaticMermaid } from "./mermaid-static";

export const RENDER_VERSION = 2;
export const MAX_HIGHLIGHT_BLOCKS = 20;
export const MAX_CODE_BLOCK_BYTES = 20 * 1024;
export const MAX_OUTBOUND_URL_BYTES = 2048;

// 统一对外导出语言清单与懒加载诊断函数（兼容既有从 render.ts 导入的调用方）
export {
  CODE_LANGUAGES,
  HIGHLIGHT_LANG_WHITELIST,
  LANG_ALIASES,
  UNSUPPORTED_REQUESTED_LANGS,
  UNSUPPORTED_REQUESTED_LANG_NOTES,
  getCodeLanguageLabel,
  getLoadedCodeLanguages,
  isShikiInitialized,
  resolveCodeLanguage,
  type SupportedCodeLanguageId,
};

const OUTBOUND_REF_BYTES = 24; // 192-bit CSPRNG (> 128-bit requirement in docs/19)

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

const CALLOUT_LABELS: Record<string, string> = {
  note: "说明",
  tip: "提示",
  important: "重要",
  warning: "警告",
  caution: "注意",
};

const ALLOWED_CALLOUT_CLASSES = Object.keys(CALLOUT_LABELS).map((k) => `of-callout-${k}`);

const MERMAID_DATA_URI_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const SAFE_FRAGMENT_RE = /^#[\p{L}\p{N}_-]+$/u;
const SAFE_SCOPE_PREFIX_RE = /^[a-z0-9_-]{1,32}$/i;
const SAFE_FN_ID_RE = /^fn-[\p{L}\p{N}_-]{1,120}$/u;
const SAFE_FNREF_ID_RE = /^fnref-[\p{L}\p{N}_-]{1,120}$/u;
const SAFE_HEADING_ID_RE = /^[\p{L}\p{N}_-]{1,140}$/u;
const SUPERSCRIPT_DIGITS = ["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"] as const;

function toSuperscriptDigits(num: number): string {
  return String(Math.max(1, Math.trunc(num)))
    .split("")
    .map((ch) => SUPERSCRIPT_DIGITS[Number(ch)] ?? ch)
    .join("");
}
const MENTION_RE = /(?:^|[^\p{L}\p{N}_])@([a-zA-Z0-9][a-zA-Z0-9_-]{2,29})/gu;
const KATEX_SPAN_CLASS_RE =
  /^(?:katex(?:-[a-z0-9-]+)?|mord|mathnormal|mathit|mathrm|mathbf|mathbb|mathcal|mathsf|mathtt|msupsub|vlist(?:-t|-t2|-r|-s)?|pstrut|sizing|reset-size\d+|size\d+|mtight|mrel|mbin|mopen|mclose|mpunct|minner|mfrac|frac-line|mspace|mop|accent|accent-body|nulldelimiter|delimcenter|op-symbol|op-limits|small-op|large-op|overline|underline|overline-line|underline-line|cramped|boxpad|rlap|llap|clap|smash|hide-tail|halfarrow-left|halfarrow-right|brace-left|brace-center|brace-right|x-arrow|col-align-[lcr]|arraycolsep|mult-align|stretchy|svg-align|delimsizing|mult|text|textbf|textit|textrm|textsf|texttt|base|strut|cjk_fallback|enclosing|rule|hbox|vbox|fbox|vcenter|msupsub|sqrt|root|mathbold|mathdefault)$/;

const ALLOWED_SPAN_STATIC_CLASSES = new Set<string>([
  ...ALLOWED_TOKEN_CLASSES,
  "code-line",
  "code-line-add",
  "code-line-del",
  "unsafe-link-removed",
  "remote-img-blocked",
  "of-task-box",
  "of-math-inline",
  "of-math-error",
  "of-math-error-label",
  "of-code-cite-label",
  "of-code-cite-meta",
]);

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
  /** 可选作用域前缀（如 t / c-4 / u-9），防止多楼层同名标题、脚注与锚点碰撞。 */
  scopePrefix?: string;
  /** 若提供，用于将外链候选映射为最终 href（如 /jump/{ref}）。 */
  resolveOutboundHref?: (url: string, hostAscii: string, index: number) => string;
  /** 可选预解析代码引用映射（key 为 data-code-cite 属性值；持久化渲染禁止传入，以免写入原楼明文）。 */
  resolvedCodeCitations?: ReadonlyMap<string, string>;
}

export interface RenderMarkdownResult {
  html: string;
  toc: TocItem[];
  outboundLinks: OutboundLinkCandidate[];
  plainText: string;
  renderVersion: number;
  highlightStats: {
    totalBlocks: number;
    highlightedBlocks: number;
    plainFallbackBlocks: number;
    mermaidBlocks: number;
    mathBlocks: number;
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

function normalizeScopePrefix(scopePrefix?: string): string {
  if (!scopePrefix) return "";
  const trimmed = scopePrefix.trim().toLowerCase();
  return SAFE_SCOPE_PREFIX_RE.test(trimmed) ? trimmed : "";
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
 * - 安全纯页内片段 `#anchor`、站内安全相对路径或与 APP_URL 完全同源 → internal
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

  // 安全纯页内锚点与代码引用锚点
  if (trimmed.startsWith("#")) {
    if (
      isSafeCodeCiteHref(trimmed) ||
      (SAFE_FRAGMENT_RE.test(trimmed) && trimmed.length <= 140)
    ) {
      return { kind: "internal", href: trimmed };
    }
    return { kind: "rejected", reason: "invalid_fragment" };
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

  if (parsed.username || parsed.password) {
    return { kind: "rejected", reason: "userinfo_disallowed" };
  }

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

  if (parsed.port !== "") {
    return { kind: "rejected", reason: "non_default_port" };
  }

  let hostAscii = parsed.hostname.toLowerCase();
  if (hostAscii.endsWith(".")) {
    hostAscii = hostAscii.slice(0, -1);
  }
  if (!hostAscii || hostAscii.length > 253) {
    return { kind: "rejected", reason: "invalid_host" };
  }

  if (hostAscii.startsWith("[") || hostAscii.includes(":")) {
    return { kind: "rejected", reason: "ip_literal" };
  }
  if (IPV4_DOTTED_RE.test(hostAscii) || IPV4_INT_OR_HEX_RE.test(hostAscii)) {
    return { kind: "rejected", reason: "ip_literal" };
  }
  if (!hostAscii.includes(".")) {
    return { kind: "rejected", reason: "single_label_host" };
  }
  if (
    hostAscii === "localhost" ||
    RESERVED_LOCAL_SUFFIXES.some((suffix) => hostAscii.endsWith(suffix))
  ) {
    return { kind: "rejected", reason: "reserved_host" };
  }

  const parsedDomain = parseDomain(hostAscii, { allowPrivateDomains: false });
  if (!parsedDomain.domain || !parsedDomain.publicSuffix) {
    return { kind: "rejected", reason: "invalid_public_suffix" };
  }

  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      return { kind: "rejected", reason: "sensitive_param" };
    }
  }

  if (parsed.pathname === "/jump" || parsed.pathname.startsWith("/jump/")) {
    if (parsed.searchParams.has("to")) {
      return { kind: "rejected", reason: "nested_jump" };
    }
  }

  parsed.hostname = hostAscii;
  return {
    kind: "outbound",
    href: parsed.toString(),
    hostAscii,
  };
}

/** 加密封装外链目标 URL（绑定 ref 作为 AAD）。 */
export function sealOutboundUrl(url: string, ref: string): string {
  return encryptEnvelope(url, `outbound_link:${ref}`).envelope;
}

/** 生成 ≥128 位（默认 192 位）不可预测随机外链引用。 */
export function generateOutboundRef(): string {
  return crypto.randomBytes(OUTBOUND_REF_BYTES).toString("base64url");
}

/** 将已发布内容中的外链候选写入 outbound_links 并返回 url -> /jump/{ref} 映射。 */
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

/** 撤回某来源旧版本的外链引用（编辑或撤回时调用）。 */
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

/** 将已渲染 HTML 中的预览占位外链替换为持久化后的真实 /jump/{ref} 地址。 */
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
 * 生成安全的 H2/H3 锚点 slug（统一 h- 前缀防 DOM clobbering，支持可选 scopePrefix 隔离不同楼层，并去重）。
 */
export function createHeadingSlugger(scopePrefix?: string) {
  const used = new Map<string, number>();
  const prefix = normalizeScopePrefix(scopePrefix);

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
    const prefixed = prefix ? `h-${prefix}-${base}` : `h-${base}`;
    const count = used.get(prefixed) ?? 0;
    used.set(prefixed, count + 1);
    if (count === 0) {
      return prefixed;
    }
    return `${prefixed}-${count + 1}`;
  };
}

function normalizeAnchorSlug(raw: string): string {
  const cleaned = raw
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "note";
}

function getDiffLineClass(lineText: string): string | null {
  if (lineText.startsWith("+") && !lineText.startsWith("+++")) return "code-line-add";
  if (lineText.startsWith("-") && !lineText.startsWith("---")) return "code-line-del";
  return null;
}

function renderPlainCodeBlock(
  code: string,
  langLabel: string,
  blockIndex: number,
  fallbackReason?: string,
): string {
  const normalizedCode = code.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const lines = normalizedCode.split("\n");
  const isDiff = langLabel === "diff" || langLabel === "patch";
  const linesHtml = lines
    .map((line, idx) => {
      const diffCls = isDiff ? getDiffLineClass(line) : null;
      const cls = diffCls ? `code-line ${diffCls}` : "code-line";
      return `<span class="${cls}" data-line="${idx + 1}">${escapeHtmlText(line)}</span>`;
    })
    .join("\n");
  const extraAttr = fallbackReason ? ` data-highlight-fallback="${escapeHtmlAttr(fallbackReason)}"` : "";
  const safeLang = escapeHtmlAttr((langLabel || "text").replace(/[^a-z0-9_+#-]/gi, "").slice(0, 32) || "text");
  return (
    `<div class="code-block" data-lang="${safeLang}" data-block-index="${blockIndex}"${extraAttr}>` +
    `<pre class="shiki" data-lang="${safeLang}" data-block-index="${blockIndex}" data-code="${escapeHtmlAttr(normalizedCode)}">` +
    `<code class="language-${safeLang}">${linesHtml}</code>` +
    `</pre></div>\n`
  );
}

async function renderHighlightedCodeBlock(
  code: string,
  lang: SupportedCodeLanguageId,
  blockIndex: number,
): Promise<string> {
  const normalizedCode = code.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const highlighter = await loadLanguage(lang);
  const result = highlighter.codeToTokens(normalizedCode, {
    lang,
    themes: {
      light: "github-light",
      dark: "github-dark",
    },
    defaultColor: "light",
  });

  const isDiff = lang === "diff";
  const linesHtml = result.tokens
    .map((line, lineIdx) => {
      const rawLineText = line.map((t) => t.content).join("");
      const diffCls = isDiff ? getDiffLineClass(rawLineText) : null;
      const lineCls = diffCls ? `code-line ${diffCls}` : "code-line";
      const inner = line
        .map((token) => {
          const classes = mapTokenClasses(token);
          const safeText = escapeHtmlText(token.content);
          if (classes.length === 0) return safeText;
          return `<span class="${classes.join(" ")}">${safeText}</span>`;
        })
        .join("");
      return `<span class="${lineCls}" data-line="${lineIdx + 1}">${inner}</span>`;
    })
    .join("\n");

  return (
    `<div class="code-block" data-lang="${lang}" data-block-index="${blockIndex}">` +
    `<pre class="shiki" data-lang="${lang}" data-block-index="${blockIndex}" data-code="${escapeHtmlAttr(normalizedCode)}">` +
    `<code class="language-${lang}">${linesHtml}</code>` +
    `</pre></div>\n`
  );
}

function isAllowedLocalUploadSrc(src: string): boolean {
  if (!src.startsWith("/api/uploads/")) return false;
  return /^\/api\/uploads\/[1-9][0-9]*$/.test(src);
}

function extractAlignClassFromStyle(style?: string): "of-align-left" | "of-align-center" | "of-align-right" | null {
  if (!style) return null;
  const match = style.match(/text-align\s*:\s*(left|center|right)/i);
  if (!match) return null;
  const dir = match[1]!.toLowerCase();
  if (dir === "left") return "of-align-left";
  if (dir === "center") return "of-align-center";
  if (dir === "right") return "of-align-right";
  return null;
}

/**
 * 最终严格白名单消毒：
 * - 允许 data:image/png;base64, 仅限 <img class="of-mermaid-img">
 * - 普通用户图片仍严格仅限 /api/uploads/{id}
 * - 禁 <script>、<style>、内联 style=、<svg>、on* 事件与危险协议
 * - 放行 ol[start]、th/td[class=of-align-*]、li.task-list-item[data-task]、sup.fn-ref、section.footnotes、of-callout、KaTeX/MathML 安全标签
 */
function sanitizeRenderedHtml(rawHtml: string): string {
  const allowedTags = Array.from(
    new Set([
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
      "sup",
      "section",
      "figure",
      "figcaption",
      "details",
      "summary",
      ...KATEX_ALLOWED_TAGS,
    ]),
  );

  const allowedLangClassSet = new Set(
    HIGHLIGHT_LANG_WHITELIST.map((l) => `language-${l}`).concat(["language-text"]),
  );

  return sanitizeHtml(rawHtml, {
    allowedTags,
    allowedAttributes: {
      a: [
        "id",
        "href",
        "title",
        "rel",
        "target",
        "referrerpolicy",
        "class",
        "aria-label",
        "data-outbound-host",
        "data-outbound-token",
        "data-outbound-preview",
      ],
      img: ["class", "src", "alt", "title", "loading", "decoding"],
      h2: ["id"],
      h3: ["id"],
      ol: ["start", "class"],
      li: ["id", "class", "data-task"],
      sup: ["class"],
      section: ["class", "aria-label"],
      figure: ["class", "data-mermaid-kind"],
      details: ["class"],
      blockquote: ["class", "data-code-cite", "data-code-cite-state"],
      div: [
        "class",
        "data-lang",
        "data-block-index",
        "data-highlight-fallback",
        "data-callout",
        "data-mermaid-error",
        "data-reason",
        "data-math-display",
        "data-math-error",
        "data-code",
      ],
      pre: ["class", "data-lang", "data-block-index", "data-line-start", "data-line-end", "data-code"],
      code: ["class"],
      span: [
        "class",
        "aria-hidden",
        "data-line",
        "data-reason",
        "data-math-error",
        "data-code",
      ],
      th: ["colspan", "rowspan", "class"],
      td: ["colspan", "rowspan", "class"],
      math: ["xmlns", "display"],
      annotation: ["encoding"],
      mo: ["stretchy", "fence", "separator", "lspace", "rspace", "accent", "form", "maxsize", "minsize", "movablelimits", "symmetric"],
      mspace: ["width", "height", "depth"],
      mtable: ["columnalign", "rowalign", "columnspacing", "rowspacing"],
      mtd: ["columnalign", "rowalign", "columnspan", "rowspan"],
      mfrac: ["linethickness"],
      mi: ["mathvariant"],
      mn: ["mathvariant"],
      mtext: ["mathvariant"],
      mover: ["accent"],
      munder: ["accentunder"],
      munderover: ["accent", "accentunder"],
      p: ["class"],
    },
    allowedSchemes: ["http", "https", "data"],
    allowedSchemesByTag: {
      a: ["http", "https"],
      // 注意：img 的 data: 仅在 transformTags 中针对 class="of-mermaid-img" 且精确匹配 png base64 放行
      img: ["http", "https", "data"],
    },
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      h1: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.id && SAFE_HEADING_ID_RE.test(attribs.id)) {
          out.id = attribs.id;
        }
        return { tagName: "h2", attribs: out };
      },
      h2: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.id && SAFE_HEADING_ID_RE.test(attribs.id)) {
          out.id = attribs.id;
        }
        return { tagName, attribs: out };
      },
      h3: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.id && SAFE_HEADING_ID_RE.test(attribs.id)) {
          out.id = attribs.id;
        }
        return { tagName, attribs: out };
      },
      ol: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.start && /^\d+$/.test(attribs.start)) {
          const n = Number.parseInt(attribs.start, 10);
          if (Number.isFinite(n) && n >= 0 && n <= 1_000_000) {
            out.start = String(n);
          }
        }
        if (attribs.class === "fn-list") {
          out.class = "fn-list";
        }
        return { tagName, attribs: out };
      },
      li: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.class === "task-list-item") {
          out.class = "task-list-item";
          if (attribs["data-task"] === "checked" || attribs["data-task"] === "unchecked") {
            out["data-task"] = attribs["data-task"];
          }
        }
        if (attribs.id && SAFE_FN_ID_RE.test(attribs.id)) {
          out.id = attribs.id;
        }
        return { tagName, attribs: out };
      },
      th: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.colspan && /^\d+$/.test(attribs.colspan)) out.colspan = attribs.colspan;
        if (attribs.rowspan && /^\d+$/.test(attribs.rowspan)) out.rowspan = attribs.rowspan;
        const alignCls =
          attribs.class === "of-align-left" ||
          attribs.class === "of-align-center" ||
          attribs.class === "of-align-right"
            ? attribs.class
            : extractAlignClassFromStyle(attribs.style);
        if (alignCls) out.class = alignCls;
        return { tagName, attribs: out };
      },
      td: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.colspan && /^\d+$/.test(attribs.colspan)) out.colspan = attribs.colspan;
        if (attribs.rowspan && /^\d+$/.test(attribs.rowspan)) out.rowspan = attribs.rowspan;
        const alignCls =
          attribs.class === "of-align-left" ||
          attribs.class === "of-align-center" ||
          attribs.class === "of-align-right"
            ? attribs.class
            : extractAlignClassFromStyle(attribs.style);
        if (alignCls) out.class = alignCls;
        return { tagName, attribs: out };
      },
      p: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.class === "of-callout-title" || attribs.class === "of-mermaid-fallback-msg") {
          out.class = attribs.class;
        }
        return { tagName, attribs: out };
      },
      sup: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.class === "fn-ref") out.class = "fn-ref";
        return { tagName, attribs: out };
      },
      section: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.class === "footnotes") {
          out.class = "footnotes";
          if (attribs["aria-label"]) out["aria-label"] = attribs["aria-label"].slice(0, 40);
        }
        return { tagName, attribs: out };
      },
      figure: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.class === "of-mermaid-figure") {
          out.class = "of-mermaid-figure";
          if (attribs["data-mermaid-kind"] === "flowchart" || attribs["data-mermaid-kind"] === "sequenceDiagram") {
            out["data-mermaid-kind"] = attribs["data-mermaid-kind"];
          }
        }
        return { tagName, attribs: out };
      },
      details: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.class === "of-mermaid-details") out.class = "of-mermaid-details";
        return { tagName, attribs: out };
      },
      blockquote: (_tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        const classes = (attribs.class ?? "").split(/\s+/).filter(Boolean);
        if (classes.includes("of-code-cite-ref")) {
          out.class = "of-code-cite-ref";
          const rawCite = attribs["data-code-cite"];
          if (rawCite && isSafeCodeCiteDataAttr(rawCite)) {
            out["data-code-cite"] = rawCite.trim();
          }
          const state = attribs["data-code-cite-state"];
          if (
            state === "pending" ||
            state === "resolved" ||
            state === "unavailable" ||
            state === "stale"
          ) {
            out["data-code-cite-state"] = state;
          }
        }
        return { tagName: "blockquote", attribs: out };
      },
      div: (tagName, attribs): sanitizeHtml.Tag => {
        const classes = (attribs.class ?? "").split(/\s+/).filter(Boolean);
        const safeClasses = classes.filter(
          (c) =>
            c === "code-block" ||
            c === "of-callout" ||
            ALLOWED_CALLOUT_CLASSES.includes(c) ||
            c === "of-mermaid-fallback" ||
            c === "of-math-block" ||
            c === "of-math-error" ||
            c === "of-code-cite-header" ||
            c === "of-code-cite-placeholder",
        );
        const out: sanitizeHtml.Attributes = {};
        if (safeClasses.length > 0) out.class = safeClasses.join(" ");
        if (attribs["data-lang"] !== undefined) out["data-lang"] = attribs["data-lang"];
        if (attribs["data-block-index"] && /^\d+$/.test(attribs["data-block-index"])) {
          out["data-block-index"] = attribs["data-block-index"];
        }
        if (attribs["data-highlight-fallback"]) {
          out["data-highlight-fallback"] = attribs["data-highlight-fallback"];
        }
        if (attribs["data-callout"] && Object.hasOwn(CALLOUT_LABELS, attribs["data-callout"])) {
          out["data-callout"] = attribs["data-callout"];
        }
        if (attribs["data-mermaid-error"] === "1") out["data-mermaid-error"] = "1";
        if (attribs["data-reason"]) out["data-reason"] = attribs["data-reason"];
        if (attribs["data-math-display"] === "1") out["data-math-display"] = "1";
        if (attribs["data-math-error"] === "1") out["data-math-error"] = "1";
        if (attribs["data-code"] !== undefined) out["data-code"] = attribs["data-code"];
        return { tagName, attribs: out };
      },
      pre: (tagName, attribs): sanitizeHtml.Tag => {
        const classes = (attribs.class ?? "")
          .split(/\s+/)
          .filter((c) => c === "shiki" || c === "of-mermaid-source" || c === "of-code-cite-snippet");
        const out: sanitizeHtml.Attributes = {};
        if (classes.length > 0) out.class = classes.join(" ");
        if (attribs["data-lang"] !== undefined) out["data-lang"] = attribs["data-lang"];
        if (attribs["data-block-index"] && /^\d+$/.test(attribs["data-block-index"])) {
          out["data-block-index"] = attribs["data-block-index"];
        }
        if (attribs["data-line-start"] && /^[1-9][0-9]*$/.test(attribs["data-line-start"])) {
          out["data-line-start"] = attribs["data-line-start"];
        }
        if (attribs["data-line-end"] && /^[1-9][0-9]*$/.test(attribs["data-line-end"])) {
          out["data-line-end"] = attribs["data-line-end"];
        }
        if (attribs["data-code"] !== undefined) out["data-code"] = attribs["data-code"];
        return { tagName, attribs: out };
      },
      code: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.class) {
          if (allowedLangClassSet.has(attribs.class) || /^language-[a-z0-9_+#-]{1,32}$/i.test(attribs.class)) {
            out.class = attribs.class;
          }
        }
        return { tagName, attribs: out };
      },
      span: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.class) {
          const safe = attribs.class
            .split(/\s+/)
            .filter((cls) => ALLOWED_SPAN_STATIC_CLASSES.has(cls) || KATEX_SPAN_CLASS_RE.test(cls));
          if (safe.length > 0) out.class = safe.join(" ");
        }
        if (attribs["aria-hidden"] === "true") out["aria-hidden"] = "true";
        if (attribs["data-line"] && /^\d+$/.test(attribs["data-line"])) out["data-line"] = attribs["data-line"];
        if (attribs["data-reason"]) out["data-reason"] = attribs["data-reason"];
        if (attribs["data-math-error"] === "1") out["data-math-error"] = "1";
        if (attribs["data-code"] !== undefined) out["data-code"] = attribs["data-code"];
        return { tagName, attribs: out };
      },
      img: (tagName, attribs): sanitizeHtml.Tag => {
        const src = attribs.src ?? "";
        // 仅允许静态 Mermaid 生成器输出的 PNG Base64 data URI
        if (attribs.class === "of-mermaid-img" && MERMAID_DATA_URI_RE.test(src)) {
          return {
            tagName,
            attribs: {
              class: "of-mermaid-img",
              src,
              alt: (attribs.alt ?? "").slice(0, 300),
            } as sanitizeHtml.Attributes,
          };
        }
        // 普通用户图片严格仅限 /api/uploads/{id}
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
        // 合法站内代码引用链接（#code-... 或 /t/{id}?cite=...#code-...）
        if (isSafeCodeCiteHref(href)) {
          return { tagName, attribs: { href } };
        }
        // 脚注往返链接与纯页内锚点
        if (href.startsWith("#") && SAFE_FRAGMENT_RE.test(href) && href.length <= 140) {
          const outAttribs: sanitizeHtml.Attributes = { href };
          if (attribs.id && SAFE_FNREF_ID_RE.test(attribs.id)) {
            outAttribs.id = attribs.id;
          }
          if (attribs.class === "fn-backref") {
            outAttribs.class = "fn-backref";
          }
          if (attribs["aria-label"]) {
            outAttribs["aria-label"] = attribs["aria-label"].slice(0, 40);
          }
          return { tagName, attribs: outAttribs };
        }
        const isJump =
          href.startsWith("/jump/") ||
          attribs["data-outbound-preview"] === "1" ||
          Boolean(attribs["data-outbound-token"]);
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
  // 去掉 Mermaid base64 图片标签、折叠查看源码按钮文案与系统代码引用块（防止摘要/索引展开已不可见的引用代码）
  const cleaned = html
    .replace(/<blockquote\b[^>]*\bclass="of-code-cite-ref"[^>]*>[\s\S]*?<\/blockquote>/gi, " ")
    .replace(/<img\b[^>]*class="of-mermaid-img"[^>]*>/gi, " ")
    .replace(/<summary\b[^>]*>.*?<\/summary>/gi, " ")
    // KaTeX 中同时有 MathML 与 visual HTML，去掉 aria-hidden 的 visual 重复层以免纯文本重复
    .replace(/<span\b[^>]*class="katex-html"[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>(?=\s*<\/span>)/gi, "");

  return cleaned
    .replace(/<\/?(?:span|strong|em|code|a|del|s|b|i|sup|sub|math|semantics|mrow|mi|mn|mo|mtext|mspace|msup|msub|msubsup|mfrac|msqrt|mroot|mover|munder|munderover|mtable|mtr|mtd|annotation)\b[^>]*>/gi, "")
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
 * 扫描并转换 GFM 提示块（[!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION]）。
 * 支持顶层及嵌套引用。
 */
function applyCalloutPlugin(md: MarkdownIt): void {
  md.core.ruler.after("block", "of_callouts", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length - 3; i += 1) {
      const open = tokens[i]!;
      if (open.type !== "blockquote_open") continue;

      const pOpen = tokens[i + 1]!;
      const inline = tokens[i + 2]!;
      if (pOpen.type !== "paragraph_open" || inline.type !== "inline") continue;

      const match = inline.content.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\r?\n|$)/i);
      if (!match) continue;

      const kind = match[1]!.toLowerCase();
      const label = CALLOUT_LABELS[kind] ?? kind.toUpperCase();

      // 找到匹配的 blockquote_close
      let depth = 1;
      let closeIdx = -1;
      for (let j = i + 1; j < tokens.length; j += 1) {
        if (tokens[j]!.type === "blockquote_open") depth += 1;
        if (tokens[j]!.type === "blockquote_close") {
          depth -= 1;
          if (depth === 0) {
            closeIdx = j;
            break;
          }
        }
      }
      if (closeIdx < 0) continue;

      open.type = "callout_open";
      open.tag = "div";
      open.meta = { kind, label };
      tokens[closeIdx]!.type = "callout_close";
      tokens[closeIdx]!.tag = "div";

      // 剥离首行 [!TYPE] 标记，保留后续正文；若仅含标题行则移除该空段落
      const restContent = inline.content.slice(match[0].length);
      const titleOpen = new state.Token("callout_title_open", "p", 1);
      titleOpen.attrSet("class", "of-callout-title");
      const titleText = new state.Token("text", "", 0);
      titleText.content = label;
      const titleClose = new state.Token("callout_title_close", "p", -1);

      if (restContent.trim().length > 0) {
        inline.content = restContent;
        // 重新解析 inline children 会由后续 inline ruler 执行（当前处于 block 之后、inline 之前！）
        tokens.splice(i + 1, 0, titleOpen, titleText, titleClose);
      } else {
        // 首段只有 [!NOTE] 时替换该段落为标题
        tokens.splice(i + 1, 3, titleOpen, titleText, titleClose);
      }
    }
  });

  md.renderer.rules.callout_open = (tokens, idx) => {
    const meta = tokens[idx]?.meta as { kind?: string } | undefined;
    const kind = meta?.kind && Object.hasOwn(CALLOUT_LABELS, meta.kind) ? meta.kind : "note";
    return `<div class="of-callout of-callout-${kind}" data-callout="${kind}">\n`;
  };
  md.renderer.rules.callout_close = () => `</div>\n`;
  md.renderer.rules.callout_title_open = () => `<p class="of-callout-title">`;
  md.renderer.rules.callout_title_close = () => `</p>\n`;
}

/**
 * 只读 GFM 任务清单插件：将 `- [x] text` / `- [ ] text` 转为 `li.task-list-item` + 受控视觉 span，无交互 input。
 */
function applyTaskListPlugin(md: MarkdownIt): void {
  md.core.ruler.after("inline", "of_task_lists", (state) => {
    const tokens = state.tokens;
    for (let i = 2; i < tokens.length; i += 1) {
      const inline = tokens[i]!;
      const pOpen = tokens[i - 1]!;
      const liOpen = tokens[i - 2]!;
      if (inline.type !== "inline" || pOpen.type !== "paragraph_open" || liOpen.type !== "list_item_open") {
        continue;
      }
      const children = inline.children;
      if (!children || children.length === 0) continue;
      const first = children[0]!;
      if (first.type !== "text") continue;

      const match = first.content.match(/^\[([ xX])\]\s+/);
      if (!match) continue;

      const checked = match[1]!.toLowerCase() === "x";
      liOpen.attrSet("class", "task-list-item");
      liOpen.attrSet("data-task", checked ? "checked" : "unchecked");
      first.content = first.content.slice(match[0].length);

      const boxToken = new state.Token("task_box", "span", 0);
      boxToken.meta = { checked };
      // 插在 list_item_open 之后、paragraph_open 之前，匹配 CSS `li.task-list-item[data-task="checked"] > .of-task-box`
      tokens.splice(i - 1, 0, boxToken);
      i += 1;
    }
  });

  md.renderer.rules.task_box = (tokens, idx) => {
    const checked = Boolean((tokens[idx]?.meta as { checked?: boolean } | undefined)?.checked);
    return `<span class="of-task-box" aria-hidden="true">${checked ? "✓" : ""}</span>`;
  };
}

interface FootnoteState {
  defs: Map<string, string>;
  order: string[];
  labelToIndex: Map<string, number>;
  refCounts: Map<string, number>;
}

/**
 * 原生脚注插件：支持 `[^id]: 定义`（含缩进续行）和行内 `[^id]` 引用及往返链接。
 * 同一 label 多次引用时分配唯一 `fnref-{mid}`、`fnref-{mid}-2`... 并生成独立往返链接（`↩` / `↩¹` `↩²`）。
 * 通过 markdown-it block/inline/core 规则运行，天然避开代码块、行内代码与数学公式。
 */
function applyFootnotePlugin(md: MarkdownIt, scopePrefix: string): void {
  const getState = (env: Record<string, unknown>): FootnoteState => {
    let fn = env.__ofFootnotes as FootnoteState | undefined;
    if (!fn) {
      fn = { defs: new Map(), order: [], labelToIndex: new Map(), refCounts: new Map() };
      env.__ofFootnotes = fn;
    }
    return fn;
  };

  md.block.ruler.before("reference", "of_footnote_def", (state, startLine, endLine, silent) => {
    // 跳过 blockquote 内的脚注定义
    if (state.parentType === "blockquote") return false;
    const startPos = state.bMarks[startLine]! + state.tShift[startLine]!;
    const maxPos = state.eMarks[startLine]!;
    const lineText = state.src.slice(startPos, maxPos);
    const match = lineText.match(/^\[\^([^\s\]^]+)\]:\s*(.*)$/);
    if (!match) return false;
    if (silent) return true;

    const label = match[1]!;
    const parts: string[] = [match[2] ?? ""];
    let nextLine = startLine + 1;
    while (nextLine < endLine) {
      const ls = state.bMarks[nextLine]! + state.tShift[nextLine]!;
      const le = state.eMarks[nextLine]!;
      const raw = state.src.slice(state.bMarks[nextLine]!, le);
      if (ls === le) break;
      if (/^(?:\t| {2,})/.test(raw)) {
        parts.push(raw.replace(/^(?:\t| {2,4})/, ""));
        nextLine += 1;
        continue;
      }
      break;
    }

    const fn = getState(state.env as Record<string, unknown>);
    if (!fn.defs.has(label)) {
      fn.defs.set(label, parts.join("\n").trim());
    }
    state.line = nextLine;
    return true;
  }, { alt: ["paragraph", "reference"] });

  md.inline.ruler.after("image", "of_footnote_ref", (state, silent) => {
    const src = state.src;
    const pos = state.pos;
    if (src.charCodeAt(pos) !== 0x5b /* [ */ || src.charCodeAt(pos + 1) !== 0x5e /* ^ */) {
      return false;
    }
    const closeIdx = src.indexOf("]", pos + 2);
    if (closeIdx < 0 || closeIdx > pos + 64) return false;
    const label = src.slice(pos + 2, closeIdx);
    if (!label || /\s/.test(label)) return false;

    const fn = getState(state.env as Record<string, unknown>);
    if (!fn.defs.has(label)) return false;

    if (!silent) {
      let num = fn.labelToIndex.get(label);
      if (num === undefined) {
        fn.order.push(label);
        num = fn.order.length;
        fn.labelToIndex.set(label, num);
      }
      const occ = (fn.refCounts.get(label) ?? 0) + 1;
      fn.refCounts.set(label, occ);
      const token = state.push("of_footnote_ref", "sup", 0);
      token.meta = { label, num, occ };
    }
    state.pos = closeIdx + 1;
    return true;
  });

  const makeIds = (label: string, num: number, occ = 1) => {
    const slug = `${normalizeAnchorSlug(label)}-${num}`;
    const mid = scopePrefix ? `${scopePrefix}-${slug}` : slug;
    return {
      refId: occ <= 1 ? `fnref-${mid}` : `fnref-${mid}-${occ}`,
      fnId: `fn-${mid}`,
    };
  };

  md.renderer.rules.of_footnote_ref = (tokens, idx) => {
    const meta = tokens[idx]?.meta as { label: string; num: number; occ?: number } | undefined;
    if (!meta) return "";
    const { refId, fnId } = makeIds(meta.label, meta.num, meta.occ ?? 1);
    return `<sup class="fn-ref"><a id="${escapeHtmlAttr(refId)}" href="#${escapeHtmlAttr(fnId)}">[${meta.num}]</a></sup>`;
  };

  md.core.ruler.push("of_footnote_tail", (state) => {
    const fn = getState(state.env as Record<string, unknown>);
    if (fn.order.length === 0) return;

    const sectionOpen = new state.Token("of_footnotes_open", "section", 1);
    sectionOpen.meta = { count: fn.order.length };
    const listOpen = new state.Token("of_footnotes_list_open", "ol", 1);
    state.tokens.push(sectionOpen, listOpen);

    for (const label of fn.order) {
      const num = fn.labelToIndex.get(label)!;
      const body = fn.defs.get(label) ?? "";
      const totalOcc = Math.max(1, fn.refCounts.get(label) ?? 1);
      const { fnId } = makeIds(label, num, 1);

      const liOpen = new state.Token("of_footnote_item_open", "li", 1);
      liOpen.meta = { fnId };
      const pOpen = new state.Token("paragraph_open", "p", 1);
      const inline = new state.Token("inline", "", 0);
      inline.content = body;
      inline.children = [];
      state.md.inline.parse(body, state.md, state.env, inline.children);

      const backrefs: InstanceType<typeof state.Token>[] = [];
      for (let occ = 1; occ <= totalOcc; occ += 1) {
        const { refId } = makeIds(label, num, occ);
        const backref = new state.Token("of_footnote_backref", "a", 0);
        backref.meta = { refId, occ, totalOcc };
        backrefs.push(backref);
      }

      const pClose = new state.Token("paragraph_close", "p", -1);
      const liClose = new state.Token("of_footnote_item_close", "li", -1);

      state.tokens.push(liOpen, pOpen, inline, ...backrefs, pClose, liClose);
    }

    state.tokens.push(
      new state.Token("of_footnotes_list_close", "ol", -1),
      new state.Token("of_footnotes_close", "section", -1),
    );
  });

  md.renderer.rules.of_footnotes_open = () => `<section class="footnotes" aria-label="脚注">\n`;
  md.renderer.rules.of_footnotes_close = () => `</section>\n`;
  md.renderer.rules.of_footnotes_list_open = () => `<ol class="fn-list">\n`;
  md.renderer.rules.of_footnotes_list_close = () => `</ol>\n`;
  md.renderer.rules.of_footnote_item_open = (tokens, idx) => {
    const fnId = String((tokens[idx]?.meta as { fnId?: string } | undefined)?.fnId ?? "fn-note");
    return `<li id="${escapeHtmlAttr(fnId)}">`;
  };
  md.renderer.rules.of_footnote_item_close = () => `</li>\n`;
  md.renderer.rules.of_footnote_backref = (tokens, idx) => {
    const meta = tokens[idx]?.meta as
      | { refId?: string; occ?: number; totalOcc?: number }
      | undefined;
    const refId = String(meta?.refId ?? "fnref-note");
    const occ = meta?.occ ?? 1;
    const totalOcc = meta?.totalOcc ?? 1;
    if (totalOcc <= 1) {
      return ` <a class="fn-backref" href="#${escapeHtmlAttr(refId)}" aria-label="返回引用位置">↩</a>`;
    }
    return ` <a class="fn-backref" href="#${escapeHtmlAttr(refId)}" aria-label="返回第 ${occ} 处引用位置">↩${toSuperscriptDigits(occ)}</a>`;
  };
}

/**
 * 幂等纯函数：为已渲染 HTML 中的标题锚点、脚注 ID/往返链接及同篇旧标题内部链接补全楼层作用域前缀。
 * - 统一改写：h2[id]/h3[id]、li[id="fn-..."]、a[id="fnref-..."]、a[href="#fn-..."]、a[href="#fnref-..."] 以及指向同篇旧标题的 a[href="#..."]
 * - 绝不改写 #code-、#floor-、外部链接或非同篇锚点
 * - 幂等：已带 scopePrefix 前缀的锚点不会重复加前缀
 */
export function ensureHtmlAnchorScope(html: string, scopePrefix: string): string {
  const prefix = normalizeScopePrefix(scopePrefix);
  if (!html || !prefix) return html;

  const headingIdMap = new Map<string, string>();
  const prefixDash = `${prefix}-`;
  const hPrefixDash = `h-${prefix}-`;
  const fnPrefixDash = `fn-${prefix}-`;
  const fnrefPrefixDash = `fnref-${prefix}-`;

  const scopeHeadingId = (oldId: string): string => {
    if (oldId.startsWith(hPrefixDash) || oldId.startsWith(prefixDash)) {
      return oldId;
    }
    if (oldId.startsWith("h-")) {
      return `h-${prefix}-${oldId.slice(2)}`;
    }
    return `${prefix}-${oldId}`;
  };

  // 第 1 遍：处理 h2[id] / h3[id] 并收集旧标题 id 映射
  let scoped = html.replace(
    /<(h[23])(\b[^>]*)\bid="([^"]+)"([^>]*)>/gi,
    (full, tag: string, before: string, oldId: string, after: string) => {
      const nextId = scopeHeadingId(oldId);
      if (nextId !== oldId) {
        headingIdMap.set(oldId, nextId);
      }
      return `<${tag}${before}id="${nextId}"${after}>`;
    },
  );

  // 第 2 遍：处理 li[id="fn-..."]
  scoped = scoped.replace(
    /<li(\b[^>]*)\bid="(fn-[^"]+)"([^>]*)>/gi,
    (full, before: string, oldId: string, after: string) => {
      if (oldId.startsWith(fnPrefixDash)) return full;
      const nextId = `fn-${prefix}-${oldId.slice(3)}`;
      return `<li${before}id="${nextId}"${after}>`;
    },
  );

  // 第 3 遍：处理 a[id="fnref-..."] 与 a[href="#..."]（绝不触碰 #code- / #floor- / 外部链接）
  scoped = scoped.replace(/<a\b([^>]*)>/gi, (full, attrs: string) => {
    let nextAttrs = attrs;

    // 重写 id="fnref-..."
    nextAttrs = nextAttrs.replace(
      /\bid="(fnref-[^"]+)"/i,
      (idMatch, oldId: string) => {
        if (oldId.startsWith(fnrefPrefixDash)) return idMatch;
        return `id="fnref-${prefix}-${oldId.slice(6)}"`;
      },
    );

    // 重写 href="#..."
    nextAttrs = nextAttrs.replace(
      /\bhref="(#[^"]*)"/i,
      (hrefMatch, rawHref: string) => {
        if (rawHref.startsWith("#code-") || rawHref.startsWith("#floor-")) {
          return hrefMatch;
        }
        if (rawHref.startsWith("#fn-")) {
          const idPart = rawHref.slice(1);
          if (idPart.startsWith(fnPrefixDash)) return hrefMatch;
          return `href="#fn-${prefix}-${idPart.slice(3)}"`;
        }
        if (rawHref.startsWith("#fnref-")) {
          const idPart = rawHref.slice(1);
          if (idPart.startsWith(fnrefPrefixDash)) return hrefMatch;
          return `href="#fnref-${prefix}-${idPart.slice(6)}"`;
        }
        const rawTarget = rawHref.slice(1);
        const directMapped = headingIdMap.get(rawTarget);
        if (directMapped) {
          return `href="#${directMapped}"`;
        }
        if (rawTarget.includes("%")) {
          try {
            const decoded = decodeURIComponent(rawTarget);
            const decodedMapped = headingIdMap.get(decoded);
            if (decodedMapped) {
              return `href="#${encodeURIComponent(decodedMapped)}"`;
            }
          } catch {
            // 忽略非法百分号编码
          }
        }
        return hrefMatch;
      },
    );

    return `<a${nextAttrs}>`;
  });

  return scoped;
}

/**
 * R5.2 结构化代码引用指令块级插件：
 * - 仅匹配顶层单行结构化指令，绝不吞并紧随其后的用户正文；
 * - 默认仅输出带 `data-code-cite` 的占位 `<blockquote class="of-code-cite-ref" data-code-cite-state="pending">`，
 *   绝不把原楼代码明文写入持久化 `body_html`；
 * - 若调用方显式传入 `resolvedCodeCitations`（如预览/非持久化场景），可注入已校验片段并仍经过最终消毒。
 */
function applyCodeCiteDirectivePlugin(
  md: MarkdownIt,
  resolvedCodeCitations?: ReadonlyMap<string, string>,
): void {
  md.block.ruler.before(
    "blockquote",
    "of_code_cite_ref",
    (state, startLine, _endLine, silent) => {
      if (state.parentType !== "root") return false;
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
      const startPos = state.bMarks[startLine]! + state.tShift[startLine]!;
      const maxPos = state.eMarks[startLine]!;
      if (startPos >= maxPos) return false;
      const lineText = state.src.slice(startPos, maxPos);
      if (!lineText.startsWith(">") || !lineText.includes("?cite=")) return false;

      const directive = parseCodeCiteDirectiveLine(lineText);
      if (!directive) return false;
      if (silent) return true;

      const token = state.push("of_code_cite_ref", "blockquote", 0);
      token.map = [startLine, startLine + 1];
      token.meta = { directive };
      state.line = startLine + 1;
      return true;
    },
    { alt: ["paragraph", "reference", "blockquote"] },
  );

  md.renderer.rules.of_code_cite_ref = (tokens, idx) => {
    const directive = (tokens[idx]?.meta as { directive?: ReturnType<typeof parseCodeCiteDirectiveLine> } | undefined)
      ?.directive;
    if (!directive) return "";
    const encoded = encodeCodeCiteDataAttr(directive);
    const preResolved = resolvedCodeCitations?.get(encoded);
    if (preResolved) {
      return preResolved;
    }
    const sourceLabel = formatCodeCiteSourceLabel(directive.kind, directive.floor);
    const rangeLabel = formatCodeCiteRangeLabel(directive.startLine, directive.endLine);
    const label = `引用${sourceLabel}代码 r${directive.revision} · 块 ${directive.blockIndex} · ${rangeLabel}`;
    const href = buildCodeCiteHref(directive);
    return (
      `<blockquote class="of-code-cite-ref" data-code-cite="${escapeHtmlAttr(encoded)}" data-code-cite-state="pending">` +
      `<div class="of-code-cite-header"><a href="${escapeHtmlAttr(href)}">${escapeHtmlText(label)}</a></div>` +
      `<div class="of-code-cite-placeholder">原楼代码引用将在展示时按当前权限实时加载。</div>` +
      `</blockquote>\n`
    );
  };
}

function createBaseMarkdownIt(options?: {
  scopePrefix?: string;
  registerMath?: (source: string, displayMode: boolean) => string;
  resolvedCodeCitations?: ReadonlyMap<string, string>;
}): MarkdownIt {
  const md = new MarkdownItCtor({
    html: false,
    linkify: true,
    typographer: false,
    breaks: true,
  });

  md.linkify.set({ fuzzyEmail: false, fuzzyLink: false, fuzzyIP: false });
  applyCodeCiteDirectivePlugin(md, options?.resolvedCodeCitations);
  applyCalloutPlugin(md);
  if (options?.registerMath) {
    registerMathPlugin(md, options.registerMath);
  }
  applyFootnotePlugin(md, normalizeScopePrefix(options?.scopePrefix));
  applyTaskListPlugin(md);
  return md;
}

/**
 * 基于 markdown-it AST 提取正文中去重后的 @username 提及列表。
 * 严格跳过 fenced code（含嵌套四反引号/四波浪线）、缩进 code_block、inline code、math 与 blockquote 引用原文。
 */
export function extractMentionedUsernamesFromMarkdown(markdown: string): string[] {
  if (!markdown) return [];
  const normalized = markdown.replace(/\r\n/g, "\n");
  const md = createBaseMarkdownIt({
    registerMath: () => "",
  });
  const tokens = md.parse(normalized, {});
  const found = new Set<string>();
  let blockquoteDepth = 0;

  for (const token of tokens) {
    if (token.type === "blockquote_open" || token.type === "callout_open") {
      blockquoteDepth += 1;
      continue;
    }
    if (token.type === "blockquote_close" || token.type === "callout_close") {
      blockquoteDepth = Math.max(0, blockquoteDepth - 1);
      continue;
    }
    if (blockquoteDepth > 0) continue;
    if (token.type !== "inline" || !token.children) continue;

    for (const child of token.children) {
      if (child.type !== "text") continue;
      for (const match of child.content.matchAll(MENTION_RE)) {
        const username = match[1]?.trim();
        if (username) found.add(username.toLowerCase());
      }
    }
  }

  return [...found].slice(0, 20);
}

/** 从 heading 的 inline token 提取可读纯文本（去除标记符号，保留行内代码）。 */
function extractHeadingPlainText(inlineToken: { content?: string; children?: Array<{ type: string; content: string }> | null } | undefined): string {
  if (!inlineToken) return "";
  if (inlineToken.children && inlineToken.children.length > 0) {
    const parts: string[] = [];
    for (const child of inlineToken.children) {
      if (child.type === "text" || child.type === "code_inline") {
        parts.push(child.content);
      } else if (child.type === "math_inline") {
        parts.push(child.content);
      }
    }
    const joined = parts.join("").trim();
    if (joined) return joined.slice(0, 200);
  }
  return (inlineToken.content ?? "").replace(/`([^`]*)`/g, "$1").trim().slice(0, 200);
}

/**
 * 统一的 Markdown 服务端渲染器（主题、回复、楼主追加、编辑、预览共用同一渲染链）。
 * - renderVersion = 2
 * - 禁原始 HTML / 内联事件 / 脚本协议 / iframe / SVG / 远端图片
 * - Shiki 按需懒加载双主题高亮（单块 ≤20 KiB，全文 ≤20 块，其余降级纯文本）
 * - 支持 KaTeX 安全数学公式（禁 trust/style/svg）与 Mermaid 静态 PNG（零 SVG 泄漏）
 * - 支持可选 scopePrefix 隔离多楼层锚点与脚注 ID
 * - 复制源文本放 data-code，行号仅存 data-line 属性
 * - 最终经过 sanitize-html 严格白名单消毒
 */
export async function renderMarkdown(
  markdown: string,
  options: RenderMarkdownOptions = {},
): Promise<RenderMarkdownResult> {
  const safeInput = typeof markdown === "string" ? markdown.replace(/\r\n/g, "\n") : "";
  const scopePrefix = normalizeScopePrefix(options.scopePrefix);
  const slugger = createHeadingSlugger(scopePrefix);
  const toc: TocItem[] = [];
  const outboundLinks: OutboundLinkCandidate[] = [];
  const placeholders: Array<{ token: string; html: string }> = [];
  const codeTasks: Array<{ token: string; code: string; rawLang: string; blockIndex: number }> = [];
  const mathTasks: Array<{ token: string; source: string; displayMode: boolean }> = [];

  let totalBlocks = 0;
  let highlightedBlocks = 0;
  let plainFallbackBlocks = 0;
  let mermaidBlocks = 0;
  let mathBlocks = 0;

  const md = createBaseMarkdownIt({
    scopePrefix,
    resolvedCodeCitations: options.resolvedCodeCitations,
    registerMath: (source, displayMode) => {
      mathBlocks += 1;
      const marker = `OF_MATH_PLACEHOLDER_${mathBlocks}_${crypto.randomBytes(6).toString("hex")}`;
      mathTasks.push({ token: marker, source, displayMode });
      return displayMode ? `<div data-math-placeholder="${marker}"></div>` : `<span data-math-placeholder="${marker}"></span>`;
    },
  });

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

  // 代码块 / Mermaid 块统一占位，跳过 Markdown 与 URL/提及解析
  const registerCodeBlock = (code: string, info: string): string => {
    totalBlocks += 1;
    const rawLang = (info.trim().split(/\s+/)[0] ?? "").toLowerCase();
    const marker = `OF_CODE_PLACEHOLDER_${totalBlocks}_${crypto.randomBytes(6).toString("hex")}`;
    codeTasks.push({ token: marker, code, rawLang, blockIndex: totalBlocks });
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

  // 表格列对齐：将 markdown-it 默认的 style="text-align:*" 转换为受控 class，禁止内联 style
  const rewriteTableAlign = (
    tokens: Array<{ attrGet: (k: string) => string | number | null; attrSet: (k: string, v: string) => void }>,
    idx: number,
  ) => {
    const token = tokens[idx];
    if (!token) return;
    const style = token.attrGet("style");
    const alignCls = extractAlignClassFromStyle(style !== null ? String(style) : undefined);
    if (alignCls) {
      token.attrSet("class", alignCls);
      token.attrSet("style", "");
    }
  };
  const defaultThOpen = md.renderer.rules.th_open;
  md.renderer.rules.th_open = (tokens, idx, opts, env, self) => {
    rewriteTableAlign(tokens, idx);
    return defaultThOpen ? defaultThOpen(tokens, idx, opts, env, self) : self.renderToken(tokens, idx, opts);
  };
  const defaultTdOpen = md.renderer.rules.td_open;
  md.renderer.rules.td_open = (tokens, idx, opts, env, self) => {
    rewriteTableAlign(tokens, idx);
    return defaultTdOpen ? defaultTdOpen(tokens, idx, opts, env, self) : self.renderToken(tokens, idx, opts);
  };

  // 链接规范化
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

  // H1→H2 安全映射，H2/H3 锚点与 TOC（防 DOM clobbering、支持 scopePrefix、文档内去重）
  const headingLevelStack: number[] = [];
  md.renderer.rules.heading_open = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return "";
    const levelNum = Number.parseInt(token.tag.slice(1), 10);
    const effectiveLevel = levelNum === 1 ? 2 : levelNum;
    headingLevelStack.push(effectiveLevel);

    if (effectiveLevel === 2 || effectiveLevel === 3) {
      const inlineToken = tokens[idx + 1];
      const plainHeading = extractHeadingPlainText(inlineToken && inlineToken.type === "inline" ? inlineToken : undefined);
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

  let html = md.render(safeInput, {});

  // 渲染数学公式（按需调用 KaTeX，无公式帖不产生额外成本）
  for (const task of mathTasks) {
    const mathRes = renderMathExpression(task.source, task.displayMode);
    placeholders.push({
      token: task.displayMode
        ? `<div data-math-placeholder="${task.token}"></div>`
        : `<span data-math-placeholder="${task.token}"></span>`,
      html: mathRes.html,
    });
  }

  // 渲染代码块与安全静态 Mermaid
  for (const task of codeTasks) {
    const marker = `<div data-code-placeholder="${task.token}"></div>`;

    if (task.rawLang === "mermaid") {
      mermaidBlocks += 1;
      const mermaidRes = await renderStaticMermaid(task.code);
      placeholders.push({ token: marker, html: mermaidRes.html });
      continue;
    }

    // 精确按围栏内部 token.content UTF-8 字节数（含结尾 LF）判定 ≤20,480 字节（20 KiB）
    const byteLen = Buffer.byteLength(task.code, "utf8");
    const canonicalLang = resolveCodeLanguage(task.rawLang);

    if (highlightedBlocks >= MAX_HIGHLIGHT_BLOCKS) {
      plainFallbackBlocks += 1;
      placeholders.push({
        token: marker,
        html: renderPlainCodeBlock(task.code, task.rawLang || "text", task.blockIndex, "block_limit"),
      });
      continue;
    }

    if (byteLen > MAX_CODE_BLOCK_BYTES) {
      plainFallbackBlocks += 1;
      placeholders.push({
        token: marker,
        html: renderPlainCodeBlock(task.code, task.rawLang || "text", task.blockIndex, "size_limit"),
      });
      continue;
    }

    if (!canonicalLang) {
      plainFallbackBlocks += 1;
      placeholders.push({
        token: marker,
        html: renderPlainCodeBlock(
          task.code,
          task.rawLang || "text",
          task.blockIndex,
          task.rawLang ? "unsupported_lang" : undefined,
        ),
      });
      continue;
    }

    try {
      const highlighted = await renderHighlightedCodeBlock(task.code, canonicalLang, task.blockIndex);
      highlightedBlocks += 1;
      placeholders.push({ token: marker, html: highlighted });
    } catch {
      plainFallbackBlocks += 1;
      placeholders.push({
        token: marker,
        html: renderPlainCodeBlock(task.code, canonicalLang, task.blockIndex, "highlight_error"),
      });
    }
  }

  // 在消毒前替换占位符，确保全部输出（含高亮代码、公式、Mermaid）统一经过 sanitize-html
  for (const item of placeholders) {
    html = html.replace(item.token, () => item.html);
  }

  const sanitized = sanitizeRenderedHtml(html);

  return {
    html: sanitized,
    toc,
    outboundLinks,
    plainText: stripTagsToPlainText(sanitized),
    renderVersion: RENDER_VERSION,
    highlightStats: {
      totalBlocks,
      highlightedBlocks,
      plainFallbackBlocks,
      mermaidBlocks,
      mathBlocks,
    },
  };
}

/** 快捷方法：提取 Markdown 纯文本（供摘要/搜索/邮件使用）。 */
export async function extractMarkdownPlainText(markdown: string, maxLength = 400): Promise<string> {
  const rendered = await renderMarkdown(markdown, { isPreview: true });
  return rendered.plainText.slice(0, maxLength);
}
