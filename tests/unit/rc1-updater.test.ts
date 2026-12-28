import crypto from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createControlledUpdaterHooks,
  createControlledUpdaterHooksFromEnv,
  readActiveState,
  readMaintenanceState,
  resolveAllowlistedScriptPath,
  writeActiveState,
  writeMaintenanceState,
} from "../../updater/executors";
import { signUpdaterRequest } from "../../updater/hmac";
import { signManifestBytes, type ReleaseManifest } from "../../updater/manifest";
import { createUpdaterServer } from "../../updater/server";
import {
  ALL_UPDATER_CAPABILITIES,
  UpgradeStateMachine,
  type UpdaterHooks,
} from "../../updater/state-machine";

const ALLOWED_REPO = "ghcr.io/openforum/web";
const PREV_DIGEST = `${ALLOWED_REPO}@sha256:${"1".repeat(64)}`;
const NEXT_DIGEST = `${ALLOWED_REPO}@sha256:${"2".repeat(64)}`;

function makeManifest(overrides: Partial<ReleaseManifest> = {}): ReleaseManifest {
  const now = Date.now();
  return {
    version: "1.4.0",
    minimumFrom: "1.2.0",
    sequence: 15,
    issuedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 3600_000).toISOString(),
    imageDigest: NEXT_DIGEST,
    migrationMode: "expand",
    workerCompatible: true,
    notes: "RC.1 updater capability test",
    keyId: "rc1-key",
    ...overrides,
  };
}

function makeFullHooks(overrides: Partial<UpdaterHooks> = {}): UpdaterHooks {
  return {
    probeDiskSpace: async () => ({ freeBytes: 10_000, requiredBytes: 1_000 }),
    createSnapshot: async (jobId) => ({ backupRef: `bk_${jobId}` }),
    runExpandMigration: async () => {},
    switchToCandidate: async () => {},
    probeCandidateHealth: async () => true,
    rollbackToPrevious: async () => true,
    probePreviousHealth: async () => true,
    setMaintenanceMode: async () => {},
    ...overrides,
  };
}

describe("RC.1 单元测试 · 禁止空 hook 模拟成功、执行能力预检与受控执行器", () => {
  const tmpDirs: string[] = [];
  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("空 hooks 时 check / apply / rollback 一律拒绝并返回 CAPABILITY_MISSING", async () => {
    const sm = new UpgradeStateMachine(PREV_DIGEST, {});
    const manifest = makeManifest();

    const chk = await sm.runCheck({ jobId: "chk_empty", releaseId: "r1", manifest });
    expect(chk.stage).toBe("failed");
    expect(chk.errorCode).toBe("CAPABILITY_MISSING");
    expect(chk.missingCapabilities).toEqual(expect.arrayContaining([...ALL_UPDATER_CAPABILITIES]));

    const app = await sm.runApply({ jobId: "app_empty", releaseId: "r1", manifest });
    expect(app.stage).toBe("failed");
    expect(app.errorCode).toBe("CAPABILITY_MISSING");
    expect(sm.getState().currentDigest).toBe(PREV_DIGEST);

    const rb = await sm.runRollback({ jobId: "rb_empty", releaseId: "r1", targetDigest: PREV_DIGEST });
    expect(rb.stage).toBe("failed");
    expect(rb.errorCode).toBe("CAPABILITY_MISSING");
    expect(rb.missingCapabilities).toEqual(["rollbackToPrevious", "probePreviousHealth"]);
  });

  it("部分 hooks（如缺少 runExpandMigration 或 rollbackToPrevious）必须拒绝执行", async () => {
    const manifest = makeManifest({ migrationMode: "expand" });
    const partialSm = new UpgradeStateMachine(
      PREV_DIGEST,
      makeFullHooks({ runExpandMigration: undefined }),
    );
    const res = await partialSm.runApply({ jobId: "app_no_mig", releaseId: "r2", manifest });
    expect(res.stage).toBe("failed");
    expect(res.errorCode).toBe("CAPABILITY_MISSING");
    expect(res.missingCapabilities).toEqual(["runExpandMigration"]);

    const noRbSm = new UpgradeStateMachine(
      PREV_DIGEST,
      makeFullHooks({ rollbackToPrevious: undefined, probePreviousHealth: undefined }),
    );
    const res2 = await noRbSm.runCheck({ jobId: "chk_no_rb", releaseId: "r2", manifest });
    expect(res2.stage).toBe("failed");
    expect(res2.errorCode).toBe("CAPABILITY_MISSING");
    expect(res2.missingCapabilities).toEqual(["rollbackToPrevious", "probePreviousHealth"]);
  });

  it("完整 hooks 时保存 backupRef、校验磁盘余量、支持失败回退与维护态", async () => {
    const manifest = makeManifest();
    let committed = false;
    const maintHistory: boolean[] = [];

    const okSm = new UpgradeStateMachine(
      PREV_DIGEST,
      makeFullHooks({
        onSwitchCommitted: async () => {
          committed = true;
        },
        setMaintenanceMode: async (enabled) => {
          maintHistory.push(enabled);
        },
      }),
    );
    const okJob = await okSm.runApply({ jobId: "j_full_ok", releaseId: "r3", manifest });
    expect(okJob.stage).toBe("succeeded");
    expect(okJob.backupRef).toBe("bk_j_full_ok");
    expect(committed).toBe(true);
    expect(maintHistory).toEqual([true, false]);

    // createSnapshot 返回空 backupRef 时必须在切换前终止
    let switched = false;
    const badSnapSm = new UpgradeStateMachine(
      PREV_DIGEST,
      makeFullHooks({
        createSnapshot: async () => ({ backupRef: "   " }),
        switchToCandidate: async () => {
          switched = true;
        },
      }),
    );
    const badSnap = await badSnapSm.runApply({ jobId: "j_bad_snap", releaseId: "r3", manifest });
    expect(badSnap.stage).toBe("failed");
    expect(badSnap.errorCode).toBe("SNAPSHOT_FAILED");
    expect(switched).toBe(false);

    // 候选失败且旧版健康 -> 自动回退并解除维护态
    const rbSm = new UpgradeStateMachine(
      PREV_DIGEST,
      makeFullHooks({
        probeCandidateHealth: async (_j, _d, attempt) => attempt < 2,
      }),
    );
    const rbJob = await rbSm.runApply({ jobId: "j_rb_ok", releaseId: "r4", manifest });
    expect(rbJob.stage).toBe("rolled_back");
    expect(rbJob.errorCode).toBe("CANDIDATE_HEALTH_FAILED");
    expect(rbJob.backupRef).toBe("bk_j_rb_ok");
    expect(rbJob.maintenanceMode).toBe(false);

    // 候选与旧版均失败 -> 停留在安全维护态
    const maintSm = new UpgradeStateMachine(
      PREV_DIGEST,
      makeFullHooks({
        probeCandidateHealth: async () => false,
        probePreviousHealth: async () => false,
      }),
    );
    const maintJob = await maintSm.runApply({ jobId: "j_maint", releaseId: "r5", manifest });
    expect(maintJob.stage).toBe("maintenance");
    expect(maintJob.maintenanceMode).toBe(true);
  });

  it("默认 disabled 模式、白名单路径校验与状态文件原子读写", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rc1-upd-unit-"));
    tmpDirs.push(tmp);

    const disabledBundle = createControlledUpdaterHooksFromEnv({});
    expect(disabledBundle.mode).toBe("disabled");
    expect(disabledBundle.missingCapabilities).toHaveLength(ALL_UPDATER_CAPABILITIES.length);

    // 维护态与活跃指针文件读写
    const maintFile = path.join(tmp, "state", "maintenance.json");
    const activeFile = path.join(tmp, "state", "active.json");
    writeMaintenanceState(maintFile, { enabled: true, reason: "升级切换", jobId: "j1" });
    expect(readMaintenanceState(maintFile)).toMatchObject({ enabled: true, jobId: "j1" });
    writeActiveState(activeFile, {
      activeSlot: "candidate",
      activeDigest: NEXT_DIGEST,
      previousDigest: PREV_DIGEST,
      activeUrl: "http://127.0.0.1:4100",
      jobId: "j1",
      releaseId: "r1",
    });
    expect(readActiveState(activeFile)).toMatchObject({
      activeSlot: "candidate",
      activeDigest: NEXT_DIGEST,
    });

    // 白名单脚本路径校验
    const allowedRoot = path.join(tmp, "allowed");
    const outsideDir = path.join(tmp, "outside");
    fs.mkdirSync(allowedRoot, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    const goodScript = path.join(allowedRoot, "slot.mjs");
    const badScript = path.join(outsideDir, "evil.mjs");
    fs.writeFileSync(goodScript, "export {};\n", "utf8");
    fs.writeFileSync(badScript, "export {};\n", "utf8");

    expect(resolveAllowlistedScriptPath(goodScript, allowedRoot)).toBe(fs.realpathSync(goodScript));
    expect(() => resolveAllowlistedScriptPath(badScript, allowedRoot)).toThrow(/超出服务端白名单/);
    expect(() => resolveAllowlistedScriptPath(`${goodScript};id`, allowedRoot)).toThrow(/非法字符/);
    expect(() => resolveAllowlistedScriptPath(path.join(allowedRoot, "run.sh"), allowedRoot)).toThrow(
      /仅允许/,
    );

    // 真实磁盘空间探测
    const partialBundle = createControlledUpdaterHooks({
      mode: "managed_process",
      backupDir: path.join(tmp, "backups"),
      requiredDiskBytes: 1024,
    });
    const disk = await partialBundle.hooks.probeDiskSpace!();
    expect(disk.freeBytes).toBeGreaterThan(0);
    expect(disk.requiredBytes).toBe(1024);
  });

  it("createUpdaterServer: /internal/healthz 无敏感信息 & disabled 拒绝 & 空 hooks 返回 503 CAPABILITY_MISSING", async () => {
    const secret = crypto.randomBytes(24).toString("hex");
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const envelope = signManifestBytes(makeManifest(), privateKeyPem);

    const { server } = createUpdaterServer({
      internalSecret: secret,
      trustedPublicKeys: { "rc1-key": publicKeyPem },
      allowedRepos: [ALLOWED_REPO],
      currentVersion: "1.2.0",
      currentSequence: 10,
      executionMode: "disabled",
      hooks: {},
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const hz = await fetch(`${baseUrl}/internal/healthz`);
      expect(hz.status).toBe(200);
      const hzBody = (await hz.json()) as {
        ok: boolean;
        mode: string;
        missingCapabilities: string[];
      };
      expect(hzBody.ok).toBe(true);
      expect(hzBody.mode).toBe("disabled");
      expect(hzBody.missingCapabilities).toHaveLength(ALL_UPDATER_CAPABILITIES.length);
      expect(JSON.stringify(hzBody)).not.toContain(secret);

      const body = JSON.stringify({ releaseId: "r1", jobId: "j_dis", signedManifest: envelope });
      const signed = signUpdaterRequest({
        secret,
        method: "POST",
        canonicalPath: "/internal/check",
        body,
      });
      const chk = await fetch(`${baseUrl}/internal/check`, {
        method: "POST",
        headers: { "content-type": "application/json", ...signed.headers },
        body,
      });
      expect(chk.status).toBe(503);
      const chkBody = (await chk.json()) as { ok: boolean; error: { code: string } };
      expect(chkBody.ok).toBe(false);
      expect(chkBody.error.code).toBe("EXECUTION_MODE_DISABLED");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // custom 模式但缺 hooks -> 503 CAPABILITY_MISSING
    const { server: srv2 } = createUpdaterServer({
      internalSecret: secret,
      trustedPublicKeys: { "rc1-key": publicKeyPem },
      allowedRepos: [ALLOWED_REPO],
      currentVersion: "1.2.0",
      currentSequence: 10,
      executionMode: "custom",
      hooks: {},
    });
    await new Promise<void>((resolve) => srv2.listen(0, "127.0.0.1", resolve));
    const base2 = `http://127.0.0.1:${(srv2.address() as AddressInfo).port}`;
    try {
      const body = JSON.stringify({ releaseId: "r1", jobId: "j_miss", signedManifest: envelope });
      const signed = signUpdaterRequest({
        secret,
        method: "POST",
        canonicalPath: "/internal/apply",
        body,
      });
      const app = await fetch(`${base2}/internal/apply`, {
        method: "POST",
        headers: { "content-type": "application/json", ...signed.headers },
        body,
      });
      expect(app.status).toBe(503);
      const appBody = (await app.json()) as { ok: boolean; error: { code: string } };
      expect(appBody.ok).toBe(false);
      expect(appBody.error.code).toBe("CAPABILITY_MISSING");
    } finally {
      await new Promise<void>((resolve) => srv2.close(() => resolve()));
    }
  });
});
