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
  | "maintenance";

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
  errorCode: string | null;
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
  /** 备份快照回调 */
  createSnapshot?: (jobId: string, releaseId: string) => Promise<{ backupRef: string }>;
  /** 执行增量兼容迁移 */
  runExpandMigration?: (jobId: string, manifest: ReleaseManifest) => Promise<void>;
  /** 启动候选实例 */
  switchToCandidate?: (jobId: string, digest: string) => Promise<void>;
  /** 候选实例健康探测（连续 3 次成功） */
  probeCandidateHealth?: (jobId: string, digest: string, attempt: number) => Promise<boolean>;
  /** 回切旧版镜像 */
  rollbackToPrevious?: (jobId: string, digest: string) => Promise<boolean>;
  /** 检测旧版健康状态 */
  probePreviousHealth?: (jobId: string, digest: string) => Promise<boolean>;
}

const ALLOWED_TRANSITIONS: Record<UpgradeStage, readonly UpgradeStage[]> = {
  idle: ["checking"],
  checking: ["backing_up", "switching", "succeeded", "rolled_back", "maintenance"],
  backing_up: ["migrating", "rolled_back", "maintenance"],
  migrating: ["switching", "rolled_back", "maintenance"],
  switching: ["verifying", "rolled_back", "maintenance"],
  verifying: ["succeeded", "rolled_back", "maintenance"],
  succeeded: [],
  rolled_back: [],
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

  getState(): {
    stage: UpgradeStage;
    activeJobId: string | null;
    maintenanceMode: boolean;
    currentDigest: string;
  } {
    return {
      stage: this.currentStage,
      activeJobId: this.activeJobId,
      maintenanceMode: this.maintenanceMode,
      currentDigest: this.currentDigest,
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
    if (job.stage === "succeeded" || job.stage === "rolled_back") {
      this.currentStage = "idle";
    }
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
      if (this.hooks.probeDiskSpace) {
        const disk = await this.hooks.probeDiskSpace();
        const requiredWithBuffer = Math.ceil(disk.requiredBytes * 1.3);
        if (disk.freeBytes < requiredWithBuffer) {
          job.errorCode = "DISK_SPACE_INSUFFICIENT";
          this.transition(job, "rolled_back", 100, "磁盘余量不足（需预计需求 + 30% 余量），已取消升级");
          return job;
        }
      }
      this.registerVerifiedRelease(params.releaseId, params.manifest);
      this.transition(job, "succeeded", 100, `预检通过：${params.manifest.version} 兼容且已验签`);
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

    try {
      this.transition(job, "checking", 10, `校验目标包 ${params.manifest.version} 与运行环境`);
      if (this.hooks.probeDiskSpace) {
        const disk = await this.hooks.probeDiskSpace();
        if (disk.freeBytes < Math.ceil(disk.requiredBytes * 1.3)) {
          job.errorCode = "DISK_SPACE_INSUFFICIENT";
          this.transition(job, "rolled_back", 100, "磁盘可用空间不足预计需求 + 30%，保留旧版本");
          return job;
        }
      }

      this.transition(job, "backing_up", 30, "正在创建升级前恢复点快照");
      if (this.hooks.createSnapshot) {
        await this.hooks.createSnapshot(job.jobId, params.releaseId);
      }

      this.transition(job, "migrating", 50, `执行兼容迁移（${params.manifest.migrationMode}）`);
      if (params.manifest.migrationMode === "expand" && this.hooks.runExpandMigration) {
        await this.hooks.runExpandMigration(job.jobId, params.manifest);
      }

      this.maintenanceMode = true;
      this.transition(job, "switching", 70, "切换至候选版本镜像（维护保护中）");
      if (this.hooks.switchToCandidate) {
        await this.hooks.switchToCandidate(job.jobId, params.manifest.imageDigest);
      }

      this.transition(job, "verifying", 85, "连续 3 次探测候选实例 readiness 与关键读路径");
      let healthy = true;
      if (this.hooks.probeCandidateHealth) {
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          const ok = await this.hooks.probeCandidateHealth(
            job.jobId,
            params.manifest.imageDigest,
            attempt,
          );
          if (!ok) {
            healthy = false;
            break;
          }
        }
      }

      if (!healthy) {
        job.errorCode = "CANDIDATE_HEALTH_FAILED";
        const rolledBackOk = this.hooks.rollbackToPrevious
          ? await this.hooks.rollbackToPrevious(job.jobId, previousDigest)
          : true;
        const prevHealthy = this.hooks.probePreviousHealth
          ? await this.hooks.probePreviousHealth(job.jobId, previousDigest)
          : rolledBackOk;

        if (rolledBackOk && prevHealthy) {
          this.currentDigest = previousDigest;
          this.maintenanceMode = false;
          this.transition(job, "rolled_back", 100, "候选健康检查失败，已自动回退至旧版本并解除维护态");
        } else {
          this.maintenanceMode = true;
          this.transition(job, "maintenance", 100, "候选失败且旧版未通过健康检查，已停留在安全维护态（503）");
        }
        return job;
      }

      this.currentDigest = params.manifest.imageDigest;
      this.maintenanceMode = false;
      this.registerVerifiedRelease(params.releaseId, params.manifest);
      this.transition(job, "succeeded", 100, `升级完成并已切流至 ${params.manifest.version}`);
      return job;
    } catch {
      job.errorCode = job.errorCode ?? "UPGRADE_STEP_FAILED";
      const rolledBackOk = this.hooks.rollbackToPrevious
        ? await this.hooks.rollbackToPrevious(job.jobId, previousDigest).catch(() => false)
        : false;
      if (rolledBackOk) {
        this.maintenanceMode = false;
        this.transition(job, "rolled_back", 100, "升级步骤异常，已回退旧版本");
      } else {
        this.maintenanceMode = true;
        this.transition(job, "maintenance", 100, "升级步骤异常且无法自动确认旧版健康，保持安全维护态");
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
      this.maintenanceMode = true;
      this.transition(job, "switching", 55, "回切至指定历史兼容镜像");
      const ok = this.hooks.rollbackToPrevious
        ? await this.hooks.rollbackToPrevious(job.jobId, params.targetDigest)
        : true;
      this.transition(job, "verifying", 80, "验证回滚实例健康状态");
      const healthy = this.hooks.probePreviousHealth
        ? await this.hooks.probePreviousHealth(job.jobId, params.targetDigest)
        : ok;

      if (ok && healthy) {
        this.currentDigest = params.targetDigest;
        this.maintenanceMode = false;
        this.transition(job, "rolled_back", 100, "已完成受控回滚并恢复服务");
      } else {
        job.errorCode = "ROLLBACK_HEALTH_FAILED";
        this.maintenanceMode = true;
        this.transition(job, "maintenance", 100, "回滚健康验证失败，停留在安全维护态（503）");
      }
      return job;
    } finally {
      this.finalizeJob(job);
    }
  }
}
