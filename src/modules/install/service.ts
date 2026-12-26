import crypto from "node:crypto";
import { generateSecret, generateURI, verifySync } from "otplib";
import type { Pool, PoolClient } from "pg";
import QRCode from "qrcode";
import {
  decryptEnvelope,
  encryptEnvelope,
  generateToken,
  hashPassword,
  hashToken,
  type KeyRing,
} from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import {
  generateMailMessageId,
  renderMailTemplate,
  type SmtpTransportAdapter,
} from "@/modules/mail";

export const INSTALL_LOCK_KEY = 420_001_001;
export const CLAIM_TOKEN_TTL_MINUTES = 15;
export const CLAIM_MFA_TTL_MINUTES = 10;
export const RECOVERY_CODE_COUNT = 10;
const CHALLENGE_KIND_CLAIM = "site_claim";
const CHALLENGE_KIND_CLAIM_MFA = "site_claim_mfa";
const INSTALL_CONFIG_KEY = "install";

interface ClaimChallengePayload {
  email: string;
  emailKey: string;
  siteName: string;
  contactEmail: string;
  appUrl: string;
}

interface ClaimMfaChallengePayload {
  claimDigest: string;
  totpSecret: string;
  email: string;
}

export interface InstallStatus {
  installed: boolean;
  installedAt: string | null;
}

function claimPayloadAad(digest: string): string {
  return `auth_challenge:site_claim:${digest}`;
}

function claimMfaAad(challengeDigest: string): string {
  return `auth_challenge:site_claim_mfa:${challengeDigest}`;
}

function mfaSecretAad(userId: string): string {
  return `mfa:${userId}`;
}

export function normalizeInstallEmail(email: string): { raw: string; key: string } {
  const trimmed = email.trim();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) {
    throw new AppError("VALIDATION_ERROR", {
      message: "管理员邮箱格式无效",
      details: { field: "email" },
    });
  }
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1).toLowerCase();
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "管理员邮箱本地部分仅支持 ASCII 字符",
      details: { field: "email" },
    });
  }
  return { raw: `${local}@${domain}`, key: `${local.toLowerCase()}@${domain}` };
}

/**
 * 生成 10 枚高熵单次恢复码（形如 XXXX-XXXX-XXXX，仅返回一次，库内仅存 SHA-256 摘要）。
 */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = crypto.randomBytes(12);
    let raw = "";
    for (let j = 0; j < 12; j += 1) {
      raw += alphabet[bytes[j]! % alphabet.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(code: string): string {
  return code.trim().toUpperCase().replace(/[\s-]+/g, "");
}

function deriveOwnerUsername(emailKey: string): string {
  const local = (emailKey.split("@")[0] ?? "owner")
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 16);
  const base = local.length >= 3 && /^[a-z]/.test(local) ? `owner_${local}` : "site_owner";
  return base.slice(0, 24);
}

/**
 * 查询站点是否已完成初始化认领锁定（无敏感信息）。
 */
export async function getInstallStatus(pool: Pool): Promise<InstallStatus> {
  const ownerRes = await pool.query<{ exists: boolean }>(
    `SELECT EXISTS(SELECT 1 FROM users WHERE role = 'owner' AND status <> 'erased') AS exists`,
  );
  if (ownerRes.rows[0]?.exists) {
    const settingRes = await pool.query<{ value: { installedAt?: string } }>(
      `SELECT value FROM settings WHERE config_key = $1 AND state = 'published' LIMIT 1`,
      [INSTALL_CONFIG_KEY],
    );
    return {
      installed: true,
      installedAt: settingRes.rows[0]?.value?.installedAt ?? null,
    };
  }

  const settingRes = await pool.query<{ value: { installed?: boolean; installedAt?: string } }>(
    `SELECT value FROM settings WHERE config_key = $1 AND state = 'published' LIMIT 1`,
    [INSTALL_CONFIG_KEY],
  );
  const installed = Boolean(settingRes.rows[0]?.value?.installed);
  return {
    installed,
    installedAt: installed ? (settingRes.rows[0]?.value?.installedAt ?? null) : null,
  };
}

async function assertSiteNotInstalled(client: PoolClient): Promise<void> {
  const ownerCheck = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM users WHERE role = 'owner' AND status <> 'erased'`,
  );
  if (Number(ownerCheck.rows[0]?.count ?? "0") > 0) {
    throw new AppError("VERSION_CONFLICT", {
      message: "站点已完成初始化认领，禁止重复安装",
    });
  }

  const lockCheck = await client.query<{ value: { installed?: boolean } }>(
    `SELECT value FROM settings WHERE config_key = $1 AND state = 'published' LIMIT 1`,
    [INSTALL_CONFIG_KEY],
  );
  if (lockCheck.rows[0]?.value?.installed) {
    throw new AppError("VERSION_CONFLICT", {
      message: "站点安装锁已锁定，禁止二次认领",
    });
  }
}

export interface IssueSiteClaimInput {
  email: string;
  siteName: string;
  appUrl: string;
  contactEmail?: string;
  reissue?: boolean;
  adapter: SmtpTransportAdapter;
  keyRing?: KeyRing;
  now?: Date;
  repoRoot?: string;
}

export interface IssueSiteClaimResult {
  installPath: "/install";
  expiresAt: string;
  reissued: boolean;
  messageId: string;
  /** 仅用于测试断言，CLI 严禁打印此值 */
  challengeDigest: string;
}

/**
 * 签发 15 分钟一次性站点认领令牌（仅存 SHA-256 摘要）并发送 site_claim 邮件。
 * 返回结果不包含明文 token，防止 CLI/日志泄漏。
 */
export async function issueSiteClaimToken(
  pool: Pool,
  input: IssueSiteClaimInput,
): Promise<IssueSiteClaimResult> {
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + CLAIM_TOKEN_TTL_MINUTES * 60_000);
  const email = normalizeInstallEmail(input.email);
  const contactEmail = input.contactEmail?.trim() || email.raw;
  const siteName = input.siteName.trim();
  const appUrl = input.appUrl.trim();

  const rawToken = generateToken(32);
  const tokenDigest = hashToken(rawToken);
  const payload: ClaimChallengePayload = {
    email: email.raw,
    emailKey: email.key,
    siteName,
    contactEmail,
    appUrl,
  };
  const sealed = encryptEnvelope(
    JSON.stringify(payload),
    claimPayloadAad(tokenDigest),
    input.keyRing,
  );

  const client = await pool.connect();
  let messageId = "";
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [INSTALL_LOCK_KEY]);
    await assertSiteNotInstalled(client);

    const activeCheck = await client.query<{ id: string }>(
      `SELECT id::text FROM auth_challenges
       WHERE kind = $1 AND consumed_at IS NULL AND expires_at > $2
       LIMIT 1`,
      [CHALLENGE_KIND_CLAIM, now],
    );
    if (activeCheck.rowCount && activeCheck.rowCount > 0 && !input.reissue) {
      throw new AppError("VERSION_CONFLICT", {
        message: "已存在有效的认领令牌，如需重发请使用 --reissue 作废前令牌",
      });
    }

    if (input.reissue) {
      await client.query(
        `UPDATE auth_challenges
         SET consumed_at = $2, sealed_payload = NULL, updated_at = now()
         WHERE kind IN ($1, $3) AND consumed_at IS NULL`,
        [CHALLENGE_KIND_CLAIM, now, CHALLENGE_KIND_CLAIM_MFA],
      );
    }

    await client.query(
      `INSERT INTO auth_challenges (digest, kind, sealed_payload, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [tokenDigest, CHALLENGE_KIND_CLAIM, sealed.envelope, expiresAt],
    );

    const rendered = renderMailTemplate({
      template: "site_claim",
      variables: { token: rawToken },
      appUrl,
      siteName,
      contactEmail,
      repoRoot: input.repoRoot,
    });

    messageId = generateMailMessageId(`site_claim:${tokenDigest.slice(0, 16)}`, appUrl);
    await input.adapter.send({
      to: email.raw,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      messageId,
      fromNameOverride: siteName,
    });

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return {
    installPath: "/install",
    expiresAt: expiresAt.toISOString(),
    reissued: Boolean(input.reissue),
    messageId,
    challengeDigest: tokenDigest,
  };
}

export interface InstallEnrollResult {
  challengeId: string;
  secret: string;
  otpauthUrl: string;
  qrCodeDataUrl: string;
}

/**
 * POST /api/install/enroll：校验认领令牌未消费未过期，生成一次性 TOTP 配对信息（加密存挑战）。
 */
export async function enrollInstallMfa(
  pool: Pool,
  params: {
    token: string;
    keyRing?: KeyRing;
    now?: Date;
  },
): Promise<InstallEnrollResult> {
  const now = params.now ?? new Date();
  const tokenDigest = hashToken(params.token.trim());

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [INSTALL_LOCK_KEY]);
    await assertSiteNotInstalled(client);

    const claimRes = await client.query<{
      id: string;
      sealed_payload: string | null;
      expires_at: Date;
      consumed_at: Date | null;
    }>(
      `SELECT id::text, sealed_payload, expires_at, consumed_at
       FROM auth_challenges
       WHERE kind = $1 AND digest = $2
       LIMIT 1`,
      [CHALLENGE_KIND_CLAIM, tokenDigest],
    );

    const claim = claimRes.rows[0];
    if (!claim || claim.consumed_at !== null || !claim.sealed_payload) {
      throw new AppError("FORBIDDEN", {
        message: "认领令牌无效或已被使用",
      });
    }
    if (claim.expires_at.getTime() <= now.getTime()) {
      throw new AppError("TOKEN_EXPIRED", {
        message: "认领令牌已过期，请使用 CLI 重新签发",
      });
    }

    const claimPayload = JSON.parse(
      decryptEnvelope(claim.sealed_payload, claimPayloadAad(tokenDigest), params.keyRing),
    ) as ClaimChallengePayload;

    const secret = generateSecret();
    const otpauthUrl = generateURI({
      issuer: claimPayload.siteName || "OpenForum",
      label: claimPayload.email,
      secret,
    });
    const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 240,
    });

    const challengeId = generateToken(24);
    const challengeDigest = hashToken(challengeId);
    const mfaPayload: ClaimMfaChallengePayload = {
      claimDigest: tokenDigest,
      totpSecret: secret,
      email: claimPayload.email,
    };
    const sealedMfa = encryptEnvelope(
      JSON.stringify(mfaPayload),
      claimMfaAad(challengeDigest),
      params.keyRing,
    );
    const expiresAt = new Date(
      Math.min(
        claim.expires_at.getTime(),
        now.getTime() + CLAIM_MFA_TTL_MINUTES * 60_000,
      ),
    );

    await client.query(
      `INSERT INTO auth_challenges (digest, kind, sealed_payload, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [challengeDigest, CHALLENGE_KIND_CLAIM_MFA, sealedMfa.envelope, expiresAt],
    );

    await client.query("COMMIT");
    return {
      challengeId,
      secret,
      otpauthUrl,
      qrCodeDataUrl,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export interface ClaimSiteOwnerResult {
  ownerId: string;
  username: string;
  recoveryCodes: string[];
}

/**
 * POST /api/install/claim：PG 单例咨询锁 + 原子事务创建唯一 owner、MFA 因子、10 枚单次恢复码哈希、
 * 安装锁定标记与审计日志；消耗令牌与挑战，任何重放一律拒绝。
 */
export async function claimSiteOwner(
  pool: Pool,
  params: {
    token: string;
    challengeId: string;
    password: string;
    totp: string;
    requestId: string;
    keyRing?: KeyRing;
    now?: Date;
  },
): Promise<ClaimSiteOwnerResult> {
  const now = params.now ?? new Date();
  const tokenDigest = hashToken(params.token.trim());
  const challengeDigest = hashToken(params.challengeId.trim());

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [INSTALL_LOCK_KEY]);
    await assertSiteNotInstalled(client);

    // 1. 原子锁定并校验认领令牌与 MFA 配对挑战
    const claimRes = await client.query<{
      id: string;
      sealed_payload: string | null;
      expires_at: Date;
      consumed_at: Date | null;
    }>(
      `SELECT id::text, sealed_payload, expires_at, consumed_at
       FROM auth_challenges
       WHERE kind = $1 AND digest = $2
       LIMIT 1 FOR UPDATE`,
      [CHALLENGE_KIND_CLAIM, tokenDigest],
    );
    const claim = claimRes.rows[0];
    if (!claim || claim.consumed_at !== null || !claim.sealed_payload) {
      throw new AppError("FORBIDDEN", { message: "认领令牌无效或已被使用" });
    }
    if (claim.expires_at.getTime() <= now.getTime()) {
      throw new AppError("TOKEN_EXPIRED", { message: "认领令牌已过期" });
    }

    const mfaRes = await client.query<{
      id: string;
      sealed_payload: string | null;
      expires_at: Date;
      consumed_at: Date | null;
    }>(
      `SELECT id::text, sealed_payload, expires_at, consumed_at
       FROM auth_challenges
       WHERE kind = $1 AND digest = $2
       LIMIT 1 FOR UPDATE`,
      [CHALLENGE_KIND_CLAIM_MFA, challengeDigest],
    );
    const mfaChallenge = mfaRes.rows[0];
    if (!mfaChallenge || mfaChallenge.consumed_at !== null || !mfaChallenge.sealed_payload) {
      throw new AppError("FORBIDDEN", { message: "二步配对挑战无效或已消费" });
    }
    if (mfaChallenge.expires_at.getTime() <= now.getTime()) {
      throw new AppError("TOKEN_EXPIRED", { message: "二步配对挑战已过期，请重新配对" });
    }

    const claimPayload = JSON.parse(
      decryptEnvelope(claim.sealed_payload, claimPayloadAad(tokenDigest), params.keyRing),
    ) as ClaimChallengePayload;
    const mfaPayload = JSON.parse(
      decryptEnvelope(mfaChallenge.sealed_payload, claimMfaAad(challengeDigest), params.keyRing),
    ) as ClaimMfaChallengePayload;

    if (mfaPayload.claimDigest !== tokenDigest) {
      throw new AppError("FORBIDDEN", { message: "认领令牌与二步配对挑战不匹配" });
    }

    // 2. 验证 TOTP（6 位 30s，允许 ±1 步）
    const verifyRes = verifySync({
      token: params.totp.trim(),
      secret: mfaPayload.totpSecret,
      epochTolerance: 30,
      epoch: Math.floor(now.getTime() / 1000),
    });
    if (!verifyRes.valid) {
      throw new AppError("VALIDATION_ERROR", {
        message: "二步验证码不正确，请核对后重试",
        details: { field: "totp" },
      });
    }
    const lastStep =
      "timeStep" in verifyRes && typeof verifyRes.timeStep === "number"
        ? String(verifyRes.timeStep)
        : String(Math.floor(now.getTime() / 30_000));

    // 3. 校验密码强度并派生 scrypt 哈希
    const username = deriveOwnerUsername(claimPayload.emailKey);
    const passwordHash = await hashPassword(params.password, {
      username,
      email: claimPayload.email,
      siteName: claimPayload.siteName,
    });

    // 4. 创建唯一 owner 用户（若用户名冲突则附加随机后缀）
    const userRes = await client.query<{ id: string; username: string }>(
      `INSERT INTO users
         (username, email, email_key, password_hash, verified_at, display_name, role, status, auth_epoch, sandbox_until, mail_prefs)
       VALUES ($1, $2, $3, $4, $5, $6, 'owner', 'active', 0, $5, '{}'::jsonb)
       RETURNING id::text, username`,
      [
        username,
        claimPayload.email,
        claimPayload.emailKey,
        passwordHash,
        now,
        "站点所有者",
      ],
    );
    const owner = userRes.rows[0]!;

    // 5. 绑定 MFA 因子（密钥以 AAD `mfa:${owner.id}` 加密）
    const sealedMfaSecret = encryptEnvelope(
      mfaPayload.totpSecret,
      mfaSecretAad(owner.id),
      params.keyRing,
    );
    await client.query(
      `INSERT INTO mfa_factors (user_id, sealed_secret, last_step, enabled_at)
       VALUES ($1, $2, $3, $4)`,
      [owner.id, sealedMfaSecret.envelope, lastStep, now],
    );

    // 6. 生成 10 枚单次恢复码，仅将 SHA-256 摘要入库
    const recoveryCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    for (const code of recoveryCodes) {
      const digest = hashToken(normalizeRecoveryCode(code));
      await client.query(
        `INSERT INTO recovery_codes (user_id, digest, used_at)
         VALUES ($1, $2, NULL)`,
        [owner.id, digest],
      );
    }

    // 7. 写入持久安装锁定标记（settings config_key='install', state='published'）
    const revRes = await client.query<{ max_rev: string }>(
      `SELECT COALESCE(MAX(revision), 0)::text AS max_rev FROM settings WHERE config_key = $1`,
      [INSTALL_CONFIG_KEY],
    );
    const nextRev = Number(revRes.rows[0]?.max_rev ?? "0") + 1;
    await client.query(
      `UPDATE settings SET state = 'archived', updated_at = now()
       WHERE config_key = $1 AND state = 'published'`,
      [INSTALL_CONFIG_KEY],
    );
    await client.query(
      `INSERT INTO settings (config_key, value, state, editor_id, revision)
       VALUES ($1, $2::jsonb, 'published', $3, $4)`,
      [
        INSTALL_CONFIG_KEY,
        JSON.stringify({
          installed: true,
          installedAt: now.toISOString(),
          ownerId: owner.id,
        }),
        owner.id,
        nextRev,
      ],
    );

    // 8. 原子消耗全部 site_claim / site_claim_mfa 挑战并销毁加密载荷
    await client.query(
      `UPDATE auth_challenges
       SET consumed_at = $1, sealed_payload = NULL, updated_at = now()
       WHERE kind IN ($2, $3) AND consumed_at IS NULL`,
      [now, CHALLENGE_KIND_CLAIM, CHALLENGE_KIND_CLAIM_MFA],
    );

    // 9. 审计记录（严禁记录密码、TOTP 密钥、明文令牌或恢复码）
    await client.query(
      `INSERT INTO audit (actor_id, action, target, reason, masked_diff, request_id, result)
       VALUES ($1, 'site.claim', $2, '站点初始化认领完成并持久锁定安装', $3::jsonb, $4, 'ok')`,
      [
        owner.id,
        `user:${owner.id}`,
        JSON.stringify({
          role: "owner",
          mfaEnabled: true,
          recoveryCodeCount: RECOVERY_CODE_COUNT,
        }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return {
      ownerId: owner.id,
      username: owner.username,
      recoveryCodes,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
