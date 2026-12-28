import crypto from "node:crypto";
import { AppError } from "@/lib/http/errors";
import { extractNaturalText } from "./scoring";

const EXTERNAL_LINK_RE = /https?:\/\/[^\s)>"']+/i;
const READ_TOKEN_DEFAULT_TTL_MS = 30 * 60 * 1000;

export interface TurnstileRequirementInput {
  inSandbox: boolean;
  body: string;
  turnstileEnabled: boolean;
}

/**
 * 新成员正文 >300 字或包含外部链接，且站点开启 Turnstile 时需校验人机验证。
 */
export function shouldRequireTurnstile(input: TurnstileRequirementInput): boolean {
  if (!input.turnstileEnabled || !input.inSandbox) return false;
  const charCount = [...extractNaturalText(input.body)].length;
  return charCount > 300 || EXTERNAL_LINK_RE.test(input.body);
}

export type TurnstileFetcher = (
  url: string,
  init: RequestInit,
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface TurnstileVerifyResult {
  ok: boolean;
  outcome: "passed" | "rejected" | "manual_queue";
  reason?: string;
}

/**
 * 服务端调用 Cloudflare Turnstile Siteverify（支持注入 fetcher 便于测试）：
 * - 核验 success、hostname、action
 * - 未配置密钥或外部服务异常时转人工队列（不放行也不崩溃）
 */
export async function verifyTurnstileToken(params: {
  token: string | null | undefined;
  expectedHostname: string;
  expectedAction: string;
  secretKey?: string | null;
  remoteIp?: string | null;
  fetcher?: TurnstileFetcher;
  timeoutMs?: number;
}): Promise<TurnstileVerifyResult> {
  const secret = (params.secretKey ?? process.env.TURNSTILE_SECRET_KEY)?.trim();
  if (!secret) {
    return {
      ok: false,
      outcome: "manual_queue",
      reason: "TURNSTILE_NOT_CONFIGURED",
    };
  }

  const token = params.token?.trim();
  if (!token) {
    return {
      ok: false,
      outcome: "rejected",
      reason: "TURNSTILE_TOKEN_MISSING",
    };
  }

  const fetchImpl: TurnstileFetcher =
    params.fetcher ??
    ((url, init) => fetch(url, init));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), params.timeoutMs ?? 4000);
  try {
    const form = new URLSearchParams();
    form.set("secret", secret);
    form.set("response", token);
    if (params.remoteIp) form.set("remoteip", params.remoteIp);

    const response = await fetchImpl(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        signal: controller.signal,
      },
    );

    if (!response.ok) {
      return {
        ok: false,
        outcome: "manual_queue",
        reason: `TURNSTILE_HTTP_${response.status}`,
      };
    }

    const payload = (await response.json()) as {
      success?: unknown;
      hostname?: unknown;
      action?: unknown;
      "error-codes"?: unknown;
    };

    if (payload.success !== true) {
      return {
        ok: false,
        outcome: "rejected",
        reason: "TURNSTILE_VERIFY_FAILED",
      };
    }

    const gotHost = typeof payload.hostname === "string" ? payload.hostname.toLowerCase() : "";
    const expectedHost = params.expectedHostname.toLowerCase();
    if (!gotHost || gotHost !== expectedHost) {
      return {
        ok: false,
        outcome: "rejected",
        reason: "TURNSTILE_HOSTNAME_MISMATCH",
      };
    }

    const gotAction = typeof payload.action === "string" ? payload.action : "";
    if (!gotAction || gotAction !== params.expectedAction) {
      return {
        ok: false,
        outcome: "rejected",
        reason: "TURNSTILE_ACTION_MISMATCH",
      };
    }

    return { ok: true, outcome: "passed" };
  } catch {
    return {
      ok: false,
      outcome: "manual_queue",
      reason: "TURNSTILE_SERVICE_UNAVAILABLE",
    };
  } finally {
    clearTimeout(timeout);
  }
}

export interface SanitizedEditorSignals {
  readToken?: string;
  pasteRatio?: number;
  editCount?: number;
}

const ALLOWED_SIGNAL_KEYS = new Set(["readToken", "pasteRatio", "editCount"]);

/**
 * 严格白名单过滤可选编辑遥测：
 * 绝不接收或保存原始键击、剪贴板或正文原文；默认关闭时返回空对象。
 */
export function sanitizeEditorSignals(
  raw: unknown,
  options: { telemetryEnabled: boolean },
): SanitizedEditorSignals {
  if (!options.telemetryEnabled || raw === null || raw === undefined) {
    return {};
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "编辑遥测数据格式无效",
      details: { field: "signals" },
    });
  }

  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_SIGNAL_KEYS.has(key)) {
      throw new AppError("VALIDATION_ERROR", {
        message: "禁止提交键击、剪贴板或原文等未授权遥测字段",
        details: { field: `signals.${key}` },
      });
    }
  }

  const out: SanitizedEditorSignals = {};
  if (obj.readToken !== undefined) {
    if (typeof obj.readToken !== "string" || obj.readToken.length < 8 || obj.readToken.length > 256) {
      throw new AppError("VALIDATION_ERROR", { message: "readToken 格式无效" });
    }
    out.readToken = obj.readToken;
  }
  if (obj.pasteRatio !== undefined) {
    if (typeof obj.pasteRatio !== "number" || !Number.isFinite(obj.pasteRatio) || obj.pasteRatio < 0 || obj.pasteRatio > 1) {
      throw new AppError("VALIDATION_ERROR", { message: "pasteRatio 须为 0–1 数值" });
    }
    out.pasteRatio = obj.pasteRatio;
  }
  if (obj.editCount !== undefined) {
    if (typeof obj.editCount !== "number" || !Number.isInteger(obj.editCount) || obj.editCount < 0 || obj.editCount > 1000) {
      throw new AppError("VALIDATION_ERROR", { message: "editCount 须为 0–1000 整数" });
    }
    out.editCount = obj.editCount;
  }
  return out;
}

export interface ReadTokenPayload {
  userId: string;
  topicId: string;
  topicChars: number;
  issuedAtMs: number;
  expMs: number;
}

function resolveReadTokenSecret(explicit?: string): string {
  const secret =
    explicit?.trim() ||
    process.env.SESSION_PEPPER?.trim() ||
    process.env.CSRF_SECRET?.trim() ||
    process.env.APP_ENCRYPTION_KEY?.trim();
  if (!secret || secret.length < 16) {
    throw new AppError("INTERNAL_ERROR", { message: "缺少阅读凭证签名密钥" });
  }
  return secret;
}

/**
 * 服务端签发短期阅读凭证（前端不持 HMAC 密钥）。
 */
export function signReadToken(
  payload: { userId: string; topicId: string; topicChars: number },
  options: { secret?: string; nowMs?: number; ttlMs?: number } = {},
): string {
  const secret = resolveReadTokenSecret(options.secret);
  const nowMs = options.nowMs ?? Date.now();
  const body: ReadTokenPayload = {
    userId: payload.userId,
    topicId: payload.topicId,
    topicChars: Math.max(0, Math.floor(payload.topicChars)),
    issuedAtMs: nowMs,
    expMs: nowMs + (options.ttlMs ?? READ_TOKEN_DEFAULT_TTL_MS),
  };
  const data = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(data, "utf8").digest("base64url");
  return `${data}.${sig}`;
}

/**
 * 校验阅读凭证并计算停留秒数；无效/过期/主体不匹配返回 null。
 */
export function verifyReadToken(
  token: string,
  expected: { userId: string; topicId: string },
  options: { secret?: string; nowMs?: number } = {},
): { topicChars: number; dwellSeconds: number } | null {
  try {
    const secret = resolveReadTokenSecret(options.secret);
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const [data, sig] = parts;
    const expectedSig = crypto.createHmac("sha256", secret).update(data, "utf8").digest("base64url");
    const bufA = Buffer.from(sig, "utf8");
    const bufB = Buffer.from(expectedSig, "utf8");
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as ReadTokenPayload;
    const nowMs = options.nowMs ?? Date.now();
    if (
      parsed.userId !== expected.userId ||
      parsed.topicId !== expected.topicId ||
      typeof parsed.issuedAtMs !== "number" ||
      typeof parsed.expMs !== "number" ||
      nowMs > parsed.expMs
    ) {
      return null;
    }
    const dwellSeconds = Math.max(0, (nowMs - parsed.issuedAtMs) / 1000);
    return { topicChars: parsed.topicChars, dwellSeconds };
  } catch {
    return null;
  }
}
