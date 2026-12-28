import { domainToUnicode } from "node:url";
import { parse as parseDomain } from "tldts";

export const MAX_OUTBOUND_URL_BYTES = 2048;

export type OutboundDecision =
  | "internal"
  | "invalid"
  | "deny"
  | "warn"
  | "confirm";

export type DomainRuleAction = "deny" | "warn" | "confirm";

export interface DomainRuleEntry {
  id?: string;
  host: string;
  includeSubdomains: boolean;
  action: DomainRuleAction;
  reason?: string;
  expiresAt?: Date | string | null;
  revision?: number;
}

export interface ClassifyOutboundOptions {
  origin: string;
  rules?: readonly DomainRuleEntry[];
  now?: Date;
  maxBytes?: number;
}

export interface OutboundClassification {
  decision: OutboundDecision;
  reasonCode: string;
  reason: string;
  reasons: string[];
  /** 仅在 internal / warn / confirm 时存在规范 URL；invalid / deny 绝不返回完整目标用于跳转。 */
  normalizedUrl?: string;
  hostAscii?: string;
  hostUnicode?: string;
  registrableDomain?: string;
  subdomainPrefix?: string;
  displayPath?: string;
  hasQuery: boolean;
  hasFragment: boolean;
  isHttp: boolean;
  isIdn: boolean;
  isShortener: boolean;
  matchedRule?: {
    host: string;
    includeSubdomains: boolean;
    action: DomainRuleAction;
    reason?: string;
  };
}

/**
 * 敏感查询参数名（docs/19：禁止公开传播，发现即拒绝生成）。
 */
const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "code",
  "signature",
  "password",
  "client_secret",
  "api_key",
  "apikey",
  "secret",
]);

/**
 * 内置常见短链接域名列表（不代用户展开，显式提示最终地址可能不同）。
 */
const KNOWN_SHORTENERS = new Set([
  "bit.ly",
  "bitly.com",
  "t.co",
  "tinyurl.com",
  "goo.gl",
  "ow.ly",
  "is.gd",
  "v.gd",
  "buff.ly",
  "rebrand.ly",
  "cutt.ly",
  "s.id",
  "rb.gy",
  "shorturl.at",
  "dwz.cn",
  "t.cn",
  "suo.im",
  "url.cn",
  "lnkd.in",
  "youtu.be",
]);

const RESERVED_LOCAL_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".invalid",
  ".test",
  ".example",
  ".home.arpa",
];

// 控制字符及双向控制字符（防 Homograph/Bidi 欺骗）
const BIDI_AND_CONTROL_RE =
  /[\u0000-\u001f\u007f\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const IPV4_DOTTED_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV4_ALT_RE =
  /^(?:0x[0-9a-f]+|0[0-7]+|\d+)(?:\.(?:0x[0-9a-f]+|0[0-7]+|\d+)){0,3}$/i;
const INVALID_PERCENT_RE = /%(?![0-9a-fA-F]{2})/;

function invalidResult(reasonCode: string, reason: string): OutboundClassification {
  return {
    decision: "invalid",
    reasonCode,
    reason,
    reasons: [reason],
    hasQuery: false,
    hasFragment: false,
    isHttp: false,
    isIdn: false,
    isShortener: false,
  };
}

/**
 * 规范化主机名（小写、IDNA 转 ASCII、剥离末尾单点）。
 * 用于规则保存、比对和纯主机名校验。
 */
export function normalizeRuleHost(rawHost: string): string | null {
  if (!rawHost || typeof rawHost !== "string") return null;
  const trimmed = rawHost.trim();
  if (!trimmed || trimmed.length > 253) return null;
  if (BIDI_AND_CONTROL_RE.test(trimmed)) return null;
  if (/[\/\\?#@:*\s]/.test(trimmed)) return null;
  if (trimmed.endsWith("..")) return null;

  let parsed: URL;
  try {
    parsed = new URL(`https://${trimmed}`);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.port !== "") return null;

  let hostAscii = parsed.hostname.toLowerCase();
  if (hostAscii.endsWith(".")) {
    hostAscii = hostAscii.slice(0, -1);
  }
  if (!hostAscii || hostAscii.length > 253 || !hostAscii.includes(".")) return null;
  if (hostAscii.startsWith("[") || hostAscii.includes(":")) return null;
  if (IPV4_DOTTED_RE.test(hostAscii) || IPV4_ALT_RE.test(hostAscii)) return null;
  if (
    hostAscii === "localhost" ||
    RESERVED_LOCAL_SUFFIXES.some((s) => hostAscii.endsWith(s))
  ) {
    return null;
  }

  const parsedDomain = parseDomain(hostAscii, { allowPrivateDomains: false });
  if (!parsedDomain.domain || !parsedDomain.publicSuffix) return null;
  // 禁止针对整个公共后缀设置规则（docs/19）
  if (hostAscii === parsedDomain.publicSuffix.toLowerCase()) return null;

  return hostAscii;
}

/**
 * 标签边界匹配：
 * - includeSubdomains=false：仅精确相等
 * - includeSubdomains=true：精确相等或以 `.${ruleHost}` 结尾
 * 严禁使用简单的 endsWith(ruleHost)，防止 notblocked.example.org 误命中 blocked.example.org。
 */
export function matchesDomainRuleHost(
  hostAscii: string,
  ruleHostAscii: string,
  includeSubdomains: boolean,
): boolean {
  const host = hostAscii.toLowerCase();
  const rule = ruleHostAscii.toLowerCase();
  if (!rule || !host) return false;
  if (host === rule) return true;
  if (!includeSubdomains) return false;
  return host.endsWith(`.${rule}`);
}

function splitDomainParts(
  host: string,
  registrable: string,
): { subdomainPrefix: string; registrableDomain: string } {
  const lowerHost = host.toLowerCase();
  const lowerReg = registrable.toLowerCase();
  if (lowerHost === lowerReg) {
    return { subdomainPrefix: "", registrableDomain: host };
  }
  if (lowerHost.endsWith(`.${lowerReg}`)) {
    const cut = host.length - registrable.length;
    return {
      subdomainPrefix: host.slice(0, cut),
      registrableDomain: host.slice(cut),
    };
  }
  return { subdomainPrefix: "", registrableDomain: host };
}

function sanitizeDisplayPath(pathname: string): string {
  if (!pathname || pathname === "/") return "/";
  const cleaned = pathname.replace(BIDI_AND_CONTROL_RE, "");
  if (cleaned.length <= 160) return cleaned;
  return `${cleaned.slice(0, 157)}...`;
}

function isRuleActive(rule: DomainRuleEntry, now: Date): boolean {
  if (!rule.expiresAt) return true;
  const exp = rule.expiresAt instanceof Date ? rule.expiresAt : new Date(rule.expiresAt);
  if (Number.isNaN(exp.getTime())) return false;
  return exp.getTime() > now.getTime();
}

function extractRawAuthority(urlStr: string): string {
  const schemeEnd = urlStr.indexOf("://");
  if (schemeEnd < 0) return "";
  const rest = urlStr.slice(schemeEnd + 3);
  const stopIdx = rest.search(/[/?#]/);
  return stopIdx >= 0 ? rest.slice(0, stopIdx) : rest;
}

/**
 * 统一外链判定纯函数（docs/19，严格对齐 qa/outbound-cases.json 全部 16 组用例）：
 * - 不发起任何网络请求，不查 DNS
 * - 判定顺序：非法/失效 → 阻断(deny) → 提醒(warn) → 标准确认(confirm)
 * - 阻断规则优先于一切允许项；HTTP、IDN、短链接等内在提示不能被 allow/confirm 规则抹除
 */
export function classifyOutbound(
  input: string,
  options: ClassifyOutboundOptions,
): OutboundClassification {
  const maxBytes = options.maxBytes ?? MAX_OUTBOUND_URL_BYTES;
  const now = options.now ?? new Date();

  if (typeof input !== "string") {
    return invalidResult("empty", "链接格式不正确：缺少地址");
  }

  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return invalidResult("empty", "链接格式不正确：缺少地址");
  }
  if (Buffer.byteLength(trimmed, "utf8") > maxBytes) {
    return invalidResult("too_long", "链接长度超出上限");
  }
  if (BIDI_AND_CONTROL_RE.test(trimmed)) {
    return invalidResult("control_char", "链接包含不允许的控制或双向格式字符");
  }
  if (trimmed.includes("\\")) {
    return invalidResult("backslash", "链接包含不允许的反斜杠字符");
  }
  if (INVALID_PERCENT_RE.test(trimmed)) {
    return invalidResult("invalid_encoding", "链接包含无效的百分号编码");
  }
  if (trimmed.startsWith("//")) {
    return invalidResult("protocol_relative", "不支持省略协议的链接");
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return invalidResult("disallowed_scheme", "仅支持显式的 http:// 或 https:// 链接");
  }

  // 提前拦截 authority 中包含 @（含空用户名的 https://@example.org）
  const rawAuthority = extractRawAuthority(trimmed);
  if (rawAuthority.includes("@")) {
    return invalidResult("userinfo_disallowed", "链接不允许包含用户信息");
  }
  if (rawAuthority.endsWith("..")) {
    return invalidResult("invalid_host", "主机名格式不正确");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return invalidResult("malformed_url", "链接格式不正确");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return invalidResult("disallowed_scheme", "仅支持 http 或 https 协议");
  }
  if (parsed.username || parsed.password) {
    return invalidResult("userinfo_disallowed", "链接不允许包含用户信息");
  }

  // 解析站点 origin 并判定同源内部链接（同源子域/不同协议/不同端口均算外链）
  let siteOrigin: string | null = null;
  try {
    siteOrigin = new URL(options.origin).origin;
  } catch {
    siteOrigin = null;
  }

  if (siteOrigin && parsed.origin === siteOrigin) {
    // 禁止嵌套 /jump 中转
    if (parsed.pathname === "/jump" || parsed.pathname.startsWith("/jump/")) {
      return invalidResult("nested_jump", "禁止嵌套站内跳转地址");
    }
    return {
      decision: "internal",
      reasonCode: "same_origin",
      reason: "站内直接导航",
      reasons: ["站内直接导航"],
      normalizedUrl: `${parsed.pathname}${parsed.search}${parsed.hash}` || "/",
      hasQuery: parsed.search.length > 0,
      hasFragment: parsed.hash.length > 0,
      isHttp: parsed.protocol === "http:",
      isIdn: false,
      isShortener: false,
    };
  }

  // 拒绝非默认端口（WHATWG URL 会把默认端口 80/443 清空）
  if (parsed.port !== "") {
    return invalidResult("non_default_port", "不支持非默认端口的外链");
  }

  // 主机名归一化：小写 + 剥离末尾单点
  let hostAscii = parsed.hostname.toLowerCase();
  if (!hostAscii) {
    return invalidResult("empty_host", "缺少目标主机名");
  }
  if (hostAscii.endsWith("..")) {
    return invalidResult("invalid_host", "目标主机名包含多余末尾点");
  }
  if (hostAscii.endsWith(".")) {
    hostAscii = hostAscii.slice(0, -1);
  }
  if (!hostAscii || hostAscii.length > 253) {
    return invalidResult("invalid_host", "目标主机名无效");
  }

  // 拒绝 IPv6 与 IPv4（含非常规整数/八进制/十六进制转换后的结果）
  if (hostAscii.startsWith("[") || hostAscii.includes(":")) {
    return invalidResult("ip_literal", "不支持直接访问 IP 地址");
  }
  if (IPV4_DOTTED_RE.test(hostAscii) || IPV4_ALT_RE.test(hostAscii)) {
    return invalidResult("ip_literal", "不支持直接访问 IP 地址");
  }

  // 拒绝单标签主机与本地/保留内部后缀
  if (!hostAscii.includes(".")) {
    return invalidResult("single_label_host", "不支持单标签主机名");
  }
  if (
    hostAscii === "localhost" ||
    RESERVED_LOCAL_SUFFIXES.some((suffix) => hostAscii.endsWith(suffix))
  ) {
    return invalidResult("reserved_host", "不支持访问本地或内部保留地址");
  }

  // 使用 tldts 校验公共后缀与可注册域名
  const domainInfo = parseDomain(hostAscii, { allowPrivateDomains: false });
  if (!domainInfo.domain || !domainInfo.publicSuffix) {
    return invalidResult("invalid_public_suffix", "无法识别有效的公共域名后缀");
  }

  // 拒绝敏感查询参数
  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      return invalidResult(
        "sensitive_param",
        "链接包含可能敏感的参数（如令牌、口令或授权码），已禁止公开跳转",
      );
    }
  }

  // 拒绝外部嵌套跳板
  if (
    (parsed.pathname === "/jump" || parsed.pathname.startsWith("/jump/")) &&
    parsed.searchParams.has("to")
  ) {
    return invalidResult("nested_jump", "禁止嵌套跳转地址");
  }

  // 统一序列化主机名
  parsed.hostname = hostAscii;
  const normalizedUrl = parsed.toString();
  const hostUnicode = domainToUnicode(hostAscii) || hostAscii;
  const isHttp = parsed.protocol === "http:";
  const isIdn =
    hostAscii.includes("xn--") || hostUnicode.toLowerCase() !== hostAscii.toLowerCase();
  const isShortener = KNOWN_SHORTENERS.has(domainInfo.domain.toLowerCase());
  const { subdomainPrefix, registrableDomain } = splitDomainParts(
    hostAscii,
    domainInfo.domain,
  );
  const displayPath = sanitizeDisplayPath(parsed.pathname);
  const hasQuery = parsed.search.length > 0;
  const hasFragment = parsed.hash.length > 0;

  // 规则匹配：优先级 deny > warn > confirm
  const activeRules = (options.rules ?? []).filter((r) => isRuleActive(r, now));
  let matchedDeny: DomainRuleEntry | undefined;
  let matchedWarn: DomainRuleEntry | undefined;
  let matchedConfirm: DomainRuleEntry | undefined;

  for (const rule of activeRules) {
    const normalizedRuleHost = normalizeRuleHost(rule.host);
    if (!normalizedRuleHost) continue;
    if (!matchesDomainRuleHost(hostAscii, normalizedRuleHost, rule.includeSubdomains)) {
      continue;
    }
    if (rule.action === "deny") {
      if (!matchedDeny || (!matchedDeny.includeSubdomains && rule.includeSubdomains)) {
        matchedDeny = { ...rule, host: normalizedRuleHost };
      }
      if (!rule.includeSubdomains) {
        matchedDeny = { ...rule, host: normalizedRuleHost };
      }
    } else if (rule.action === "warn") {
      if (!matchedWarn) {
        matchedWarn = { ...rule, host: normalizedRuleHost };
      }
    } else if (rule.action === "confirm") {
      if (!matchedConfirm) {
        matchedConfirm = { ...rule, host: normalizedRuleHost };
      }
    }
  }

  // 阻断优先（绝不返回 normalizedUrl 给跳转逻辑）
  if (matchedDeny) {
    const denyReason = matchedDeny.reason?.trim() || "该域名已被站点安全策略限制";
    return {
      decision: "deny",
      reasonCode: "domain_blocked",
      reason: denyReason,
      reasons: [denyReason],
      hostAscii,
      hostUnicode,
      registrableDomain,
      subdomainPrefix,
      displayPath,
      hasQuery,
      hasFragment,
      isHttp,
      isIdn,
      isShortener,
      matchedRule: {
        host: matchedDeny.host,
        includeSubdomains: matchedDeny.includeSubdomains,
        action: "deny",
        reason: matchedDeny.reason,
      },
    };
  }

  // 收集全部内在提醒与规则警示（confirm/allow 规则绝不可抹除）
  const warnReasons: string[] = [];
  if (isHttp) {
    warnReasons.push("非加密连接（HTTP 明文），传输内容可能被窃听或篡改");
  }
  if (isIdn) {
    warnReasons.push("国际化域名（IDN），请同时核对 Unicode 与 ASCII 编码形式");
  }
  if (isShortener) {
    warnReasons.push("短链接服务，本站不会代为展开，实际最终地址可能不同");
  }
  if (matchedWarn) {
    warnReasons.push(matchedWarn.reason?.trim() || "站点已将该域名标记为风险警示");
  }

  if (warnReasons.length > 0) {
    return {
      decision: "warn",
      reasonCode: isHttp
        ? "http_plaintext"
        : isIdn
          ? "idn_domain"
          : isShortener
            ? "shortener_domain"
            : "domain_warn",
      reason: warnReasons[0]!,
      reasons: warnReasons,
      normalizedUrl,
      hostAscii,
      hostUnicode,
      registrableDomain,
      subdomainPrefix,
      displayPath,
      hasQuery,
      hasFragment,
      isHttp,
      isIdn,
      isShortener,
      ...(matchedWarn
        ? {
            matchedRule: {
              host: matchedWarn.host,
              includeSubdomains: matchedWarn.includeSubdomains,
              action: "warn" as const,
              reason: matchedWarn.reason,
            },
          }
        : {}),
    };
  }

  return {
    decision: "confirm",
    reasonCode: "standard_confirm",
    reason: "即将离开本站，请核对目标域名",
    reasons: [],
    normalizedUrl,
    hostAscii,
    hostUnicode,
    registrableDomain,
    subdomainPrefix,
    displayPath,
    hasQuery,
    hasFragment,
    isHttp,
    isIdn,
    isShortener,
    ...(matchedConfirm
      ? {
          matchedRule: {
            host: matchedConfirm.host,
            includeSubdomains: matchedConfirm.includeSubdomains,
            action: "confirm" as const,
            reason: matchedConfirm.reason,
          },
        }
      : {}),
  };
}
