export type LogLevel = "debug" | "info" | "warn" | "error";

const REDACTED = "[REDACTED]";
const MAX_DEPTH = 6;

const SENSITIVE_KEY_PATTERN =
  /^(cookie|set-cookie|authorization|proxy-authorization|x-csrf-token|csrf|csrf_token|csrftoken|password|passwd|pwd|secret|token|access_token|accesstoken|refresh_token|refreshtoken|id_token|idtoken|api_key|apikey|session|session_id|sessionid|pepper|session_pepper|encryption_key|app_encryption_key|private_key|recovery_code|recoverycode|recovery_codes|recoverycodes|redeem_code|redeemcode|redeem_codes|digital_code|digitalcode|digital_digest|otp|totp|nonce|email_body|emailbody|mail_body|mailbody|html_body|text_body|smtp_pass|smtp_password|database_url|migration_database_url|redis_url|bootstrap_smtp_url|connection_string|connectionstring|dsn|raw_query|query|querystring|search_params|authorization_code|client_secret|master_key|index_key|search_key|turnstile_secret_key|updater_internal_secret)$/i;

const SENSITIVE_KEY_SUBSTRING =
  /(password|passwd|secret|token|cookie|authorization|pepper|recovery.?code|redeem.?code|digital.?code|verification.?code|verify.?code|invite.?code|mail.?body|email.?body|csrf|private.?key|connection.?string|api.?key)/i;

const URL_KEY_PATTERN = /^(url|path|href|uri|location|referer|referrer|target|requesturl|request_url)$/i;

const CONNECTION_STRING_REGEX =
  /\b(postgres(?:ql)?|redis(?:s)?|smtp(?:s)?|mysql|mongodb(?:\+srv)?|amqps?):\/\/[^\s"'<>]+/gi;

const BEARER_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi;

const INLINE_QUERY_SECRET_REGEX =
  /([?&](?:token|access_token|refresh_token|id_token|code|signature|sig|password|secret|key|csrf|nonce|to|email)=)[^&\s"'<>]+/gi;

const COOKIE_PAIR_REGEX =
  /(?:^|;\s*)(session|sid|csrf|of_session|of_csrf|token|auth)=[^;\s]+/gi;

export function stripUrlQueryAndHash(raw: string): string {
  const hashIdx = raw.indexOf("#");
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const qIdx = withoutHash.indexOf("?");
  if (qIdx >= 0) {
    return `${withoutHash.slice(0, qIdx)}?[REDACTED]`;
  }
  return withoutHash;
}

export function redactString(input: string): string {
  let out = input;
  out = out.replace(CONNECTION_STRING_REGEX, (match) => {
    const schemeEnd = match.indexOf("://");
    const scheme = schemeEnd >= 0 ? match.slice(0, schemeEnd) : "dsn";
    return `${scheme}://${REDACTED}`;
  });
  out = out.replace(BEARER_REGEX, (_match, scheme: string) => `${scheme} ${REDACTED}`);
  out = out.replace(INLINE_QUERY_SECRET_REGEX, `$1${REDACTED}`);
  out = out.replace(COOKIE_PAIR_REGEX, (match, name: string) => {
    const prefix = match.startsWith(";") ? "; " : "";
    return `${prefix}${name}=${REDACTED}`;
  });
  return out;
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (SENSITIVE_KEY_PATTERN.test(normalized)) return true;
  if (SENSITIVE_KEY_SUBSTRING.test(normalized)) return true;
  return false;
}

export function redactValue(
  value: unknown,
  key?: string,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): unknown {
  if (key && isSensitiveKey(key)) {
    return REDACTED;
  }

  if (value === null || value === undefined) return value;

  if (typeof value === "string") {
    if (key && URL_KEY_PATTERN.test(key)) {
      return redactString(stripUrlQueryAndHash(value));
    }
    if (
      key &&
      (key.toLowerCase() === "body" ||
        key.toLowerCase() === "html" ||
        key.toLowerCase() === "text")
    ) {
      return value.length > 0 ? `${REDACTED}(len=${value.length})` : "";
    }
    return redactString(value);
  }

  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return typeof value === "bigint" ? value.toString() : value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
      // 生产日志不展开原始栈细节中的路径参数/凭据
      ...(process.env.APP_ENV === "development" && value.stack
        ? { stack: redactString(value.stack.split("\n").slice(0, 5).join("\n")) }
        : {}),
    };
  }

  if (typeof value !== "object") {
    return String(value);
  }

  if (depth >= MAX_DEPTH) {
    return "[MAX_DEPTH]";
  }

  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, undefined, seen, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [entryKey, entryVal] of Object.entries(
    value as Record<string, unknown>,
  )) {
    out[entryKey] = redactValue(entryVal, entryKey, seen, depth + 1);
  }
  return out;
}

export interface LogEntry {
  time: string;
  level: LogLevel;
  event: string;
  requestId?: string;
  [key: string]: unknown;
}

export function formatLogEntry(
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
): LogEntry {
  const sanitized = redactValue(fields) as Record<string, unknown>;
  const entry: LogEntry = {
    time: new Date().toISOString(),
    level,
    event: redactString(event),
    ...sanitized,
  };
  return entry;
}

function emit(level: LogLevel, event: string, fields?: Record<string, unknown>): void {
  const entry = formatLogEntry(level, event, fields);
  const line = JSON.stringify(entry);
  if (level === "error") {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export const logger = {
  debug: (event: string, fields?: Record<string, unknown>) =>
    emit("debug", event, fields),
  info: (event: string, fields?: Record<string, unknown>) =>
    emit("info", event, fields),
  warn: (event: string, fields?: Record<string, unknown>) =>
    emit("warn", event, fields),
  error: (event: string, fields?: Record<string, unknown>) =>
    emit("error", event, fields),
};
