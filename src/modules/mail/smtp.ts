import dns from "node:dns/promises";
import net from "node:net";
import nodemailer, { type Transporter } from "nodemailer";
import { AppError } from "@/lib/http/errors";
import { assertNoCrlf } from "./render";

export type SmtpTlsMode = "plain" | "implicit_tls" | "starttls";

export interface SmtpConfig {
  host: string;
  port: number;
  tlsMode: SmtpTlsMode;
  username?: string;
  password?: string;
  fromName: string;
  fromEmail: string;
  replyTo?: string;
  timeoutMs?: number;
}

export interface SmtpEnvOptions {
  appEnv?: string;
  allowedHostsRaw?: string;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface SmtpSendInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  messageId: string;
  listUnsubscribeUrl?: string;
  fromNameOverride?: string;
  fromEmailOverride?: string;
  replyToOverride?: string;
}

export type SmtpStage = "connect" | "tls" | "auth" | "accept";

export interface SmtpSendResult {
  messageId: string;
  response: string;
  accepted: string[];
  rejected: string[];
  stages: SmtpStage[];
}

export type SmtpErrorKind =
  | "retryable_4xx"
  | "permanent_5xx"
  | "unknown_after_data"
  | "config_blocked";

export interface ClassifiedSmtpError {
  kind: SmtpErrorKind;
  smtpCode?: number;
  errorClass: string;
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums as [number, number, number, number];
}

/**
 * 将任意合法 IPv6 字符串（含压缩 `::`、前导零与尾随点分 IPv4-mapped）解析为 8 个 16 位无符号整数。
 */
function parseIpv6Hextets(raw: string): number[] | null {
  // 去掉可选 zone id（例如 %eth0）
  const zoneIdx = raw.indexOf("%");
  const ip = zoneIdx >= 0 ? raw.slice(0, zoneIdx) : raw;
  if (!net.isIPv6(ip)) return null;

  const halves = ip.split("::");
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i] ?? "";
      if (tok.includes(".")) {
        // 尾随点分 IPv4 仅允许出现在末尾
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(tok);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  const left = parseSide(halves[0] ?? "");
  if (!left) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSide(halves[1] ?? "");
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function hextetsToIpv4(h6: number, h7: number): string {
  return `${(h6 >> 8) & 0xff}.${h6 & 0xff}.${(h7 >> 8) & 0xff}.${h7 & 0xff}`;
}

/**
 * 判断 IP 是否为禁止的云元数据 / 链路本地 / 多播 / 未指定 / 私网 / 回环地址。
 * IPv6 先规范化解析为 8 段 16 位整数，防止展开形态或 IPv4-mapped 十六进制绕过。
 */
export function isBlockedIpAddress(
  rawIp: string,
  options: { allowLoopback?: boolean; allowPrivate?: boolean } = {},
): boolean {
  const normalized = rawIp.trim().toLowerCase();

  const v4 = parseIpv4(normalized);
  if (v4) {
    const [a, b] = v4;
    // 0.0.0.0/8 未指定
    if (a === 0) return true;
    // 169.254.0.0/16 链路本地与云元数据 (含 169.254.169.254)
    if (a === 169 && b === 254) return true;
    // 224.0.0.0/4 多播 & 240.0.0.0/4 保留
    if (a >= 224) return true;
    // 127.0.0.0/8 回环
    if (a === 127) return !options.allowLoopback;
    // 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10 私网/CGNAT
    if (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return !options.allowPrivate;
    }
    return false;
  }

  const h = parseIpv6Hextets(normalized);
  if (h) {
    const allZero = h.every((x) => x === 0);
    // ::/128 未指定地址
    if (allZero) return true;

    const isLoopback = h.slice(0, 7).every((x) => x === 0) && h[7] === 1;
    // ::1/128 回环地址
    if (isLoopback) return !options.allowLoopback;

    // ::ffff:0:0/96 IPv4-mapped IPv6（兼容点分与十六进制展开形态）
    const isIpv4Mapped =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff;
    if (isIpv4Mapped) {
      return isBlockedIpAddress(hextetsToIpv4(h[6]!, h[7]!), options);
    }

    // 64:ff9b::/96 NAT64 well-known prefix
    const isNat64 =
      h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
    if (isNat64) {
      return isBlockedIpAddress(hextetsToIpv4(h[6]!, h[7]!), options);
    }

    // 云元数据 IPv6 (AWS EC2 fd00:ec2::254)
    const isEc2Metadata =
      h[0] === 0xfd00 &&
      h[1] === 0x0ec2 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0 &&
      h[6] === 0 &&
      h[7] === 0x0254;
    if (isEc2Metadata) return true;

    // 链路本地 fe80::/10
    if ((h[0]! & 0xffc0) === 0xfe80) return true;

    // 多播 ff00::/8
    if ((h[0]! & 0xff00) === 0xff00) return true;

    // ULA 私网 fc00::/7
    if ((h[0]! & 0xfe00) === 0xfc00) return !options.allowPrivate;

    return false;
  }

  return true;
}

export function parseAllowedSmtpHosts(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0);
}

function isHostInAllowlist(host: string, allowlist: readonly string[]): boolean {
  const normalized = host.trim().toLowerCase();
  return allowlist.some((entry) => {
    if (entry.startsWith(".")) {
      return normalized.endsWith(entry) || normalized === entry.slice(1);
    }
    return normalized === entry;
  });
}

function isDevMailpitTarget(host: string, port: number, appEnv: string): boolean {
  if (appEnv === "production") return false;
  const h = host.toLowerCase();
  if (h !== "127.0.0.1" && h !== "localhost" && h !== "mailpit") return false;
  if (port === 1025 || port === 1027) return true;
  const envMailpitPortRaw = process.env.MAILPIT_SMTP_PORT?.trim();
  if (envMailpitPortRaw && /^\d+$/.test(envMailpitPortRaw)) {
    const envPort = Number.parseInt(envMailpitPortRaw, 10);
    if (envPort >= 1 && envPort <= 65535 && port === envPort) {
      return true;
    }
  }
  return false;
}

/**
 * 连接前执行 SMTP 配置、TLS 策略与 SSRF/DNS 校验。
 */
export async function validateSmtpTarget(
  config: SmtpConfig,
  envOptions: SmtpEnvOptions = {},
): Promise<{ resolvedHost: string; resolvedAddresses: string[] }> {
  const appEnv = (envOptions.appEnv ?? process.env.APP_ENV ?? "development").trim();
  const isProd = appEnv === "production";
  const host = assertNoCrlf(config.host.trim().toLowerCase(), "smtp.host");

  if (!host || host.includes("/") || host.includes(" ") || host.includes("@")) {
    throw new AppError("VALIDATION_ERROR", {
      message: "SMTP 主机名格式无效",
      details: { field: "smtp.host" },
    });
  }

  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new AppError("VALIDATION_ERROR", {
      message: "SMTP 端口无效",
      details: { field: "smtp.port" },
    });
  }

  const devMailpit = isDevMailpitTarget(host, config.port, appEnv);

  // TLS 策略：生产拒明文，强制 465 implicit_tls 或 587 starttls
  if (isProd) {
    if (config.tlsMode === "plain") {
      throw new AppError("VALIDATION_ERROR", {
        message: "生产环境严禁使用明文 SMTP 连接",
        details: { field: "smtp.tlsMode" },
      });
    }
    if (config.tlsMode === "implicit_tls" && config.port !== 465) {
      throw new AppError("VALIDATION_ERROR", {
        message: "生产环境 implicit TLS 仅允许端口 465",
        details: { field: "smtp.port" },
      });
    }
    if (config.tlsMode === "starttls" && config.port !== 587) {
      throw new AppError("VALIDATION_ERROR", {
        message: "生产环境 STARTTLS 仅允许端口 587",
        details: { field: "smtp.port" },
      });
    }
  } else if (config.tlsMode === "plain" && !devMailpit) {
    throw new AppError("VALIDATION_ERROR", {
      message: "仅本地开发 Mailpit 允许明文 SMTP 连接",
      details: { field: "smtp.tlsMode" },
    });
  }

  // SMTP_ALLOWED_HOSTS 白名单校验（生产必须显式配置白名单）
  const allowedHosts = parseAllowedSmtpHosts(
    envOptions.allowedHostsRaw ?? process.env.SMTP_ALLOWED_HOSTS,
  );
  if (isProd && allowedHosts.length === 0) {
    throw new AppError("VALIDATION_ERROR", {
      message: "生产环境必须配置 SMTP_ALLOWED_HOSTS 白名单",
      details: { field: "SMTP_ALLOWED_HOSTS" },
    });
  }
  if (allowedHosts.length > 0 && !isHostInAllowlist(host, allowedHosts)) {
    throw new AppError("FORBIDDEN", {
      message: `SMTP 主机 ${host} 不在 SMTP_ALLOWED_HOSTS 允许列表中`,
      details: { host },
    });
  }
  if (allowedHosts.length === 0 && !devMailpit) {
    throw new AppError("FORBIDDEN", {
      message: `未配置 SMTP_ALLOWED_HOSTS，拒绝连接外部主机 ${host}`,
      details: { host },
    });
  }

  // 若是 IP 字面量，直接拦截元数据/链路本地/未批准私网
  const allowLoopback = !isProd && (host === "127.0.0.1" || host === "localhost" || devMailpit);
  const allowPrivate = !isProd && host === "mailpit";

  if (net.isIP(host)) {
    if (isBlockedIpAddress(host, { allowLoopback, allowPrivate })) {
      throw new AppError("FORBIDDEN", {
        message: `SMTP 目标地址 ${host} 被安全策略阻断`,
        details: { host },
      });
    }
    return { resolvedHost: host, resolvedAddresses: [host] };
  }

  // DNS 解析后复核全部目标 IP（防 DNS Rebinding 指向内网/云元数据）
  const lookup =
    envOptions.dnsLookup ??
    ((h: string) => dns.lookup(h, { all: true, verbatim: true }));
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(host);
  } catch (err) {
    throw new AppError("DEPENDENCY_UNAVAILABLE", {
      message: `SMTP 主机 DNS 解析失败: ${host}`,
      cause: err,
    });
  }
  if (records.length === 0) {
    throw new AppError("DEPENDENCY_UNAVAILABLE", {
      message: `SMTP 主机 DNS 无解析结果: ${host}`,
    });
  }

  const addresses = records.map((r) => r.address);
  for (const addr of addresses) {
    if (isBlockedIpAddress(addr, { allowLoopback, allowPrivate })) {
      throw new AppError("FORBIDDEN", {
        message: `SMTP 主机 ${host} 解析到受限地址 ${addr}，已阻断连接`,
        details: { host },
      });
    }
  }

  return { resolvedHost: host, resolvedAddresses: addresses };
}

/**
 * 从 BOOTSTRAP_SMTP_URL 解析引导期 SMTP 配置。
 */
export function parseBootstrapSmtpConfig(options: {
  smtpUrl?: string;
  fromEmail?: string;
  fromName?: string;
  appEnv?: string;
} = {}): SmtpConfig {
  const rawUrl = (options.smtpUrl ?? process.env.BOOTSTRAP_SMTP_URL ?? "").trim();
  if (!rawUrl) {
    throw new AppError("VALIDATION_ERROR", {
      message: "缺少 BOOTSTRAP_SMTP_URL 配置",
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError("VALIDATION_ERROR", {
      message: "BOOTSTRAP_SMTP_URL 格式无效",
    });
  }

  const protocol = parsed.protocol.toLowerCase();
  let tlsMode: SmtpTlsMode;
  let defaultPort: number;
  if (protocol === "smtps:") {
    tlsMode = "implicit_tls";
    defaultPort = 465;
  } else if (protocol === "smtp:") {
    const portNum = parsed.port ? Number(parsed.port) : 587;
    const isProd = (options.appEnv ?? process.env.APP_ENV ?? "development") === "production";
    tlsMode = isProd || portNum === 587 ? "starttls" : "plain";
    defaultPort = 587;
  } else {
    throw new AppError("VALIDATION_ERROR", {
      message: `不支持的 SMTP 协议: ${protocol}`,
    });
  }

  const port = parsed.port ? Number(parsed.port) : defaultPort;
  const rawFrom = (options.fromEmail ?? process.env.BOOTSTRAP_FROM ?? "noreply@openforum.local").trim();
  const rfc5322Match = rawFrom.match(/^(?:"?([^"<]+?)"?\s*)?<([^<>\s]+@[^<>\s]+)>$/);
  const fromEmail = rfc5322Match ? rfc5322Match[2]!.trim() : rawFrom;
  const parsedFromName = rfc5322Match?.[1]?.trim();
  const fromName = (options.fromName ?? parsedFromName ?? "OpenForum").trim();

  return {
    host: parsed.hostname,
    port,
    tlsMode,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    fromName,
    fromEmail,
    timeoutMs: 10_000,
  };
}

/**
 * 分类 SMTP 投递异常（对齐 docs/10-mail.md 状态机）：
 * - DATA 阶段后断线/超时 -> unknown_after_data（禁盲目重发）
 * - 4xx 临时错误 / DATA 前网络超时 -> retryable_4xx
 * - 5xx 永久错误 / 认证拒收 -> permanent_5xx
 */
export function classifySmtpError(err: unknown): ClassifiedSmtpError {
  if (err instanceof AppError && (err.code === "FORBIDDEN" || err.code === "VALIDATION_ERROR")) {
    return { kind: "config_blocked", errorClass: err.code };
  }

  const smtpErr = err as {
    responseCode?: number;
    code?: string;
    command?: string;
    message?: string;
  };
  const code = typeof smtpErr.responseCode === "number" ? smtpErr.responseCode : undefined;
  const command = typeof smtpErr.command === "string" ? smtpErr.command.toUpperCase() : "";
  const sysCode = typeof smtpErr.code === "string" ? smtpErr.code.toUpperCase() : "";
  const msg = typeof smtpErr.message === "string" ? smtpErr.message.toUpperCase() : "";

  // DATA 后断线/超时：服务器可能已接收，记 unknown 防止盲目重发
  if (
    command === "DATA" ||
    command === "DOT" ||
    msg.includes("AFTER DATA") ||
    msg.includes("DATA_PHASE")
  ) {
    if (!code) {
      return { kind: "unknown_after_data", errorClass: sysCode || "DATA_DISCONNECT" };
    }
  }

  if (code !== undefined) {
    if (code >= 400 && code < 500) {
      return { kind: "retryable_4xx", smtpCode: code, errorClass: `SMTP_${code}` };
    }
    if (code >= 500 && code < 600) {
      return { kind: "permanent_5xx", smtpCode: code, errorClass: `SMTP_${code}` };
    }
  }

  if (
    sysCode === "EAUTH" ||
    msg.includes("AUTH") ||
    msg.includes("INVALID LOGIN")
  ) {
    return { kind: "permanent_5xx", errorClass: sysCode || "SMTP_AUTH_FAILED" };
  }

  if (
    sysCode === "ETIMEDOUT" ||
    sysCode === "ECONNECTION" ||
    sysCode === "ECONNRESET" ||
    sysCode === "ECONNREFUSED" ||
    sysCode === "ESOCKET" ||
    sysCode === "EAI_AGAIN"
  ) {
    return { kind: "retryable_4xx", errorClass: sysCode };
  }

  return { kind: "retryable_4xx", errorClass: sysCode || "SMTP_TRANSIENT" };
}

export interface SmtpTransportAdapter {
  send(input: SmtpSendInput): Promise<SmtpSendResult>;
  verifyConnection(): Promise<{ stages: SmtpStage[] }>;
  close(): void;
}

/**
 * 基于 Nodemailer 的真实 SMTP 适配器（连接前强制执行 SSRF/白名单/TLS 校验）。
 */
export class NodemailerSmtpAdapter implements SmtpTransportAdapter {
  private readonly config: SmtpConfig;
  private readonly envOptions: SmtpEnvOptions;
  private transporter: Transporter | null = null;

  constructor(config: SmtpConfig, envOptions: SmtpEnvOptions = {}) {
    this.config = config;
    this.envOptions = envOptions;
  }

  private async ensureTransporter(): Promise<Transporter> {
    if (this.transporter) return this.transporter;
    const validated = await validateSmtpTarget(this.config, this.envOptions);
    const timeoutMs = this.config.timeoutMs ?? 10_000;
    const secure = this.config.tlsMode === "implicit_tls";
    const requireTLS = this.config.tlsMode === "starttls";

    this.transporter = nodemailer.createTransport({
      host: validated.resolvedAddresses[0] ?? validated.resolvedHost,
      port: this.config.port,
      secure,
      requireTLS,
      ignoreTLS: this.config.tlsMode === "plain",
      auth:
        this.config.username && this.config.password
          ? {
              user: this.config.username,
              pass: this.config.password,
            }
          : undefined,
      tls: {
        rejectUnauthorized: true,
        servername: validated.resolvedHost,
      },
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
    });

    return this.transporter;
  }

  public async verifyConnection(): Promise<{ stages: SmtpStage[] }> {
    const transporter = await this.ensureTransporter();
    await transporter.verify();
    const stages: SmtpStage[] = ["connect"];
    if (this.config.tlsMode !== "plain") stages.push("tls");
    if (this.config.username) stages.push("auth");
    return { stages };
  }

  public async send(input: SmtpSendInput): Promise<SmtpSendResult> {
    const to = assertNoCrlf(input.to.trim(), "to");
    const subject = assertNoCrlf(input.subject, "subject");
    const messageId = assertNoCrlf(input.messageId.trim(), "messageId");
    const fromName = assertNoCrlf(
      (input.fromNameOverride ?? this.config.fromName).trim(),
      "fromName",
    );
    const fromEmail = assertNoCrlf(
      (input.fromEmailOverride ?? this.config.fromEmail).trim(),
      "fromEmail",
    );
    const replyTo = input.replyToOverride ?? this.config.replyTo;

    const transporter = await this.ensureTransporter();
    const headers: Record<string, string> = {};
    if (input.listUnsubscribeUrl) {
      const unsubUrl = assertNoCrlf(input.listUnsubscribeUrl, "listUnsubscribeUrl");
      headers["List-Unsubscribe"] = `<${unsubUrl}>`;
      headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
    }

    const info = await transporter.sendMail({
      from: { name: fromName, address: fromEmail },
      to,
      subject,
      html: input.html,
      text: input.text,
      messageId,
      replyTo: replyTo ? assertNoCrlf(replyTo, "replyTo") : undefined,
      headers,
    });

    const stages: SmtpStage[] = ["connect"];
    if (this.config.tlsMode !== "plain") stages.push("tls");
    if (this.config.username) stages.push("auth");
    stages.push("accept");

    return {
      messageId: String(info.messageId ?? messageId),
      response: String(info.response ?? ""),
      accepted: Array.isArray(info.accepted) ? info.accepted.map(String) : [],
      rejected: Array.isArray(info.rejected) ? info.rejected.map(String) : [],
      stages,
    };
  }

  public close(): void {
    if (this.transporter) {
      this.transporter.close();
      this.transporter = null;
    }
  }
}
