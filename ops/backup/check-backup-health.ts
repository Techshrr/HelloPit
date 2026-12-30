import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  RPO_TARGET_SECONDS,
  detectDiskUsedPercent,
  validateRemoteTarget,
  type BackupStatusFilePayload,
  type RemoteOffsiteStatus,
  type RpoGuaranteeStatus,
} from "./backup";

export const DEFAULT_UNSCHEDULED_STALE_BASE_SECONDS = 24 * 60 * 60; // 24 小时
export const STALE_MULTIPLIER = 1.5;
export const DISK_WARNING_THRESHOLD_PERCENT = 80;
export const DISK_CRITICAL_THRESHOLD_PERCENT = 90;

export type HealthSeverity = "ok" | "info" | "warning" | "critical";

export interface HealthCheckItem {
  id: string;
  label: string;
  severity: HealthSeverity;
  message: string;
  detail?: Record<string, unknown>;
}

export interface HealthAlertItem {
  code: string;
  severity: "info" | "warning" | "critical";
  message: string;
}

export interface BackupHealthReport {
  checkedAt: string;
  statusFile: string | null;
  backupDir: string | null;
  overallSeverity: HealthSeverity;
  ok: boolean;
  exitCode: 0 | 2;
  checks: HealthCheckItem[];
  alerts: HealthAlertItem[];
  summary: {
    lastStatus: "ok" | "failed" | "missing";
    lastBackupId: string | null;
    lastSuccessAt: string | null;
    backupAgeSeconds: number | null;
    scheduledIntervalSeconds: number | null;
    staleThresholdSeconds: number;
    guaranteedRpoSeconds: number | null;
    rpoTargetSeconds: number;
    rpoGuaranteeStatus: RpoGuaranteeStatus | null;
    diskUsedPercent: number | null;
    remoteOffsiteStatus: RemoteOffsiteStatus | null;
    criticalCount: number;
    warningCount: number;
    infoCount: number;
  };
}

export interface CheckBackupHealthOptions {
  statusFile?: string;
  backupDir?: string;
  /** 便于确定性单元测试传入固定当前时间 */
  now?: Date | string;
  /** 便于确定性单元测试传入磁盘使用率（0–100） */
  diskUsedPercent?: number | null;
}

function severityRank(level: HealthSeverity): number {
  switch (level) {
    case "critical":
      return 3;
    case "warning":
      return 2;
    case "info":
      return 1;
    default:
      return 0;
  }
}

export function checkBackupHealth(options: CheckBackupHealthOptions): BackupHealthReport {
  const nowDate =
    options.now instanceof Date
      ? options.now
      : typeof options.now === "string"
        ? new Date(options.now)
        : new Date();
  const nowMs = nowDate.getTime();
  const checkedAt = nowDate.toISOString();

  const statusFile = options.statusFile?.trim() || null;
  const backupDir = options.backupDir?.trim() || null;

  const checks: HealthCheckItem[] = [];
  const alerts: HealthAlertItem[] = [];

  const pushAlert = (code: string, severity: "info" | "warning" | "critical", message: string) => {
    alerts.push({ code, severity, message });
  };

  let status: Partial<BackupStatusFilePayload> | null = null;
  let statusReadError: string | null = null;

  if (!statusFile) {
    statusReadError = "未指定状态文件路径（--status-file 或 BACKUP_STATUS_FILE）";
  } else if (!fs.existsSync(statusFile)) {
    statusReadError = `备份状态文件不存在: ${statusFile}`;
  } else {
    try {
      const parsed = JSON.parse(fs.readFileSync(statusFile, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        statusReadError = "备份状态文件不是合法 JSON 对象";
      } else {
        status = parsed as Partial<BackupStatusFilePayload>;
      }
    } catch (err) {
      statusReadError = `备份状态文件解析失败: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  // ① 状态文件 / 最近执行状态检查
  let lastStatus: "ok" | "failed" | "missing" = "missing";
  let lastBackupId: string | null = null;
  let lastSuccessAt: string | null = null;
  let scheduledIntervalSeconds: number | null = null;
  let guaranteedRpoSeconds: number | null = null;
  let rpoTargetSeconds = RPO_TARGET_SECONDS;
  let rpoGuaranteeStatus: RpoGuaranteeStatus | null = null;
  let remoteOffsiteStatus: RemoteOffsiteStatus | null = null;

  if (!status) {
    const msg = statusReadError ?? "备份状态文件缺失或不可读";
    checks.push({
      id: "status_file",
      label: "备份状态文件",
      severity: "critical",
      message: msg,
    });
    pushAlert("BACKUP_STATUS_MISSING", "critical", msg);
  } else {
    lastStatus =
      status.lastStatus === "ok" || status.lastStatus === "failed" ? status.lastStatus : "failed";
    lastBackupId = typeof status.lastBackupId === "string" ? status.lastBackupId : null;
    lastSuccessAt = typeof status.lastSuccessAt === "string" ? status.lastSuccessAt : null;
    scheduledIntervalSeconds =
      typeof status.scheduledIntervalSeconds === "number" && status.scheduledIntervalSeconds > 0
        ? Math.round(status.scheduledIntervalSeconds)
        : null;
    guaranteedRpoSeconds =
      typeof status.guaranteedRpoSeconds === "number" && status.guaranteedRpoSeconds > 0
        ? Math.round(status.guaranteedRpoSeconds)
        : null;
    rpoTargetSeconds =
      typeof status.rpoTargetSeconds === "number" && status.rpoTargetSeconds > 0
        ? Math.round(status.rpoTargetSeconds)
        : RPO_TARGET_SECONDS;
    rpoGuaranteeStatus =
      status.rpoGuaranteeStatus === "meets_target" ||
      status.rpoGuaranteeStatus === "exceeds_target_without_wal" ||
      status.rpoGuaranteeStatus === "unscheduled"
        ? status.rpoGuaranteeStatus
        : null;

    if (!lastSuccessAt) {
      const msg = "备份状态显示从未成功完成过一次备份";
      checks.push({
        id: "last_status",
        label: "最近备份状态",
        severity: "critical",
        message: msg,
        detail: { lastStatus, lastError: status.lastError ?? null },
      });
      pushAlert("BACKUP_NEVER_SUCCEEDED", "critical", msg);
    } else if (lastStatus === "failed") {
      const errDetail = status.lastError ? `：${status.lastError}` : "";
      const msg = `最近一次备份执行失败${errDetail}`;
      checks.push({
        id: "last_status",
        label: "最近备份状态",
        severity: "critical",
        message: msg,
        detail: { lastAttemptAt: status.lastAttemptAt ?? null, lastSuccessAt },
      });
      pushAlert("BACKUP_LAST_RUN_FAILED", "critical", msg);
    } else {
      checks.push({
        id: "last_status",
        label: "最近备份状态",
        severity: "ok",
        message: `最近一次备份执行成功（${lastBackupId ?? "unknown"}）`,
        detail: { lastSuccessAt, lastAttemptAt: status.lastAttemptAt ?? null },
      });
    }
  }

  // ② 备份过期检查（now - lastSuccessAt > interval * 1.5；未配间隔默认按 24h * 1.5）
  const baseIntervalSeconds = scheduledIntervalSeconds ?? DEFAULT_UNSCHEDULED_STALE_BASE_SECONDS;
  const staleThresholdSeconds = Math.round(baseIntervalSeconds * STALE_MULTIPLIER);
  let backupAgeSeconds: number | null = null;

  if (lastSuccessAt) {
    const parsedSuccessMs = Date.parse(lastSuccessAt);
    if (!Number.isFinite(parsedSuccessMs)) {
      const msg = `lastSuccessAt 时间戳格式非法: ${lastSuccessAt}`;
      checks.push({
        id: "freshness",
        label: "备份新鲜度",
        severity: "critical",
        message: msg,
      });
      pushAlert("BACKUP_TIMESTAMP_INVALID", "critical", msg);
    } else {
      backupAgeSeconds = Math.max(0, Math.round((nowMs - parsedSuccessMs) / 1000));
      if (backupAgeSeconds > staleThresholdSeconds) {
        const msg = `备份已过期：距上次成功已 ${backupAgeSeconds} 秒（阈值 ${staleThresholdSeconds} 秒 = ${baseIntervalSeconds}s × ${STALE_MULTIPLIER}）`;
        checks.push({
          id: "freshness",
          label: "备份新鲜度",
          severity: "critical",
          message: msg,
          detail: { backupAgeSeconds, staleThresholdSeconds, baseIntervalSeconds },
        });
        pushAlert("BACKUP_STALE", "critical", msg);
      } else {
        checks.push({
          id: "freshness",
          label: "备份新鲜度",
          severity: "ok",
          message: `备份样本年龄 ${backupAgeSeconds} 秒（警戒阈值 ${staleThresholdSeconds} 秒；注意样本年龄不等同于持续 RPO）`,
          detail: { backupAgeSeconds, staleThresholdSeconds },
        });
      }
    }
  }

  // ③ 磁盘使用率检查（≥80% warning，≥90% critical）
  const diskUsedPercent =
    options.diskUsedPercent !== undefined
      ? options.diskUsedPercent
      : backupDir
        ? detectDiskUsedPercent(backupDir)
        : typeof status?.diskUsedPercent === "number"
          ? status.diskUsedPercent
          : null;

  if (diskUsedPercent === null || !Number.isFinite(diskUsedPercent)) {
    checks.push({
      id: "disk_usage",
      label: "备份磁盘使用率",
      severity: "info",
      message: "未能探测备份目录磁盘使用率，请传入 --backup-dir 或核查文件系统挂载",
    });
  } else if (diskUsedPercent >= DISK_CRITICAL_THRESHOLD_PERCENT) {
    const msg = `备份磁盘使用率高危：${diskUsedPercent}%（≥ ${DISK_CRITICAL_THRESHOLD_PERCENT}%）`;
    checks.push({
      id: "disk_usage",
      label: "备份磁盘使用率",
      severity: "critical",
      message: msg,
      detail: { diskUsedPercent },
    });
    pushAlert("DISK_CRITICAL", "critical", msg);
  } else if (diskUsedPercent >= DISK_WARNING_THRESHOLD_PERCENT) {
    const msg = `备份磁盘使用率偏高：${diskUsedPercent}%（≥ ${DISK_WARNING_THRESHOLD_PERCENT}%）`;
    checks.push({
      id: "disk_usage",
      label: "备份磁盘使用率",
      severity: "warning",
      message: msg,
      detail: { diskUsedPercent },
    });
    pushAlert("DISK_WARNING", "warning", msg);
  } else {
    checks.push({
      id: "disk_usage",
      label: "备份磁盘使用率",
      severity: "ok",
      message: `磁盘使用率正常：${diskUsedPercent}%`,
      detail: { diskUsedPercent },
    });
  }

  // ④ 异机备份状态检查
  if (status) {
    const remote = status.remoteOffsite;
    const rawStatus = remote?.status;
    remoteOffsiteStatus =
      rawStatus === "synced" || rawStatus === "failed" || rawStatus === "pending_unconfigured"
        ? rawStatus
        : "pending_unconfigured";

    if (remoteOffsiteStatus === "failed") {
      const msg = `异机备份同步失败或目标配置被拒绝（${remote?.targetLabel ?? "unknown"}）`;
      checks.push({
        id: "remote_offsite",
        label: "异机备份状态",
        severity: "warning",
        message: msg,
        detail: { configured: Boolean(remote?.configured), targetLabel: remote?.targetLabel ?? null },
      });
      pushAlert("OFFSITE_SYNC_FAILED", "warning", msg);
    } else if (remoteOffsiteStatus === "pending_unconfigured") {
      const msg = "异机备份待授权配置（pending_unconfigured），当前仅本地加密留存，未冒充异机通过";
      checks.push({
        id: "remote_offsite",
        label: "异机备份状态",
        severity: "info",
        message: msg,
        detail: { configured: Boolean(remote?.configured), targetLabel: remote?.targetLabel ?? null },
      });
      pushAlert("OFFSITE_PENDING_UNCONFIGURED", "info", msg);
    } else {
      // 纵深校验：即使状态文件里写了 synced，若 targetLabel 非远程协议也降级告警
      const targetCheck = validateRemoteTarget(remote?.targetLabel);
      if (!remote?.configured || !targetCheck.isRemote) {
        remoteOffsiteStatus = "failed";
        const msg = `异机备份目标校验异常：状态为 synced 但目标不是有效远程协议（${remote?.targetLabel ?? "empty"}）`;
        checks.push({
          id: "remote_offsite",
          label: "异机备份状态",
          severity: "warning",
          message: msg,
        });
        pushAlert("OFFSITE_INVALID_TARGET", "warning", msg);
      } else {
        checks.push({
          id: "remote_offsite",
          label: "异机备份状态",
          severity: "ok",
          message: `异机备份已同步（${targetCheck.targetLabel}）`,
          detail: { targetLabel: targetCheck.targetLabel },
        });
      }
    }

    // ⑤ RPO 保障口径提示（不误报为故障阻断，仅诚实提示）
    if (rpoGuaranteeStatus === "exceeds_target_without_wal") {
      const msg =
        typeof status.rpoExplanation === "string" && status.rpoExplanation.trim()
          ? status.rpoExplanation.trim()
          : `无持续 WAL 归档，实际可保证 RPO 等于计划间隔（${scheduledIntervalSeconds ?? "unknown"} 秒），超出 ${rpoTargetSeconds} 秒目标`;
      checks.push({
        id: "rpo_guarantee",
        label: "持续 RPO 保障口径",
        severity: "info",
        message: msg,
        detail: { guaranteedRpoSeconds, rpoTargetSeconds, walArchivingEnabled: Boolean(status.walArchivingEnabled) },
      });
      pushAlert("RPO_EXCEEDS_TARGET_WITHOUT_WAL", "info", msg);
    } else if (rpoGuaranteeStatus === "unscheduled") {
      const msg =
        typeof status.rpoExplanation === "string" && status.rpoExplanation.trim()
          ? status.rpoExplanation.trim()
          : "未配置持续 WAL 归档与计划备份间隔，无法保证持续 RPO";
      checks.push({
        id: "rpo_guarantee",
        label: "持续 RPO 保障口径",
        severity: "info",
        message: msg,
      });
      pushAlert("RPO_UNSCHEDULED", "info", msg);
    } else if (rpoGuaranteeStatus === "meets_target") {
      checks.push({
        id: "rpo_guarantee",
        label: "持续 RPO 保障口径",
        severity: "ok",
        message: `已满足目标 RPO 配置（${guaranteedRpoSeconds ?? rpoTargetSeconds} 秒 ≤ ${rpoTargetSeconds} 秒）`,
      });
    }
  }

  let overallSeverity: HealthSeverity = "ok";
  for (const item of checks) {
    if (severityRank(item.severity) > severityRank(overallSeverity)) {
      overallSeverity = item.severity;
    }
  }

  const criticalCount = alerts.filter((a) => a.severity === "critical").length;
  const warningCount = alerts.filter((a) => a.severity === "warning").length;
  const infoCount = alerts.filter((a) => a.severity === "info").length;
  const exitCode: 0 | 2 = criticalCount > 0 ? 2 : 0;

  return {
    checkedAt,
    statusFile,
    backupDir,
    overallSeverity,
    ok: exitCode === 0,
    exitCode,
    checks,
    alerts,
    summary: {
      lastStatus,
      lastBackupId,
      lastSuccessAt,
      backupAgeSeconds,
      scheduledIntervalSeconds,
      staleThresholdSeconds,
      guaranteedRpoSeconds,
      rpoTargetSeconds,
      rpoGuaranteeStatus,
      diskUsedPercent,
      remoteOffsiteStatus,
      criticalCount,
      warningCount,
      infoCount,
    },
  };
}

function getArg(name: string): string | undefined {
  const prefix = `${name}=`;
  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === name && i + 1 < process.argv.length) {
      return process.argv[i + 1];
    }
    if (arg?.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectExecution) {
  const statusFile = getArg("--status-file") ?? process.env.BACKUP_STATUS_FILE;
  const backupDir = getArg("--backup-dir") ?? process.env.BACKUP_DESTINATION;
  const nowArg = getArg("--now");
  const diskArg = getArg("--disk-used-percent");
  const diskUsedPercent =
    diskArg !== undefined && Number.isFinite(Number(diskArg)) ? Number(diskArg) : undefined;

  const report = checkBackupHealth({
    statusFile,
    backupDir,
    now: nowArg,
    diskUsedPercent,
  });

  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.exitCode;
}
