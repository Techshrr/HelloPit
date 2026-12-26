import MarkdownIt from "markdown-it";
import type { EntryPolicy } from "@/contracts/giveaways";
import { EntryPolicySchema } from "@/contracts/giveaways";
import { AppError } from "@/lib/http/errors";

const mdParser = new MarkdownIt({
  html: true, // 开启 html token 识别，便于 AST 明确剔除 html_block / html_inline
  linkify: true,
  typographer: false,
  breaks: true,
});

// 零宽与格式控制字符（与 docs/22 NFKC + 移除零宽格式控制符一致）
const ZERO_WIDTH_FORMAT_RE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\uffa0]/g;
// 纯表情占位（短码 :smile: 及 Extended_Pictographic 表情符号/肤色/ZWJ 组合）
const EMOJI_SHORTCODE_RE = /:[a-z0-9_+-]{1,32}:/gi;
const EMOJI_CHAR_RE = /(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)/gu;
// 自动签名分隔符：独立行的 `--` / `-- ` 或 `<!-- sig -->` 标记后的尾部签名块
const AUTO_SIGNATURE_BLOCK_RE = /(?:^|\n)(?:--[ \t]*|<!--\s*sig\s*-->)\r?\n[\s\S]*$/i;
// 明显正则表达式语法拒绝（docs/22：关键词模式不接受正则）
const REGEX_SYNTAX_RE = /(?:^\/.+\/[gimsuyd]*$|\.\*|\.\+|\(\?:|\\[dDwWsSbB]|\[[^\]]+\]|(?:\^.*\$))/;
// 有效字素判定：排除纯空白和纯标点/符号
const HAS_EFFECTIVE_CHAR_RE = /[\p{L}\p{N}]/u;

const graphemeSegmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

export interface EntryPolicyEvaluationResult {
  ok: boolean;
  naturalText: string;
  effectiveLength: number;
  isExactPhrase: boolean;
  code?: "REPLY_TOO_SHORT" | "PHRASE_MISMATCH" | "KEYWORD_MISSING";
  reason?: string;
  missingKeywords?: string[];
}

export interface EntryPolicyPreviewExample {
  input: string;
  normalized: string;
  matched: boolean;
  reason: string;
}

/**
 * 统一文本规范化：
 * NFKC -> 移除零宽格式控制符 -> 连续空白折为一格 -> 去首尾空白 -> 英文小写。
 */
export function normalizeComparisonText(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(ZERO_WIDTH_FORMAT_RE, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * 按 Unicode 字素簇统计全部字素数（保留标点，不含零宽控制符）。
 */
export function countGraphemes(raw: string): number {
  const normalized = normalizeComparisonText(raw);
  if (!normalized) return 0;
  return Array.from(graphemeSegmenter.segment(normalized)).length;
}

/**
 * 按 Unicode 字素簇统计有效字素数（不计空白与纯标点/符号，docs/22）。
 */
export function countEffectiveGraphemes(raw: string): number {
  const normalized = normalizeComparisonText(raw);
  if (!normalized) return 0;
  let count = 0;
  for (const { segment } of graphemeSegmenter.segment(normalized)) {
    if (HAS_EFFECTIVE_CHAR_RE.test(segment)) {
      count += 1;
    }
  }
  return count;
}

/**
 * 剥离自动签名段（防止签名内容污染自然文本提取）。
 */
function stripAutoSignature(markdown: string): string {
  return markdown.replace(AUTO_SIGNATURE_BLOCK_RE, "");
}

function stripEmojiPlaceholders(text: string): string {
  return text.replace(EMOJI_SHORTCODE_RE, " ").replace(EMOJI_CHAR_RE, " ");
}

/**
 * 服务端 Markdown AST 自然文本提取（docs/22，R012–R013）：
 * 严格排除：
 * - 引用块（blockquote）
 * - 代码块与行内代码（fence / code_block / code_inline）
 * - 链接及目标地址（link_open .. link_close）
 * - 图片及其 alt（image）
 * - 原始 HTML（html_block / html_inline）
 * - 自动签名块
 * - 纯表情占位（短码及 Unicode 表情符）
 * 并按 NFKC + 移除零宽控制符 + 空白折叠 + 英文小写规范化。
 *
 * 注意：不同被剔除节点之间插入空格分隔符，防止跨节点拼接凑出关键词（docs/22）。
 */
export function extractNaturalTextFromMarkdown(markdown: string): string {
  const source = stripAutoSignature(typeof markdown === "string" ? markdown : "");
  const tokens = mdParser.parse(source, {});

  const parts: string[] = [];
  let blockquoteDepth = 0;
  let linkDepth = 0;

  const pushSeparator = () => {
    if (parts.length > 0 && parts[parts.length - 1] !== " ") {
      parts.push(" ");
    }
  };

  for (const token of tokens) {
    if (token.type === "blockquote_open") {
      blockquoteDepth += 1;
      pushSeparator();
      continue;
    }
    if (token.type === "blockquote_close") {
      blockquoteDepth = Math.max(0, blockquoteDepth - 1);
      pushSeparator();
      continue;
    }
    if (blockquoteDepth > 0) continue;

    if (
      token.type === "fence" ||
      token.type === "code_block" ||
      token.type === "html_block" ||
      token.type === "hr"
    ) {
      pushSeparator();
      continue;
    }

    if (token.type === "paragraph_close" || token.type === "heading_close" || token.type === "list_item_close") {
      pushSeparator();
      continue;
    }

    if (token.type === "inline" && token.children) {
      for (const child of token.children) {
        if (child.type === "link_open") {
          linkDepth += 1;
          pushSeparator();
          continue;
        }
        if (child.type === "link_close") {
          linkDepth = Math.max(0, linkDepth - 1);
          pushSeparator();
          continue;
        }
        if (linkDepth > 0) continue;

        if (
          child.type === "code_inline" ||
          child.type === "html_inline" ||
          child.type === "image"
        ) {
          pushSeparator();
          continue;
        }
        if (child.type === "softbreak" || child.type === "hardbreak") {
          pushSeparator();
          continue;
        }
        if (child.type === "text") {
          const cleaned = stripEmojiPlaceholders(child.content);
          if (cleaned) parts.push(cleaned);
        }
      }
    }
  }

  return normalizeComparisonText(parts.join(""));
}

/**
 * 校验 phrase 模式口令/回复是否为单段纯文本（docs/22）：
 * 禁止图片、链接、代码块、行内代码、加粗/斜体/删除线、引用、标题、列表、HTML、多段落。
 */
export function inspectPhraseMarkdown(markdown: string): {
  valid: boolean;
  reason?: string;
  normalized: string;
} {
  const source = typeof markdown === "string" ? markdown : "";
  const trimmed = source.trim();
  if (!trimmed) {
    return { valid: false, reason: "口令不能为空", normalized: "" };
  }
  if (AUTO_SIGNATURE_BLOCK_RE.test(trimmed)) {
    return { valid: false, reason: "口令回复不能包含自动签名块", normalized: "" };
  }

  const tokens = mdParser.parse(trimmed, {});
  const topBlocks = tokens.filter((t) => t.nesting === 1 && t.level === 0);
  if (topBlocks.length !== 1 || topBlocks[0]?.type !== "paragraph_open") {
    return {
      valid: false,
      reason: "口令模式必须为单段普通文字，禁止引用、代码块、标题或列表",
      normalized: "",
    };
  }

  // 检查是否存在多余的块级元素
  for (const token of tokens) {
    if (
      token.type === "blockquote_open" ||
      token.type === "fence" ||
      token.type === "code_block" ||
      token.type === "html_block" ||
      token.type === "bullet_list_open" ||
      token.type === "ordered_list_open" ||
      token.type === "heading_open" ||
      token.type === "hr" ||
      token.type === "table_open"
    ) {
      return {
        valid: false,
        reason: "口令模式必须为单段普通文字，禁止额外格式块",
        normalized: "",
      };
    }
    if (token.type === "inline" && token.children) {
      for (const child of token.children) {
        if (
          child.type === "link_open" ||
          child.type === "image" ||
          child.type === "code_inline" ||
          child.type === "html_inline" ||
          child.type === "em_open" ||
          child.type === "strong_open" ||
          child.type === "s_open" ||
          child.type === "hardbreak" ||
          child.type === "softbreak"
        ) {
          return {
            valid: false,
            reason: "口令模式禁止图片、链接、代码、换行或强调格式",
            normalized: "",
          };
        }
      }
    }
  }

  const normalized = normalizeComparisonText(trimmed);
  return { valid: true, normalized };
}

/**
 * 严格校验四种参加方式（docs/22, docs/23）：
 * - button: 禁传评论条件（由 strictObject 兜底）
 * - comment: minChars 1..200
 * - phrase: 单段纯文本、2..64 有效字素、保留标点规范化
 * - keyword: 1..5 个去重词、每词 1..32 有效字素、禁止正则、minChars 1..200
 */
export function validateEntryPolicyStrict(raw: unknown): EntryPolicy {
  const policy = EntryPolicySchema.parse(raw);

  if (policy.mode === "phrase") {
    const inspected = inspectPhraseMarkdown(policy.phrase);
    if (!inspected.valid) {
      throw new AppError("VALIDATION_ERROR", {
        message: inspected.reason ?? "口令格式不符合要求",
        details: { field: "entryPolicy.phrase" },
      });
    }
    const effective = countEffectiveGraphemes(inspected.normalized);
    const total = countGraphemes(inspected.normalized);
    if (effective < 2 || total > 64) {
      throw new AppError("VALIDATION_ERROR", {
        message: "口令长度须为 2–64 个字素（至少含 2 个有效文字/数字）",
        details: { field: "entryPolicy.phrase", effective, total },
      });
    }
    return {
      ...policy,
      phrase: policy.phrase.normalize("NFKC").replace(ZERO_WIDTH_FORMAT_RE, "").trim(),
    };
  }

  if (policy.mode === "keyword") {
    const seen = new Set<string>();
    const normalizedWords: string[] = [];
    for (const rawWord of policy.keywords) {
      if (REGEX_SYNTAX_RE.test(rawWord)) {
        throw new AppError("VALIDATION_ERROR", {
          message: `关键词 "${rawWord}" 疑似包含正则语法，仅支持纯文本精确匹配`,
          details: { field: "entryPolicy.keywords" },
        });
      }
      const norm = normalizeComparisonText(rawWord);
      const effective = countEffectiveGraphemes(norm);
      if (effective < 1 || countGraphemes(norm) > 32) {
        throw new AppError("VALIDATION_ERROR", {
          message: `关键词 "${rawWord}" 长度须为 1–32 个有效字素`,
          details: { field: "entryPolicy.keywords" },
        });
      }
      if (seen.has(norm)) {
        throw new AppError("VALIDATION_ERROR", {
          message: `关键词规范化后存在重复项："${rawWord}"`,
          details: { field: "entryPolicy.keywords" },
        });
      }
      seen.add(norm);
      normalizedWords.push(rawWord.normalize("NFKC").replace(ZERO_WIDTH_FORMAT_RE, "").trim());
    }
    return {
      ...policy,
      keywords: normalizedWords,
    };
  }

  return policy;
}

/**
 * 判定一条回复 Markdown 正文是否满足活动的参加方式要求（docs/22，R012–R013, R017）。
 */
export function evaluateCommentAgainstPolicy(
  bodyMd: string,
  policy: EntryPolicy,
): EntryPolicyEvaluationResult {
  if (policy.mode === "button") {
    return {
      ok: false,
      naturalText: "",
      effectiveLength: 0,
      isExactPhrase: false,
      reason: "按钮报名活动不支持通过评论报名",
    };
  }

  if (policy.mode === "phrase") {
    const inspected = inspectPhraseMarkdown(bodyMd);
    const targetNorm = normalizeComparisonText(policy.phrase);
    if (!inspected.valid) {
      return {
        ok: false,
        naturalText: extractNaturalTextFromMarkdown(bodyMd),
        effectiveLength: 0,
        isExactPhrase: false,
        code: "PHRASE_MISMATCH",
        reason: inspected.reason ?? "口令回复须为单段纯文本且与指定口令完全一致",
      };
    }
    if (inspected.normalized !== targetNorm) {
      return {
        ok: false,
        naturalText: inspected.normalized,
        effectiveLength: countEffectiveGraphemes(inspected.normalized),
        isExactPhrase: false,
        code: "PHRASE_MISMATCH",
        reason: `回复口令不匹配，请完整回复：「${policy.phrase}」`,
      };
    }
    return {
      ok: true,
      naturalText: inspected.normalized,
      effectiveLength: countEffectiveGraphemes(inspected.normalized),
      isExactPhrase: true,
    };
  }

  const naturalText = extractNaturalTextFromMarkdown(bodyMd);
  const effectiveLength = countEffectiveGraphemes(naturalText);

  if (effectiveLength < policy.minChars) {
    return {
      ok: false,
      naturalText,
      effectiveLength,
      isExactPhrase: false,
      code: "REPLY_TOO_SHORT",
      reason: `有效文字不足（排除引用、代码、链接、图片与纯表情后共 ${effectiveLength} 字素，要求至少 ${policy.minChars} 字素）`,
    };
  }

  if (policy.mode === "comment") {
    return {
      ok: true,
      naturalText,
      effectiveLength,
      isExactPhrase: false,
    };
  }

  // keyword 模式：不跨节点拼接，按纯文本子串匹配
  const normalizedKeywords = policy.keywords.map((k) => ({
    raw: k,
    norm: normalizeComparisonText(k),
  }));
  const matched = normalizedKeywords.filter((k) => naturalText.includes(k.norm));
  const missing = normalizedKeywords
    .filter((k) => !naturalText.includes(k.norm))
    .map((k) => k.raw);

  const isHit =
    policy.match === "all"
      ? missing.length === 0
      : matched.length > 0;

  if (!isHit) {
    const reqText =
      policy.match === "all"
        ? `全部关键词（${policy.keywords.join("、")}）`
        : `任一关键词（${policy.keywords.join(" / ")}）`;
    return {
      ok: false,
      naturalText,
      effectiveLength,
      isExactPhrase: false,
      code: "KEYWORD_MISSING",
      reason: `自然文本未命中要求：需包含${reqText}`,
      missingKeywords: missing,
    };
  }

  return {
    ok: true,
    naturalText,
    effectiveLength,
    isExactPhrase: false,
  };
}

/**
 * 为活动发起页规则预览生成 3 个匹配示例与实际规范化结果（docs/22）。
 */
export function buildEntryPolicyPreviews(policy: EntryPolicy): EntryPolicyPreviewExample[] {
  if (policy.mode === "button") {
    return [
      { input: "在活动页点击「免费报名」", normalized: "button", matched: true, reason: "直接点击按钮报名" },
      { input: "仅在主题下发表普通评论", normalized: "comment", matched: false, reason: "按钮模式下评论不报名" },
      { input: "重复点击按钮重试", normalized: "button", matched: true, reason: "返回同一票号不占多余名额" },
    ];
  }

  if (policy.mode === "comment") {
    const validSample = "这篇分享很有帮助，期待后续更新！".slice(0, Math.max(policy.minChars + 6, 12));
    const samples = [
      validSample,
      "> 引用别人的话\n`code` https://example.com 😀",
      "好",
    ];
    return samples.map((input) => {
      const ev = evaluateCommentAgainstPolicy(input, policy);
      return {
        input,
        normalized: ev.naturalText,
        matched: ev.ok,
        reason: ev.ok ? `有效字素 ${ev.effectiveLength}，符合条件` : (ev.reason ?? "不符合"),
      };
    });
  }

  if (policy.mode === "phrase") {
    const spaced = `  ${policy.phrase}\u200b  `;
    const samples = [
      policy.phrase,
      spaced,
      `${policy.phrase} ![图](/api/uploads/1)`,
    ];
    return samples.map((input) => {
      const ev = evaluateCommentAgainstPolicy(input, policy);
      return {
        input,
        normalized: ev.naturalText,
        matched: ev.ok,
        reason: ev.ok ? "精确匹配口令（享纯口令治理豁免与奖励隔离）" : (ev.reason ?? "不符合"),
      };
    });
  }

  // keyword
  const first = policy.keywords[0] ?? "关键词";
  const allJoined = policy.keywords.join(" ");
  const samples = [
    policy.match === "all"
      ? `我来参与讨论，分享关于 ${allJoined} 的实践经验`
      : `我来参与讨论，非常喜欢 ${first} 相关的内容`,
    `> 引用 ${allJoined}\nhttps://example.com/${first}`,
    "单纯支持一下",
  ];
  return samples.map((input) => {
    const ev = evaluateCommentAgainstPolicy(input, policy);
    return {
      input,
      normalized: ev.naturalText,
      matched: ev.ok,
      reason: ev.ok ? `命中关键词且有效字素 ${ev.effectiveLength}` : (ev.reason ?? "不符合"),
    };
  });
}
