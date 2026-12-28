import { AppError } from "@/lib/http/errors";
import { logger } from "@/lib/logger";
import { verifyTurnstileToken } from "@/modules/moderation/turnstile";

/**
 * 认证写入口统一 Turnstile 人机核验：
 * - 仅当 features.turnstile=true 时触发
 * - rejected 明确阻断（403 FORBIDDEN）
 * - manual_queue（超时/缺密钥/外部不可达）记日志降级放行，不阻塞正常业务
 */
export async function assertTurnstileIfEnabled(params: {
  enabled: boolean;
  token: string | null | undefined;
  appUrl: string;
  action: "register" | "login" | "complete_signup" | "password_forgot";
  remoteIp?: string | null;
}): Promise<{ outcome: "skipped" | "passed" | "manual_queue"; reason?: string }> {
  if (!params.enabled) {
    return { outcome: "skipped" };
  }

  let expectedHostname = "localhost";
  try {
    expectedHostname = new URL(params.appUrl).hostname;
  } catch {
    expectedHostname = "localhost";
  }

  const result = await verifyTurnstileToken({
    token: params.token,
    expectedHostname,
    expectedAction: params.action,
    remoteIp: params.remoteIp,
  });

  if (result.ok) {
    return { outcome: "passed" };
  }

  if (result.outcome === "manual_queue") {
    logger.warn("turnstile.manual_queue_fallback", {
      action: params.action,
      reason: result.reason,
    });
    return { outcome: "manual_queue", reason: result.reason };
  }

  throw new AppError("FORBIDDEN", {
    message: "人机验证未通过，请重新完成验证后再提交",
    details: { reason: result.reason ?? "TURNSTILE_REJECTED" },
  });
}
