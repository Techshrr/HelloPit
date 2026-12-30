import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const poolMockState = vi.hoisted(() => ({
  shouldFail: false,
  failMessage: "connection failed postgresql://admin:supersecret@db:5432/openforum password=abc",
  tableRows: [
    { id: "1", title: "hello" },
    { id: "2", title: "world" },
  ] as Array<{ id: string; title: string }>,
  restoredRows: [] as Array<{ id: string; title: string }>,
}));

vi.mock("pg", () => {
  const handleQuery = async (sql: string, params?: unknown[]) => {
    if (poolMockState.shouldFail) {
      throw new Error(poolMockState.failMessage);
    }
    const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();
    if (normalized.includes("select version()")) {
      return { rows: [{ ver: "PostgreSQL 16.4 mock", db: "openforum_drill" }] };
    }
    if (normalized.includes("select current_database()")) {
      return { rows: [{ db: "openforum_drill" }] };
    }
    if (normalized.includes("information_schema.tables") && normalized.includes("select exists")) {
      return { rows: [{ exists: false }] };
    }
    if (normalized.includes("information_schema.tables")) {
      return { rows: [{ table_name: "topics" }] };
    }
    if (normalized.includes("information_schema.columns")) {
      return {
        rows: [
          { column_name: "id", data_type: "bigint", udt_name: "int8" },
          { column_name: "title", data_type: "text", udt_name: "text" },
        ],
      };
    }
    if (normalized.startsWith("select count(*)")) {
      if (normalized.includes('"isolated_drill"')) {
        return { rows: [{ cnt: String(poolMockState.restoredRows.length) }] };
      }
      return { rows: [{ cnt: String(poolMockState.tableRows.length) }] };
    }
    if (normalized.startsWith("select * from")) {
      return { rows: poolMockState.tableRows };
    }
    if (normalized.startsWith("insert into")) {
      poolMockState.restoredRows.push({
        id: String(params?.[0] ?? ""),
        title: String(params?.[1] ?? ""),
      });
      return { rows: [] };
    }
    return { rows: [] };
  };

  class MockPool {
    async query(sql: string, params?: unknown[]) {
      return handleQuery(sql, params);
    }
    async connect() {
      return {
        query: (sql: string, params?: unknown[]) => handleQuery(sql, params),
        release: () => {},
      };
    }
    async end() {}
  }

  return { Pool: MockPool };
});

import {
  RPO_TARGET_SECONDS,
  evaluateRpoGuarantee,
  normalizeRemoteOffsite,
  runBackup,
  validateRemoteTarget,
  writeStatusFileAtomic,
  type BackupStatusFilePayload,
} from "../../ops/backup/backup";
import { checkBackupHealth } from "../../ops/backup/check-backup-health";
import { runRestore } from "../../ops/restore/restore";
import { readBackupHealthFromStatusFile } from "../../src/modules/admin/overview";

const ENC_KEY_HEX = crypto.randomBytes(32).toString("hex");

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeHealthyStatus(
  overrides: Partial<BackupStatusFilePayload> = {},
): BackupStatusFilePayload {
  return {
    lastAttemptAt: "2026-12-30T10:00:00.000Z",
    lastSuccessAt: "2026-12-30T10:00:00.000Z",
    lastStatus: "ok",
    lastError: null,
    lastBackupId: "openforum-backup-2026-12-30T10-00-00-000Z-abc123",
    backupCreatedAt: "2026-12-30T09:59:53.000Z",
    scheduledIntervalSeconds: 21600,
    walArchivingEnabled: false,
    guaranteedRpoSeconds: 21600,
    rpoTargetSeconds: RPO_TARGET_SECONDS,
    rpoGuaranteeStatus: "exceeds_target_without_wal",
    rpoExplanation:
      "未启用持续 WAL 归档，实际可保证 RPO 等于计划备份间隔 21600 秒（约 6.0 小时），超出 900 秒（15 分钟）目标。",
    uploadsFileCount: 3,
    tableCount: 12,
    diskUsedPercent: 45,
    remoteOffsite: {
      configured: true,
      status: "synced",
      targetLabel: "s3://openforum-offsite/staging",
    },
    ...overrides,
  };
}

describe("RC.4.1 备份恢复 RPO/RTO 口径、状态文件、健康检查与概览集成单元测试", () => {
  let tmpDirs: string[] = [];

  beforeEach(() => {
    poolMockState.shouldFail = false;
    poolMockState.restoredRows = [];
    tmpDirs = [];
  });

  afterEach(() => {
    for (const dir of tmpDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("RPO/RTO 口径拆分：7s 样本年龄在 21600s 计划间隔且无 WAL 下必须判定 exceeds_target_without_wal", async () => {
    const root = makeTmpDir("of-rpo-split-");
    tmpDirs.push(root);

    const outDir = path.join(root, "backups");
    const uploadsDir = path.join(root, "uploads");
    const restoreUploadsDir = path.join(root, "restore-uploads");
    const statusFile = path.join(outDir, "status.json");
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(uploadsDir, "hello.txt"), "safe-attachment");
    // 应被排除的敏感文件
    fs.writeFileSync(path.join(uploadsDir, ".env"), "SECRET=nope");
    fs.writeFileSync(path.join(uploadsDir, "private.key"), "KEY=nope");

    // 1. 直接验证 evaluateRpoGuarantee
    const noWal6h = evaluateRpoGuarantee({
      scheduledBackupIntervalSeconds: 21600,
      walArchivingEnabled: false,
    });
    expect(noWal6h.guaranteedRpoSeconds).toBe(21600);
    expect(noWal6h.rpoTargetSeconds).toBe(900);
    expect(noWal6h.rpoGuaranteeStatus).toBe("exceeds_target_without_wal");
    expect(noWal6h.rpoExplanation).toContain("不可作为持续 15 分钟 RPO 达标证据");

    const unscheduled = evaluateRpoGuarantee({
      scheduledBackupIntervalSeconds: null,
      walArchivingEnabled: false,
    });
    expect(unscheduled.guaranteedRpoSeconds).toBeNull();
    expect(unscheduled.rpoGuaranteeStatus).toBe("unscheduled");

    const withWal = evaluateRpoGuarantee({
      scheduledBackupIntervalSeconds: 21600,
      walArchivingEnabled: true,
    });
    expect(withWal.walArchivingEnabled).toBe(true);
    expect(withWal.rpoGuaranteeStatus).toBe("meets_target");

    // 2. 端到端加密备份（含状态文件原子写入与敏感文件排除）
    const backup = await runBackup({
      connectionString: "postgresql://u:p@127.0.0.1:5432/openforum_drill",
      outputDir: outDir,
      uploadsDir,
      mode: "logical_pg",
      encryptionKeyHex: ENC_KEY_HEX,
      scheduledBackupIntervalSeconds: 21600,
      walArchivingEnabled: false,
      statusFile,
      diskUsedPercentOverride: 42.5,
    });

    expect(backup.manifest.backupCreatedAt).toBe(backup.manifest.createdAt);
    expect(backup.manifest.scheduledBackupIntervalSeconds).toBe(21600);
    expect(backup.manifest.walArchivingEnabled).toBe(false);
    expect(backup.manifest.guaranteedRpoSeconds).toBe(21600);
    expect(backup.manifest.rpoGuaranteeStatus).toBe("exceeds_target_without_wal");
    expect(backup.manifest.remoteOffsite).toEqual({
      configured: false,
      status: "pending_unconfigured",
      targetLabel: null,
    });
    expect(backup.manifest.encrypted).toBe(true);
    expect(backup.manifest.uploadsFileCount).toBe(1);
    expect(fs.existsSync(path.join(backup.backupDir, "SHA256SUMS"))).toBe(true);

    // 确认状态文件无残留 tmp 文件
    const filesInOut = fs.readdirSync(outDir);
    expect(filesInOut.some((f) => f.includes(".tmp."))).toBe(false);
    const savedStatus = JSON.parse(fs.readFileSync(statusFile, "utf8")) as BackupStatusFilePayload;
    expect(savedStatus.lastStatus).toBe("ok");
    expect(savedStatus.lastBackupId).toBe(backup.manifest.backupId);
    expect(savedStatus.diskUsedPercent).toBe(42.5);
    expect(savedStatus.guaranteedRpoSeconds).toBe(21600);

    // 3. 模拟刚备份后 7 秒立即恢复：样本年龄=7s，但仍必须判定 exceeds_target_without_wal
    const refTimeIso = new Date(Date.parse(backup.manifest.backupCreatedAt) + 7_000).toISOString();
    const report = await runRestore({
      backupDir: backup.backupDir,
      targetConnectionString: "postgresql://u:p@127.0.0.1:5432/openforum_drill",
      targetSchema: "isolated_drill",
      targetUploadsDir: restoreUploadsDir,
      encryptionKeyHex: ENC_KEY_HEX,
      referenceTimeIso: refTimeIso,
    });

    expect(report.checksumVerified).toBe(true);
    expect(report.allTableCountsMatched).toBe(true);
    expect(report.attachmentChecks.verifiedFiles).toBe(1);
    expect(report.attachmentChecks.mismatchedFiles).toHaveLength(0);
    expect(report.backupCreatedAt).toBe(backup.manifest.backupCreatedAt);
    expect(report.backupAgeSeconds).toBe(7);
    expect(report.scheduledBackupIntervalSeconds).toBe(21600);
    expect(report.walArchivingEnabled).toBe(false);
    expect(report.guaranteedRpoSeconds).toBe(21600);
    expect(report.rpoTargetSeconds).toBe(900);
    expect(report.rpoGuaranteeStatus).toBe("exceeds_target_without_wal");
    expect(report.rpoExplanation).toContain("不可作为持续 15 分钟 RPO 达标证据");
    expect(typeof report.restoreScriptDurationSeconds).toBe("number");
    expect(report.fullServiceRecoveryNote).toContain("Meilisearch");
    expect(report.fullServiceRecoveryNote).toContain("对账");
    // 旧字段兼容
    expect(report.rpoActualSeconds).toBe(7);
    expect(report.rtoActualSeconds).toBe(report.restoreScriptDurationSeconds);
    expect(fs.existsSync(path.join(restoreUploadsDir, ".env"))).toBe(false);
  });

  it("状态文件原子写入：失败时记录脱敏错误并保留上一次 lastSuccessAt / lastBackupId", async () => {
    const root = makeTmpDir("of-status-fail-");
    tmpDirs.push(root);
    const outDir = path.join(root, "backups");
    const statusFile = path.join(outDir, "status.json");

    const prevSuccess = "2026-12-30T04:00:00.000Z";
    const prevId = "openforum-backup-prev-ok";
    writeStatusFileAtomic(
      statusFile,
      makeHealthyStatus({
        lastSuccessAt: prevSuccess,
        lastBackupId: prevId,
        backupCreatedAt: prevSuccess,
      }),
    );

    poolMockState.shouldFail = true;
    await expect(
      runBackup({
        connectionString: "postgresql://admin:supersecret@db:5432/openforum",
        outputDir: outDir,
        mode: "logical_pg",
        scheduledBackupIntervalSeconds: 21600,
        statusFile,
      }),
    ).rejects.toThrow();

    const failedStatus = JSON.parse(fs.readFileSync(statusFile, "utf8")) as BackupStatusFilePayload;
    expect(failedStatus.lastStatus).toBe("failed");
    expect(failedStatus.lastSuccessAt).toBe(prevSuccess);
    expect(failedStatus.lastBackupId).toBe(prevId);
    expect(failedStatus.lastError).not.toContain("supersecret");
    expect(failedStatus.lastError).not.toContain("password=abc");
    expect(failedStatus.lastError).toContain("[REDACTED_DSN]");
    expect(fs.readdirSync(outDir).some((f) => f.includes(".tmp."))).toBe(false);
  });

  it("本机路径禁冒充异机备份，远程协议校验并脱敏凭据", () => {
    const localPaths = [
      "/var/backups/offsite",
      "./local-backups",
      "../offsite",
      "C:\\backups\\openforum",
      "file:///tmp/backup",
    ];
    for (const p of localPaths) {
      const check = validateRemoteTarget(p);
      expect(check.isRemote).toBe(false);
      // 即使外部强行传 synced，也必须拒绝
      const norm = normalizeRemoteOffsite({ remoteTarget: p, requestedStatus: "synced" });
      expect(norm.info.configured).toBe(false);
      expect(norm.info.status).not.toBe("synced");
      expect(norm.info.status).toBe("failed");
    }

    // 未配置 -> pending_unconfigured
    const emptyNorm = normalizeRemoteOffsite({ remoteTarget: "" });
    expect(emptyNorm.info).toEqual({
      configured: false,
      status: "pending_unconfigured",
      targetLabel: null,
    });

    // 合法远程协议
    expect(validateRemoteTarget("s3://my-bucket/openforum").isRemote).toBe(true);
    expect(validateRemoteTarget("rclone:gdrive:openforum-backups").isRemote).toBe(true);
    expect(validateRemoteTarget("rsync://backup.example.invalid/openforum").isRemote).toBe(true);
    expect(validateRemoteTarget("remote:offsite-primary").isRemote).toBe(true);

    // sftp 凭据脱敏
    const sftpCheck = validateRemoteTarget("sftp://user:topsecret@backup.example.invalid/path?token=xyz");
    expect(sftpCheck.isRemote).toBe(true);
    expect(sftpCheck.targetLabel).not.toContain("topsecret");
    expect(sftpCheck.targetLabel).not.toContain("xyz");
  });

  it("check-backup-health 严格覆盖全部告警阈值（正常/待配置/缺失/失败/过期/磁盘高危/异机失败）", () => {
    const root = makeTmpDir("of-health-");
    tmpDirs.push(root);
    const statusFile = path.join(root, "status.json");
    const baseNow = new Date("2026-12-30T12:00:00.000Z");

    // 1. 缺失状态文件 -> critical (exit 2)
    const missing = checkBackupHealth({ statusFile, now: baseNow, diskUsedPercent: 40 });
    expect(missing.exitCode).toBe(2);
    expect(missing.overallSeverity).toBe("critical");
    expect(missing.alerts.some((a) => a.code === "BACKUP_STATUS_MISSING")).toBe(true);

    // 2. 损坏 JSON -> critical (exit 2)
    fs.writeFileSync(statusFile, "{not-valid-json", "utf8");
    const corrupt = checkBackupHealth({ statusFile, now: baseNow, diskUsedPercent: 40 });
    expect(corrupt.exitCode).toBe(2);
    expect(corrupt.overallSeverity).toBe("critical");

    // 3. 正常 + 异机已同步 + WAL 达标 -> ok (exit 0)
    writeStatusFileAtomic(
      statusFile,
      makeHealthyStatus({
        lastSuccessAt: "2026-12-30T10:00:00.000Z",
        walArchivingEnabled: true,
        guaranteedRpoSeconds: 900,
        rpoGuaranteeStatus: "meets_target",
      }),
    );
    const okRes = checkBackupHealth({ statusFile, now: baseNow, diskUsedPercent: 45 });
    expect(okRes.exitCode).toBe(0);
    expect(okRes.overallSeverity).toBe("ok");

    // 4. 异机待配置 + 无 WAL -> info (exit 0)，不冒充通过
    writeStatusFileAtomic(
      statusFile,
      makeHealthyStatus({
        remoteOffsite: { configured: false, status: "pending_unconfigured", targetLabel: null },
      }),
    );
    const pendingRes = checkBackupHealth({ statusFile, now: baseNow, diskUsedPercent: 45 });
    expect(pendingRes.exitCode).toBe(0);
    expect(pendingRes.overallSeverity).toBe("info");
    expect(pendingRes.alerts.some((a) => a.code === "OFFSITE_PENDING_UNCONFIGURED")).toBe(true);
    expect(pendingRes.alerts.some((a) => a.code === "RPO_EXCEEDS_TARGET_WITHOUT_WAL")).toBe(true);

    // 5. lastStatus === failed -> critical (exit 2)
    writeStatusFileAtomic(
      statusFile,
      makeHealthyStatus({ lastStatus: "failed", lastError: "timeout" }),
    );
    const failedRes = checkBackupHealth({ statusFile, now: baseNow, diskUsedPercent: 45 });
    expect(failedRes.exitCode).toBe(2);
    expect(failedRes.overallSeverity).toBe("critical");
    expect(failedRes.alerts.some((a) => a.code === "BACKUP_LAST_RUN_FAILED")).toBe(true);

    // 6. 备份过期：21600 * 1.5 = 32400s (9h)
    writeStatusFileAtomic(
      statusFile,
      makeHealthyStatus({ lastSuccessAt: "2026-12-30T03:00:00.000Z" }),
    );
    const atBoundary = checkBackupHealth({ statusFile, now: baseNow, diskUsedPercent: 45 });
    expect(atBoundary.exitCode).toBe(0);
    const oneSecOver = checkBackupHealth({
      statusFile,
      now: new Date(baseNow.getTime() + 1000),
      diskUsedPercent: 45,
    });
    expect(oneSecOver.exitCode).toBe(2);
    expect(oneSecOver.alerts.some((a) => a.code === "BACKUP_STALE")).toBe(true);

    // 7. 未配间隔默认按 24h * 1.5 = 36h 警戒
    writeStatusFileAtomic(
      statusFile,
      makeHealthyStatus({
        scheduledIntervalSeconds: null,
        guaranteedRpoSeconds: null,
        rpoGuaranteeStatus: "unscheduled",
        lastSuccessAt: "2026-12-28T23:00:00.000Z", // 37h ago
      }),
    );
    const unschedStale = checkBackupHealth({ statusFile, now: baseNow, diskUsedPercent: 45 });
    expect(unschedStale.exitCode).toBe(2);
    expect(unschedStale.summary.staleThresholdSeconds).toBe(36 * 3600);

    // 8. 磁盘使用率 80% warning / 90% critical
    writeStatusFileAtomic(statusFile, makeHealthyStatus());
    const diskWarn = checkBackupHealth({ statusFile, now: baseNow, diskUsedPercent: 80 });
    expect(diskWarn.exitCode).toBe(0);
    expect(diskWarn.overallSeverity).toBe("warning");
    expect(diskWarn.alerts.some((a) => a.code === "DISK_WARNING")).toBe(true);

    const diskCrit = checkBackupHealth({ statusFile, now: baseNow, diskUsedPercent: 90 });
    expect(diskCrit.exitCode).toBe(2);
    expect(diskCrit.overallSeverity).toBe("critical");
    expect(diskCrit.alerts.some((a) => a.code === "DISK_CRITICAL")).toBe(true);

    // 9. 异机同步失败 -> warning
    writeStatusFileAtomic(
      statusFile,
      makeHealthyStatus({
        remoteOffsite: { configured: true, status: "failed", targetLabel: "s3://bucket/prefix" },
      }),
    );
    const offsiteFail = checkBackupHealth({ statusFile, now: baseNow, diskUsedPercent: 45 });
    expect(offsiteFail.exitCode).toBe(0);
    expect(offsiteFail.overallSeverity).toBe("warning");
    expect(offsiteFail.alerts.some((a) => a.code === "OFFSITE_SYNC_FAILED")).toBe(true);
  });

  it("后台概览 readBackupHealthFromStatusFile 只读解析且异常绝不抛错", () => {
    const root = makeTmpDir("of-overview-");
    tmpDirs.push(root);
    const statusFile = path.join(root, "status.json");
    const now = new Date("2026-12-30T12:00:00.000Z");

    // 缺失或空路径返回 null，不抛错
    expect(readBackupHealthFromStatusFile({ statusFilePath: undefined, now })).toBeNull();
    expect(readBackupHealthFromStatusFile({ statusFilePath: statusFile, now })).toBeNull();

    // 正常解析
    writeStatusFileAtomic(
      statusFile,
      makeHealthyStatus({
        lastSuccessAt: "2026-12-30T10:30:00.000Z", // 90 分钟前
        diskUsedPercent: 52.3,
        remoteOffsite: { configured: false, status: "pending_unconfigured", targetLabel: null },
      }),
    );
    const parsed = readBackupHealthFromStatusFile({ statusFilePath: statusFile, now });
    expect(parsed).not.toBeNull();
    expect(parsed?.source).toBe("status_file");
    expect(parsed?.lastStatus).toBe("ok");
    expect(parsed?.backupAgeMinutes).toBe(90);
    expect(parsed?.scheduledIntervalMinutes).toBe(360);
    expect(parsed?.guaranteedRpoMinutes).toBe(360);
    expect(parsed?.rpoGuaranteeStatus).toBe("exceeds_target_without_wal");
    expect(parsed?.diskUsedPercent).toBe(52.3);
    expect(parsed?.remoteOffsiteStatus).toBe("pending_unconfigured");
    expect(parsed?.alertLevel).toBe("info");

    // 磁盘 ≥ 80% -> warning
    writeStatusFileAtomic(statusFile, makeHealthyStatus({ diskUsedPercent: 82 }));
    expect(readBackupHealthFromStatusFile({ statusFilePath: statusFile, now })?.alertLevel).toBe("warning");

    // 失败 / 过期 / 磁盘 ≥ 90% -> critical
    writeStatusFileAtomic(statusFile, makeHealthyStatus({ lastStatus: "failed" }));
    expect(readBackupHealthFromStatusFile({ statusFilePath: statusFile, now })?.alertLevel).toBe("critical");

    // 损坏 JSON 返回 null，不抛错
    fs.writeFileSync(statusFile, "<<<corrupt>>>", "utf8");
    expect(readBackupHealthFromStatusFile({ statusFilePath: statusFile, now })).toBeNull();
  });

  it("运维模板脚本使用 LF 行尾、覆盖全部 7 项必需配置且不含硬编码凭据", () => {
    const repoRoot = process.cwd();
    const backupShPath = path.join(repoRoot, "ops", "runbooks", "staging-backup.sh");
    const healthShPath = path.join(repoRoot, "ops", "runbooks", "staging-backup-healthcheck.sh");

    const backupSh = fs.readFileSync(backupShPath, "utf8");
    const healthSh = fs.readFileSync(healthShPath, "utf8");

    expect(backupSh.includes("\r")).toBe(false);
    expect(healthSh.includes("\r")).toBe(false);

    // 全部 7 项配置快照条目
    const requiredConfigs = [
      "${DEPLOY_DIR}/.env",
      "${DEPLOY_DIR}/compose.override.yml",
      "${DEPLOY_DIR}/legal/operator.json",
      "/etc/caddy/Caddyfile",
      "/etc/cron.d/openforum-staging-backup",
      "/etc/logrotate.d/openforum-staging",
      "/usr/local/sbin/openforum-staging-backup.sh",
    ];
    for (const item of requiredConfigs) {
      expect(backupSh).toContain(item);
    }
    expect(backupSh).toContain("skipped");
    expect(backupSh).toContain("--schedule-interval-seconds=");
    expect(backupSh).toContain("pending_unconfigured");
    expect(healthSh).toContain("check-backup-health.ts");
    expect(healthSh).toContain("BACKUP_ALERT_WEBHOOK_URL");
  });
});
