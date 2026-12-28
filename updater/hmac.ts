import crypto from "node:crypto";

export const HMAC_MAX_SKEW_SECONDS = 60;
export const NONCE_TTL_SECONDS = 180;

export const UPDATER_HEADERS = {
  timestamp: "x-updater-timestamp",
  nonce: "x-updater-nonce",
  signature: "x-updater-signature",
  bodySha256: "x-updater-body-sha256",
} as const;

export function sha256Hex(input: Buffer | string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

/**
 * 规范签名串（按换行连接，严格符合 docs/14-operations.md）：
 * METHOD\nCANONICAL_PATH\nTIMESTAMP\nNONCE\nBODY_SHA256
 */
export function buildCanonicalSigningString(params: {
  method: string;
  canonicalPath: string;
  timestamp: string | number;
  nonce: string;
  bodySha256: string;
}): string {
  return [
    params.method.trim().toUpperCase(),
    params.canonicalPath.trim(),
    String(params.timestamp).trim(),
    params.nonce.trim(),
    params.bodySha256.trim().toLowerCase(),
  ].join("\n");
}

export function signUpdaterRequest(params: {
  secret: string;
  method: string;
  canonicalPath: string;
  body: Buffer | string;
  timestampSeconds?: number;
  nonce?: string;
}): {
  timestamp: string;
  nonce: string;
  bodySha256: string;
  signature: string;
  headers: Record<string, string>;
} {
  if (!params.secret || params.secret.length < 16) {
    throw new Error("UPDATER_INTERNAL_SECRET 长度不足（至少 16 字符）");
  }
  const timestamp = String(params.timestampSeconds ?? Math.floor(Date.now() / 1000));
  const nonce = params.nonce ?? crypto.randomBytes(16).toString("hex");
  const bodySha256 = sha256Hex(params.body);
  const canonical = buildCanonicalSigningString({
    method: params.method,
    canonicalPath: params.canonicalPath,
    timestamp,
    nonce,
    bodySha256,
  });
  const signature = crypto
    .createHmac("sha256", params.secret)
    .update(canonical, "utf8")
    .digest("hex");

  return {
    timestamp,
    nonce,
    bodySha256,
    signature,
    headers: {
      [UPDATER_HEADERS.timestamp]: timestamp,
      [UPDATER_HEADERS.nonce]: nonce,
      [UPDATER_HEADERS.bodySha256]: bodySha256,
      [UPDATER_HEADERS.signature]: signature,
    },
  };
}

/**
 * 原子 Nonce 防重放存储（TTL 至少 180 秒）。
 */
export class NonceStore {
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;

  constructor(ttlSeconds = NONCE_TTL_SECONDS) {
    this.ttlMs = Math.max(NONCE_TTL_SECONDS, ttlSeconds) * 1000;
  }

  private prune(nowMs: number): void {
    for (const [key, expiresAt] of this.seen.entries()) {
      if (expiresAt <= nowMs) {
        this.seen.delete(key);
      }
    }
  }

  /**
   * 原子占用 nonce；若已存在且未过期返回 false。
   */
  consume(nonce: string, nowMs = Date.now()): boolean {
    this.prune(nowMs);
    if (this.seen.has(nonce)) {
      return false;
    }
    this.seen.set(nonce, nowMs + this.ttlMs);
    return true;
  }

  size(): number {
    this.prune(Date.now());
    return this.seen.size;
  }
}

export interface HmacVerifyResult {
  ok: boolean;
  code?: "SECRET_MISSING" | "HEADER_MISSING" | "TIMESTAMP_INVALID" | "TIMESTAMP_EXPIRED" | "NONCE_INVALID" | "BODY_HASH_MISMATCH" | "SIGNATURE_INVALID" | "NONCE_REPLAYED";
  message?: string;
}

export function verifyUpdaterRequest(params: {
  secret: string;
  method: string;
  canonicalPath: string;
  body: Buffer | string;
  headers: Record<string, string | string[] | undefined>;
  nonceStore: NonceStore;
  nowSeconds?: number;
  maxSkewSeconds?: number;
}): HmacVerifyResult {
  if (!params.secret || params.secret.length < 16) {
    return { ok: false, code: "SECRET_MISSING", message: "升级器内部密钥未配置或过短" };
  }

  const readHeader = (name: string): string => {
    const val = params.headers[name] ?? params.headers[name.toLowerCase()];
    if (Array.isArray(val)) return (val[0] ?? "").trim();
    return (val ?? "").trim();
  };

  const timestamp = readHeader(UPDATER_HEADERS.timestamp);
  const nonce = readHeader(UPDATER_HEADERS.nonce);
  const signature = readHeader(UPDATER_HEADERS.signature).toLowerCase();
  const claimedBodyHash = readHeader(UPDATER_HEADERS.bodySha256).toLowerCase();

  if (!timestamp || !nonce || !signature) {
    return { ok: false, code: "HEADER_MISSING", message: "缺少 HMAC 鉴权请求头" };
  }

  if (!/^[0-9]{10,13}$/.test(timestamp)) {
    return { ok: false, code: "TIMESTAMP_INVALID", message: "HMAC 时间戳格式非法" };
  }
  const tsSeconds = Number.parseInt(timestamp, 10);
  const nowSeconds = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxSkew = params.maxSkewSeconds ?? HMAC_MAX_SKEW_SECONDS;
  if (Math.abs(nowSeconds - tsSeconds) > maxSkew) {
    return { ok: false, code: "TIMESTAMP_EXPIRED", message: "请求时间戳超出 60 秒允许窗口" };
  }

  if (!/^[A-Za-z0-9._:-]{12,128}$/.test(nonce)) {
    return { ok: false, code: "NONCE_INVALID", message: "nonce 格式非法" };
  }

  const actualBodyHash = sha256Hex(params.body);
  if (claimedBodyHash && claimedBodyHash !== actualBodyHash) {
    return { ok: false, code: "BODY_HASH_MISMATCH", message: "请求体 SHA-256 摘要不匹配" };
  }

  if (!/^[0-9a-f]{64}$/.test(signature)) {
    return { ok: false, code: "SIGNATURE_INVALID", message: "HMAC 签名格式非法" };
  }

  const canonical = buildCanonicalSigningString({
    method: params.method,
    canonicalPath: params.canonicalPath,
    timestamp,
    nonce,
    bodySha256: actualBodyHash,
  });
  const expectedSig = crypto
    .createHmac("sha256", params.secret)
    .update(canonical, "utf8")
    .digest();
  const actualSig = Buffer.from(signature, "hex");

  if (expectedSig.length !== actualSig.length || !crypto.timingSafeEqual(expectedSig, actualSig)) {
    return { ok: false, code: "SIGNATURE_INVALID", message: "HMAC-SHA256 签名验证失败" };
  }

  // 验签通过后再原子占用 nonce，防止伪造请求污染 nonce 缓存
  if (!params.nonceStore.consume(nonce, nowSeconds * 1000)) {
    return { ok: false, code: "NONCE_REPLAYED", message: "检测到重放请求（nonce 已使用）" };
  }

  return { ok: true };
}
