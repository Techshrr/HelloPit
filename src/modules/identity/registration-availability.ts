import type { Pool } from "pg";
import { getAppPool } from "@/db/client";
import { isMaintenanceMode } from "@/lib/env";
import { AppError } from "@/lib/http/errors";
import type { LegalSlug } from "@/modules/legal/templates";
import {
  evaluateMailDeliveryStatus,
  type MailDeliveryStatus,
} from "@/modules/mail/delivery-status";
import { findUnresolvedLegalPlaceholders } from "@/modules/privacy/legal-admin";
import { getDefaultSection } from "@/modules/site/defaults";
import type { RegistrationSection } from "@/contracts/settings";
import type { ExtendedRegistrationMode } from "./registration";
import type { DbQueryable } from "./session";

export const REQUIRED_REGISTRATION_LEGAL_SLUGS: readonly LegalSlug[] = [
  "terms",
  "privacy",
  "guidelines",
] as const;

export type RegistrationUnavailableReason =
  | "config_unavailable"
  | "site_not_installed"
  | "maintenance_mode"
  | "registration_closed"
  | "legal_incomplete"
  | "mail_unavailable"
  | "mail_test_sandbox_only";

export interface RegistrationAvailability {
  available: boolean;
  reason: RegistrationUnavailableReason | null;
  message: string;
  configuredMode: ExtendedRegistrationMode;
  effectiveMode: ExtendedRegistrationMode;
  missingLegalSlugs: LegalSlug[];
  mailDelivery: MailDeliveryStatus;
  installed: boolean;
  maintenance: boolean;
}

export interface PasswordResetAvailability {
  available: boolean;
  reason: "mail_unavailable" | "mail_test_sandbox_only" | "maintenance_mode" | null;
  message: string;
  mailDelivery: MailDeliveryStatus;
}

const LEGAL_SLUG_LABELS: Record<string, string> = {
  terms: "服务条款",
  privacy: "隐私政策",
  guidelines: "社区准则",
};

const UNAVAILABLE_MAIL_FALLBACK: MailDeliveryStatus = {
  kind: "unconfigured",
  source: "none",
  canSendPublicSelfService: false,
  mailpitSelfServiceAllowed: false,
  host: null,
  port: null,
  message: "当前环境暂未启用外部邮件投递服务。",
};

function parseRegistrationMode(raw: unknown, fallback: ExtendedRegistrationMode): ExtendedRegistrationMode {
  if (raw === "open" || raw === "hybrid" || raw === "invite_only" || raw === "closed") {
    return raw;
  }
  return fallback;
}

function extractBodyMd(snapshot: unknown): string {
  if (snapshot && typeof snapshot === "object") {
    const body = (snapshot as { bodyMd?: unknown }).bodyMd;
    if (typeof body === "string") return body;
  }
  return "";
}

/**
 * 统一注册可用性判定（严格 fail-closed）：
 * 1. 配置/数据库读取失败 -> available: false (config_unavailable)
 * 2. 维护模式开启 -> available: false (maintenance_mode)
 * 3. 站点未完成初始化安装（无活跃 owner） -> available: false (site_not_installed)
 * 4. registration.enabled !== true || mode === "closed" -> available: false (registration_closed)
 * 5. 必选中文法律文档（terms、privacy、guidelines）任一未发布或含未解析占位符 -> available: false (legal_incomplete)
 * 6. 邮件投递能力未就绪（unconfigured，或 local_mailpit 且未开受控自测开关） -> available: false (mail_unavailable / mail_test_sandbox_only)
 */
export async function evaluateRegistrationAvailability(options: {
  pool?: Pool | DbQueryable;
  env?: Record<string, string | undefined>;
} = {}): Promise<RegistrationAvailability> {
  const env = options.env ?? process.env;
  const maintenance = isMaintenanceMode(env);

  if (maintenance) {
    return {
      available: false,
      reason: "maintenance_mode",
      message: "站点当前处于维护模式，暂不开放新用户注册。",
      configuredMode: "closed",
      effectiveMode: "closed",
      missingLegalSlugs: [],
      mailDelivery: UNAVAILABLE_MAIL_FALLBACK,
      installed: true,
      maintenance: true,
    };
  }

  try {
    const db = options.pool ?? getAppPool();

    const [ownerRes, regRes, legalRes, mailDelivery] = await Promise.all([
      db.query<{ exists: boolean }>(
        `SELECT EXISTS(SELECT 1 FROM "users" WHERE "role" = 'owner' AND "status" <> 'erased') AS exists`,
      ),
      db.query<{ value: unknown }>(
        `SELECT "value"
         FROM "settings"
         WHERE "config_key" = 'registration' AND "state" = 'published'
         ORDER BY "revision" DESC, "id" DESC
         LIMIT 1`,
      ),
      db.query<{ slug: string; snapshot: unknown }>(
        `SELECT "slug", "snapshot"
         FROM "legal_documents"
         WHERE "slug" IN ('terms', 'privacy', 'guidelines')
           AND "locale" = 'zh-CN'
           AND "status" = 'published'
         ORDER BY "revision" DESC`,
      ),
      evaluateMailDeliveryStatus({ pool: db, env }),
    ]);

    const installed = Boolean(ownerRes.rows[0]?.exists);
    const defaultReg = getDefaultSection("registration") as RegistrationSection;
    const rawReg =
      regRes.rows[0]?.value && typeof regRes.rows[0].value === "object"
        ? (regRes.rows[0].value as Record<string, unknown>)
        : (defaultReg as unknown as Record<string, unknown>);
    const regEnabled = rawReg.enabled !== false;
    const configuredMode = parseRegistrationMode(rawReg.mode, defaultReg.mode);

    const publishedValidSlugs = new Set<string>();
    for (const row of legalRes.rows) {
      if (publishedValidSlugs.has(row.slug)) continue;
      const bodyMd = extractBodyMd(row.snapshot);
      if (bodyMd.trim().length > 0 && findUnresolvedLegalPlaceholders(bodyMd).length === 0) {
        publishedValidSlugs.add(row.slug);
      }
    }
    const missingLegalSlugs = REQUIRED_REGISTRATION_LEGAL_SLUGS.filter(
      (slug) => !publishedValidSlugs.has(slug),
    );

    if (!installed) {
      return {
        available: false,
        reason: "site_not_installed",
        message: "站点尚未完成初始化安装，暂不开放新用户注册。",
        configuredMode,
        effectiveMode: "closed",
        missingLegalSlugs,
        mailDelivery,
        installed: false,
        maintenance: false,
      };
    }

    if (!regEnabled || configuredMode === "closed") {
      return {
        available: false,
        reason: "registration_closed",
        message: "当前站点已暂停新用户注册，已有账号仍可正常登录。",
        configuredMode,
        effectiveMode: "closed",
        missingLegalSlugs,
        mailDelivery,
        installed: true,
        maintenance: false,
      };
    }

    if (missingLegalSlugs.length > 0) {
      const missingNames = missingLegalSlugs
        .map((s) => LEGAL_SLUG_LABELS[s] ?? s)
        .join("、");
      return {
        available: false,
        reason: "legal_incomplete",
        message: `站点必选法律文档（${missingNames}）尚未发布完整，暂不开放新用户注册。`,
        configuredMode,
        effectiveMode: "closed",
        missingLegalSlugs,
        mailDelivery,
        installed: true,
        maintenance: false,
      };
    }

    if (mailDelivery.kind === "unconfigured") {
      return {
        available: false,
        reason: "mail_unavailable",
        message: "当前环境暂未启用外部邮件投递服务，暂不开放新用户注册，请联系站点管理员。",
        configuredMode,
        effectiveMode: "closed",
        missingLegalSlugs: [],
        mailDelivery,
        installed: true,
        maintenance: false,
      };
    }

    if (mailDelivery.kind === "local_mailpit" && !mailDelivery.mailpitSelfServiceAllowed) {
      return {
        available: false,
        reason: "mail_test_sandbox_only",
        message: "当前环境暂未启用对外邮件投递服务，暂不开放新用户注册，请联系站点管理员。",
        configuredMode,
        effectiveMode: "closed",
        missingLegalSlugs: [],
        mailDelivery,
        installed: true,
        maintenance: false,
      };
    }

    return {
      available: true,
      reason: null,
      message: "",
      configuredMode,
      effectiveMode: configuredMode,
      missingLegalSlugs: [],
      mailDelivery,
      installed: true,
      maintenance: false,
    };
  } catch {
    // 严格 fail-closed：任何数据库或配置读取异常均拒绝开放注册
    return {
      available: false,
      reason: "config_unavailable",
      message: "当前无法读取站点注册配置，已暂停新用户注册，请稍后重试或联系管理员。",
      configuredMode: "closed",
      effectiveMode: "closed",
      missingLegalSlugs: [...REQUIRED_REGISTRATION_LEGAL_SLUGS],
      mailDelivery: UNAVAILABLE_MAIL_FALLBACK,
      installed: false,
      maintenance: false,
    };
  }
}

/**
 * 将注册不可用状态映射为稳定的 AppError（绝不虚承诺成功或创建挑战）。
 */
export function toRegistrationUnavailableError(
  availability: RegistrationAvailability,
): AppError {
  if (availability.reason === "maintenance_mode") {
    return new AppError("MAINTENANCE_MODE", {
      message: availability.message,
      details: { reason: availability.reason },
    });
  }
  if (
    availability.reason === "registration_closed" ||
    availability.reason === "legal_incomplete"
  ) {
    return new AppError("POLICY_CHANGED", {
      message: availability.message,
      details: {
        reason: availability.reason,
        ...(availability.missingLegalSlugs.length > 0
          ? { missingLegalSlugs: availability.missingLegalSlugs }
          : {}),
      },
    });
  }
  return new AppError("DEPENDENCY_UNAVAILABLE", {
    message: availability.message,
    details: { reason: availability.reason ?? "config_unavailable" },
  });
}

/**
 * 评估自助找回密码（/forgot-password 与 /api/auth/password/forgot）可用性。
 */
export async function evaluatePasswordResetAvailability(options: {
  pool?: Pool | DbQueryable;
  env?: Record<string, string | undefined>;
} = {}): Promise<PasswordResetAvailability> {
  const env = options.env ?? process.env;
  if (isMaintenanceMode(env)) {
    return {
      available: false,
      reason: "maintenance_mode",
      message: "站点当前处于维护模式，暂无法发送重置邮件，请稍后重试。",
      mailDelivery: UNAVAILABLE_MAIL_FALLBACK,
    };
  }

  const mailDelivery = await evaluateMailDeliveryStatus(options);
  if (!mailDelivery.canSendPublicSelfService) {
    return {
      available: false,
      reason:
        mailDelivery.kind === "local_mailpit"
          ? "mail_test_sandbox_only"
          : "mail_unavailable",
      message: "当前环境暂未启用外部邮件投递服务，请联系站点管理员协助重置密码。",
      mailDelivery,
    };
  }

  return {
    available: true,
    reason: null,
    message: "",
    mailDelivery,
  };
}
