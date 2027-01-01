import MarkdownItCtor from "markdown-it";
import sanitizeHtml from "sanitize-html";
import { getAppPool } from "@/db/client";
import {
  buildCodeCiteHref,
  computeCodeCiteDigest,
  decodeCodeCiteDataAttr,
  encodeCodeCiteDataAttr,
  formatCodeCiteRangeLabel,
  formatCodeCiteSourceLabel,
  type CodeCiteDirective,
  type CodeCiteKind,
} from "@/lib/code-cite";
import {
  ALLOWED_TOKEN_CLASSES,
  loadLanguage,
  mapTokenClasses,
  resolveCodeLanguage,
} from "@/modules/community/code-languages";
import type { DbQueryable } from "@/modules/identity/session";

const MAX_CITE_SNIPPET_BYTES = 16 * 1024;
const MAX_CITE_SNIPPET_LINES = 200;
const MAX_DYNAMIC_HIGHLIGHT_BLOCKS = 20;

const ALLOWED_SNIPPET_SPAN_CLASSES = new Set<string>([
  ...ALLOWED_TOKEN_CLASSES,
  "code-line",
  "code-line-add",
  "code-line-del",
]);

const CODE_CITE_BLOCK_RE = /<blockquote\b([^>]*)>([\s\S]*?)<\/blockquote>/gi;
const CLASS_ATTR_RE = /\bclass="([^"]*)"/i;
const DATA_CODE_CITE_ATTR_RE = /\bdata-code-cite="([^"]*)"/i;

export interface CodeCiteViewerContext {
  /** 当前宿主主题 ID（同帖引用校验基准；缺失时除允许跨帖或管理员外一律按无权处理） */
  topicId?: string | null;
  /** 当前查看者用户 ID（未登录访客传 null/undefined） */
  viewerId?: string | null;
  /** 当前查看者角色（如 guest / member / moderator / admin / owner） */
  viewerRole?: string | null;
  /** 站点是否允许公开阅读；明确为 false 且未登录访客时一律不展开 */
  sitePublic?: boolean;
  /** 是否显式允许跨帖展开已公开来源（默认 false，严防跨帖越权） */
  allowCrossTopic?: boolean;
  /** 可选：自定义数据库连接（测试或事务注入，默认 getAppPool()） */
  db?: DbQueryable;
}

export interface CodeCiteSourceRecord {
  kind: CodeCiteKind;
  contentId: string;
  topicId: string;
  authorId: string;
  topicAuthorId: string;
  status: string;
  topicStatus: string;
  categoryStatus: string;
  version: number;
  bodyMd: string;
  bodyHtml: string;
}

export interface CodeCiteSourceStore {
  topics: ReadonlyMap<string, CodeCiteSourceRecord>;
  comments: ReadonlyMap<string, CodeCiteSourceRecord>;
  updates: ReadonlyMap<string, CodeCiteSourceRecord>;
  /** 当前查看者屏蔽的作者 ID 集合 */
  blockedAuthorIds: ReadonlySet<string>;
}

export interface ExtractedCodeBlock {
  blockIndex: number;
  rawLang: string;
  normalizedCode: string;
  lines: string[];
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

function unescapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function sanitizeSafeLang(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_+#-]/g, "").slice(0, 32);
  return cleaned || "text";
}

function getDiffLineClass(lineText: string): string | null {
  if (lineText.startsWith("+") && !lineText.startsWith("+++")) return "code-line-add";
  if (lineText.startsWith("-") && !lineText.startsWith("---")) return "code-line-del";
  return null;
}

function isAdminOrOwnerRole(role?: string | null): boolean {
  return role === "admin" || role === "owner";
}

function makeSourceKey(kind: CodeCiteKind, contentId: string): string {
  return `${kind}:${contentId}`;
}

/**
 * 与 render.ts 同构的 Markdown 代码块抽取（按文档顺序计数 fence 与 code_block，从 1 起始）。
 */
export function extractCodeBlocksFromMarkdown(markdown: string): ExtractedCodeBlock[] {
  if (!markdown) return [];
  const safeInput = markdown.replace(/\r\n/g, "\n");
  const md = new MarkdownItCtor({
    html: false,
    linkify: false,
    typographer: false,
    breaks: true,
  });
  const tokens = md.parse(safeInput, {});
  const blocks: ExtractedCodeBlock[] = [];
  let blockIndex = 0;

  for (const token of tokens) {
    if (token.type !== "fence" && token.type !== "code_block") continue;
    blockIndex += 1;
    const rawLang =
      token.type === "fence"
        ? (token.info.trim().split(/\s+/)[0] ?? "").toLowerCase()
        : "";
    const normalizedCode = token.content.replace(/\r\n/g, "\n").replace(/\n$/, "");
    blocks.push({
      blockIndex,
      rawLang,
      normalizedCode,
      lines: normalizedCode.split("\n"),
    });
  }

  return blocks;
}

/**
 * 从预渲染的来源 body_html 中按块号与完整 data-code 精确匹配，复用既有的 Shiki 高亮行片段。
 * 返回经过严格白名单消毒的 <span class="code-line" data-line="...">...</span> 序列，若未命中则返回 null。
 */
function tryExtractHighlightedLinesFromHtml(
  sourceBodyHtml: string,
  blockIndex: number,
  expectedNormalizedCode: string,
  startLine: number,
  endLine: number,
): { lang: string; linesHtml: string } | null {
  if (!sourceBodyHtml || !sourceBodyHtml.includes(`data-block-index="${blockIndex}"`)) {
    return null;
  }

  const preRe = /<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi;
  let preMatch: RegExpExecArray | null;
  while ((preMatch = preRe.exec(sourceBodyHtml)) !== null) {
    const attrs = preMatch[1] ?? "";
    const blkMatch = /\bdata-block-index="([1-9][0-9]*)"/i.exec(attrs);
    if (!blkMatch || Number.parseInt(blkMatch[1]!, 10) !== blockIndex) continue;

    const codeAttrMatch = /\bdata-code="([^"]*)"/i.exec(attrs);
    if (!codeAttrMatch) return null;
    const htmlCode = unescapeHtmlAttr(codeAttrMatch[1]!).replace(/\r\n/g, "\n").replace(/\n$/, "");
    if (htmlCode !== expectedNormalizedCode) return null;

    const langMatch = /\bdata-lang="([^"]*)"/i.exec(attrs);
    const lang = sanitizeSafeLang(langMatch?.[1] ?? "text");
    const inner = preMatch[2] ?? "";
    const extracted = extractLineSpansByRange(inner, startLine, endLine);
    if (!extracted) return null;

    const sanitized = sanitizeHtml(extracted, {
      allowedTags: ["span"],
      allowedAttributes: {
        span: ["class", "data-line"],
      },
      disallowedTagsMode: "discard",
      transformTags: {
        span: (_tag, spanAttribs): sanitizeHtml.Tag => {
          const out: sanitizeHtml.Attributes = {};
          if (spanAttribs.class) {
            const safe = spanAttribs.class
              .split(/\s+/)
              .filter((c) => ALLOWED_SNIPPET_SPAN_CLASSES.has(c));
            if (safe.length > 0) out.class = safe.join(" ");
          }
          if (spanAttribs["data-line"] && /^[1-9][0-9]*$/.test(spanAttribs["data-line"])) {
            out["data-line"] = spanAttribs["data-line"];
          }
          return { tagName: "span", attribs: out };
        },
      },
    });
    return { lang, linesHtml: sanitized };
  }
  return null;
}

/** 深度感知提取 `<span class="code-line..." data-line="N">...</span>`，避免正则提前截断嵌套 span。 */
function extractLineSpansByRange(
  preInnerHtml: string,
  startLine: number,
  endLine: number,
): string | null {
  const lineHtmlByNum = new Map<number, string>();
  const openRe = /<span\b[^>]*\bclass="[^"]*\bcode-line\b[^"]*"[^>]*\bdata-line="([1-9][0-9]*)"[^>]*>/gi;
  let match: RegExpExecArray | null;

  while ((match = openRe.exec(preInnerHtml)) !== null) {
    const lineNum = Number.parseInt(match[1]!, 10);
    const spanStart = match.index;
    let cursor = openRe.lastIndex;
    let depth = 1;

    while (depth > 0 && cursor < preInnerHtml.length) {
      const nextOpen = preInnerHtml.indexOf("<span", cursor);
      const nextClose = preInnerHtml.indexOf("</span>", cursor);
      if (nextClose < 0) {
        return null;
      }
      if (nextOpen >= 0 && nextOpen < nextClose) {
        const afterOpen = preInnerHtml[nextOpen + 5] ?? "";
        if (afterOpen === ">" || afterOpen === " " || afterOpen === "\t" || afterOpen === "\n") {
          depth += 1;
        }
        cursor = nextOpen + 5;
      } else {
        depth -= 1;
        cursor = nextClose + 7;
      }
    }
    if (depth !== 0) return null;

    if (lineNum >= startLine && lineNum <= endLine) {
      lineHtmlByNum.set(lineNum, preInnerHtml.slice(spanStart, cursor));
    }
    openRe.lastIndex = cursor;
  }

  if (lineHtmlByNum.size === 0) return null;
  const parts: string[] = [];
  for (let ln = startLine; ln <= endLine; ln += 1) {
    const item = lineHtmlByNum.get(ln);
    if (!item) return null;
    parts.push(item);
  }
  return parts.join("\n");
}

function renderPlainSnippetLines(
  lines: readonly string[],
  startLine: number,
  lang: string,
): string {
  const isDiff = lang === "diff" || lang === "patch";
  return lines
    .map((line, idx) => {
      const diffCls = isDiff ? getDiffLineClass(line) : null;
      const cls = diffCls ? `code-line ${diffCls}` : "code-line";
      return `<span class="${cls}" data-line="${startLine + idx}">${escapeHtmlText(line)}</span>`;
    })
    .join("\n");
}

async function renderHighlightedSnippetLines(
  snippet: string,
  startLine: number,
  rawLang: string,
): Promise<{ lang: string; linesHtml: string }> {
  const canonicalLang = resolveCodeLanguage(rawLang);
  const safeLang = sanitizeSafeLang(canonicalLang ?? rawLang);
  const fallbackLines = snippet.split("\n");

  if (!canonicalLang || Buffer.byteLength(snippet, "utf8") > MAX_CITE_SNIPPET_BYTES) {
    return {
      lang: safeLang,
      linesHtml: renderPlainSnippetLines(fallbackLines, startLine, safeLang),
    };
  }

  try {
    const highlighter = await loadLanguage(canonicalLang);
    const result = highlighter.codeToTokens(snippet, {
      lang: canonicalLang,
      themes: {
        light: "github-light",
        dark: "github-dark",
      },
      defaultColor: "light",
    });
    const isDiff = canonicalLang === "diff";
    const linesHtml = result.tokens
      .map((line, idx) => {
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
        return `<span class="${lineCls}" data-line="${startLine + idx}">${inner}</span>`;
      })
      .join("\n");
    return { lang: canonicalLang, linesHtml };
  } catch {
    return {
      lang: safeLang,
      linesHtml: renderPlainSnippetLines(fallbackLines, startLine, safeLang),
    };
  }
}

function renderCitationHeaderHtml(directive: CodeCiteDirective): string {
  const sourceLabel = formatCodeCiteSourceLabel(directive.kind, directive.floor);
  const rangeLabel = formatCodeCiteRangeLabel(directive.startLine, directive.endLine);
  const label = `引用${sourceLabel}代码 r${directive.revision} · 块 ${directive.blockIndex} · ${rangeLabel}`;
  const href = buildCodeCiteHref(directive);
  return `<div class="of-code-cite-header"><a href="${escapeHtmlAttr(href)}">${escapeHtmlText(label)}</a></div>`;
}

function renderUnavailableCitationHtml(
  encoded: string | null,
  directive: CodeCiteDirective | null,
  message = "原楼当前不可见，已隐藏引用代码。",
): string {
  const dataAttr = encoded ? ` data-code-cite="${escapeHtmlAttr(encoded)}"` : "";
  const header = directive
    ? renderCitationHeaderHtml(directive)
    : `<div class="of-code-cite-header"><span class="of-code-cite-label">代码引用不可用</span></div>`;
  return (
    `<blockquote class="of-code-cite-ref"${dataAttr} data-code-cite-state="unavailable">` +
    header +
    `<div class="of-code-cite-placeholder">${escapeHtmlText(message)}</div>` +
    `</blockquote>`
  );
}

function renderStaleCitationHtml(
  encoded: string,
  directive: CodeCiteDirective,
  message: string,
): string {
  return (
    `<blockquote class="of-code-cite-ref" data-code-cite="${escapeHtmlAttr(encoded)}" data-code-cite-state="stale">` +
    renderCitationHeaderHtml(directive) +
    `<div class="of-code-cite-placeholder">${escapeHtmlText(message)}</div>` +
    `</blockquote>`
  );
}

function renderResolvedCitationHtml(params: {
  encoded: string;
  directive: CodeCiteDirective;
  lang: string;
  selectedSnippet: string;
  linesHtml: string;
  truncated: boolean;
}): string {
  const { encoded, directive, lang, selectedSnippet, linesHtml, truncated } = params;
  const safeLang = sanitizeSafeLang(lang);
  const truncateNote = truncated
    ? `<div class="of-code-cite-placeholder">引用范围过长，已仅展示前 ${MAX_CITE_SNIPPET_LINES} 行。</div>`
    : "";
  return (
    `<blockquote class="of-code-cite-ref" data-code-cite="${escapeHtmlAttr(encoded)}" data-code-cite-state="resolved">` +
    renderCitationHeaderHtml(directive) +
    `<pre class="of-code-cite-snippet" data-lang="${safeLang}" data-block-index="${directive.blockIndex}" data-line-start="${directive.startLine}" data-line-end="${directive.endLine}" data-code="${escapeHtmlAttr(selectedSnippet)}">` +
    `<code class="language-${safeLang}">${linesHtml}</code>` +
    `</pre>` +
    truncateNote +
    `</blockquote>`
  );
}

interface ParsedCitationMatch {
  encoded: string;
  directive: CodeCiteDirective;
}

function collectCitationsFromHtmlList(htmlList: readonly string[]): ParsedCitationMatch[] {
  const seen = new Set<string>();
  const collected: ParsedCitationMatch[] = [];

  for (const html of htmlList) {
    if (!html || !html.includes("of-code-cite-ref")) continue;
    CODE_CITE_BLOCK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CODE_CITE_BLOCK_RE.exec(html)) !== null) {
      const attrs = match[1] ?? "";
      const clsMatch = CLASS_ATTR_RE.exec(attrs);
      const classes = (clsMatch?.[1] ?? "").split(/\s+/).filter(Boolean);
      if (!classes.includes("of-code-cite-ref")) continue;
      const dataMatch = DATA_CODE_CITE_ATTR_RE.exec(attrs);
      const raw = dataMatch?.[1];
      if (!raw || seen.has(raw)) continue;
      seen.add(raw);
      const directive = decodeCodeCiteDataAttr(raw);
      if (!directive) continue;
      collected.push({ encoded: encodeCodeCiteDataAttr(directive), directive });
    }
  }

  return collected;
}

function evaluateCitationVisibility(
  directive: CodeCiteDirective,
  store: CodeCiteSourceStore,
  ctx: Pick<CodeCiteViewerContext, "topicId" | "viewerId" | "viewerRole" | "sitePublic" | "allowCrossTopic">,
):
  | { state: "ok"; source: CodeCiteSourceRecord; block: ExtractedCodeBlock; selectedSnippet: string; displayLines: string[]; truncated: boolean }
  | { state: "unavailable"; reason: string }
  | { state: "stale"; reason: string } {
  const isGuest = !ctx.viewerId;

  // 若站点明确关闭公开访问且为访客，一律隐藏
  if (ctx.sitePublic === false && isGuest) {
    return { state: "unavailable", reason: "原楼当前不可见，已隐藏引用代码。" };
  }

  // 跨帖归属与授权校验：同帖允许；跨帖需显式 allowCrossTopic 或管理员/所有者身份
  const hostTopicId = ctx.topicId?.trim() || null;
  const isSameTopic = hostTopicId !== null && directive.topicId === hostTopicId;
  if (!isSameTopic && !ctx.allowCrossTopic && !isAdminOrOwnerRole(ctx.viewerRole)) {
    return { state: "unavailable", reason: "原楼不在当前主题且无跨帖查看权限，已隐藏引用代码。" };
  }

  const source =
    directive.kind === "t"
      ? store.topics.get(directive.contentId)
      : directive.kind === "c"
        ? store.comments.get(directive.contentId)
        : store.updates.get(directive.contentId);

  if (!source) {
    return { state: "unavailable", reason: "原楼已删除或不存在，无法展示引用代码。" };
  }

  // 严防伪造 topicId 拼接其他主题下的回复/追加
  if (source.topicId !== directive.topicId) {
    return { state: "unavailable", reason: "原楼归属校验未通过，无法展示引用代码。" };
  }

  // 分类必须启用
  if (source.categoryStatus !== "active") {
    return { state: "unavailable", reason: "原楼所在分区当前不可见，已隐藏引用代码。" };
  }

  // 宿主主题必须公开（pending_review 仅作者本人可见，访客一律不可见）
  const topicPublic = source.topicStatus === "published" || source.topicStatus === "locked";
  const viewerOwnsTopic = !isGuest && ctx.viewerId === source.topicAuthorId;
  if (!topicPublic && !(source.topicStatus === "pending_review" && viewerOwnsTopic)) {
    return { state: "unavailable", reason: "原楼当前不可见，已隐藏引用代码。" };
  }

  // 回复与追加必须为 published（隐藏/删除/折叠/待审/撤回一律不可见）
  if (directive.kind === "c" || directive.kind === "u") {
    if (source.status !== "published") {
      return { state: "unavailable", reason: "原楼当前不可见，已隐藏引用代码。" };
    }
  }

  // 屏蔽名单检查（若查看者屏蔽了来源作者或宿主主题作者，不展开原文）
  if (!isGuest) {
    if (store.blockedAuthorIds.has(source.authorId)) {
      return { state: "unavailable", reason: "你已屏蔽该作者，已隐藏引用代码。" };
    }
    if (source.topicAuthorId !== source.authorId && store.blockedAuthorIds.has(source.topicAuthorId)) {
      return { state: "unavailable", reason: "原楼当前不可见，已隐藏引用代码。" };
    }
  }

  // 无摘要的旧指令严格校对版本号，防止回填新版同号行；
  // 带 128 位 SHA-256 摘要的新指令以实际引用行摘要为准（兼容版主隐藏/恢复/折叠时仅递增乐观锁 version 而未改正文）。
  if (directive.digest === undefined && source.version !== directive.revision) {
    return {
      state: "stale",
      reason: `原代码已变更（引用修订 r${directive.revision} 已失效），未回填新版同号行代码。`,
    };
  }

  const blocks = extractCodeBlocksFromMarkdown(source.bodyMd);
  const block = blocks.find((b) => b.blockIndex === directive.blockIndex);
  if (!block) {
    return {
      state: "stale",
      reason: "原代码已变更，引用指向的代码块已不存在。",
    };
  }

  if (directive.startLine > block.lines.length || directive.endLine > block.lines.length) {
    return {
      state: "stale",
      reason: "原代码已变更，引用指向的代码行范围已失效。",
    };
  }

  const fullSlice = block.lines.slice(directive.startLine - 1, directive.endLine);
  const fullSnippet = fullSlice.join("\n");

  // 摘要一致性强校验：无论 version 是否递增，只要引用代码内容有变即判失效、严禁回填
  if (directive.digest !== undefined) {
    const liveDigest = computeCodeCiteDigest(fullSnippet);
    if (liveDigest !== directive.digest) {
      return {
        state: "stale",
        reason: "原代码内容已变更，引用摘要不匹配，未回填新版代码。",
      };
    }
  }

  const truncated = fullSlice.length > MAX_CITE_SNIPPET_LINES;
  const displayLines = truncated ? fullSlice.slice(0, MAX_CITE_SNIPPET_LINES) : fullSlice;
  const selectedSnippet = displayLines.join("\n");

  return {
    state: "ok",
    source,
    block,
    selectedSnippet,
    displayLines,
    truncated,
  };
}

/**
 * 纯函数代码引用解析器（无 DB 依赖，方便单测穷举所有权限/修订/屏蔽/恢复场景）。
 * 始终完整保留引用楼用户手写的正文，仅替换 `<blockquote class="of-code-cite-ref" ...>`。
 */
export function resolveCodeCitationsPure(
  html: string,
  store: CodeCiteSourceStore,
  ctx: Pick<CodeCiteViewerContext, "topicId" | "viewerId" | "viewerRole" | "sitePublic" | "allowCrossTopic">,
): string {
  if (!html || !html.includes("of-code-cite-ref")) return html;

  return html.replace(CODE_CITE_BLOCK_RE, (fullMatch, attrs: string) => {
    const clsMatch = CLASS_ATTR_RE.exec(attrs);
    const classes = (clsMatch?.[1] ?? "").split(/\s+/).filter(Boolean);
    if (!classes.includes("of-code-cite-ref")) {
      return fullMatch;
    }

    const dataMatch = DATA_CODE_CITE_ATTR_RE.exec(attrs);
    const rawAttr = dataMatch?.[1] ?? null;
    const directive = decodeCodeCiteDataAttr(rawAttr);
    if (!directive) {
      return renderUnavailableCitationHtml(null, null, "代码引用标记无效，已隐藏内容。");
    }

    const encoded = encodeCodeCiteDataAttr(directive);
    const evalResult = evaluateCitationVisibility(directive, store, ctx);

    if (evalResult.state === "unavailable") {
      return renderUnavailableCitationHtml(encoded, directive, evalResult.reason);
    }
    if (evalResult.state === "stale") {
      return renderStaleCitationHtml(encoded, directive, evalResult.reason);
    }

    const reused = tryExtractHighlightedLinesFromHtml(
      evalResult.source.bodyHtml,
      directive.blockIndex,
      evalResult.block.normalizedCode,
      directive.startLine,
      directive.startLine + evalResult.displayLines.length - 1,
    );
    const lang = reused?.lang ?? sanitizeSafeLang(evalResult.block.rawLang);
    const linesHtml =
      reused?.linesHtml ??
      renderPlainSnippetLines(evalResult.displayLines, directive.startLine, lang);

    return renderResolvedCitationHtml({
      encoded,
      directive,
      lang,
      selectedSnippet: evalResult.selectedSnippet,
      linesHtml,
      truncated: evalResult.truncated,
    });
  });
}

async function loadCodeCiteSources(
  db: DbQueryable,
  directives: readonly CodeCiteDirective[],
  viewerId?: string | null,
): Promise<CodeCiteSourceStore> {
  const topicIds = new Set<string>();
  const commentIds = new Set<string>();
  const updateIds = new Set<string>();

  for (const d of directives) {
    if (d.kind === "t") topicIds.add(d.contentId);
    else if (d.kind === "c") commentIds.add(d.contentId);
    else updateIds.add(d.contentId);
  }

  const topicsMap = new Map<string, CodeCiteSourceRecord>();
  const commentsMap = new Map<string, CodeCiteSourceRecord>();
  const updatesMap = new Map<string, CodeCiteSourceRecord>();
  const authorIds = new Set<string>();

  if (topicIds.size > 0) {
    const res = await db.query<{
      id: string;
      author_id: string;
      status: string;
      version: string;
      body_md: string;
      body_html: string;
      cat_status: string;
    }>(
      `SELECT t."id"::text, t."author_id"::text, t."status", t."version"::text,
              t."body_md", t."body_html", c."status" AS cat_status
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE t."id" = ANY($1::bigint[])`,
      [[...topicIds]],
    );
    for (const r of res.rows) {
      authorIds.add(r.author_id);
      topicsMap.set(r.id, {
        kind: "t",
        contentId: r.id,
        topicId: r.id,
        authorId: r.author_id,
        topicAuthorId: r.author_id,
        status: r.status,
        topicStatus: r.status,
        categoryStatus: r.cat_status,
        version: Number(r.version),
        bodyMd: r.body_md,
        bodyHtml: r.body_html,
      });
    }
  }

  if (commentIds.size > 0) {
    const res = await db.query<{
      id: string;
      topic_id: string;
      author_id: string;
      topic_author_id: string;
      status: string;
      topic_status: string;
      cat_status: string;
      version: string;
      body_md: string;
      body_html: string;
    }>(
      `SELECT cm."id"::text, cm."topic_id"::text, cm."author_id"::text,
              t."author_id"::text AS topic_author_id,
              cm."status", t."status" AS topic_status, c."status" AS cat_status,
              cm."version"::text, cm."body_md", cm."body_html"
       FROM "comments" cm
       INNER JOIN "topics" t ON t."id" = cm."topic_id"
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE cm."id" = ANY($1::bigint[])`,
      [[...commentIds]],
    );
    for (const r of res.rows) {
      authorIds.add(r.author_id);
      authorIds.add(r.topic_author_id);
      commentsMap.set(r.id, {
        kind: "c",
        contentId: r.id,
        topicId: r.topic_id,
        authorId: r.author_id,
        topicAuthorId: r.topic_author_id,
        status: r.status,
        topicStatus: r.topic_status,
        categoryStatus: r.cat_status,
        version: Number(r.version),
        bodyMd: r.body_md,
        bodyHtml: r.body_html,
      });
    }
  }

  if (updateIds.size > 0) {
    const res = await db.query<{
      id: string;
      topic_id: string;
      author_id: string;
      topic_author_id: string;
      status: string;
      topic_status: string;
      cat_status: string;
      version: string;
      body_md: string;
      body_html: string;
    }>(
      `SELECT tu."id"::text, tu."topic_id"::text, tu."author_id"::text,
              t."author_id"::text AS topic_author_id,
              tu."status", t."status" AS topic_status, c."status" AS cat_status,
              tu."version"::text, tu."body_md", tu."body_html"
       FROM "topic_updates" tu
       INNER JOIN "topics" t ON t."id" = tu."topic_id"
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE tu."id" = ANY($1::bigint[])`,
      [[...updateIds]],
    );
    for (const r of res.rows) {
      authorIds.add(r.author_id);
      authorIds.add(r.topic_author_id);
      updatesMap.set(r.id, {
        kind: "u",
        contentId: r.id,
        topicId: r.topic_id,
        authorId: r.author_id,
        topicAuthorId: r.topic_author_id,
        status: r.status,
        topicStatus: r.topic_status,
        categoryStatus: r.cat_status,
        version: Number(r.version),
        bodyMd: r.body_md,
        bodyHtml: r.body_html,
      });
    }
  }

  const blockedAuthorIds = new Set<string>();
  if (viewerId && authorIds.size > 0) {
    const res = await db.query<{ blocked_id: string }>(
      `SELECT "blocked_id"::text
       FROM "blocks"
       WHERE "user_id" = $1 AND "blocked_id" = ANY($2::bigint[])`,
      [viewerId, [...authorIds]],
    );
    for (const r of res.rows) {
      blockedAuthorIds.add(r.blocked_id);
    }
  }

  return {
    topics: topicsMap,
    comments: commentsMap,
    updates: updatesMap,
    blockedAuthorIds,
  };
}

/**
 * 批量按实时权限与修订解析多段 HTML 中的 `<blockquote class="of-code-cite-ref">`。
 * 全页仅发起 1–4 条批量 PG SELECT 查询（无 N+1），若不包含引用标记则零查询直接原样返回。
 */
export async function hydrateCodeCitationsBatch(
  htmlList: readonly string[],
  ctx: CodeCiteViewerContext = {},
): Promise<string[]> {
  if (htmlList.length === 0) return [];
  const hasAnyRef = htmlList.some((h) => Boolean(h && h.includes("of-code-cite-ref")));
  if (!hasAnyRef) return [...htmlList];

  const uniqueMatches = collectCitationsFromHtmlList(htmlList);
  if (uniqueMatches.length === 0) {
    // 仍运行纯函数把非法/损坏的 data-code-cite 替换为不可用占位
    const emptyStore: CodeCiteSourceStore = {
      topics: new Map(),
      comments: new Map(),
      updates: new Map(),
      blockedAuthorIds: new Set(),
    };
    return htmlList.map((html) => resolveCodeCitationsPure(html, emptyStore, ctx));
  }

  const db = ctx.db ?? getAppPool();
  const store = await loadCodeCiteSources(
    db,
    uniqueMatches.map((m) => m.directive),
    ctx.viewerId,
  );

  // 对命中有效但来源 body_html 不含可用 Shiki 片段的引用，按上限做实时 Shiki 高亮回填
  const dynamicHtmlByKey = new Map<string, string>();
  let highlightedCount = 0;

  for (const match of uniqueMatches) {
    const evalResult = evaluateCitationVisibility(match.directive, store, ctx);
    if (evalResult.state !== "ok") continue;
    const reused = tryExtractHighlightedLinesFromHtml(
      evalResult.source.bodyHtml,
      match.directive.blockIndex,
      evalResult.block.normalizedCode,
      match.directive.startLine,
      match.directive.startLine + evalResult.displayLines.length - 1,
    );
    if (reused) continue;

    if (highlightedCount >= MAX_DYNAMIC_HIGHLIGHT_BLOCKS) continue;
    highlightedCount += 1;
    const rendered = await renderHighlightedSnippetLines(
      evalResult.selectedSnippet,
      match.directive.startLine,
      evalResult.block.rawLang,
    );
    const sourceKey = makeSourceKey(match.directive.kind, match.directive.contentId);
    dynamicHtmlByKey.set(
      `${match.encoded}|${sourceKey}`,
      renderResolvedCitationHtml({
        encoded: match.encoded,
        directive: match.directive,
        lang: rendered.lang,
        selectedSnippet: evalResult.selectedSnippet,
        linesHtml: rendered.linesHtml,
        truncated: evalResult.truncated,
      }),
    );
  }

  return htmlList.map((html) => {
    if (!html || !html.includes("of-code-cite-ref")) return html;
    return html.replace(CODE_CITE_BLOCK_RE, (fullMatch, attrs: string) => {
      const clsMatch = CLASS_ATTR_RE.exec(attrs);
      const classes = (clsMatch?.[1] ?? "").split(/\s+/).filter(Boolean);
      if (!classes.includes("of-code-cite-ref")) {
        return fullMatch;
      }
      const dataMatch = DATA_CODE_CITE_ATTR_RE.exec(attrs);
      const directive = decodeCodeCiteDataAttr(dataMatch?.[1] ?? null);
      if (!directive) {
        return renderUnavailableCitationHtml(null, null, "代码引用标记无效，已隐藏内容。");
      }
      const encoded = encodeCodeCiteDataAttr(directive);
      const dynamicHit = dynamicHtmlByKey.get(
        `${encoded}|${makeSourceKey(directive.kind, directive.contentId)}`,
      );
      if (dynamicHit) return dynamicHit;
      return resolveCodeCitationsPure(fullMatch, store, ctx);
    });
  });
}

/**
 * 实时按权限与修订解析单段 HTML 中的 `<blockquote class="of-code-cite-ref">`。
 */
export async function hydrateCodeCitationsInHtml(
  html: string,
  ctx: CodeCiteViewerContext = {},
): Promise<string> {
  const [hydrated] = await hydrateCodeCitationsBatch([html], ctx);
  return hydrated ?? html;
}
