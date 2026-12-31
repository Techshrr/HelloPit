/**
 * 代码引用（#code-... / ?cite=...）统一解析、构建与安全校验纯函数（R5.1 / D04 / D16）。
 *
 * 新格式（唯一标识来源类型、内容 ID、内容修订号、块号与行范围）：
 *   token: {kind}-{contentId}-r{rev}-b{blk}-L{start}-L{end}
 *   hash:  #code-{kind}-{contentId}-r{rev}-b{blk}-L{start}-L{end}
 *   href:  /t/{topicId}?cite={token}#{hash}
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

const SCOPED_TOKEN_RE = /^([tuc])-([1-9][0-9]{0,19})-r([1-9][0-9]*)-b([1-9][0-9]*)-L([1-9][0-9]*)(?:-L([1-9][0-9]*))?$/;
const SCOPED_HASH_RE = /^#code-([tuc])-([1-9][0-9]{0,19})-r([1-9][0-9]*)-b([1-9][0-9]*)-L([1-9][0-9]*)(?:-L([1-9][0-9]*))?$/;
const LEGACY_HASH_RE = /^#code-r([1-9][0-9]*)-b([1-9][0-9]*)-L([1-9][0-9]*)(?:-L([1-9][0-9]*))?$/;
const DECIMAL_ID_RE = /^[1-9][0-9]{0,19}$/;

function toSafeLineBounds(rawStart: string, rawEnd?: string): { startLine: number; endLine: number } | null {
  const startLine = Number.parseInt(rawStart, 10);
  const endLine = rawEnd ? Number.parseInt(rawEnd, 10) : startLine;
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)) return null;
  if (startLine < 1 || endLine < 1 || startLine > 1_000_000 || endLine > 1_000_000) return null;
  if (startLine > endLine) return null;
  return { startLine, endLine };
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
  if (revision < 1 || blockIndex < 1) return null;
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
    if (revision < 1 || blockIndex < 1) return null;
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
    if (revision < 1 || blockIndex < 1) return null;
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
