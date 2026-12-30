import type { Pool } from "pg";
import { getAppPool } from "@/db/client";
import type { DbQueryable } from "@/modules/identity/session";
import { parseBootstrapSmtpConfig } from "./smtp";

export type MailDeliveryKind = "real_smtp" | "local_mailpit" | "unconfigured";

export interface MailDeliveryStatus {
  kind: MailDeliveryKind;
  source: "db" | "bootstrap_env" | "none";
  /** 是否允许面向普通访客的邮件自助流程（注册验证、找回密码等） */
  canSendPublicSelfService: boolean;
  /** 当前环境是否允许使用本地 Mailpit 沙箱跑通自助流程 */
  mailpitSelfServiceAllowed: boolean;
  host: string | null;
  port: number | null;
  /** 对外可安全展示的诚实中文状态说明 */
  message: string;
}

const LOCAL_MAILPIT_HOSTS = new Set(["mailpit", "localhost", "127.0.0.1", "::1"]);

/**
 * 判断给定 SMTP 主机与端口是否指向本地/容器 Mailpit 沙箱。
 */
export function isLocalMailpitTarget(
  host: string,
  port: number,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const normalizedHost = host.trim().toLowerCase();
  if (!LOCAL_MAILPIT_HOSTS.has(normalizedHost)) {
    return false;
  }
  if (port === 1025 || port === 1027) {
    return true;
  }
  const envPortRaw = env.MAILPIT_SMTP_PORT?.trim();
  if (envPortRaw && /^\d+$/.test(envPortRaw)) {
    const envPort = Number.parseInt(envPortRaw, 10);
    if (envPort >= 1 && envPort <= 65535 && port === envPort) {
      return true;
    }
  }
  return false;
}

/**
 * 是否允许使用本地 Mailpit 沙箱承接邮件自助流程（注册验证 / 找回密码）。
 * - 显式设置 ALLOW_MAILPIT_SELF_SERVICE=1/true 时允许（供 staging/automation 受控自测）
 * - 显式设置 ALLOW_MAILPIT_SELF_SERVICE=0/false 时强制关闭
 * - 默认在 APP_ENV=development 或 NODE_ENV=test 允许；staging/production 默认关闭
 */
export function isMailpitSelfServiceAllowed(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const explicit = env.ALLOW_MAILPIT_SELF_SERVICE?.trim().toLowerCase();
  if (explicit === "1" || explicit === "true") {
    return true;
  }
  if (explicit === "0" || explicit === "false") {
    return false;
  }
  const appEnv = (env.APP_ENV ?? "").trim().toLowerCase();
  const nodeEnv = (env.NODE_ENV ?? "").trim().toLowerCase();
  if (appEnv === "development" || appEnv === "test" || nodeEnv === "test") {
    return true;
  }
  return false;
}

function buildStatus(params: {
  kind: MailDeliveryKind;
  source: "db" | "bootstrap_env" | "none";
  host: string | null;
  port: number | null;
  mailpitSelfServiceAllowed: boolean;
}): MailDeliveryStatus {
  if (params.kind === "real_smtp") {
    return {
      ...params,
      canSendPublicSelfService: true,
      message: "外部邮件投递服务已就绪。",
    };
  }
  if (params.kind === "local_mailpit") {
    return {
      ...params,
      canSendPublicSelfService: params.mailpitSelfServiceAllowed,
      message: params.mailpitSelfServiceAllowed
        ? "当前连接本地测试邮件沙箱（Mailpit），仅用于开发或受控自测。"
        : "当前环境暂未启用外部邮件投递服务（仅连接本地测试邮箱沙箱）。",
    };
  }
  return {
    ...params,
    canSendPublicSelfService: false,
    message: "当前环境暂未启用外部邮件投递服务。",
  };
}

/**
 * 评估当前有效 SMTP 投递能力（检查数据库激活配置与 BOOTSTRAP_SMTP_URL）。
 * 任何 DB 读取异常均 fail-closed 返回 unconfigured。
 */
export async function evaluateMailDeliveryStatus(options: {
  pool?: Pool | DbQueryable;
  env?: Record<string, string | undefined>;
} = {}): Promise<MailDeliveryStatus> {
  const env = options.env ?? process.env;
  const mailpitAllowed = isMailpitSelfServiceAllowed(env);

  // 1. 优先读取数据库 settings 中已发布的 integration:smtp 配置
  try {
    const db = options.pool ?? getAppPool();
    const res = await db.query<{ value: unknown }>(
      `SELECT "value"
       FROM "settings"
       WHERE "config_key" = 'integration:smtp' AND "state" = 'published'
       ORDER BY "revision" DESC, "id" DESC
       LIMIT 1`,
    );
    const raw = res.rows[0]?.value;
    if (raw && typeof raw === "object") {
      const meta = raw as Record<string, unknown>;
      const host = typeof meta.host === "string" ? meta.host.trim() : "";
      const port = typeof meta.port === "number" && Number.isInteger(meta.port) ? meta.port : 0;
      const fromEmail = typeof meta.fromEmail === "string" ? meta.fromEmail.trim() : "";
      const enabled = meta.enabled !== false;

      if (host && port >= 1 && port <= 65535 && fromEmail) {
        if (!enabled) {
          return buildStatus({
            kind: "unconfigured",
            source: "db",
            host,
            port,
            mailpitSelfServiceAllowed: mailpitAllowed,
          });
        }
        const kind: MailDeliveryKind = isLocalMailpitTarget(host, port, env)
          ? "local_mailpit"
          : "real_smtp";
        return buildStatus({
          kind,
          source: "db",
          host,
          port,
          mailpitSelfServiceAllowed: mailpitAllowed,
        });
      }
    }
  } catch {
    // 数据库不可用时 fail-closed，严禁乐观假设邮件可用
    return buildStatus({
      kind: "unconfigured",
      source: "none",
      host: null,
      port: null,
      mailpitSelfServiceAllowed: mailpitAllowed,
    });
  }

  // 2. 回退解析环境变量 BOOTSTRAP_SMTP_URL
  const bootstrapUrl = env.BOOTSTRAP_SMTP_URL?.trim();
  if (!bootstrapUrl) {
    return buildStatus({
      kind: "unconfigured",
      source: "none",
      host: null,
      port: null,
      mailpitSelfServiceAllowed: mailpitAllowed,
    });
  }

  try {
    const parsed = parseBootstrapSmtpConfig({
      smtpUrl: bootstrapUrl,
      fromEmail: env.BOOTSTRAP_FROM,
      appEnv: env.APP_ENV,
    });
    if (!parsed.host || !Number.isInteger(parsed.port) || parsed.port < 1 || parsed.port > 65535) {
      return buildStatus({
        kind: "unconfigured",
        source: "none",
        host: null,
        port: null,
        mailpitSelfServiceAllowed: mailpitAllowed,
      });
    }
    const kind: MailDeliveryKind = isLocalMailpitTarget(parsed.host, parsed.port, env)
      ? "local_mailpit"
      : "real_smtp";
    return buildStatus({
      kind,
      source: "bootstrap_env",
      host: parsed.host,
      port: parsed.port,
      mailpitSelfServiceAllowed: mailpitAllowed,
    });
  } catch {
    return buildStatus({
      kind: "unconfigured",
      source: "none",
      host: null,
      port: null,
      mailpitSelfServiceAllowed: mailpitAllowed,
    });
  }
}
