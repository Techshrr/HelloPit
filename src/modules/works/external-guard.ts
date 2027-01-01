import { normalizeOutboundUrl } from "@/modules/community/render";
import { matchesDomainRuleHost } from "@/modules/outbound/classify";
import type { DbQueryable } from "@/modules/identity/session";

export const EXTERNAL_REVERIFY_DAYS = 7;
export const UNVERIFIED_REPUTATION_LABEL = "未进行外部信誉检测";
export const EXTERNAL_SITE_WARNING_LABEL = "外部网站（离开本站，目标内容可能变化）";

/** 禁止用于作品外部入口的常见短链接与跳转中介域名（不代用户展开，直接拒绝）。 */
export const BLOCKED_WORK_SHORTENERS: ReadonlySet<string> = new Set([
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
  "short.io",
  "tiny.cc",
]);

/** 禁止直接作为作品外链的二进制安装包、压缩包与脚本扩展名。 */
export const BLOCKED_INSTALLER_EXTENSIONS: readonly string[] = [
  ".exe",
  ".msi",
  ".dmg",
  ".pkg",
  ".apk",
  ".ipa",
  ".zip",
  ".rar",
  ".7z",
  ".tar",
  ".gz",
  ".tgz",
  ".sh",
  ".bat",
  ".ps1",
  ".cmd",
  ".vbs",
  ".jar",
  ".deb",
  ".rpm",
  ".appimage",
  ".crx",
  ".xpi",
  ".mobileconfig",
  ".wasm",
];

export type WorkExternalGuardReasonCode =
  | "ok"
  | "https_required"
  | "invalid_url"
  | "internal_url_disallowed"
  | "shortener_disallowed"
  | "installer_disallowed"
  | "domain_disabled"
  | "domain_denied_by_rule"
  | "external_expired"
  | "reputation_flagged";

export interface WorkExternalUrlStaticCheckResult {
  allowed: boolean;
  reasonCode: WorkExternalGuardReasonCode;
  reason: string;
  normalizedUrl: string | null;
  hostAscii: string | null;
  reputationStatus: "unverified_local_only";
  reputationLabel: string;
  warningLabel: string;
}

export interface WorkExternalGuardEvaluation {
  allowed: boolean;
  expired: boolean;
  reasonCode: WorkExternalGuardReasonCode;
  reason: string;
  normalizedUrl: string | null;
  hostAscii: string | null;
  reputationStatus: "unverified_local_only" | "clean" | "flagged" | "expired" | "error";
  reputationLabel: string;
  warningLabel: string;
  verifiedAt: string | null;
  expiresAt: string | null;
}

function isShortenerHost(hostAscii: string): boolean {
  if (BLOCKED_WORK_SHORTENERS.has(hostAscii)) return true;
  for (const shortener of BLOCKED_WORK_SHORTENERS) {
    if (hostAscii.endsWith(`.${shortener}`)) return true;
  }
  return false;
}

function hasBlockedInstallerExtension(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return BLOCKED_INSTALLER_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function matchesControlledDomain(hostAscii: string, controlDomain: string): boolean {
  const target = controlDomain.trim().toLowerCase().replace(/\.$/, "");
  if (!target) return false;
  return hostAscii === target || hostAscii.endsWith(`.${target}`);
}

/**
 * 纯静态校验作品外部入口（绝不发起服务端 HTTP/HEAD/预取请求）：
 * - 严格仅允许 HTTPS（拒绝 http/javascript/data/file/相对路径/内网/私有与回环 IP）
 * - 拒绝常见短链域名
 * - 拒绝直接安装包与脚本后缀
 * - 未接入授权信誉服务时明确标注「未进行外部信誉检测」
 */
export function validateWorkExternalUrlStatic(
  rawUrl: string,
  appUrl?: string,
): WorkExternalUrlStaticCheckResult {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    return {
      allowed: false,
      reasonCode: "invalid_url",
      reason: "外部入口地址不能为空",
      normalizedUrl: null,
      hostAscii: null,
      reputationStatus: "unverified_local_only",
      reputationLabel: UNVERIFIED_REPUTATION_LABEL,
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
    };
  }

  // 严格仅允许显式 https://
  if (/^http:\/\//i.test(trimmed)) {
    return {
      allowed: false,
      reasonCode: "https_required",
      reason: "作品外部入口仅支持 HTTPS 加密链接，禁止使用明文 HTTP",
      normalizedUrl: null,
      hostAscii: null,
      reputationStatus: "unverified_local_only",
      reputationLabel: UNVERIFIED_REPUTATION_LABEL,
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
    };
  }
  if (!/^https:\/\//i.test(trimmed)) {
    return {
      allowed: false,
      reasonCode: "https_required",
      reason: "仅支持标准 https:// 外部链接，拒绝非安全协议或站内路径",
      normalizedUrl: null,
      hostAscii: null,
      reputationStatus: "unverified_local_only",
      reputationLabel: UNVERIFIED_REPUTATION_LABEL,
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
    };
  }

  const normalized = normalizeOutboundUrl(trimmed, appUrl);
  if (normalized.kind === "internal") {
    return {
      allowed: false,
      reasonCode: "internal_url_disallowed",
      reason: "作品外部入口不能指向本站地址，请使用站内介绍或互动演示模式",
      normalizedUrl: null,
      hostAscii: null,
      reputationStatus: "unverified_local_only",
      reputationLabel: UNVERIFIED_REPUTATION_LABEL,
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
    };
  }
  if (normalized.kind !== "outbound") {
    return {
      allowed: false,
      reasonCode: "invalid_url",
      reason: `外部链接未通过安全规范校验（${normalized.reason}）`,
      normalizedUrl: null,
      hostAscii: null,
      reputationStatus: "unverified_local_only",
      reputationLabel: UNVERIFIED_REPUTATION_LABEL,
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
    };
  }

  const parsed = new URL(normalized.href);
  if (parsed.protocol !== "https:") {
    return {
      allowed: false,
      reasonCode: "https_required",
      reason: "作品外部入口仅允许 HTTPS 协议",
      normalizedUrl: null,
      hostAscii: null,
      reputationStatus: "unverified_local_only",
      reputationLabel: UNVERIFIED_REPUTATION_LABEL,
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
    };
  }

  if (isShortenerHost(normalized.hostAscii)) {
    return {
      allowed: false,
      reasonCode: "shortener_disallowed",
      reason: "禁止使用短链接或跳转中介作为作品入口，请填写最终目标 HTTPS 地址",
      normalizedUrl: null,
      hostAscii: normalized.hostAscii,
      reputationStatus: "unverified_local_only",
      reputationLabel: UNVERIFIED_REPUTATION_LABEL,
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
    };
  }

  if (hasBlockedInstallerExtension(parsed.pathname)) {
    return {
      allowed: false,
      reasonCode: "installer_disallowed",
      reason: "禁止直接指向可执行安装包、压缩包或脚本文件，请指向正式介绍页或官方商店页",
      normalizedUrl: null,
      hostAscii: normalized.hostAscii,
      reputationStatus: "unverified_local_only",
      reputationLabel: UNVERIFIED_REPUTATION_LABEL,
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
    };
  }

  return {
    allowed: true,
    reasonCode: "ok",
    reason: "已通过本地 HTTPS 与静态安全规则检查",
    normalizedUrl: normalized.href,
    hostAscii: normalized.hostAscii,
    reputationStatus: "unverified_local_only",
    reputationLabel: UNVERIFIED_REPUTATION_LABEL,
    warningLabel: EXTERNAL_SITE_WARNING_LABEL,
  };
}

export function computeExternalExpiryDate(verifiedAt: Date): Date {
  return new Date(verifiedAt.getTime() + EXTERNAL_REVERIFY_DAYS * 24 * 60 * 60 * 1000);
}

export function isExternalVerificationExpired(
  verifiedAt: Date | null | undefined,
  expiresAt: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (expiresAt) {
    return expiresAt.getTime() <= now.getTime();
  }
  if (!verifiedAt) {
    return true;
  }
  return computeExternalExpiryDate(verifiedAt).getTime() <= now.getTime();
}

export interface ExternalGuardRuleSnapshot {
  disabledDomains: readonly string[];
  deniedDomainRules: readonly { hostAscii: string; includeSubdomains: boolean; reason: string }[];
}

/**
 * 纯策略结合静态校验、域名停用、domain_rules 拦截及 7 天复核有效期（供服务层与单测复用）。
 */
export function evaluateWorkExternalGuardPure(params: {
  rawUrl: string;
  appUrl?: string;
  verifiedAt?: Date | null;
  expiresAt?: Date | null;
  reputationStatus?: "unverified_local_only" | "clean" | "flagged" | "expired" | "error";
  enforceExpiry?: boolean;
  rules?: ExternalGuardRuleSnapshot;
  now?: Date;
}): WorkExternalGuardEvaluation {
  const now = params.now ?? new Date();
  const staticRes = validateWorkExternalUrlStatic(params.rawUrl, params.appUrl);
  const verifiedAtIso = params.verifiedAt ? params.verifiedAt.toISOString() : null;
  const effectiveExpiresAt =
    params.expiresAt ?? (params.verifiedAt ? computeExternalExpiryDate(params.verifiedAt) : null);
  const expiresAtIso = effectiveExpiresAt ? effectiveExpiresAt.toISOString() : null;

  if (!staticRes.allowed || !staticRes.hostAscii || !staticRes.normalizedUrl) {
    return {
      allowed: false,
      expired: false,
      reasonCode: staticRes.reasonCode,
      reason: staticRes.reason,
      normalizedUrl: null,
      hostAscii: staticRes.hostAscii,
      reputationStatus: "unverified_local_only",
      reputationLabel: UNVERIFIED_REPUTATION_LABEL,
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
      verifiedAt: verifiedAtIso,
      expiresAt: expiresAtIso,
    };
  }

  const host = staticRes.hostAscii;
  const disabledDomains = params.rules?.disabledDomains ?? [];
  for (const domain of disabledDomains) {
    if (matchesControlledDomain(host, domain)) {
      return {
        allowed: false,
        expired: false,
        reasonCode: "domain_disabled",
        reason: `外部域名 ${host} 当前已被管理员停用`,
        normalizedUrl: staticRes.normalizedUrl,
        hostAscii: host,
        reputationStatus: "unverified_local_only",
        reputationLabel: UNVERIFIED_REPUTATION_LABEL,
        warningLabel: EXTERNAL_SITE_WARNING_LABEL,
        verifiedAt: verifiedAtIso,
        expiresAt: expiresAtIso,
      };
    }
  }

  const deniedRules = params.rules?.deniedDomainRules ?? [];
  for (const rule of deniedRules) {
    if (matchesDomainRuleHost(host, rule.hostAscii, rule.includeSubdomains)) {
      return {
        allowed: false,
        expired: false,
        reasonCode: "domain_denied_by_rule",
        reason: rule.reason ? `该域名已被站内规则拦截：${rule.reason}` : "该外部域名已被站内安全规则拦截",
        normalizedUrl: staticRes.normalizedUrl,
        hostAscii: host,
        reputationStatus: "unverified_local_only",
        reputationLabel: UNVERIFIED_REPUTATION_LABEL,
        warningLabel: EXTERNAL_SITE_WARNING_LABEL,
        verifiedAt: verifiedAtIso,
        expiresAt: expiresAtIso,
      };
    }
  }

  if (params.reputationStatus === "flagged") {
    return {
      allowed: false,
      expired: false,
      reasonCode: "reputation_flagged",
      reason: "该外部入口已被标记为高风险并暂停访问",
      normalizedUrl: staticRes.normalizedUrl,
      hostAscii: host,
      reputationStatus: "flagged",
      reputationLabel: "外部入口已标记风险",
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
      verifiedAt: verifiedAtIso,
      expiresAt: expiresAtIso,
    };
  }

  const expired =
    Boolean(params.enforceExpiry) &&
    isExternalVerificationExpired(params.verifiedAt, params.expiresAt, now);

  if (expired) {
    return {
      allowed: false,
      expired: true,
      reasonCode: "external_expired",
      reason: `外部入口已超过 ${EXTERNAL_REVERIFY_DAYS} 天复核周期，已自动暂停访问，讨论区仍可阅读`,
      normalizedUrl: staticRes.normalizedUrl,
      hostAscii: host,
      reputationStatus: "expired",
      reputationLabel: UNVERIFIED_REPUTATION_LABEL,
      warningLabel: EXTERNAL_SITE_WARNING_LABEL,
      verifiedAt: verifiedAtIso,
      expiresAt: expiresAtIso,
    };
  }

  const repStatus = params.reputationStatus ?? "unverified_local_only";
  const repLabel =
    repStatus === "unverified_local_only"
      ? UNVERIFIED_REPUTATION_LABEL
      : repStatus === "clean"
        ? "已接入信誉检测（未发现已知风险）"
        : UNVERIFIED_REPUTATION_LABEL;

  return {
    allowed: true,
    expired: false,
    reasonCode: "ok",
    reason: staticRes.reason,
    normalizedUrl: staticRes.normalizedUrl,
    hostAscii: host,
    reputationStatus: repStatus,
    reputationLabel: repLabel,
    warningLabel: EXTERNAL_SITE_WARNING_LABEL,
    verifiedAt: verifiedAtIso,
    expiresAt: expiresAtIso,
  };
}

/**
 * 读取数据库中的 work_module_controls(scope='domain') 与 domain_rules(action='deny') 快照。
 */
export async function loadExternalGuardRulesFromDb(
  db: DbQueryable,
  now: Date = new Date(),
): Promise<ExternalGuardRuleSnapshot> {
  const [ctrlRes, ruleRes] = await Promise.all([
    db.query<{ target_key: string }>(
      `SELECT "target_key"
       FROM "work_module_controls"
       WHERE "scope" = 'domain' AND "enabled" = false`,
    ),
    db.query<{ host_ascii: string; include_subdomains: boolean; reason: string }>(
      `SELECT "host_ascii", "include_subdomains", "reason"
       FROM "domain_rules"
       WHERE "status" = 'published'
         AND "action" = 'deny'
         AND ("expires_at" IS NULL OR "expires_at" > $1)`,
      [now],
    ),
  ]);

  return {
    disabledDomains: ctrlRes.rows.map((r) => r.target_key),
    deniedDomainRules: ruleRes.rows.map((r) => ({
      hostAscii: r.host_ascii,
      includeSubdomains: r.include_subdomains,
      reason: r.reason,
    })),
  };
}

/**
 * 结合数据库实时策略校验外部入口（每次提交、审核、详情读取与运行状态检查均实时核验）。
 */
export async function evaluateExternalWorkUrl(
  db: DbQueryable,
  params: {
    rawUrl: string;
    appUrl?: string;
    verifiedAt?: Date | null;
    expiresAt?: Date | null;
    reputationStatus?: "unverified_local_only" | "clean" | "flagged" | "expired" | "error";
    enforceExpiry?: boolean;
    now?: Date;
  },
): Promise<WorkExternalGuardEvaluation> {
  const now = params.now ?? new Date();
  const rules = await loadExternalGuardRulesFromDb(db, now);
  return evaluateWorkExternalGuardPure({
    ...params,
    rules,
    now,
  });
}
