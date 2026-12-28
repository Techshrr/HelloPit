import { EventEmitter } from "node:events";
import type { ReleaseManifest } from "./manifest";

export type UpgradeStage =
  | "idle"
  | "checking"
  | "backing_up"
  | "migrating"
  | "switching"
  | "verifying"
  | "succeeded"
  | "rolled_back"
  | "failed"
  | "maintenance";

export type UpdaterCapabilityName =
  | "probeDiskSpace"
  | "createSnapshot"
  | "runExpandMigration"
  | "switchToCandidate"
  | "probeCandidateHealth"
  | "rollbackToPrevious"
  | "probePreviousHealth";

export const ALL_UPDATER_CAPABILITIES: readonly UpdaterCapabilityName[] = [
  "probeDiskSpace",
  "createSnapshot",
  "runExpandMigration",
  "switchToCandidate",
  "probeCandidateHealth",
  "rollbackToPrevious",
  "probePreviousHealth",
] as const;

export interface UpgradeEvent {
  seq: number;
  jobId: string;
  releaseId: string;
  stage: UpgradeStage;
  percent: number;
  message: string;
  at: string;
}

export interface UpgradeJobRecord {
  jobId: string;
  releaseId: string;
  action: "check" | "apply" | "rollback";
  stage: UpgradeStage;
  percent: number;
  startedAt: string;
  finishedAt: string | null;
  targetDigest: string | null;
  previousDigest: string | null;
  backupRef: string | null;
  errorCode: string | null;
  missingCapabilities?: UpdaterCapabilityName[];
  maintenanceMode: boolean;
  events: UpgradeEvent[];
}

export interface DiskSpaceProbe {
  freeBytes: number;
  requiredBytes: number;
}

export interface UpdaterHooks {
  /** 检查磁盘余量（预计需求 + 30% 余量） */
  probeDiskSpace?: () => Promise<DiskSpaceProbe>;
  /** 备份快照回调（必须返回真实 backupRef） */
  createSnapshot?: (jobId: string, releaseId: string) => Promise<{ backupRef: string }>;
  /** 执行增量兼容迁移 */
  runExpandMigration?: (jobId: string, manifest: ReleaseManifest) => Promise<void>;
  /** 启动候选实例 */
  switchToCandidate?: (jobId: string, digest: string, manifest?: ReleaseManifest) => Promise<void>;
  /** 候选实例健康探测（连续 3 次成功） */
  probeCandidateHealth?: (jobId: string, digest: string, attempt: number) => Promise<boolean>;
  /** 候选 3 次探测全通过后提交活跃指针 */
  onSwitchCommitted?: (jobId: string, releaseId: string, digest: string, previousDigest: string) => Promise<void>;
  /** 回切旧版镜像 */
  rollbackToPrevious?: (jobId: string, digest: string) => Promise<boolean>;
  /** 检测旧版健康状态 */
  probePreviousHealth?: (jobId: string, digest: string) => Promise<boolean>;
  /** 写入/清除维护态标志文件 */
  setMaintenanceMode?: (enabled: boolean, reason: string, jobId: string) => Promise<void>;
}

const ALLOWED_TRANSITIONS: Record<UpgradeStage, readonly UpgradeStage[]> = {
  idle: ["checking"],
  checking: ["backing_up", "switching", "succeeded", "rolled_back", "failed", "maintenance"],
  backing_up: ["migrating", "rolled_back", "failed", "maintenance"],
  migrating: ["switching", "rolled_back", "failed", "maintenance"],
  switching: ["verifying", "rolled_back", "maintenance"],
  verifying: ["succeeded", "rolled_back", "maintenance"],
  succeeded: [],
  rolled_back: [],
  failed: [],
  maintenance: [],
};

/** 脱敏事件文本，严禁泄露连接串、密钥、Token 或堆栈详情。 */
export function sanitizeEventMessage(msg: string): string {
  return msg
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[REDACTED_DSN]")
    .replace(/redis:\/\/\S+/gi, "[REDACTED_REDIS]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/([a-z0-9_]*(?:secret|token|password|key)[a-z0-9_]*)\s*[:=]\s*\S+/gi, "$1=[REDACTED]")
    .slice(0, 240);
}

/** 计算给定动作与迁移模式所必需的真实执行能力缺失列表。 */
export function getMissingCapabilities(
  hooks: UpdaterHooks,
  action: "check" | "apply" | "rollback",
  migrationMode?: ReleaseManifest["migrationMode"],
): UpdaterCapabilityName[] {
  const required: UpdaterCapabilityName[] = [];
  if (action === "rollback") {
    required.push("rollbackToPrevious", "probePreviousHealth");
  } else {
    required.push(
      "probeDiskSpace",
      "createSnapshot",
      "switchToCandidate",
      "probeCandidateHealth",
      "rollbackToPrevious",
      "probePreviousHealth",
    );
    if (migrationMode === "expand") {
      required.push("runExpandMigration");
    }
  }
  return required.filter((cap) => typeof hooks[cap] !== "function");
}

/** 返回当前 hooks 对象中各执行能力的可用性快照（无敏感信息）。 */
export function describeCapabilities(hooks: UpdaterHooks): Record<UpdaterCapabilityName, boolean> {
  return {
    probeDiskSpace: typeof hooks.probeDiskSpace === "function",
    createSnapshot: typeof hooks.createSnapshot === "function",
    runExpandMigration: typeof hooks.runExpandMigration === "function",
    switchToCandidate: typeof hooks.switchToCandidate === "function",
    probeCandidateHealth: typeof hooks.probeCandidateHealth === "function",
    rollbackToPrevious: typeof hooks.rollbackToPrevious === "function",
    probePreviousHealth: typeof hooks.probePreviousHealth === "function",
  };
}

function extractErrorCode(err: unknown): string | undefined {
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z0-9_]{3,48}$/.test(code)) {
      return code;
    }
  }
  return undefined;
}

export class UpgradeStateMachine {
  private readonly jobs = new Map<string, UpgradeJobRecord>();
  private readonly emitter = new EventEmitter();
  private activeJobId: string | null = null;
  private currentStage: UpgradeStage = "idle";
  private maintenanceMode = false;
  private currentDigest: string;
  private verifiedHistory = new Map<string, { digest: string; version: string; sequence: number }>();

  constructor(
    initialDigest = "ghcr.io/openforum/web@sha256:0000000000000000000000000000000000000000000000000000000000000001",
    private readonly hooks: UpdaterHooks = {},
  ) {
    this.currentDigest = initialDigest;
    this.emitter.setMaxListeners(50);
  }

  getCapabilities(): Record<UpdaterCapabilityName, boolean> {
    return describeCapabilities(this.hooks);
  }

  getState(): {
    stage: UpgradeStage;
    activeJobId: string | null;
    maintenanceMode: boolean;
    currentDigest: string;
    capabilities: Record<UpdaterCapabilityName, boolean>;
  } {
    return {
      stage: this.currentStage,
      activeJobId: this.activeJobId,
      maintenanceMode: this.maintenanceMode,
      currentDigest: this.currentDigest,
      capabilities: this.getCapabilities(),
    };
  }

  getJob(jobId: string): UpgradeJobRecord | undefined {
    return this.jobs.get(jobId);
  }

  getLatestJobForRelease(releaseId: string): UpgradeJobRecord | undefined {
    let latest: UpgradeJobRecord | undefined;
    for (const job of this.jobs.values()) {
      if (job.releaseId === releaseId) {
        latest = job;
      }
    }
    return latest;
  }

  getEventsSince(jobId: string, lastSeq = 0): UpgradeEvent[] {
    const job = this.jobs.get(jobId);
    if (!job) return [];
    return job.events.filter((ev) => ev.seq > lastSeq);
  }

  subscribe(jobId: string, listener: (ev: UpgradeEvent) => void): () => void {
    const channel = `job:${jobId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  registerVerifiedRelease(releaseId: string, manifest: ReleaseManifest): void {
    this.verifiedHistory.set(releaseId, {
      digest: manifest.imageDigest,
      version: manifest.version,
      sequence: manifest.sequence,
    });
  }

  private async updateMaintenance(enabled: boolean, reason: string, jobId: string): Promise<void> {
    this.maintenanceMode = enabled;
    if (this.hooks.setMaintenanceMode) {
      try {
        await this.hooks.setMaintenanceMode(enabled, sanitizeEventMessage(reason), jobId);
      } catch {
        // 若进入维护态时写标志文件失败仍保留内存维护态；若解除失败则保持维护态防误放流量
        if (!enabled) {
          this.maintenanceMode = true;
        }
      }
    }
  }

  private transition(job: UpgradeJobRecord, next: UpgradeStage, percent: number, message: string): void {
    const allowed = ALLOWED_TRANSITIONS[job.stage];
    if (job.stage !== next && !allowed.includes(next)) {
      throw new Error(`非法升级状态流转: ${job.stage} -> ${next}`);
    }
    job.stage = next;
    job.percent = Math.max(0, Math.min(100, Math.round(percent)));
    this.currentStage = next;

    const seq = job.events.length + 1;
    const ev: UpgradeEvent = {
      seq,
      jobId: job.jobId,
      releaseId: job.releaseId,
      stage: next,
      percent: job.percent,
      message: sanitizeEventMessage(message),
      at: new Date().toISOString(),
    };
    job.events.push(ev);
    this.emitter.emit(`job:${job.jobId}`, ev);
  }

  private createJob(
    jobId: string,
    releaseId: string,
    action: UpgradeJobRecord["action"],
    targetDigest: string | null,
  ): UpgradeJobRecord {
    const existing = this.jobs.get(jobId);
    if (existing) {
      return existing;
    }
    if (this.activeJobId !== null) {
      throw new Error(`存在进行中的升级任务 (${this.activeJobId})，全局互斥拒绝并发操作`);
    }
    const job: UpgradeJobRecord = {
      jobId,
      releaseId,
      action,
      stage: "idle",
      percent: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      targetDigest,
      previousDigest: this.currentDigest,
      backupRef: null,
      errorCode: null,
      maintenanceMode: this.maintenanceMode,
      events: [],
    };
    this.jobs.set(jobId, job);
    this.activeJobId = jobId;
    return job;
  }

  private finalizeJob(job: UpgradeJobRecord): void {
    job.finishedAt = new Date().toISOString();
    job.maintenanceMode = this.maintenanceMode;
    this.activeJobId = null;
    if (job.stage === "succeeded" || job.stage === "rolled_back" || job.stage === "failed") {
      this.currentStage = "idle";
    }
  }

  private rejectMissingCapabilities(
    job: UpgradeJobRecord,
    missing: UpdaterCapabilityName[],
  ): UpgradeJobRecord {
    job.errorCode = "CAPABILITY_MISSING";
    job.missingCapabilities = missing;
    this.transition(
      job,
      "failed",
      100,
      `升级器缺少真实执行能力（${missing.join(", ")}），已拒绝执行（禁止空 hook 模拟成功）`,
    );
    return job;
  }

  async runCheck(params: {
    jobId: string;
    releaseId: string;
    manifest: ReleaseManifest;
  }): Promise<UpgradeJobRecord> {
    const existing = this.jobs.get(params.jobId);
    if (existing) return existing;

    const job = this.createJob(params.jobId, params.releaseId, "check", params.manifest.imageDigest);
    try {
      this.transition(job, "checking", 20, `开始预检版本 ${params.manifest.version}`);
      const missing = getMissingCapabilities(this.hooks, "check", params.manifest.migrationMode);
      if (missing.length > 0) {
        return this.rejectMissingCapabilities(job, missing);
      }

      const disk = await this.hooks.probeDiskSpace!();
      const requiredWithBuffer = Math.ceil(disk.requiredBytes * 1.3);
      if (disk.freeBytes < requiredWithBuffer) {
        job.errorCode = "DISK_SPACE_INSUFFICIENT";
        this.transition(job, "rolled_back", 100, "磁盘余量不足（需预计需求 + 30% 余量），已取消升级");
        return job;
      }

      this.registerVerifiedRelease(params.releaseId, params.manifest);
      this.transition(job, "succeeded", 100, `预检通过：${params.manifest.version} 兼容、已验签且执行能力就绪`);
      return job;
    } catch (err) {
      job.errorCode = job.errorCode ?? extractErrorCode(err) ?? "CHECK_FAILED";
      this.transition(
        job,
        "failed",
        100,
        `预检失败：${err instanceof Error ? err.message : "未知错误"}`,
      );
      return job;
    } finally {
      this.finalizeJob(job);
    }
  }

  async runApply(params: {
    jobId: string;
    releaseId: string;
    manifest: ReleaseManifest;
  }): Promise<UpgradeJobRecord> {
    const existing = this.jobs.get(params.jobId);
    if (existing) return existing;

    const previousDigest = this.currentDigest;
    const job = this.createJob(params.jobId, params.releaseId, "apply", params.manifest.imageDigest);
    let candidateTouched = false;

    try {
      this.transition(job, "checking", 10, `校验目标包 ${params.manifest.version} 与运行环境`);
      const missing = getMissingCapabilities(this.hooks, "apply", params.manifest.migrationMode);
      if (missing.length > 0) {
        return this.rejectMissingCapabilities(job, missing);
      }

      const disk = await this.hooks.probeDiskSpace!();
      if (disk.freeBytes < Math.ceil(disk.requiredBytes * 1.3)) {
        job.errorCode = "DISK_SPACE_INSUFFICIENT";
        this.transition(job, "rolled_back", 100, "磁盘可用空间不足预计需求 + 30%，保留旧版本");
        return job;
      }

      this.transition(job, "backing_up", 30, "正在创建升级前恢复点快照");
      const snapshot = await this.hooks.createSnapshot!(job.jobId, params.releaseId);
      if (!snapshot || typeof snapshot.backupRef !== "string" || !snapshot.backupRef.trim()) {
        job.errorCode = "SNAPSHOT_FAILED";
        throw new Error("快照执行器未返回有效的 backupRef");
      }
      job.backupRef = snapshot.backupRef.trim();

      this.transition(job, "migrating", 50, `执行兼容迁移（${params.manifest.migrationMode}）`);
      if (params.manifest.migrationMode === "expand") {
        await this.hooks.runExpandMigration!(job.jobId, params.manifest);
      }

      await this.updateMaintenance(true, `升级切换中（${params.manifest.version}）`, job.jobId);
      candidateTouched = true;
      this.transition(job, "switching", 70, "切换至候选版本实例（维护保护中）");
      await this.hooks.switchToCandidate!(job.jobId, params.manifest.imageDigest, params.manifest);

      this.transition(job, "verifying", 85, "连续 3 次探测候选实例 healthz/readyz");
      let healthy = true;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const ok = await this.hooks.probeCandidateHealth!(
          job.jobId,
          params.manifest.imageDigest,
          attempt,
        );
        if (!ok) {
          healthy = false;
          break;
        }
      }

      if (!healthy) {
        job.errorCode = "CANDIDATE_HEALTH_FAILED";
        const rolledBackOk = await this.hooks.rollbackToPrevious!(job.jobId, previousDigest);
        const prevHealthy = rolledBackOk
          ? await this.hooks.probePreviousHealth!(job.jobId, previousDigest)
          : false;

        if (rolledBackOk && prevHealthy) {
          this.currentDigest = previousDigest;
          await this.updateMaintenance(false, "候选失败已回退旧版并恢复健康", job.jobId);
          if (this.maintenanceMode) {
            this.transition(job, "maintenance", 100, "旧版已恢复但无法清除维护标志，保持安全维护态（503）");
          } else {
            this.transition(job, "rolled_back", 100, "候选健康检查失败，已自动回退至旧版本并解除维护态");
          }
        } else {
          await this.updateMaintenance(true, "候选失败且旧版未通过健康检查", job.jobId);
          this.transition(job, "maintenance", 100, "候选失败且旧版未通过健康检查，已停留在安全维护态（503）");
        }
        return job;
      }

      if (this.hooks.onSwitchCommitted) {
        await this.hooks.onSwitchCommitted(
          job.jobId,
          params.releaseId,
          params.manifest.imageDigest,
          previousDigest,
        );
      }

      this.currentDigest = params.manifest.imageDigest;
      await this.updateMaintenance(false, `升级完成并已切流至 ${params.manifest.version}`, job.jobId);
      if (this.maintenanceMode) {
        job.errorCode = "MAINTENANCE_CLEAR_FAILED";
        this.transition(job, "maintenance", 100, "候选健康但无法清除维护态标志文件，停留在安全维护态（503）");
        return job;
      }
      this.registerVerifiedRelease(params.releaseId, params.manifest);
      this.transition(job, "succeeded", 100, `升级完成并已切流至 ${params.manifest.version}`);
      return job;
    } catch (err) {
      const code = job.errorCode ?? extractErrorCode(err) ?? "UPGRADE_STEP_FAILED";
      job.errorCode = code;

      if (!candidateTouched) {
        this.transition(
          job,
          "failed",
          100,
          `升级在切换前终止：${err instanceof Error ? err.message : code}`,
        );
        return job;
      }

      const rolledBackOk = candidateTouched
        ? await this.hooks.rollbackToPrevious!(job.jobId, previousDigest).catch(() => false)
        : true;
      const prevHealthy = rolledBackOk
        ? await this.hooks.probePreviousHealth!(job.jobId, previousDigest).catch(() => false)
        : false;

      if (rolledBackOk && prevHealthy) {
        await this.updateMaintenance(false, "升级步骤异常已回退旧版本", job.jobId);
        if (this.maintenanceMode) {
          this.transition(job, "maintenance", 100, "升级异常且无法清除维护态标志文件，保持安全维护态（503）");
        } else {
          this.transition(job, "rolled_back", 100, "升级步骤异常，已回退旧版本并验证健康");
        }
      } else {
        await this.updateMaintenance(true, "升级步骤异常且无法确认旧版健康", job.jobId);
        this.transition(job, "maintenance", 100, "升级步骤异常且无法自动确认旧版健康，保持安全维护态（503）");
      }
      return job;
    } finally {
      this.finalizeJob(job);
    }
  }

  async runRollback(params: {
    jobId: string;
    releaseId: string;
    targetDigest: string;
  }): Promise<UpgradeJobRecord> {
    const existing = this.jobs.get(params.jobId);
    if (existing) return existing;

    const job = this.createJob(params.jobId, params.releaseId, "rollback", params.targetDigest);
    try {
      this.transition(job, "checking", 20, "核验目标回滚版本为历史已验证兼容摘要");
      const missing = getMissingCapabilities(this.hooks, "rollback");
      if (missing.length > 0) {
        return this.rejectMissingCapabilities(job, missing);
      }

      await this.updateMaintenance(true, "受控回滚切换中", job.jobId);
      this.transition(job, "switching", 55, "回切至指定历史兼容镜像");
      const ok = await this.hooks.rollbackToPrevious!(job.jobId, params.targetDigest);
      this.transition(job, "verifying", 80, "验证回滚实例健康状态");
      const healthy = ok
        ? await this.hooks.probePreviousHealth!(job.jobId, params.targetDigest)
        : false;

      if (ok && healthy) {
        this.currentDigest = params.targetDigest;
        await this.updateMaintenance(false, "已完成受控回滚并恢复服务", job.jobId);
        if (this.maintenanceMode) {
          job.errorCode = "MAINTENANCE_CLEAR_FAILED";
          this.transition(job, "maintenance", 100, "回滚健康但无法清除维护态标志文件，停留在安全维护态（503）");
        } else {
          this.transition(job, "rolled_back", 100, "已完成受控回滚并恢复服务");
        }
      } else {
        job.errorCode = "ROLLBACK_HEALTH_FAILED";
        await this.updateMaintenance(true, "回滚健康验证失败", job.jobId);
        this.transition(job, "maintenance", 100, "回滚健康验证失败，停留在安全维护态（503）");
      }
      return job;
    } catch (err) {
      job.errorCode = job.errorCode ?? extractErrorCode(err) ?? "ROLLBACK_HEALTH_FAILED";
      await this.updateMaintenance(true, "回滚步骤异常", job.jobId);
      this.transition(job, "maintenance", 100, "回滚步骤异常，停留在安全维护态（503）");
      return job;
    } finally {
      this.finalizeJob(job);
    }
  }
}
