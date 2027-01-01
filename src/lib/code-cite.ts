/**
 * 代码引用（#code-... / ?cite=...）统一解析、构建、结构化引用指令与安全校验纯函数（R5.1 / R5.2 / D04 / D16）。
 *
 * 锚点与链接格式（唯一标识来源类型、内容 ID、内容修订号、块号与行范围）：
 *   token: {kind}-{contentId}-r{rev}-b{blk}-L{start}-L{end}
 *   hash:  #code-{kind}-{contentId}-r{rev}-b{blk}-L{start}-L{end}
 *   href:  /t/{topicId}?cite={token}#{hash}
 *
 * R5.2 结构化单行引用指令（回复 Markdown 严禁再复制原楼代码明文，展示端按实时权限与修订解析）：
 *   > [引用#31 楼代码 r1 · 块 1 · L2-L3](/t/10?cite=c-99-r1-b1-L2-L3#code-c-99-r1-b1-L2-L3 "h:<32位sha256前缀>")
 *   （兼容无 "h:..." 摘要的既有引用头行；摘要用于防原地改码但未递增 version 的情形。）
 *
 * HTML 属性编码（仅含 [a-zA-Z0-9:-]，杜绝引号与 HTML/XSS 注入）：
 *   data-code-cite="v1:t{topicId}:{token}[:f{floor}][:h{digest}]"
 *
 * 兼容历史旧格式（缺少来源类型与内容 ID，存在跨楼歧义风险，消费端禁止猜测原楼）：
 *   hash:  #code-r{rev}-b{blk}-L{start}[-L{end}]
 */

export type CodeCiteKind = "t" | "u" | "c";

export interface ScopedCodeCite {
  format: "scoped";
  kind: CodeCiteKind;
  contentId: string;
  revision: number;
  blockIndex: number;
  startLine: number;
  endLine: number;
}

export interface LegacyCodeCite {
  format: "legacy";
  revision: number;
  blockIndex: number;
  startLine: number;
  endLine: number;
}

export type ParsedCodeCite = ScopedCodeCite | LegacyCodeCite;

export interface CodeCiteDirective {
  topicId: string;
  kind: CodeCiteKind;
  contentId: string;
  revision: number;
  blockIndex: number;
  startLine: number;
  endLine: number;
  /** 仅作展示文案提示（如 #31 楼），查询与权限判定绝不信任该字段 */
  floor?: number;
  /** 选中代码片段（CRLF 归一化为 LF）的 SHA-256 前 32 位小写十六进制摘要 */
  digest?: string;
}

const SCOPED_TOKEN_RE =
  /^([tuc])-([1-9][0-9]{0,19})-r([1-9][0-9]*)-b([1-9][0-9]*)-L([1-9][0-9]*)(?:-L([1-9][0-9]*))?$/;
const SCOPED_HASH_RE =
  /^#code-([tuc])-([1-9][0-9]{0,19})-r([1-9][0-9]*)-b([1-9][0-9]*)-L([1-9][0-9]*)(?:-L([1-9][0-9]*))?$/;
const LEGACY_HASH_RE =
  /^#code-r([1-9][0-9]*)-b([1-9][0-9]*)-L([1-9][0-9]*)(?:-L([1-9][0-9]*))?$/;
const DECIMAL_ID_RE = /^[1-9][0-9]{0,19}$/;
const DIGEST_HEX_RE = /^[0-9a-f]{32}$/;

const DIRECTIVE_LINE_RE =
  /^>[ \t]*\[引用(主楼|追加|回复|#([1-9][0-9]{0,9})[ \t]*楼)代码[ \t]+r([1-9][0-9]*)[ \t]*·[ \t]*块[ \t]*([1-9][0-9]*)[ \t]*·[ \t]*L([1-9][0-9]*)(?:-L([1-9][0-9]*))?\]\((\/t\/[1-9][0-9]{0,19}\?cite=[^)\s"]+)(?:[ \t]+"h:([0-9a-f]{32})")?\)[ \t]*$/;

const DATA_ATTR_RE =
  /^v1:t([1-9][0-9]{0,19}):([tuc]-[1-9][0-9]{0,19}-r[1-9][0-9]*-b[1-9][0-9]*-L[1-9][0-9]*-L[1-9][0-9]*)(?::f([1-9][0-9]{0,9}))?(?::h([0-9a-f]{32}))?$/;

const MAX_SAFE_REVISION = 1_000_000_000;
const MAX_SAFE_BLOCK_INDEX = 10_000;
const MAX_SAFE_LINE = 1_000_000;
const MAX_SAFE_FLOOR = 1_000_000_000;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

/**
 * 纯 TypeScript 同步 SHA-256 前 32 位十六进制摘要（浏览器与 Node.js 共用，无外部依赖）。
 * 仅将 CRLF/CR 归一化为 LF，保留所有缩进与尾随空格以确保代码行变动可被精确检测。
 */
export function computeCodeCiteDigest(snippet: string): string {
  const normalized = snippet.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const bytes = new TextEncoder().encode(normalized);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x1_0000_0000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = (rotr32(w[i - 15]!, 7) ^ rotr32(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)) >>> 0;
      const s1 = (rotr32(w[i - 2]!, 17) ^ rotr32(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)) >>> 0;
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

function toSafeLineBounds(rawStart: string, rawEnd?: string): { startLine: number; endLine: number } | null {
  const startLine = Number.parseInt(rawStart, 10);
  const endLine = rawEnd ? Number.parseInt(rawEnd, 10) : startLine;
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)) return null;
  if (startLine < 1 || endLine < 1 || startLine > MAX_SAFE_LINE || endLine > MAX_SAFE_LINE) return null;
  if (startLine > endLine) return null;
  return { startLine, endLine };
}

function isValidDirectiveFields(d: CodeCiteDirective): boolean {
  if (!DECIMAL_ID_RE.test(d.topicId) || !DECIMAL_ID_RE.test(d.contentId)) return false;
  if (d.kind !== "t" && d.kind !== "u" && d.kind !== "c") return false;
  if (d.kind === "t" && d.contentId !== d.topicId) return false;
  if (!Number.isSafeInteger(d.revision) || d.revision < 1 || d.revision > MAX_SAFE_REVISION) return false;
  if (!Number.isSafeInteger(d.blockIndex) || d.blockIndex < 1 || d.blockIndex > MAX_SAFE_BLOCK_INDEX) {
    return false;
  }
  if (!Number.isSafeInteger(d.startLine) || !Number.isSafeInteger(d.endLine)) return false;
  if (d.startLine < 1 || d.endLine < d.startLine || d.endLine > MAX_SAFE_LINE) return false;
  if (d.floor !== undefined) {
    if (!Number.isSafeInteger(d.floor) || d.floor < 1 || d.floor > MAX_SAFE_FLOOR) return false;
  }
  if (d.digest !== undefined && !DIGEST_HEX_RE.test(d.digest)) return false;
  return true;
}

/** 解析 `?cite=` 查询参数中的新格式来源令牌。 */
export function parseCodeCiteToken(raw: string | null | undefined): ScopedCodeCite | null {
  if (!raw || raw.length > 160) return null;
  const trimmed = raw.trim();
  const m = SCOPED_TOKEN_RE.exec(trimmed);
  if (!m) return null;
  const kind = m[1] as CodeCiteKind;
  const contentId = m[2]!;
  const revision = Number.parseInt(m[3]!, 10);
  const blockIndex = Number.parseInt(m[4]!, 10);
  const bounds = toSafeLineBounds(m[5]!, m[6]);
  if (!bounds || !Number.isSafeInteger(revision) || !Number.isSafeInteger(blockIndex)) return null;
  if (revision < 1 || revision > MAX_SAFE_REVISION || blockIndex < 1 || blockIndex > MAX_SAFE_BLOCK_INDEX) {
    return null;
  }
  return {
    format: "scoped",
    kind,
    contentId,
    revision,
    blockIndex,
    startLine: bounds.startLine,
    endLine: bounds.endLine,
  };
}

/** 解析 URL hash（支持新格式 `#code-{kind}-{id}-r{rev}-b{blk}-L{s}-L{e}` 与历史旧格式 `#code-r{rev}-b{blk}-L{s}-L{e}`）。 */
export function parseCodeCiteHash(rawHash: string | null | undefined): ParsedCodeCite | null {
  if (!rawHash || rawHash.length > 180) return null;
  const hash = rawHash.trim();

  const sm = SCOPED_HASH_RE.exec(hash);
  if (sm) {
    const kind = sm[1] as CodeCiteKind;
    const contentId = sm[2]!;
    const revision = Number.parseInt(sm[3]!, 10);
    const blockIndex = Number.parseInt(sm[4]!, 10);
    const bounds = toSafeLineBounds(sm[5]!, sm[6]);
    if (!bounds || !Number.isSafeInteger(revision) || !Number.isSafeInteger(blockIndex)) return null;
    if (revision < 1 || revision > MAX_SAFE_REVISION || blockIndex < 1 || blockIndex > MAX_SAFE_BLOCK_INDEX) {
      return null;
    }
    return {
      format: "scoped",
      kind,
      contentId,
      revision,
      blockIndex,
      startLine: bounds.startLine,
      endLine: bounds.endLine,
    };
  }

  const lm = LEGACY_HASH_RE.exec(hash);
  if (lm) {
    const revision = Number.parseInt(lm[1]!, 10);
    const blockIndex = Number.parseInt(lm[2]!, 10);
    const bounds = toSafeLineBounds(lm[3]!, lm[4]);
    if (!bounds || !Number.isSafeInteger(revision) || !Number.isSafeInteger(blockIndex)) return null;
    if (revision < 1 || revision > MAX_SAFE_REVISION || blockIndex < 1 || blockIndex > MAX_SAFE_BLOCK_INDEX) {
      return null;
    }
    return {
      format: "legacy",
      revision,
      blockIndex,
      startLine: bounds.startLine,
      endLine: bounds.endLine,
    };
  }

  return null;
}

export interface BuildCodeCiteParams {
  kind: CodeCiteKind;
  contentId: string;
  revision: number;
  blockIndex: number;
  startLine: number;
  endLine: number;
}

/** 生成 `?cite=` 令牌字符串。 */
export function buildCodeCiteToken(params: BuildCodeCiteParams): string {
  const safeStart = Math.max(1, Math.trunc(params.startLine));
  const safeEnd = Math.max(safeStart, Math.trunc(params.endLine));
  const safeRev = Math.max(1, Math.trunc(params.revision));
  const safeBlk = Math.max(1, Math.trunc(params.blockIndex));
  return `${params.kind}-${params.contentId}-r${safeRev}-b${safeBlk}-L${safeStart}-L${safeEnd}`;
}

/** 生成标准锚点 `#code-{kind}-{contentId}-r{rev}-b{blk}-L{start}-L{end}`。 */
export function buildCodeCiteHash(params: BuildCodeCiteParams): string {
  return `#code-${buildCodeCiteToken(params)}`;
}

/** 生成支持跨页解析的站内代码引用链接。 */
export function buildCodeCiteHref(params: BuildCodeCiteParams & { topicId: string }): string {
  if (!DECIMAL_ID_RE.test(params.topicId) || !DECIMAL_ID_RE.test(params.contentId)) {
    return "#";
  }
  const token = buildCodeCiteToken(params);
  return `/t/${encodeURIComponent(params.topicId)}?cite=${encodeURIComponent(token)}#code-${token}`;
}

/** 校验站内代码引用链接安全合法（用于渲染消毒与防开放重定向）。 */
export function isSafeCodeCiteHref(rawHref: string | null | undefined): boolean {
  if (!rawHref || rawHref.length > 320) return false;
  if (rawHref.startsWith("#code-")) {
    return parseCodeCiteHash(rawHref) !== null;
  }
  const m = /^\/t\/([1-9][0-9]{0,19})\?cite=([^#]+)(#code-[a-z0-9-]+)?$/i.exec(rawHref);
  if (!m) return false;
  let tokenRaw: string;
  try {
    tokenRaw = decodeURIComponent(m[2]!);
  } catch {
    return false;
  }
  const tokenParsed = parseCodeCiteToken(tokenRaw);
  if (!tokenParsed) return false;
  if (m[3]) {
    const hashParsed = parseCodeCiteHash(m[3]);
    if (!hashParsed || hashParsed.format !== "scoped") return false;
    return (
      hashParsed.kind === tokenParsed.kind &&
      hashParsed.contentId === tokenParsed.contentId &&
      hashParsed.revision === tokenParsed.revision &&
      hashParsed.blockIndex === tokenParsed.blockIndex &&
      hashParsed.startLine === tokenParsed.startLine &&
      hashParsed.endLine === tokenParsed.endLine
    );
  }
  return true;
}

/** 返回来源类型的中文标签。 */
export function codeCiteKindLabel(kind: CodeCiteKind): string {
  switch (kind) {
    case "t":
      return "主楼";
    case "u":
      return "追加";
    case "c":
      return "回复";
  }
}

/** 格式化行范围标签（单行 `L2`，多行 `L2-L5`）。 */
export function formatCodeCiteRangeLabel(startLine: number, endLine: number): string {
  return startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
}

/** 格式化来源标签（回复带楼号时显示 `#31 楼`）。 */
export function formatCodeCiteSourceLabel(kind: CodeCiteKind, floor?: number): string {
  if (kind === "c" && typeof floor === "number" && Number.isSafeInteger(floor) && floor >= 1) {
    return `#${floor} 楼`;
  }
  return codeCiteKindLabel(kind);
}

/**
 * 序列化 R5.2 单行结构化代码引用指令（绝不包含原楼代码明文）。
 */
export function buildCodeCiteDirective(params: CodeCiteDirective): string {
  const normalized: CodeCiteDirective = {
    topicId: params.topicId,
    kind: params.kind,
    contentId: params.contentId,
    revision: params.revision,
    blockIndex: params.blockIndex,
    startLine: params.startLine,
    endLine: params.endLine,
    ...(params.kind === "c" && params.floor !== undefined ? { floor: params.floor } : {}),
    ...(params.digest !== undefined ? { digest: params.digest } : {}),
  };
  if (!isValidDirectiveFields(normalized)) {
    throw new RangeError("无效的代码引用指令参数");
  }
  const sourceLabel = formatCodeCiteSourceLabel(normalized.kind, normalized.floor);
  const rangeLabel = formatCodeCiteRangeLabel(normalized.startLine, normalized.endLine);
  const href = buildCodeCiteHref(normalized);
  const titlePart = normalized.digest ? ` "h:${normalized.digest}"` : "";
  return `> [引用${sourceLabel}代码 r${normalized.revision} · 块 ${normalized.blockIndex} · ${rangeLabel}](${href}${titlePart})`;
}

/**
 * 解析单行结构化代码引用指令（严格校验展示文案与 href 令牌一致，防止伪造与注入）。
 * 若包含换行符、多段内容、或任意字段越界/不匹配，一律返回 null。
 */
export function parseCodeCiteDirectiveLine(rawLine: string | null | undefined): CodeCiteDirective | null {
  if (!rawLine || rawLine.length > 420) return null;
  if (rawLine.includes("\n") || rawLine.includes("\r")) return null;
  const trimmed = rawLine.trim();
  const m = DIRECTIVE_LINE_RE.exec(trimmed);
  if (!m) return null;

  const rawLabel = m[1]!;
  const rawFloor = m[2];
  const labelRev = Number.parseInt(m[3]!, 10);
  const labelBlk = Number.parseInt(m[4]!, 10);
  const labelBounds = toSafeLineBounds(m[5]!, m[6]);
  const href = m[7]!;
  const digest = m[8];

  if (!labelBounds) return null;
  if (!isSafeCodeCiteHref(href)) return null;

  const hrefMatch = /^\/t\/([1-9][0-9]{0,19})\?cite=([^#]+)(?:#code-[a-z0-9-]+)?$/i.exec(href);
  if (!hrefMatch) return null;

  let tokenRaw: string;
  try {
    tokenRaw = decodeURIComponent(hrefMatch[2]!);
  } catch {
    return null;
  }
  const tokenParsed = parseCodeCiteToken(tokenRaw);
  if (!tokenParsed) return null;

  // 严格核对展示标签与链接令牌完全一致，防止链接文与实际指向不符
  const expectedKind: CodeCiteKind =
    rawLabel === "主楼" ? "t" : rawLabel === "追加" ? "u" : "c";
  if (tokenParsed.kind !== expectedKind) return null;
  if (tokenParsed.revision !== labelRev) return null;
  if (tokenParsed.blockIndex !== labelBlk) return null;
  if (
    tokenParsed.startLine !== labelBounds.startLine ||
    tokenParsed.endLine !== labelBounds.endLine
  ) {
    return null;
  }

  let floor: number | undefined;
  if (rawFloor !== undefined) {
    const parsedFloor = Number.parseInt(rawFloor, 10);
    if (!Number.isSafeInteger(parsedFloor) || parsedFloor < 1 || parsedFloor > MAX_SAFE_FLOOR) {
      return null;
    }
    floor = parsedFloor;
  }

  const directive: CodeCiteDirective = {
    topicId: hrefMatch[1]!,
    kind: tokenParsed.kind,
    contentId: tokenParsed.contentId,
    revision: tokenParsed.revision,
    blockIndex: tokenParsed.blockIndex,
    startLine: tokenParsed.startLine,
    endLine: tokenParsed.endLine,
    ...(floor !== undefined ? { floor } : {}),
    ...(digest !== undefined ? { digest } : {}),
  };

  return isValidDirectiveFields(directive) ? directive : null;
}

/** 编码为严格 ASCII 白名单 `data-code-cite` 属性值。 */
export function encodeCodeCiteDataAttr(directive: CodeCiteDirective): string {
  if (!isValidDirectiveFields(directive)) {
    throw new RangeError("无效的代码引用属性参数");
  }
  const token = buildCodeCiteToken(directive);
  const parts = [`v1`, `t${directive.topicId}`, token];
  if (directive.kind === "c" && directive.floor !== undefined) {
    parts.push(`f${directive.floor}`);
  }
  if (directive.digest !== undefined) {
    parts.push(`h${directive.digest}`);
  }
  return parts.join(":");
}

/** 解码并严格校验 `data-code-cite` 属性值。 */
export function decodeCodeCiteDataAttr(raw: string | null | undefined): CodeCiteDirective | null {
  if (!raw || raw.length > 220) return null;
  const trimmed = raw.trim();
  const m = DATA_ATTR_RE.exec(trimmed);
  if (!m) return null;

  const topicId = m[1]!;
  const tokenParsed = parseCodeCiteToken(m[2]!);
  if (!tokenParsed) return null;

  const rawFloor = m[3];
  const digest = m[4];

  let floor: number | undefined;
  if (rawFloor !== undefined) {
    if (tokenParsed.kind !== "c") return null;
    const parsedFloor = Number.parseInt(rawFloor, 10);
    if (!Number.isSafeInteger(parsedFloor) || parsedFloor < 1 || parsedFloor > MAX_SAFE_FLOOR) {
      return null;
    }
    floor = parsedFloor;
  }

  const directive: CodeCiteDirective = {
    topicId,
    kind: tokenParsed.kind,
    contentId: tokenParsed.contentId,
    revision: tokenParsed.revision,
    blockIndex: tokenParsed.blockIndex,
    startLine: tokenParsed.startLine,
    endLine: tokenParsed.endLine,
    ...(floor !== undefined ? { floor } : {}),
    ...(digest !== undefined ? { digest } : {}),
  };

  return isValidDirectiveFields(directive) ? directive : null;
}

/** 校验 `data-code-cite` 属性值是否严格安全合法。 */
export function isSafeCodeCiteDataAttr(raw: string | null | undefined): boolean {
  return decodeCodeCiteDataAttr(raw) !== null;
}

/**
 * 剥离 Markdown 文本中的独立系统代码引用指令行（跳过围栏代码块内部），
 * 供摘要、精选卡片、通知预览与搜索纯文本提取共用，防止展开引用标记或误泄原楼信息。
 */
export function stripCodeCiteDirectives(markdown: string): string {
  if (!markdown || !markdown.includes("?cite=")) return markdown;
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    if (fenceChar === null) {
      const openMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
      if (openMatch) {
        fenceChar = openMatch[1]![0] as "`" | "~";
        fenceLen = openMatch[1]!.length;
        out.push(line);
        continue;
      }
      if (parseCodeCiteDirectiveLine(line) !== null) {
        out.push("");
        continue;
      }
      out.push(line);
    } else {
      const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
      out.push(line);
    }
  }

  return out.join("\n");
}
