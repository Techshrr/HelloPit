import crypto from "node:crypto";

export type MigrationMode = "none" | "expand" | "irreversible" | "destructive";

export interface ReleaseManifest {
  version: string;
  minimumFrom: string;
  sequence: number;
  issuedAt: string;
  expiresAt: string;
  imageDigest: string;
  migrationMode: MigrationMode;
  workerCompatible: boolean;
  notes: string;
  keyId: string;
}

export interface SignedReleaseEnvelope {
  /** 原始清单 JSON 字符串（Ed25519 签原始字节） */
  rawManifest: string;
  /** base64 编码的 Ed25519 签名 */
  signatureBase64: string;
}

export interface VerifyManifestPolicy {
  trustedPublicKeys: Record<string, string>; // keyId -> Ed25519 SPKI PEM
  allowedRepos: string[];
  currentVersion: string;
  currentSequence: number;
  now?: Date;
  allowRollback?: boolean;
}

export type ManifestErrorCode =
  | "INVALID_ENVELOPE"
  | "INVALID_JSON"
  | "MISSING_FIELDS"
  | "UNKNOWN_KEY_ID"
  | "SIGNATURE_INVALID"
  | "MANIFEST_EXPIRED"
  | "MANIFEST_NOT_YET_VALID"
  | "REPO_NOT_ALLOWED"
  | "DIGEST_INVALID"
  | "DOWNGRADE_REJECTED"
  | "VERSION_INCOMPATIBLE"
  | "IRREVERSIBLE_MIGRATION"
  | "WORKER_INCOMPATIBLE";

export interface ManifestVerificationResult {
  ok: boolean;
  code?: ManifestErrorCode;
  message?: string;
  manifest?: ReleaseManifest;
}

const DIGEST_PATTERN = /^([a-z0-9./:_-]+)@sha256:([0-9a-f]{64})$/;
const SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

function parseSemver(v: string): [number, number, number] | null {
  const m = SEMVER_PATTERN.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a: string, b: string): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i]! !== pb[i]!) return pa[i]! - pb[i]!;
  }
  return 0;
}

/**
 * 离线 Ed25519 签名工具（用于生成测试夹具与离线发布包）。
 */
export function signManifestBytes(
  manifest: ReleaseManifest,
  privateKeyPem: string,
): SignedReleaseEnvelope {
  const rawManifest = JSON.stringify(manifest);
  const sig = crypto.sign(null, Buffer.from(rawManifest, "utf8"), privateKeyPem);
  return {
    rawManifest,
    signatureBase64: sig.toString("base64"),
  };
}

/**
 * 离线 Ed25519 验签 + 完整兼容性与安全策略校验（docs/14-operations.md）。
 * 任意篡改、未知公钥、过期、错误仓库、降级、不可逆/破坏性迁移、worker 不兼容一律拒绝。
 */
export function verifySignedManifest(
  envelope: SignedReleaseEnvelope,
  policy: VerifyManifestPolicy,
): ManifestVerificationResult {
  if (
    !envelope ||
    typeof envelope.rawManifest !== "string" ||
    typeof envelope.signatureBase64 !== "string" ||
    !envelope.rawManifest ||
    !envelope.signatureBase64
  ) {
    return { ok: false, code: "INVALID_ENVELOPE", message: "签名清单包格式非法" };
  }

  let parsed: Partial<ReleaseManifest>;
  try {
    parsed = JSON.parse(envelope.rawManifest) as Partial<ReleaseManifest>;
  } catch {
    return { ok: false, code: "INVALID_JSON", message: "清单原始字节不是合法 JSON" };
  }

  if (
    typeof parsed.version !== "string" ||
    typeof parsed.minimumFrom !== "string" ||
    typeof parsed.sequence !== "number" ||
    !Number.isInteger(parsed.sequence) ||
    parsed.sequence < 1 ||
    typeof parsed.issuedAt !== "string" ||
    typeof parsed.expiresAt !== "string" ||
    typeof parsed.imageDigest !== "string" ||
    typeof parsed.migrationMode !== "string" ||
    typeof parsed.workerCompatible !== "boolean" ||
    typeof parsed.notes !== "string" ||
    typeof parsed.keyId !== "string"
  ) {
    return { ok: false, code: "MISSING_FIELDS", message: "清单缺少必需字段或字段类型非法" };
  }

  const publicKeyPem = policy.trustedPublicKeys[parsed.keyId];
  if (!publicKeyPem) {
    return {
      ok: false,
      code: "UNKNOWN_KEY_ID",
      message: `未受信任的签名公钥 keyId: ${parsed.keyId}`,
    };
  }

  let sigBuf: Buffer;
  try {
    sigBuf = Buffer.from(envelope.signatureBase64, "base64");
    if (sigBuf.length !== 64) {
      return { ok: false, code: "SIGNATURE_INVALID", message: "Ed25519 签名长度必须为 64 字节" };
    }
    const verified = crypto.verify(
      null,
      Buffer.from(envelope.rawManifest, "utf8"),
      publicKeyPem,
      sigBuf,
    );
    if (!verified) {
      return { ok: false, code: "SIGNATURE_INVALID", message: "Ed25519 离线签名验证失败（内容可能被篡改）" };
    }
  } catch {
    return { ok: false, code: "SIGNATURE_INVALID", message: "Ed25519 验签异常" };
  }

  const nowMs = (policy.now ?? new Date()).getTime();
  const issuedMs = Date.parse(parsed.issuedAt);
  const expiresMs = Date.parse(parsed.expiresAt);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs)) {
    return { ok: false, code: "MISSING_FIELDS", message: "清单时间字段格式非法" };
  }
  if (issuedMs > nowMs + 60_000) {
    return { ok: false, code: "MANIFEST_NOT_YET_VALID", message: "发布清单尚未生效" };
  }
  if (expiresMs <= nowMs) {
    return { ok: false, code: "MANIFEST_EXPIRED", message: "发布清单已过期，拒绝应用" };
  }

  const digestMatch = DIGEST_PATTERN.exec(parsed.imageDigest.trim());
  if (!digestMatch || !digestMatch[1]) {
    return {
      ok: false,
      code: "DIGEST_INVALID",
      message: "镜像必须使用不可变 repo@sha256:<64位摘要> 格式，禁止可变 tag",
    };
  }
  const repo = digestMatch[1];
  const allowedSet = new Set(policy.allowedRepos.map((r) => r.trim()).filter(Boolean));
  if (!allowedSet.has(repo)) {
    return {
      ok: false,
      code: "REPO_NOT_ALLOWED",
      message: `镜像仓库未在白名单内: ${repo}`,
    };
  }

  if (!policy.allowRollback && parsed.sequence <= policy.currentSequence) {
    return {
      ok: false,
      code: "DOWNGRADE_REJECTED",
      message: `拒绝防降级回退：清单序列号 ${parsed.sequence} 不大于当前序列号 ${policy.currentSequence}`,
    };
  }

  const cmpMin = compareSemver(policy.currentVersion, parsed.minimumFrom);
  if (cmpMin === null || cmpMin < 0) {
    return {
      ok: false,
      code: "VERSION_INCOMPATIBLE",
      message: `当前版本 ${policy.currentVersion} 低于最小升级基线 ${parsed.minimumFrom}`,
    };
  }

  if (parsed.migrationMode !== "none" && parsed.migrationMode !== "expand") {
    return {
      ok: false,
      code: "IRREVERSIBLE_MIGRATION",
      message: `拒绝在线应用不可逆或破坏性迁移包 (migrationMode=${parsed.migrationMode})`,
    };
  }

  if (!parsed.workerCompatible) {
    return {
      ok: false,
      code: "WORKER_INCOMPATIBLE",
      message: "拒绝应用：目标版本与当前 worker 不兼容",
    };
  }

  return {
    ok: true,
    manifest: parsed as ReleaseManifest,
  };
}
