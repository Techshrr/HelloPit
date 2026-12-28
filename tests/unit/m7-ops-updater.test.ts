import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  NonceStore,
  signUpdaterRequest,
  verifyUpdaterRequest,
} from "../../updater/hmac";
import {
  signManifestBytes,
  verifySignedManifest,
  type ReleaseManifest,
  type VerifyManifestPolicy,
} from "../../updater/manifest";
import {
  UpgradeStateMachine,
  sanitizeEventMessage,
  type UpdaterHooks,
} from "../../updater/state-machine";
import { ensureSafeTarget, runRestore } from "../../ops/restore/restore";

const SECRET = "test-updater-internal-secret-32bytes-ok";
const ALLOWED_REPO = "ghcr.io/openforum/web";
const GOOD_DIGEST = `${ALLOWED_REPO}@sha256:${"a".repeat(64)}`;
const PREV_DIGEST = `${ALLOWED_REPO}@sha256:${"b".repeat(64)}`;

function generateEd25519Pair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

function makeManifest(overrides: Partial<ReleaseManifest> = {}): ReleaseManifest {
  const now = new Date();
  return {
    version: "1.3.0",
    minimumFrom: "1.2.0",
    sequence: 10,
    issuedAt: new Date(now.getTime() - 60_000).toISOString(),
    expiresAt: new Date(now.getTime() + 3600_000).toISOString(),
    imageDigest: GOOD_DIGEST,
    migrationMode: "expand",
    workerCompatible: true,
    notes: "Wave 7 controlled upgrade test release",
    keyId: "key-2026-01",
    ...overrides,
  };
}

describe("M7 单元测试 · 受控升级器 HMAC / Ed25519 / 状态机 / 安全护栏", () => {
  it("HMAC-SHA256: 正常通过、时间窗>60s拒绝、nonce 180s防重放、篡改与伪造拒绝", () => {
    const store = new NonceStore(180);
    const body = JSON.stringify({ releaseId: "1", jobId: "job_1" });
    const nowSec = 1_750_000_000;

    const signed = signUpdaterRequest({
      secret: SECRET,
      method: "POST",
      canonicalPath: "/internal/check",
      body,
      timestampSeconds: nowSec,
      nonce: "nonce_abcdefgh1234",
    });

    // 1. 正常通过
    const ok = verifyUpdaterRequest({
      secret: SECRET,
      method: "POST",
      canonicalPath: "/internal/check",
      body,
      headers: signed.headers,
      nonceStore: store,
      nowSeconds: nowSec + 10,
    });
    expect(ok.ok).toBe(true);

    // 2. 60s 时间窗内原样重放拒绝
    const replay = verifyUpdaterRequest({
      secret: SECRET,
      method: "POST",
      canonicalPath: "/internal/check",
      body,
      headers: signed.headers,
      nonceStore: store,
      nowSeconds: nowSec + 45,
    });
    expect(replay.ok).toBe(false);
    expect(replay.code).toBe("NONCE_REPLAYED");

    // 2b. 180s nonce TTL 内即使刷新时间戳重签同一 nonce 仍拒绝
    const replayNewTs = signUpdaterRequest({
      secret: SECRET,
      method: "POST",
      canonicalPath: "/internal/check",
      body,
      timestampSeconds: nowSec + 170,
      nonce: "nonce_abcdefgh1234",
    });
    const replay2 = verifyUpdaterRequest({
      secret: SECRET,
      method: "POST",
      canonicalPath: "/internal/check",
      body,
      headers: replayNewTs.headers,
      nonceStore: store,
      nowSeconds: nowSec + 170,
    });
    expect(replay2.ok).toBe(false);
    expect(replay2.code).toBe("NONCE_REPLAYED");

    // 3. 时间窗 > 60s 拒绝
    const staleSigned = signUpdaterRequest({
      secret: SECRET,
      method: "POST",
      canonicalPath: "/internal/check",
      body,
      timestampSeconds: nowSec - 61,
      nonce: "nonce_stale_12345678",
    });
    const expired = verifyUpdaterRequest({
      secret: SECRET,
      method: "POST",
      canonicalPath: "/internal/check",
      body,
      headers: staleSigned.headers,
      nonceStore: store,
      nowSeconds: nowSec,
    });
    expect(expired.ok).toBe(false);
    expect(expired.code).toBe("TIMESTAMP_EXPIRED");

    // 4. body 篡改拒绝
    const tampered = verifyUpdaterRequest({
      secret: SECRET,
      method: "POST",
      canonicalPath: "/internal/check",
      body: JSON.stringify({ releaseId: "2", jobId: "job_1" }),
      headers: signUpdaterRequest({
        secret: SECRET,
        method: "POST",
        canonicalPath: "/internal/check",
        body,
        timestampSeconds: nowSec,
        nonce: "nonce_tamper_123456",
      }).headers,
      nonceStore: store,
      nowSeconds: nowSec,
    });
    expect(tampered.ok).toBe(false);
    expect(tampered.code).toBe("BODY_HASH_MISMATCH");

    // 5. 错误密钥伪造签名拒绝
    const forged = verifyUpdaterRequest({
      secret: SECRET,
      method: "POST",
      canonicalPath: "/internal/check",
      body,
      headers: signUpdaterRequest({
        secret: "wrong-secret-value-at-least-16chars",
        method: "POST",
        canonicalPath: "/internal/check",
        body,
        timestampSeconds: nowSec,
        nonce: "nonce_forged_123456",
      }).headers,
      nonceStore: store,
      nowSeconds: nowSec,
    });
    expect(forged.ok).toBe(false);
    expect(forged.code).toBe("SIGNATURE_INVALID");
  });

  it("Ed25519 离线清单验签: 覆盖篡改/未知key/过期/错仓库/可变tag/降级/不可逆迁移/worker不兼容 (Q048)", () => {
    const keys = generateEd25519Pair();
    const policy: VerifyManifestPolicy = {
      trustedPublicKeys: { "key-2026-01": keys.publicKeyPem },
      allowedRepos: [ALLOWED_REPO],
      currentVersion: "1.2.0",
      currentSequence: 5,
    };

    // 正常兼容包通过
    const goodEnv = signManifestBytes(makeManifest(), keys.privateKeyPem);
    expect(verifySignedManifest(goodEnv, policy).ok).toBe(true);

    // 篡改原始字节拒绝
    const tamperedEnv = {
      rawManifest: goodEnv.rawManifest.replace("1.3.0", "1.3.1"),
      signatureBase64: goodEnv.signatureBase64,
    };
    expect(verifySignedManifest(tamperedEnv, policy).code).toBe("SIGNATURE_INVALID");

    // 未知公钥拒绝
    const unknownKey = signManifestBytes(makeManifest({ keyId: "unknown-key" }), keys.privateKeyPem);
    expect(verifySignedManifest(unknownKey, policy).code).toBe("UNKNOWN_KEY_ID");

    // 过期清单拒绝
    const expired = signManifestBytes(
      makeManifest({
        issuedAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
      keys.privateKeyPem,
    );
    expect(verifySignedManifest(expired, policy).code).toBe("MANIFEST_EXPIRED");

    // 非白名单仓库拒绝
    const badRepo = signManifestBytes(
      makeManifest({ imageDigest: `evil.example/web@sha256:${"c".repeat(64)}` }),
      keys.privateKeyPem,
    );
    expect(verifySignedManifest(badRepo, policy).code).toBe("REPO_NOT_ALLOWED");

    // 可变 tag 拒绝
    const mutableTag = signManifestBytes(
      makeManifest({ imageDigest: `${ALLOWED_REPO}:latest` }),
      keys.privateKeyPem,
    );
    expect(verifySignedManifest(mutableTag, policy).code).toBe("DIGEST_INVALID");

    // 防降级 sequence 拒绝
    const downgrade = signManifestBytes(makeManifest({ sequence: 5 }), keys.privateKeyPem);
    expect(verifySignedManifest(downgrade, policy).code).toBe("DOWNGRADE_REJECTED");

    // minimumFrom 不兼容拒绝
    const minIncompat = signManifestBytes(
      makeManifest({ minimumFrom: "2.0.0" }),
      keys.privateKeyPem,
    );
    expect(verifySignedManifest(minIncompat, policy).code).toBe("VERSION_INCOMPATIBLE");

    // 不可逆迁移拒绝
    const irreversible = signManifestBytes(
      makeManifest({ migrationMode: "irreversible" }),
      keys.privateKeyPem,
    );
    expect(verifySignedManifest(irreversible, policy).code).toBe("IRREVERSIBLE_MIGRATION");

    // 破坏性 DDL 拒绝
    const destructive = signManifestBytes(
      makeManifest({ migrationMode: "destructive" }),
      keys.privateKeyPem,
    );
    expect(verifySignedManifest(destructive, policy).code).toBe("IRREVERSIBLE_MIGRATION");

    // worker 不兼容拒绝
    const workerIncompat = signManifestBytes(
      makeManifest({ workerCompatible: false }),
      keys.privateKeyPem,
    );
    expect(verifySignedManifest(workerIncompat, policy).code).toBe("WORKER_INCOMPATIBLE");
  });

  it("升级状态机: 正常流程、磁盘不足、候选失败自动回退、旧版亦失败停维护态 (Q049)", async () => {
    const manifest = makeManifest();
    const makeTestHooks = (overrides: Partial<UpdaterHooks> = {}): UpdaterHooks => ({
      probeDiskSpace: async () => ({ freeBytes: 2000, requiredBytes: 1000 }),
      createSnapshot: async (jobId) => ({ backupRef: `bk_${jobId}` }),
      runExpandMigration: async () => {},
      switchToCandidate: async () => {},
      probeCandidateHealth: async () => true,
      rollbackToPrevious: async () => true,
      probePreviousHealth: async () => true,
      ...overrides,
    });

    // 1. 正常完整流程
    const okSm = new UpgradeStateMachine(PREV_DIGEST, makeTestHooks());
    const okJob = await okSm.runApply({ jobId: "j_ok", releaseId: "r_1", manifest });
    expect(okJob.stage).toBe("succeeded");
    expect(okJob.events.map((e) => e.stage)).toEqual([
      "checking",
      "backing_up",
      "migrating",
      "switching",
      "verifying",
      "succeeded",
    ]);
    // 验证 Last-Event-ID 增量重放
    expect(okSm.getEventsSince("j_ok", 3).map((e) => e.seq)).toEqual([4, 5, 6]);
    expect(okSm.getState().currentDigest).toBe(GOOD_DIGEST);

    // 2. 磁盘余量不足预计需求 + 30%
    const lowDiskSm = new UpgradeStateMachine(
      PREV_DIGEST,
      makeTestHooks({
        probeDiskSpace: async () => ({ freeBytes: 1200, requiredBytes: 1000 }),
      }),
    );
    const lowDiskJob = await lowDiskSm.runApply({ jobId: "j_disk", releaseId: "r_1", manifest });
    expect(lowDiskJob.stage).toBe("rolled_back");
    expect(lowDiskJob.errorCode).toBe("DISK_SPACE_INSUFFICIENT");

    // 3. 候选健康第 2 次失败 -> 自动回退旧版并解除维护态
    const rbSm = new UpgradeStateMachine(
      PREV_DIGEST,
      makeTestHooks({
        probeCandidateHealth: async (_j, _d, attempt) => attempt < 2,
        rollbackToPrevious: async () => true,
        probePreviousHealth: async () => true,
      }),
    );
    const rbJob = await rbSm.runApply({ jobId: "j_rb", releaseId: "r_2", manifest });
    expect(rbJob.stage).toBe("rolled_back");
    expect(rbJob.maintenanceMode).toBe(false);
    expect(rbSm.getState().currentDigest).toBe(PREV_DIGEST);

    // 4. 候选失败且旧版亦不健康 -> 停留在安全维护态（503）
    const maintSm = new UpgradeStateMachine(
      PREV_DIGEST,
      makeTestHooks({
        probeCandidateHealth: async () => false,
        rollbackToPrevious: async () => false,
        probePreviousHealth: async () => false,
      }),
    );
    const maintJob = await maintSm.runApply({ jobId: "j_maint", releaseId: "r_3", manifest });
    expect(maintJob.stage).toBe("maintenance");
    expect(maintJob.maintenanceMode).toBe(true);
    expect(maintSm.getState().maintenanceMode).toBe(true);
  });

  it("事件消息脱敏与恢复防覆盖护栏", async () => {
    const masked = sanitizeEventMessage(
      "failed postgresql://admin:secret@db:5432/openforum token=abc123",
    );
    expect(masked).not.toContain("secret@db");
    expect(masked).not.toContain("abc123");

    // 直接验证防覆盖主库安全护栏（不再被“清单不存在”短路）
    expect(() => ensureSafeTarget("openforum", "public", false)).toThrow(/openforum 主库/);
    expect(() => ensureSafeTarget("openforum", "public", true)).not.toThrow();
    expect(() => ensureSafeTarget("openforum", "tmp_restore_isolated", false)).not.toThrow();
    expect(() => ensureSafeTarget("openforum_restore_tmp", "public", false)).not.toThrow();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "of-restore-guard-"));
    try {
      await expect(
        runRestore({
          backupDir: tmpDir,
          targetConnectionString: "postgresql://u:p@127.0.0.1:5432/openforum",
          targetSchema: "public",
        }),
      ).rejects.toThrow(/清单不存在/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
