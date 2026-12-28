import type { Pool } from "pg";
import { logger } from "../../lib/logger";
import {
  computeErasureSubjectHash,
  executeUserErasure,
  processDueDeletions,
} from "../../modules/privacy/erasure";
import {
  buildAndStoreExportJob,
  cleanupExpiredExports,
} from "../../modules/privacy/export";
import { getEventKindsForConsumer } from "./event-map";
import type { RegisteredConsumer, WorkerRuntimeDeps } from "./types";

export interface PrivacyTickResult {
  skippedLocked?: boolean;
  exportsBuilt: number;
  exportsFailed: number;
  exportsCleaned: number;
  deletionsExecuted: number;
}

/**
 * 定时隐私工单调度器（并发安全）：
 * 1. 自动执行 queued 异步导出工单（加密 JSON，设 24h 有效期并通知用户）；
 * 2. 自动清理超过 24h 的导出文件与对象键；
 * 3. 自动执行 7 日冷静期到期的注销工单（匿名化、跳候补、写不可变 erasure_receipts）。
 */
export async function runPrivacySchedulerTick(
  pool: Pool,
  options: { now?: Date; exportBatchSize?: number } = {},
): Promise<PrivacyTickResult> {
  const lockClient = await pool.connect();
  let acquired = false;
  try {
    const lockRes = await lockClient.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('openforum:privacy_scheduler')) AS locked`,
    );
    acquired = Boolean(lockRes.rows[0]?.locked);
    if (!acquired) {
      return {
        skippedLocked: true,
        exportsBuilt: 0,
        exportsFailed: 0,
        exportsCleaned: 0,
        deletionsExecuted: 0,
      };
    }

    const now = options.now ?? new Date();
    const batchSize = Math.max(1, Math.min(20, options.exportBatchSize ?? 10));

    // 1. 待处理导出工单
    const queuedExports = await pool.query<{ id: string }>(
      `SELECT "id"::text
       FROM "privacy_jobs"
       WHERE "kind" = 'export' AND "status" = 'queued'
       ORDER BY "created_at" ASC, "id" ASC
       LIMIT $1`,
      [batchSize],
    );

    let exportsBuilt = 0;
    let exportsFailed = 0;
    for (const row of queuedExports.rows) {
      try {
        await buildAndStoreExportJob(row.id, now);
        exportsBuilt += 1;
      } catch (err) {
        exportsFailed += 1;
        logger.error("privacy.export_failed", { jobId: row.id, error: err });
      }
    }

    // 2. 清理过期导出
    const exportsCleaned = await cleanupExpiredExports(now);

    // 3. 执行冷静期到期注销
    const deletions = await processDueDeletions(now);

    return {
      exportsBuilt,
      exportsFailed,
      exportsCleaned,
      deletionsExecuted: deletions.filter((d) => !d.alreadyErased).length,
    };
  } finally {
    if (acquired) {
      await lockClient
        .query(`SELECT pg_advisory_unlock(hashtext('openforum:privacy_scheduler'))`)
        .catch(() => {});
    }
    lockClient.release();
  }
}

/**
 * 构造真实 privacy outbox 消费者。
 */
export function createPrivacyConsumer(deps: WorkerRuntimeDeps): RegisteredConsumer {
  const eventKinds = getEventKindsForConsumer("privacy");
  return {
    name: "privacy",
    eventKinds,
    handler: async ({ event }) => {
      const now = deps.now ? deps.now() : new Date();

      if (event.kind === "privacy.requested") {
        const jobId =
          typeof event.payload.jobId === "string"
            ? event.payload.jobId
            : event.aggregateId;
        if (!/^[1-9][0-9]*$/.test(jobId)) return;

        const res = await deps.pool.query<{
          id: string;
          user_id: string;
          kind: string;
          status: string;
          due_at: Date | null;
        }>(
          `SELECT "id"::text, "user_id"::text, "kind", "status", "due_at"
           FROM "privacy_jobs"
           WHERE "id" = $1 LIMIT 1`,
          [jobId],
        );
        const job = res.rows[0];
        if (!job) return;

        if (job.kind === "export" && job.status === "queued") {
          await buildAndStoreExportJob(job.id, now);
          return;
        }
        if (
          job.kind === "delete" &&
          (job.status === "queued" || job.status === "processing") &&
          job.due_at &&
          job.due_at.getTime() <= now.getTime()
        ) {
          await executeUserErasure(job.user_id, { now, storage: deps.storage });
        }
        return;
      }

      if (event.kind === "privacy.erased") {
        const userId =
          typeof event.payload.userId === "string"
            ? event.payload.userId
            : event.aggregateId;
        if (!/^[1-9][0-9]*$/.test(userId)) return;

        const subjectHash = computeErasureSubjectHash(userId);
        const receipt = await deps.pool.query(
          `SELECT 1 FROM "erasure_receipts" WHERE "subject_hash" = $1 LIMIT 1`,
          [subjectHash],
        );
        if (receipt.rowCount && receipt.rowCount > 0) {
          // 幂等清理可能残留的会话
          await deps.pool.query(
            `DELETE FROM "user_sessions" WHERE "user_id" = $1`,
            [userId],
          );
          await deps.pool.query(
            `DELETE FROM "notifications" WHERE "recipient_id" = $1`,
            [userId],
          );
        }
      }
    },
  };
}
