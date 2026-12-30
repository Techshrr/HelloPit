import katex from "katex";
import type { MarkdownIt, StateBlock, StateInline } from "markdown-it";
import sanitizeHtml from "sanitize-html";

/**
 * 数学公式安全渲染模块（katex@0.19.6）。
 * - 固定 trust: false, strict: "warn", throwOnError: false, maxSize: 10, maxExpand: 200, output: "htmlAndMathml"
 * - 严格避免误解析普通金额（如 \$20、价格 $20 和 $30、跨段文本、代码块与行内代码内的 $）
 * - 解析失败保留可读错误包裹及原始源码文本（data-math-error="1" data-code="..."），不阻断正文
 * - 输出经 sanitize-html 受控白名单清洗：放行 KaTeX 与 MathML 必需标签及 class/aria-hidden，
 *   严禁 script、style（含内联 style 属性）、svg、on* 事件与外部 url()
 */

export const MAX_MATH_SOURCE_BYTES = 4 * 1024;
export const MAX_INLINE_MATH_LENGTH = 500;

export const KATEX_ALLOWED_TAGS = [
  "div",
  "span",
  "math",
  "semantics",
  "mrow",
  "mi",
  "mn",
  "mo",
  "mtext",
  "mspace",
  "ms",
  "msup",
  "msub",
  "msubsup",
  "mfrac",
  "msqrt",
  "mroot",
  "mover",
  "munder",
  "munderover",
  "mtable",
  "mtr",
  "mtd",
  "mpadded",
  "mphantom",
  "menclose",
  "annotation",
  "code",
] as const;

export const KATEX_ALLOWED_ATTRIBUTES: Record<string, string[]> = {
  div: ["class", "data-math-display", "data-math-error", "data-code"],
  span: ["class", "aria-hidden", "data-math-error", "data-code"],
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
};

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

/** 对 KaTeX 输出做严格白名单消毒（剥离 script/style/svg/on* 及任何外部 url()）。 */
export function sanitizeMathHtml(rawHtml: string): string {
  return sanitizeHtml(rawHtml, {
    allowedTags: [...KATEX_ALLOWED_TAGS],
    allowedAttributes: KATEX_ALLOWED_ATTRIBUTES,
    allowedSchemes: [],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      span: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.class) {
          // 仅保留安全字符构成的 class token
          const safeClass = attribs.class
            .split(/\s+/)
            .filter((cls) => /^[a-zA-Z0-9_-]+$/.test(cls))
            .join(" ");
          if (safeClass) out.class = safeClass;
        }
        if (attribs["aria-hidden"] === "true") out["aria-hidden"] = "true";
        if (attribs["data-math-error"] === "1") out["data-math-error"] = "1";
        if (attribs["data-code"] !== undefined) out["data-code"] = attribs["data-code"];
        return { tagName, attribs: out };
      },
      div: (tagName, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (attribs.class) {
          const safeClass = attribs.class
            .split(/\s+/)
            .filter((cls) => /^[a-zA-Z0-9_-]+$/.test(cls))
            .join(" ");
          if (safeClass) out.class = safeClass;
        }
        if (attribs["data-math-display"] === "1") out["data-math-display"] = "1";
        if (attribs["data-math-error"] === "1") out["data-math-error"] = "1";
        if (attribs["data-code"] !== undefined) out["data-code"] = attribs["data-code"];
        return { tagName, attribs: out };
      },
    },
  });
}

function renderMathError(source: string, displayMode: boolean): string {
  const normalized = source.replace(/\r\n/g, "\n");
  if (displayMode) {
    return (
      `<div class="of-math-block of-math-error" data-math-error="1" data-code="${escapeHtmlAttr(normalized)}">` +
      `<span class="of-math-error-label">公式解析失败，以下为原始源码：</span>` +
      `<code>${escapeHtmlText(normalized)}</code>` +
      `</div>\n`
    );
  }
  return (
    `<span class="of-math-error" data-math-error="1" data-code="${escapeHtmlAttr(normalized)}">` +
    `${escapeHtmlText(normalized)}` +
    `</span>`
  );
}

export interface RenderMathResult {
  html: string;
  ok: boolean;
  source: string;
  displayMode: boolean;
  error?: string;
}

/**
 * 渲染单个 TeX 表达式为经消毒的受控 HTML。
 * 先用 throwOnError: false 遵守要求配置，若检测出现 katex-error 或抛异常则回退到带原始源码的错误包裹。
 */
export function renderMathExpression(
  rawSource: string,
  displayMode: boolean,
): RenderMathResult {
  const source = rawSource.replace(/\r\n/g, "\n");
  if (Buffer.byteLength(source, "utf8") > MAX_MATH_SOURCE_BYTES) {
    return {
      html: renderMathError(source, displayMode),
      ok: false,
      source,
      displayMode,
      error: "size_limit",
    };
  }

  // 安全配置：严禁 trust、限制尺寸与宏展开次数，输出 htmlAndMathml；
  // 使用 strict: "warn" 但静默记录，避免单测控制台被预期警告淹没；同时检测 katex-error 产出源码回退。
  const baseOptions = {
    displayMode,
    trust: false as const,
    strict: "warn" as const,
    throwOnError: false,
    maxSize: 10,
    maxExpand: 200,
    output: "htmlAndMathml" as const,
  };

  try {
    const rendered = katex.renderToString(source, baseOptions);
    // KaTeX 在 throwOnError: false 下遇到语法错误会输出 class="katex-error"
    if (rendered.includes('class="katex-error"') || rendered.includes("katex-error")) {
      return {
        html: renderMathError(source, displayMode),
        ok: false,
        source,
        displayMode,
        error: "syntax_error",
      };
    }

    const sanitized = sanitizeMathHtml(rendered);
    if (displayMode) {
      return {
        html: `<div class="of-math-block" data-math-display="1">${sanitized}</div>\n`,
        ok: true,
        source,
        displayMode,
      };
    }
    return {
      html: `<span class="of-math-inline">${sanitized}</span>`,
      ok: true,
      source,
      displayMode,
    };
  } catch (err) {
    return {
      html: renderMathError(source, displayMode),
      ok: false,
      source,
      displayMode,
      error: err instanceof Error ? err.message : "render_error",
    };
  }
}

function isEscaped(src: string, pos: number): boolean {
  let backslashes = 0;
  let i = pos - 1;
  while (i >= 0 && src.charCodeAt(i) === 0x5c /* \ */) {
    backslashes += 1;
    i -= 1;
  }
  return backslashes % 2 === 1;
}

function isAsciiDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

/** 判断行内 $...$ 是否疑似普通货币金额文本（避免误解析）。 */
function looksLikeCurrencySpan(content: string): boolean {
  // 纯数字金额区间如 "20"、"20.50"、"20-30"
  if (/^\d+(?:[.,]\d+)?(?:\s*[-~–—/]\s*\d+(?:[.,]\d+)?)?$/.test(content)) {
    return true;
  }
  // 开头是金额数字并跟有空白或中文货币语境（如 "20 和 " / "20 起，满 "）
  if (/^\d+(?:[.,]\d+)?(?:\s|[\u4e00-\u9fff])/.test(content) && !/[\\^_={}]/.test(content)) {
    return true;
  }
  return false;
}

/**
 * 判断 markdown-it inline 规则中 pos 处是否为合法行内公式 `$...$`。
 * 与 Pandoc/texmath 规则一致并强化了货币防护。
 */
function parseInlineMath(state: StateInline, silent: boolean): boolean {
  const src = state.src;
  const start = state.pos;

  if (src.charCodeAt(start) !== 0x24 /* $ */) return false;
  if (isEscaped(src, start)) return false;
  // 块级 $$ 不在此处处理
  if (src.charCodeAt(start + 1) === 0x24 /* $ */) return false;
  // 开头 $ 前紧跟数字时跳过（如 5$x）
  if (start > 0 && isAsciiDigit(src.charCodeAt(start - 1))) return false;
  // 开头 $ 后紧跟空白时跳过（如 "$ 20"）
  const firstInner = src.charCodeAt(start + 1);
  if (Number.isNaN(firstInner) || isWhitespace(firstInner)) return false;

  let match = start + 1;
  while (match < state.posMax) {
    const ch = src.charCodeAt(match);
    // 禁止跨段
    if (ch === 0x0a && match + 1 < state.posMax && src.charCodeAt(match + 1) === 0x0a) {
      return false;
    }
    // 跳过反斜杠转义（例如 \$）
    if (ch === 0x5c /* \ */) {
      match += 2;
      continue;
    }
    if (ch === 0x24 /* $ */) {
      // 跳过连续 $$
      if (match + 1 < state.posMax && src.charCodeAt(match + 1) === 0x24) {
        return false;
      }
      // 闭合 $ 前紧跟空白则跳过
      if (isWhitespace(src.charCodeAt(match - 1))) {
        return false;
      }
      // 闭合 $ 后紧跟数字则跳过（如 "$20-$30"）
      if (match + 1 < state.posMax && isAsciiDigit(src.charCodeAt(match + 1))) {
        return false;
      }
      const content = src.slice(start + 1, match);
      if (content.length === 0 || content.length > MAX_INLINE_MATH_LENGTH) {
        return false;
      }
      if (looksLikeCurrencySpan(content)) {
        return false;
      }

      if (!silent) {
        const token = state.push("math_inline", "math", 0);
        token.markup = "$";
        token.content = content;
      }
      state.pos = match + 1;
      return true;
    }
    match += 1;
  }

  return false;
}

/**
 * 判断 markdown-it block 规则中 startLine 是否为块级公式 `$$...$$`。
 */
function parseBlockMath(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  const startPos = state.bMarks[startLine]! + state.tShift[startLine]!;
  const maxPos = state.eMarks[startLine]!;
  if (startPos + 2 > maxPos) return false;
  if (state.src.slice(startPos, startPos + 2) !== "$$") return false;

  const firstLineRest = state.src.slice(startPos + 2, maxPos).trim();

  // 单行形式：$$ E = mc^2 $$
  if (firstLineRest.length > 0 && firstLineRest.endsWith("$$") && firstLineRest.length >= 2) {
    const inner = firstLineRest.slice(0, -2).trim();
    if (inner.length === 0) return false;
    if (silent) return true;
    const token = state.push("math_block", "math", 0);
    token.block = true;
    token.markup = "$$";
    token.content = inner;
    token.map = [startLine, startLine + 1];
    state.line = startLine + 1;
    return true;
  }

  // 多行形式：起止行均以 $$ 标识
  if (firstLineRest.length > 0 && !firstLineRest.endsWith("$$")) {
    // 起始行后带非空文本但非单行闭合，允许后续行找到闭合 $$（防止无闭合吞段）
  }

  let nextLine = startLine;
  let foundClosing = false;
  let closingContentBefore = "";

  while (nextLine + 1 < endLine) {
    nextLine += 1;
    const lineStart = state.bMarks[nextLine]! + state.tShift[nextLine]!;
    const lineEnd = state.eMarks[nextLine]!;
    const lineText = state.src.slice(lineStart, lineEnd);
    const trimmed = lineText.trim();
    if (trimmed === "$$") {
      foundClosing = true;
      break;
    }
    if (trimmed.endsWith("$$") && !isEscaped(trimmed, trimmed.length - 2)) {
      closingContentBefore = trimmed.slice(0, -2).trim();
      foundClosing = true;
      break;
    }
  }

  // 未找到闭合 $$ 则不吞掉后续段落
  if (!foundClosing) return false;
  if (silent) return true;

  const bodyLines: string[] = [];
  if (firstLineRest.length > 0) {
    bodyLines.push(firstLineRest);
  }
  for (let ln = startLine + 1; ln < nextLine; ln += 1) {
    const ls = state.bMarks[ln]!;
    const le = state.eMarks[ln]!;
    bodyLines.push(state.src.slice(ls, le));
  }
  if (closingContentBefore.length > 0) {
    bodyLines.push(closingContentBefore);
  }

  const token = state.push("math_block", "math", 0);
  token.block = true;
  token.markup = "$$";
  token.content = bodyLines.join("\n").trim();
  token.map = [startLine, nextLine + 1];
  state.line = nextLine + 1;
  return true;
}

/**
 * 将数学公式解析规则注册为 markdown-it 插件。
 * 因为在 markdown-it 核心块/行内链执行，天然跳过代码块、行内代码与转义字符。
 */
export function registerMathPlugin(
  md: MarkdownIt,
  registerPlaceholder: (source: string, displayMode: boolean) => string,
): void {
  md.block.ruler.after("fence", "math_block", parseBlockMath, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  md.inline.ruler.after("backticks", "math_inline", parseInlineMath);

  md.renderer.rules.math_inline = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return "";
    return registerPlaceholder(token.content, false);
  };

  md.renderer.rules.math_block = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) return "";
    return `${registerPlaceholder(token.content, true)}\n`;
  };
}
