import { AppError } from "@/lib/http/errors";
import {
  isMailTemplateId,
  loadMailAssets,
  MAIL_TEMPLATE_CATEGORY,
  type MailTemplateId,
} from "./catalog";

export type MailVariableValue = string | number | Date;
export type MailVariables = Record<string, MailVariableValue | null | undefined>;

export interface RenderMailInput {
  template: MailTemplateId;
  variables?: MailVariables;
  appUrl: string;
  siteName: string;
  contactEmail: string;
  timezone?: string;
  /** 可选邮件退订/偏好完整 URL（未传时默认 `${appUrl}/settings/notifications`） */
  preferencesUrl?: string;
  /** 可选覆盖资源根目录（测试用） */
  repoRoot?: string;
}

export interface RenderedMail {
  template: MailTemplateId;
  subject: string;
  html: string;
  text: string;
  url: string;
  optional: boolean;
  category: string;
}

const SINGLE_PLACEHOLDER_RE = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
const DOUBLE_PLACEHOLDER_RE = /\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g;
const CRLF_RE = /[\r\n]/;
const TIME_VARIABLE_NAMES = new Set(["time", "expiresAt", "effectiveDate"]);

export class MailTemplateError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("VALIDATION_ERROR", { message, details });
    this.name = "MailTemplateError";
  }
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** 严格拒绝包含 CR/LF 的头部/主题值，防止邮件头注入。 */
export function assertNoCrlf(value: string, label: string): string {
  if (CRLF_RE.test(value)) {
    throw new MailTemplateError(`${label} 不允许包含换行符（CR/LF）`, {
      field: label,
    });
  }
  return value;
}

function formatVariableValue(
  key: string,
  raw: MailVariableValue,
  timezone: string,
): string {
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) {
      throw new MailTemplateError(`模板变量 ${key} 不是有效日期`, { variable: key });
    }
    if (key === "effectiveDate") {
      return new Intl.DateTimeFormat("zh-CN", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(raw);
    }
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(raw);
  }

  const str = String(raw);
  if (TIME_VARIABLE_NAMES.has(key) && /^\d{4}-\d{2}-\d{2}T/.test(str)) {
    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime())) {
      return formatVariableValue(key, parsed, timezone);
    }
  }
  return str;
}

function resolveRequiredVariables(
  templateId: MailTemplateId,
  requiredVars: readonly string[],
  provided: MailVariables,
  timezone: string,
): Map<string, string> {
  const resolved = new Map<string, string>();
  for (const name of requiredVars) {
    const val = provided[name];
    if (val === undefined || val === null || String(val).length === 0) {
      throw new MailTemplateError(
        `邮件模板 ${templateId} 缺少必填变量: ${name}`,
        { template: templateId, variable: name },
      );
    }
    resolved.set(name, formatVariableValue(name, val, timezone));
  }
  return resolved;
}

/**
 * 单遍命名占位符替换：回调替换，严禁二次模板解释。
 */
function replaceSingleBraces(
  template: string,
  values: ReadonlyMap<string, string>,
  templateId: MailTemplateId,
): string {
  return template.replace(SINGLE_PLACEHOLDER_RE, (_match, key: string) => {
    const val = values.get(key);
    if (val === undefined) {
      throw new MailTemplateError(
        `邮件模板 ${templateId} 存在未提供占位符: {${key}}`,
        { template: templateId, variable: key },
      );
    }
    return val;
  });
}

/**
 * 按 URL 位置（路径段 / query 参数 / fragment 参数）编码模板路径变量，严禁二次解释。
 */
function buildTemplatePath(
  pathTemplate: string,
  values: ReadonlyMap<string, string>,
  templateId: MailTemplateId,
): string {
  return pathTemplate.replace(
    SINGLE_PLACEHOLDER_RE,
    (_match, key: string) => {
      const val = values.get(key);
      if (val === undefined) {
        throw new MailTemplateError(
          `邮件模板 ${templateId} 路径缺少变量: {${key}}`,
          { template: templateId, variable: key },
        );
      }
      // 路径段、查询参数、fragment 统一做 URL 编码，防路径穿越/参数注入/CR/LF 注入
      return encodeURIComponent(val);
    },
  );
}

function normalizeAppOrigin(appUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(appUrl);
  } catch {
    throw new MailTemplateError("APP_URL 不是合法 URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new MailTemplateError("APP_URL 仅支持 http/https 协议");
  }
  assertNoCrlf(parsed.origin, "APP_URL");
  return parsed.origin;
}

function buildSafeUrl(appOrigin: string, resolvedPath: string): string {
  if (!resolvedPath.startsWith("/") || resolvedPath.startsWith("//") || resolvedPath.includes("\\")) {
    throw new MailTemplateError("邮件模板生成的链接路径不安全");
  }
  assertNoCrlf(resolvedPath, "url");
  const full = new URL(resolvedPath, appOrigin);
  if (full.origin !== appOrigin) {
    throw new MailTemplateError("邮件链接必须与 APP_URL 同源");
  }
  return full.toString();
}

function fillDoubleBraces(
  layout: string,
  fields: Readonly<Record<string, string>>,
  escapeForHtml: boolean,
): string {
  return layout.replace(DOUBLE_PLACEHOLDER_RE, (_match, key: string) => {
    const val = fields[key];
    if (val === undefined) {
      throw new MailTemplateError(`邮件壳模板包含未知占位符: {{${key}}}`, {
        variable: key,
      });
    }
    return escapeForHtml ? escapeHtml(val) : val;
  });
}

function assertSafeHtmlOutput(html: string): void {
  const lowered = html.toLowerCase();
  if (
    lowered.includes("<script") ||
    /href\s*=\s*["']?\s*javascript:/i.test(html)
  ) {
    throw new MailTemplateError("邮件 HTML 输出触发安全拦截（script/javascript）");
  }
  if (lowered.includes("<img")) {
    throw new MailTemplateError("邮件 HTML 不允许包含跟踪像素或图片标签");
  }
  if (lowered.includes("@import") || lowered.includes("fonts.googleapis.com")) {
    throw new MailTemplateError("邮件 HTML 不允许引入外部字体");
  }
}

function deriveBrandInitial(siteName: string): string {
  const first = Array.from(siteName.trim())[0];
  return (first || "O").toUpperCase();
}

function buildPreheader(body: string): string {
  const normalized = body.replace(/\s+/g, " ").trim();
  const chars = Array.from(normalized);
  if (chars.length <= 90) return normalized;
  return `${chars.slice(0, 89).join("")}…`;
}

function buildSecurityNote(
  templateId: MailTemplateId,
  optional: boolean,
  resolvedPath: string,
): string {
  if (resolvedPath.includes("#token=")) {
    return "此链接包含一次性安全令牌，请勿转发给他人。若非本人操作，可忽略此邮件并检查账号安全设置。";
  }
  if (templateId === "invite_sent" || templateId === "waitlist_approved") {
    return "专属邀请链接仅供受邀人使用，请勿公开张贴或转发他人。";
  }
  if (!optional) {
    return "此为账号安全、治理或系统必要通知。站务不会通过邮件索取你的密码或验证码。";
  }
  return "此为可选社区通知，你可随时通过底部链接调整通知频率或退订。";
}

/**
 * 安全双格式邮件渲染器（严格遵循 docs/10-mail.md）：
 * 1. 仅接受 41 个封闭枚举模板 ID
 * 2. 单遍替换 catalog 单花括号命名变量（严禁二次模板解释）
 * 3. 主题严格禁止 CRLF
 * 4. 缺失变量立即抛错
 * 5. 同时产出 HTML（全转义）与纯文本（不做 HTML 编码）
 */
export function renderMailTemplate(input: RenderMailInput): RenderedMail {
  if (!isMailTemplateId(input.template)) {
    throw new MailTemplateError(`不在封闭枚举内的邮件模板: ${String(input.template)}`);
  }

  const assets = loadMailAssets(input.repoRoot);
  const entry = assets.catalog[input.template];
  const timezone = input.timezone?.trim() || "Asia/Shanghai";
  const appOrigin = normalizeAppOrigin(input.appUrl);
  const siteName = assertNoCrlf(input.siteName.trim(), "siteName");
  const contactEmail = assertNoCrlf(input.contactEmail.trim(), "contactEmail");

  if (!siteName) {
    throw new MailTemplateError("siteName 不能为空");
  }
  if (!contactEmail || !contactEmail.includes("@")) {
    throw new MailTemplateError("contactEmail 必须为有效站务邮箱");
  }

  const resolvedVars = resolveRequiredVariables(
    input.template,
    entry.variables,
    input.variables ?? {},
    timezone,
  );

  // 第一遍：单遍替换 catalog 内单花括号变量，不二次解释
  const subject = assertNoCrlf(
    replaceSingleBraces(entry.subject, resolvedVars, input.template),
    "subject",
  );
  const body = replaceSingleBraces(entry.body, resolvedVars, input.template);
  const cta = replaceSingleBraces(entry.cta, resolvedVars, input.template);
  const resolvedPath = buildTemplatePath(entry.path, resolvedVars, input.template);
  const url = buildSafeUrl(appOrigin, resolvedPath);

  const footerParts = [
    `此邮件由 ${siteName} 系统自动发送，如需帮助请联系站务：${contactEmail}。`,
  ];
  if (entry.optional) {
    let prefsUrl: string;
    if (input.preferencesUrl) {
      assertNoCrlf(input.preferencesUrl, "preferencesUrl");
      let parsedPrefs: URL;
      try {
        parsedPrefs = new URL(input.preferencesUrl, appOrigin);
      } catch {
        throw new MailTemplateError("preferencesUrl 不是合法 URL", { field: "preferencesUrl" });
      }
      if (parsedPrefs.origin !== appOrigin) {
        throw new MailTemplateError("preferencesUrl 必须与 APP_URL 同源", { field: "preferencesUrl" });
      }
      prefsUrl = buildSafeUrl(appOrigin, `${parsedPrefs.pathname}${parsedPrefs.search}${parsedPrefs.hash}`);
    } else {
      prefsUrl = buildSafeUrl(appOrigin, "/settings/notifications");
    }
    footerParts.push(`管理此类通知偏好或退订：${prefsUrl}`);
  }
  const footer = footerParts.join("\n");

  const preheader = buildPreheader(body);
  const brandInitial = deriveBrandInitial(siteName);
  const securityNote = buildSecurityNote(input.template, entry.optional, resolvedPath);

  const shellFields: Record<string, string> = {
    siteName,
    brandInitial,
    preheader,
    subject,
    body,
    cta,
    url,
    securityNote,
    footer,
  };

  // 第二遍：单遍填入双花括号壳模板（HTML 全面转义，纯文本保持原安全文本）
  const html = fillDoubleBraces(assets.layoutHtml, shellFields, true);
  assertSafeHtmlOutput(html);

  const text = fillDoubleBraces(assets.layoutText, shellFields, false);

  return {
    template: input.template,
    subject,
    html,
    text,
    url,
    optional: entry.optional,
    category: MAIL_TEMPLATE_CATEGORY[input.template],
  };
}
