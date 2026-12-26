import crypto from "node:crypto";
import { AppError } from "./http/errors";
import { checkWeakPassword, type PasswordContext } from "./password-blacklist";

// ==================== 1. AES-256-GCM 多密钥环信封加密 ====================

export interface KeyRing {
  activeKeyId: string;
  keys: Record<string, Buffer>;
}

const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

function decodeHexKey(hex: string, label: string): Buffer {
  const trimmed = hex.trim();
  if (!/^[0-9a-fA-F]{64,}$/.test(trimmed)) {
    throw new AppError("INTERNAL_ERROR", {
      message: `${label} 密钥格式无效（至少 32 字节 hex）`,
    });
  }
  const buf = Buffer.from(trimmed, "hex");
  // 若传入超过 32 字节的 hex 密钥，用 SHA-256 派生成标准 32 字节 AES-256 密钥。
  return buf.length === 32 ? buf : crypto.createHash("sha256").update(buf).digest();
}

/**
 * 从环境变量构建密钥环。
 * - 主写密钥：APP_KEY_ID（默认 "k1"）+ APP_ENCRYPTION_KEY
 * - 旧读密钥：APP_PREVIOUS_KEYS（格式 "k0:<hex>,old1:<hex>"，仅用于轮换解密）
 */
export function loadKeyRingFromEnv(
  source: Record<string, string | undefined> = process.env,
): KeyRing {
  const activeKeyId = (source.APP_KEY_ID?.trim() || "k1");
  if (!KEY_ID_PATTERN.test(activeKeyId)) {
    throw new AppError("INTERNAL_ERROR", { message: "APP_KEY_ID 格式不合法" });
  }
  const primaryHex = source.APP_ENCRYPTION_KEY;
  if (!primaryHex) {
    throw new AppError("INTERNAL_ERROR", { message: "缺少 APP_ENCRYPTION_KEY" });
  }

  const keys: Record<string, Buffer> = {
    [activeKeyId]: decodeHexKey(primaryHex, `APP_ENCRYPTION_KEY(${activeKeyId})`),
  };

  const previousRaw = source.APP_PREVIOUS_KEYS?.trim();
  if (previousRaw) {
    for (const pair of previousRaw.split(",")) {
      const item = pair.trim();
      if (!item) continue;
      const sep = item.indexOf(":");
      if (sep <= 0) {
        throw new AppError("INTERNAL_ERROR", {
          message: "APP_PREVIOUS_KEYS 格式须为 keyId:hex,...",
        });
      }
      const keyId = item.slice(0, sep).trim();
      const hex = item.slice(sep + 1).trim();
      if (!KEY_ID_PATTERN.test(keyId)) {
        throw new AppError("INTERNAL_ERROR", {
          message: `旧密钥标识不合法: ${keyId}`,
        });
      }
      if (!keys[keyId]) {
        keys[keyId] = decodeHexKey(hex, `APP_PREVIOUS_KEYS(${keyId})`);
      }
    }
  }

  return { activeKeyId, keys };
}

export interface EncryptedEnvelopeResult {
  keyId: string;
  envelope: string;
}

/**
 * AES-256-GCM 信封加密：返回 `keyId:iv:authTag:ciphertext`（base64url 编码）。
 * 每次加密使用独立随机 12B IV，并用 AAD 绑定用途/配置名以防跨字段移植。
 */
export function encryptEnvelope(
  plaintext: string,
  aad: string,
  keyRing: KeyRing = loadKeyRingFromEnv(),
): EncryptedEnvelopeResult {
  if (!aad || aad.length === 0) {
    throw new AppError("INTERNAL_ERROR", { message: "信封加密必须指定非空 AAD" });
  }
  const key = keyRing.keys[keyRing.activeKeyId];
  if (!key || key.length !== 32) {
    throw new AppError("INTERNAL_ERROR", { message: "当前活跃加密密钥不可用" });
  }

  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: GCM_TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  const envelope = [
    keyRing.activeKeyId,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");

  return { keyId: keyRing.activeKeyId, envelope };
}

export function parseEnvelopeKeyId(envelope: string): string {
  const parts = envelope.split(":");
  if (parts.length !== 4 || !parts[0] || !KEY_ID_PATTERN.test(parts[0])) {
    throw new AppError("INTERNAL_ERROR", { message: "密文信封格式无效" });
  }
  return parts[0];
}

/**
 * AES-256-GCM 信封解密：按信封内 keyId 从密钥环取对应密钥，校验 AAD 与 authTag。
 */
export function decryptEnvelope(
  envelope: string,
  aad: string,
  keyRing: KeyRing = loadKeyRingFromEnv(),
): string {
  if (!aad || aad.length === 0) {
    throw new AppError("INTERNAL_ERROR", { message: "信封解密必须指定非空 AAD" });
  }
  const parts = envelope.split(":");
  if (parts.length !== 4) {
    throw new AppError("INTERNAL_ERROR", { message: "密文信封结构损坏" });
  }
  const [keyId, ivB64, tagB64, dataB64] = parts;
  if (!keyId || !ivB64 || !tagB64 || dataB64 === undefined) {
    throw new AppError("INTERNAL_ERROR", { message: "密文信封字段缺失" });
  }
  const key = keyRing.keys[keyId];
  if (!key || key.length !== 32) {
    throw new AppError("INTERNAL_ERROR", {
      message: `找不到密文所需的解密密钥: ${keyId}`,
    });
  }

  const iv = Buffer.from(ivB64, "base64url");
  const authTag = Buffer.from(tagB64, "base64url");
  const ciphertext = Buffer.from(dataB64, "base64url");
  if (iv.length !== GCM_IV_BYTES || authTag.length !== GCM_TAG_BYTES) {
    throw new AppError("INTERNAL_ERROR", { message: "密文 IV 或认证标签长度异常" });
  }

  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: GCM_TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    throw new AppError("INTERNAL_ERROR", { message: "密文解密校验失败" });
  }
}

/**
 * 轮换重加密：使用当前活跃密钥重新加密旧信封；若已使用活跃密钥则原样返回。
 */
export function rotateEnvelope(
  envelope: string,
  aad: string,
  keyRing: KeyRing = loadKeyRingFromEnv(),
): EncryptedEnvelopeResult & { rotated: boolean } {
  const currentKeyId = parseEnvelopeKeyId(envelope);
  if (currentKeyId === keyRing.activeKeyId) {
    return { keyId: currentKeyId, envelope, rotated: false };
  }
  const plaintext = decryptEnvelope(envelope, aad, keyRing);
  const reencrypted = encryptEnvelope(plaintext, aad, keyRing);
  return { ...reencrypted, rotated: true };
}

// ==================== 2. 密码哈希（scrypt + 并发信号量） ====================

export const SCRYPT_PARAMS = Object.freeze({
  N: 131_072,
  r: 8,
  p: 1,
  keylen: 64,
  saltBytes: 16,
  maxmem: 256 * 1024 * 1024,
});

const HASH_VERSION = "scrypt$v1";

/** 进程内 scrypt 并发信号量（默认并发 2，超载立即抛 429 RATE_LIMITED 防 OOM）。 */
let activeScryptOps = 0;
let scryptMaxConcurrency = 2;

export function setScryptMaxConcurrency(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > 8) {
    throw new Error("scrypt 并发上限必须在 1–8 之间");
  }
  scryptMaxConcurrency = limit;
}

export function getActiveScryptOps(): number {
  return activeScryptOps;
}

function runScrypt(
  password: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; keylen: number; maxmem: number },
): Promise<Buffer> {
  if (activeScryptOps >= scryptMaxConcurrency) {
    return Promise.reject(
      new AppError("RATE_LIMITED", {
        message: "当前登录/密码校验请求过多，请稍后重试",
        retryAfter: 2,
      }),
    );
  }
  activeScryptOps += 1;
  return new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      params.keylen,
      {
        N: params.N,
        r: params.r,
        p: params.p,
        maxmem: params.maxmem,
      },
      (err, derivedKey) => {
        activeScryptOps = Math.max(0, activeScryptOps - 1);
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

/**
 * 校验密码策略（NFC 规范化 + 15–128 码点 + 本地弱口令/相似度拦截）后计算版本化 scrypt 哈希。
 * 编码格式：`scrypt$v1$N=131072,r=8,p=1$<salt_b64url>$<hash_b64url>`
 */
export async function hashPassword(
  rawPassword: string,
  context?: PasswordContext,
  options: { skipPolicyCheck?: boolean } = {},
): Promise<string> {
  const normalized = rawPassword.normalize("NFC");
  if (!options.skipPolicyCheck) {
    const check = checkWeakPassword(normalized, context);
    if (!check.ok) {
      throw new AppError("VALIDATION_ERROR", {
        message: check.reason ?? "密码不符合安全要求",
        details: { field: "password" },
      });
    }
  }
  const salt = crypto.randomBytes(SCRYPT_PARAMS.saltBytes);
  const derived = await runScrypt(normalized, salt, SCRYPT_PARAMS);
  return `${HASH_VERSION}$N=${SCRYPT_PARAMS.N},r=${SCRYPT_PARAMS.r},p=${SCRYPT_PARAMS.p}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export interface ParsedPasswordHash {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  hash: Buffer;
}

function parsePasswordHash(encoded: string): ParsedPasswordHash | null {
  const parts = encoded.split("$");
  // ["scrypt", "v1", "N=...,r=...,p=...", salt, hash]
  if (parts.length !== 5 || parts[0] !== "scrypt" || parts[1] !== "v1") {
    return null;
  }
  const paramStr = parts[2] ?? "";
  const saltB64 = parts[3] ?? "";
  const hashB64 = parts[4] ?? "";
  const match = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(paramStr);
  if (!match) return null;

  const N = Number(match[1]);
  const r = Number(match[2]);
  const p = Number(match[3]);
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 1024 ||
    N > 1_048_576 ||
    r < 1 ||
    r > 32 ||
    p < 1 ||
    p > 8
  ) {
    return null;
  }

  const salt = Buffer.from(saltB64, "base64url");
  const hash = Buffer.from(hashB64, "base64url");
  if (salt.length < 8 || hash.length < 32) {
    return null;
  }
  return { N, r, p, salt, hash };
}

export interface VerifyPasswordResult {
  valid: boolean;
  needsRehash: boolean;
}

/**
 * 常量时间比较密码哈希，并标识旧参数格式是否需要重算升级。
 */
export async function verifyPassword(
  rawPassword: string,
  storedHash: string,
): Promise<VerifyPasswordResult> {
  const parsed = parsePasswordHash(storedHash);
  if (!parsed) {
    await verifyPasswordDummy(rawPassword);
    return { valid: false, needsRehash: false };
  }

  const normalized = rawPassword.normalize("NFC");
  const estimatedMem = Math.max(
    SCRYPT_PARAMS.maxmem,
    128 * parsed.N * parsed.r * 2,
  );
  const derived = await runScrypt(normalized, parsed.salt, {
    N: parsed.N,
    r: parsed.r,
    p: parsed.p,
    keylen: parsed.hash.length,
    maxmem: estimatedMem,
  });

  const valid =
    derived.length === parsed.hash.length &&
    crypto.timingSafeEqual(derived, parsed.hash);
  const needsRehash =
    valid &&
    (parsed.N !== SCRYPT_PARAMS.N ||
      parsed.r !== SCRYPT_PARAMS.r ||
      parsed.p !== SCRYPT_PARAMS.p ||
      parsed.hash.length !== SCRYPT_PARAMS.keylen);

  return { valid, needsRehash };
}

// 预计算固定假盐与假哈希（与真实 scrypt 参数相同，用于用户不存在时的恒定耗时防枚举）。
const DUMMY_SALT = Buffer.from("OpenForumDummySalt16".slice(0, 16), "utf8");
const DUMMY_HASH = Buffer.alloc(SCRYPT_PARAMS.keylen, 0xaa);

export async function verifyPasswordDummy(rawPassword: string): Promise<false> {
  const normalized = rawPassword.normalize("NFC");
  const derived = await runScrypt(normalized, DUMMY_SALT, SCRYPT_PARAMS);
  crypto.timingSafeEqual(derived, DUMMY_HASH);
  return false;
}

// ==================== 3. 高熵令牌与摘要 ====================

export function generateToken(bytes = 32): string {
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > 128) {
    throw new AppError("INTERNAL_ERROR", { message: "令牌随机字节数须在 16–128 之间" });
  }
  return crypto.randomBytes(bytes).toString("base64url");
}

export function hashToken(token: string, pepper?: string): string {
  if (pepper && pepper.length > 0) {
    return hmacDigest(token, pepper);
  }
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function hmacDigest(value: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
