import crypto from "node:crypto";
import type { DbQueryable } from "@/modules/identity/session";

export const RISK_RULE_VERSION = "v1";
export const RISK_INSPECT_THRESHOLD = 40;
export const RISK_REVIEW_THRESHOLD = 75;
export const SIMHASH_MIN_LENGTH = 80;
export const TEMPLATE_MIN_LENGTH = 80;

export type RiskDecision = "normal" | "demote" | "pending_review";

export interface RiskScoringInput {
  /** 待评估正文（Markdown 原文） */
  body: string;
  /** 是否处于新人沙盒 */
  inSandbox: boolean;
  /** 近 30 日内是否存在经人工确认的重复灌水记录 */
  recentConfirmedSpam?: boolean;
  /** 是否为活动纯口令楼层（R020：仅豁免口令造成的模板与重复分） */
  isActivityPhrase?: boolean;
  /** 5 分钟内跨分区发布长回复的去重分区数 */
  crossCategoryLongReplies5m?: number;
  /** 可选服务端校验过的短期阅读凭证摘要 */
  readTiming?: {
    topicChars: number;
    dwellSeconds: number;
  } | null;
  /** 可选前端汇总遥测（绝不含原文/键击/剪贴板） */
  pasteRatio?: number | null;
  editCount?: number | null;
  /** 24 小时内已有帖子的 SimHash64 候选列表 */
  recentFingerprints?: ReadonlyArray<{
    fingerprint: string;
    authorId: string;
    resourceId: string;
  }>;
  /** 当前作者 ID */
  authorId: string;
  /** 阈值覆写（取较严值） */
  inspectFrom?: number;
  reviewAbove?: number;
}

export interface RiskScoringResult {
  ruleVersion: string;
  scores: {
    behavior: number;
    template: number;
    duplicate: number;
    account: number;
    total: number;
  };
  reasons: string[];
  reminders: string[];
  fingerprint: string | null;
  decision: RiskDecision;
  sandboxForcedReview: boolean;
}

function clamp100(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(100, n);
}

/**
 * 去除 Markdown 代码块、行内代码与引用行，再做 NFKC 规范化（docs/08-moderation.md）。
 */
export function extractNaturalText(markdown: string): string {
  const withoutFences = markdown.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, " ");
  const withoutInlineCode = withoutFences.replace(/`[^`\n]*`/g, " ");
  const lines = withoutInlineCode.split(/\r?\n/);
  const nonQuoteLines = lines.filter((line) => !/^\s*>/.test(line));
  return nonQuoteLines
    .join("\n")
    .normalize("NFKC")
    .replace(/\r/g, "")
    .trim();
}

function compactTextForLength(text: string): string {
  return text.replace(/\s+/g, "");
}

/**
 * 将文本切分为连续 3 元组（Unicode 码点三元组，兼容中文与英文），至少返回空数组。
 */
export function buildTrigrams(text: string): string[] {
  const normalized = text
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, "")
    .normalize("NFKC");
  const chars = [...normalized];
  if (chars.length < 3) return [];
  const grams: string[] = [];
  for (let i = 0; i <= chars.length - 3; i += 1) {
    grams.push(chars[i]! + chars[i + 1]! + chars[i + 2]!);
  }
  return grams;
}

/**
 * 计算 64 位 SimHash（返回 16 位定长小写十六进制字符串）。
 * 自然文长度（去空白）小于 80 字时返回 null。
 */
export function computeSimHash64(markdown: string): string | null {
  const natural = extractNaturalText(markdown);
  if ([...compactTextForLength(natural)].length < SIMHASH_MIN_LENGTH) {
    return null;
  }
  const grams = buildTrigrams(natural);
  if (grams.length === 0) return null;

  const weights = new Int32Array(64);
  for (const gram of grams) {
    const hash = crypto.createHash("sha256").update(gram, "utf8").digest();
    const low = hash.readUInt32BE(4);
    const high = hash.readUInt32BE(0);
    for (let bit = 0; bit < 32; bit += 1) {
      weights[bit] = weights[bit]! + (((low >>> bit) & 1) === 1 ? 1 : -1);
      weights[bit + 32] = weights[bit + 32]! + (((high >>> bit) & 1) === 1 ? 1 : -1);
    }
  }

  let result = 0n;
  for (let bit = 0; bit < 64; bit += 1) {
    if (weights[bit]! > 0) {
      result |= 1n << BigInt(bit);
    }
  }
  return result.toString(16).padStart(16, "0");
}

/**
 * 计算两个 16 位十六进制 SimHash64 的汉明距离（0–64）。
 */
export function hammingDistance64(hexA: string, hexB: string): number {
  if (!/^[0-9a-f]{16}$/i.test(hexA) || !/^[0-9a-f]{16}$/i.test(hexB)) {
    return 64;
  }
  let diff = BigInt(`0x${hexA}`) ^ BigInt(`0x${hexB}`);
  let count = 0;
  while (diff !== 0n) {
    diff &= diff - 1n;
    count += 1;
  }
  return count;
}

const TEMPLATE_INTRO_RE =
  /^(非常感谢楼主(?:的)?分享|感谢楼主的精彩分享|这是一个非常好的问题|关于这个问题，我们可以从以下几个方面来看|总而言之，这是一个值得深入探讨的话题|综上所述，我们可以看到)/;
const TEMPLATE_OUTRO_RE =
  /(希望(?:以上内容|这些建议|我的回答)对你有所帮助[。！!.]?|总之，?根据(?:你的)?实际情况选择(?:即可|最适合的方案)[。！!.]?|如有(?:其他)?疑问，?欢迎随时(?:交流|提问|留言)[。！!.]?)$/;
const BOLD_LIST_ITEM_RE = /^\s*(?:[-*]|\d+[.)、])\s*\*\*[^*]{2,40}\*\*\s*[:：]/;

/**
 * 模板分 T（每组命中 +25，封顶 100；代码、引用、短于 80 字不计）。
 */
export function computeTemplateScore(markdown: string): { score: number; reasons: string[] } {
  const natural = extractNaturalText(markdown);
  const compactLen = [...compactTextForLength(natural)].length;
  if (compactLen < TEMPLATE_MIN_LENGTH) {
    return { score: 0, reasons: [] };
  }

  let score = 0;
  const reasons: string[] = [];

  // 1. 套话首尾
  if (TEMPLATE_INTRO_RE.test(natural)) {
    score += 25;
    reasons.push("T_INTRO_BOILERPLATE");
  }
  if (TEMPLATE_OUTRO_RE.test(natural)) {
    score += 25;
    reasons.push("T_OUTRO_GENERIC");
  }

  // 2. 连续三组同构加粗列表
  const lines = natural
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let consecutiveBold = 0;
  let hasTripleBoldList = false;
  for (const line of lines) {
    if (BOLD_LIST_ITEM_RE.test(line)) {
      consecutiveBold += 1;
      if (consecutiveBold >= 3) {
        hasTripleBoldList = true;
        break;
      }
    } else {
      consecutiveBold = 0;
    }
  }
  if (hasTripleBoldList) {
    score += 25;
    reasons.push("T_TRIPLE_BOLD_LIST");
  }

  // 3. 重复段落（至少 20 字的自然段完全重复）
  const paragraphs = natural
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, "").toLowerCase())
    .filter((p) => [...p].length >= 20);
  if (paragraphs.length >= 2) {
    const seen = new Set<string>();
    let hasDuplicatePara = false;
    for (const p of paragraphs) {
      if (seen.has(p)) {
        hasDuplicatePara = true;
        break;
      }
      seen.add(p);
    }
    if (hasDuplicatePara) {
      score += 25;
      reasons.push("T_DUPLICATE_PARAGRAPH");
    }
  }

  return { score: clamp100(score), reasons };
}

/**
 * 重复分 D（24 小时内 SimHash64）：
 * - 同账号跨帖距离 ≤ 3 记 100，4–6 记 60
 * - 跨账号相似（≤ 6）记 25
 * - 取最大值
 */
export function computeDuplicateScore(params: {
  fingerprint: string | null;
  authorId: string;
  recentFingerprints: ReadonlyArray<{
    fingerprint: string;
    authorId: string;
    resourceId: string;
  }>;
}): { score: number; reasons: string[]; minDistanceSame: number | null; minDistanceCross: number | null } {
  if (!params.fingerprint || params.recentFingerprints.length === 0) {
    return { score: 0, reasons: [], minDistanceSame: null, minDistanceCross: null };
  }

  let bestScore = 0;
  let minDistanceSame: number | null = null;
  let minDistanceCross: number | null = null;
  const reasons = new Set<string>();

  for (const item of params.recentFingerprints) {
    if (!item.fingerprint) continue;
    const dist = hammingDistance64(params.fingerprint, item.fingerprint);
    if (item.authorId === params.authorId) {
      if (minDistanceSame === null || dist < minDistanceSame) minDistanceSame = dist;
      if (dist <= 3) {
        if (100 > bestScore) bestScore = 100;
        reasons.add("D_SAME_ACCOUNT_NEAR_EXACT");
      } else if (dist <= 6) {
        if (60 > bestScore) bestScore = 60;
        reasons.add("D_SAME_ACCOUNT_SIMILAR");
      }
    } else if (dist <= 6) {
      if (minDistanceCross === null || dist < minDistanceCross) minDistanceCross = dist;
      if (25 > bestScore) bestScore = 25;
      reasons.add("D_CROSS_ACCOUNT_SIMILAR");
    }
  }

  return {
    score: clamp100(bestScore),
    reasons: [...reasons],
    minDistanceSame,
    minDistanceCross,
  };
}

/**
 * 按精确公式计算四维总分：score = 0.4*B + 0.3*T + 0.2*D + 0.1*A（不提前取整）。
 */
export function computeWeightedScore(parts: {
  behavior: number;
  template: number;
  duplicate: number;
  account: number;
}): number {
  const b = clamp100(parts.behavior);
  const t = clamp100(parts.template);
  const d = clamp100(parts.duplicate);
  const a = clamp100(parts.account);
  return 0.4 * b + 0.3 * t + 0.2 * d + 0.1 * a;
}

/**
 * 综合四维评分 v1（docs/08-moderation.md）。
 * - 例：B=70, T=50, D=100, A=30 => 66
 * - 纯模板最高 30 分，不能单独定罪
 * - 纯口令楼层（isActivityPhrase=true）仅豁免模板与重复分，保留行为与账号风险
 */
export function scoreContentRiskV1(input: RiskScoringInput): RiskScoringResult {
  const reasons: string[] = [];
  const reminders: string[] = [];
  const natural = extractNaturalText(input.body);
  const compactLen = [...compactTextForLength(natural)].length;

  // 1. Behavior (B)
  let behavior = 0;
  if ((input.crossCategoryLongReplies5m ?? 0) >= 5) {
    behavior += 70;
    reasons.push("B_CROSS_CATEGORY_BURST");
  }
  if (
    input.readTiming &&
    input.readTiming.topicChars >= 1500 &&
    input.readTiming.dwellSeconds < 5 &&
    compactLen >= 250
  ) {
    behavior += 20;
    reasons.push("B_IMPOSSIBLE_READ_SPEED");
  }
  if (
    compactLen >= 150 &&
    typeof input.pasteRatio === "number" &&
    input.pasteRatio > 0.85 &&
    typeof input.editCount === "number" &&
    input.editCount < 3
  ) {
    behavior += 10;
    reasons.push("B_HIGH_PASTE_LOW_EDIT");
    reminders.push("检测到较高粘贴比例且编辑较少，建议补充自己的实际经验后再发布。");
  }
  behavior = clamp100(behavior);

  // 2. Template (T) — 纯口令楼层豁免模板分
  let template = 0;
  if (input.isActivityPhrase) {
    reasons.push("ACTIVITY_PHRASE_TEMPLATE_EXEMPT");
  } else {
    const tRes = computeTemplateScore(input.body);
    template = tRes.score;
    reasons.push(...tRes.reasons);
  }

  // 3. Duplicate (D) — 纯口令楼层豁免重复分
  const fingerprint = computeSimHash64(input.body);
  let duplicate = 0;
  if (input.isActivityPhrase) {
    reasons.push("ACTIVITY_PHRASE_DUPLICATE_EXEMPT");
  } else {
    const dRes = computeDuplicateScore({
      fingerprint,
      authorId: input.authorId,
      recentFingerprints: input.recentFingerprints ?? [],
    });
    duplicate = dRes.score;
    reasons.push(...dRes.reasons);
  }

  // 4. Account (A)
  let account = 0;
  if (input.inSandbox) {
    account += 30;
    reasons.push("A_SANDBOX");
  }
  if (input.recentConfirmedSpam) {
    account += 70;
    reasons.push("A_RECENT_CONFIRMED_SPAM");
  }
  account = clamp100(account);

  const total = computeWeightedScore({ behavior, template, duplicate, account });

  const inspectFrom = input.inspectFrom ?? RISK_INSPECT_THRESHOLD;
  const reviewAbove = input.reviewAbove ?? RISK_REVIEW_THRESHOLD;

  let decision: RiskDecision = "normal";
  if (input.inSandbox) {
    decision = "pending_review";
  } else if (total > reviewAbove) {
    decision = "pending_review";
  } else if (total >= inspectFrom) {
    decision = "demote";
  }

  return {
    ruleVersion: RISK_RULE_VERSION,
    scores: {
      behavior,
      template,
      duplicate,
      account,
      total,
    },
    reasons,
    reminders,
    fingerprint,
    decision,
    sandboxForcedReview: input.inSandbox,
  };
}

/**
 * 持久化风控评估记录（仅保存版本、命中码、分项、SimHash 指纹与决定，不存原文/键击/剪贴板）。
 */
export async function persistRiskSignal(
  client: DbQueryable,
  params: {
    kind: "topic" | "comment" | "update";
    resourceId: string;
    result: RiskScoringResult;
    retentionDays?: number;
    now?: Date;
  },
): Promise<string> {
  const now = params.now ?? new Date();
  const expiresAt = new Date(now.getTime() + (params.retentionDays ?? 30) * 24 * 60 * 60 * 1000);
  const res = await client.query<{ id: string }>(
    `INSERT INTO "risk_signals"
       ("kind", "resource_id", "rule_version", "scores", "reasons", "fingerprint", "expires_at", "decision", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $9)
     RETURNING "id"::text`,
    [
      params.kind,
      params.resourceId,
      params.result.ruleVersion,
      JSON.stringify(params.result.scores),
      JSON.stringify(params.result.reasons),
      params.result.fingerprint,
      expiresAt,
      params.result.decision,
      now,
    ],
  );
  return res.rows[0]!.id;
}
