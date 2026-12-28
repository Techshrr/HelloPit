import crypto from "node:crypto";
import {
  decryptEnvelope,
  encryptEnvelope,
  loadKeyRingFromEnv,
  type KeyRing,
} from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";

const GIVEAWAY_CODE_HKDF_INFO = "openforum:giveaway_code:v1";
const FULFILMENT_HKDF_INFO = "openforum:fulfilment:v1";

function deriveDomainKey(masterKey: Buffer, info: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      masterKey,
      Buffer.from("openforum-domain-separation", "utf8"),
      Buffer.from(info, "utf8"),
      32,
    ),
  );
}

function deriveKeyRing(baseRing: KeyRing, info: string): KeyRing {
  const keys: Record<string, Buffer> = {};
  for (const [keyId, key] of Object.entries(baseRing.keys)) {
    keys[keyId] = deriveDomainKey(key, info);
  }
  return {
    activeKeyId: baseRing.activeKeyId,
    keys,
  };
}

function buildDedicatedOrDerivedKeyRing(
  dedicatedEnvName: string,
  dedicatedPrevEnvName: string,
  hkdfInfo: string,
  source: Record<string, string | undefined> = process.env,
): KeyRing {
  const dedicatedHex = source[dedicatedEnvName]?.trim();
  if (dedicatedHex) {
    return loadKeyRingFromEnv({
      APP_KEY_ID: source.APP_KEY_ID,
      APP_ENCRYPTION_KEY: dedicatedHex,
      APP_PREVIOUS_KEYS: source[dedicatedPrevEnvName],
    });
  }
  const baseRing = loadKeyRingFromEnv(source);
  return deriveKeyRing(baseRing, hkdfInfo);
}

/**
 * 数字兑换码独立密钥环（与 SMTP/系统配置加密密钥严格域分离）。
 * - 若配置 GIVEAWAY_ENCRYPTION_KEY 则直接使用独立密钥；
 * - 否则从 APP_ENCRYPTION_KEY 经 HKDF-SHA256 按专用 info 派生。
 */
export function loadGiveawayCodeKeyRing(
  source: Record<string, string | undefined> = process.env,
): KeyRing {
  return buildDedicatedOrDerivedKeyRing(
    "GIVEAWAY_ENCRYPTION_KEY",
    "GIVEAWAY_PREVIOUS_KEYS",
    GIVEAWAY_CODE_HKDF_INFO,
    source,
  );
}

/**
 * 实物履约收件资料独立密钥环（与 SMTP 及数字兑换码密钥严格域分离）。
 * - 若配置 FULFILMENT_ENCRYPTION_KEY 则直接使用独立密钥；
 * - 否则从 APP_ENCRYPTION_KEY 经 HKDF-SHA256 按专用 info 派生。
 */
export function loadFulfilmentKeyRing(
  source: Record<string, string | undefined> = process.env,
): KeyRing {
  return buildDedicatedOrDerivedKeyRing(
    "FULFILMENT_ENCRYPTION_KEY",
    "FULFILMENT_PREVIOUS_KEYS",
    FULFILMENT_HKDF_INFO,
    source,
  );
}

export function giveawayCodeAad(giveawayId: string): string {
  return `giveaway_code:${giveawayId}`;
}

export function fulfilmentAad(awardId: string): string {
  return `fulfilment:${awardId}`;
}

/**
 * 规范化数字兑换码并计算全站去重 SHA-256 摘要。
 */
export function normalizeDigitalCode(rawCode: string): string {
  const normalized = rawCode.normalize("NFC").trim();
  if (!normalized || normalized.length > 256) {
    throw new AppError("VALIDATION_ERROR", {
      message: "数字兑换码长度须在 1–256 个字符之间",
    });
  }
  return normalized;
}

export function digestDigitalCode(rawCode: string): string {
  const normalized = normalizeDigitalCode(rawCode);
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function sealGiveawayCode(
  giveawayId: string,
  rawCode: string,
  keyRing?: KeyRing,
): { sealedCode: string; digest: string } {
  const normalized = normalizeDigitalCode(rawCode);
  const ring = keyRing ?? loadGiveawayCodeKeyRing();
  const { envelope } = encryptEnvelope(normalized, giveawayCodeAad(giveawayId), ring);
  return {
    sealedCode: envelope,
    digest: digestDigitalCode(normalized),
  };
}

export function openGiveawayCode(
  giveawayId: string,
  sealedCode: string,
  keyRing?: KeyRing,
): string {
  const ring = keyRing ?? loadGiveawayCodeKeyRing();
  return decryptEnvelope(sealedCode, giveawayCodeAad(giveawayId), ring);
}

export interface ShippingAddressPayload {
  recipient: string;
  phone: string;
  region: string;
  postalCode: string;
  addressLine: string;
}

export interface TrackingPayload {
  carrier: string;
  tracking: string;
}

export function sealFulfilmentContact(
  awardId: string,
  address: ShippingAddressPayload,
  keyRing?: KeyRing,
): string {
  const ring = keyRing ?? loadFulfilmentKeyRing();
  return encryptEnvelope(JSON.stringify(address), fulfilmentAad(awardId), ring).envelope;
}

export function openFulfilmentContact(
  awardId: string,
  sealedContact: string,
  keyRing?: KeyRing,
): ShippingAddressPayload {
  const ring = keyRing ?? loadFulfilmentKeyRing();
  const raw = decryptEnvelope(sealedContact, fulfilmentAad(awardId), ring);
  return JSON.parse(raw) as ShippingAddressPayload;
}

export function sealFulfilmentTracking(
  awardId: string,
  tracking: TrackingPayload,
  keyRing?: KeyRing,
): string {
  const ring = keyRing ?? loadFulfilmentKeyRing();
  return encryptEnvelope(JSON.stringify(tracking), fulfilmentAad(awardId), ring).envelope;
}

export function openFulfilmentTracking(
  awardId: string,
  sealedTracking: string,
  keyRing?: KeyRing,
): TrackingPayload {
  const ring = keyRing ?? loadFulfilmentKeyRing();
  const raw = decryptEnvelope(sealedTracking, fulfilmentAad(awardId), ring);
  return JSON.parse(raw) as TrackingPayload;
}
