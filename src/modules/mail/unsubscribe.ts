import { constantTimeEqualHex, hmacDigest } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import {
  MAIL_TEMPLATE_CATEGORY,
  type MailPreferenceCategory,
  type MailTemplateId,
} from "./catalog";

export type OptionalMailCategory = Exclude<MailPreferenceCategory, "necessary">;

export const OPTIONAL_MAIL_CATEGORIES = [
  "reply",
  "mention",
  "accepted",
  "featured",
  "subscribed",
  "digest",
  "growth",
  "giveaway",
  "moderationUpdates",
] as const;

export interface UnsubscribeTokenPayload {
  userId: string;
  category: OptionalMailCategory;
  exp: number;
}

function getUnsubscribeSecret(explicitSecret?: string): string {
  const secret = explicitSecret ?? process.env.SESSION_PEPPER ?? process.env.APP_ENCRYPTION_KEY;
  if (!secret || secret.length < 16) {
    throw new AppError("INTERNAL_ERROR", {
      message: "缺少退订签名密钥",
    });
  }
  return secret;
}

/**
 * 签署一步退订令牌（仅允许可选类别，必要安全/治理邮件不可退订）。
 * 格式：`base64url(JSON).hmacHex`
 */
export function createUnsubscribeToken(params: {
  userId: string;
  category: OptionalMailCategory;
  ttlSeconds?: number;
  nowMs?: number;
  secret?: string;
}): string {
  if (!(OPTIONAL_MAIL_CATEGORIES as readonly string[]).includes(params.category)) {
    throw new AppError("VALIDATION_ERROR", {
      message: `类别 ${params.category} 不允许退订`,
    });
  }
  const nowMs = params.nowMs ?? Date.now();
  const ttlSeconds = params.ttlSeconds ?? 30 * 24 * 3600;
  const payload: UnsubscribeTokenPayload = {
    userId: params.userId,
    category: params.category,
    exp: Math.floor(nowMs / 1000) + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = hmacDigest(`unsub:${body}`, getUnsubscribeSecret(params.secret));
  return `${body}.${sig}`;
}

/**
 * 校验一步退订 HMAC 签名与有效期（常量时间比较）。
 */
export function verifyUnsubscribeToken(
  token: string,
  options: { nowMs?: number; secret?: string } = {},
): UnsubscribeTokenPayload {
  const parts = token.trim().split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new AppError("VALIDATION_ERROR", { message: "退订令牌格式无效" });
  }
  const [body, sig] = parts;
  const expectedSig = hmacDigest(`unsub:${body}`, getUnsubscribeSecret(options.secret));
  if (!constantTimeEqualHex(sig, expectedSig)) {
    throw new AppError("FORBIDDEN", { message: "退订令牌签名无效" });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw new AppError("VALIDATION_ERROR", { message: "退订令牌载荷损坏" });
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as { userId?: unknown }).userId !== "string" ||
    typeof (parsed as { category?: unknown }).category !== "string" ||
    typeof (parsed as { exp?: unknown }).exp !== "number"
  ) {
    throw new AppError("VALIDATION_ERROR", { message: "退订令牌字段缺失" });
  }

  const payload = parsed as UnsubscribeTokenPayload;
  if (!(OPTIONAL_MAIL_CATEGORIES as readonly string[]).includes(payload.category)) {
    throw new AppError("VALIDATION_ERROR", { message: "退订类别不合法" });
  }

  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  if (payload.exp <= nowSec) {
    throw new AppError("TOKEN_EXPIRED", { message: "退订令牌已过期" });
  }
  return payload;
}

/**
 * 判定指定模板在给定用户偏好下是否允许发信：
 * - 必要安全/治理/管理邮件始终允许（不受退订影响）
 * - growth / giveaway / moderationUpdates 等可选类别默认 off
 */
export function isTemplateAllowedByPrefs(
  templateId: MailTemplateId,
  mailPrefs: Record<string, unknown> | null | undefined,
): boolean {
  const category = MAIL_TEMPLATE_CATEGORY[templateId];
  if (category === "necessary") return true;
  if (!mailPrefs || typeof mailPrefs !== "object") return false;
  const val = mailPrefs[category];
  return val === "instant" || val === "daily" || val === true;
}

/**
 * 幂等应用退订偏好变更（POST 退订调用，GET 仅确认页不调用）。
 */
export function applyUnsubscribePreference(
  currentPrefs: Record<string, unknown> | null | undefined,
  category: OptionalMailCategory,
): Record<string, unknown> {
  return {
    ...(currentPrefs ?? {}),
    [category]: "off",
  };
}
