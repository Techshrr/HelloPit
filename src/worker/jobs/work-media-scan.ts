import { logger } from "../../lib/logger";
import { buildWorkVersionHref } from "../../lib/work-version-link";
import {
  LocalWorkMediaStorage,
  processQuarantinedWorkMedia,
  type WorkMediaStorage,
} from "../../modules/works/media-security";
import {
  createWorkMediaScannerFromEnv,
  type WorkMediaScanner,
} from "../../modules/works/scanner";
import { insertNotificationIdempotent } from "./notifications";
import { syncTopicToSearch } from "./search";
import type { RegisteredConsumer, WorkerRuntimeDeps } from "./types";

export interface WorkMediaScanConsumerOptions {
  scanner?: WorkMediaScanner;
  workMediaStorage?: WorkMediaStorage;
}

/**
 * 处理单个作品版本发布事件（work.version_published）：
 * 1. 同步关联主题搜索索引（严格回 PG 核验可见性）
 * 2. 将本版本关联的 feedback_releases 按收件人合并，写入幂等站内通知（绝不含任何原始体验输入）
 * 3. 自动尊重收件人的拉黑关系与作者回避规则
 */
async function handleWorkVersionPublished(
  deps: WorkerRuntimeDeps,
  payload: Record<string, unknown>,
  now: Date,
): Promise<void> {
  const workId = typeof payload.workId === "string" ? payload.workId : "";
  const versionId = typeof payload.versionId === "string" ? payload.versionId : "";
  const topicId = typeof payload.topicId === "string" ? payload.topicId : "";
  const versionLabel = typeof payload.versionLabel === "string" ? payload.versionLabel : "";

  if (!/^[1-9][0-9]*$/.test(workId) || !/^[1-9][0-9]*$/.test(versionId)) {
    logger.warn("worker.work_version_published.invalid_payload", { workId, versionId });
    return;
  }

  // 回 PG 复核该版本确实仍为已发布状态，避免撤回后重复发通知或误建索引
  const checkRes = await deps.pool.query<{
    work_id: string;
    topic_id: string;
    topic_title: string;
    topic_author_id: string;
    topic_status: string;
    work_display_status: string;
    version_label: string;
    review_state: string;
    published_at: Date | null;
  }>(
    `SELECT
       w."id"::text AS work_id,
       t."id"::text AS topic_id,
       t."title" AS topic_title,
       t."author_id"::text AS topic_author_id,
       t."status" AS topic_status,
       w."display_status" AS work_display_status,
       v."label" AS version_label,
       v."review_state",
       v."published_at"
     FROM "work_versions" v
     INNER JOIN "works" w ON w."id" = v."work_id"
     INNER JOIN "topics" t ON t."id" = w."topic_id"
     WHERE v."id" = $1 AND w."id" = $2`,
    [versionId, workId],
  );

  const verified = checkRes.rows[0];
  const syncTargetTopicId = verified?.topic_id || topicId;
  if (syncTargetTopicId && /^[1-9][0-9]*$/.test(syncTargetTopicId)) {
    await syncTopicToSearch(deps.pool, syncTargetTopicId, deps.search).catch((err) => {
      logger.warn("worker.work_version_published.search_sync_failed", {
        topicId: syncTargetTopicId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  if (
    !verified ||
    verified.review_state !== "approved" ||
    !verified.published_at ||
    verified.work_display_status !== "published" ||
    (verified.topic_status !== "published" && verified.topic_status !== "locked")
  ) {
    return;
  }

  // 查询本版本回应的所有建议反馈，并按反馈作者分组（合并同版本多项建议为 1 条站内提醒）
  const fbRes = await deps.pool.query<{
    feedback_id: string;
    comment_id: string;
    recipient_id: string;
    blocked_by_recipient: boolean;
  }>(
    `SELECT
       fr."feedback_id"::text AS feedback_id,
       c."id"::text AS comment_id,
       c."author_id"::text AS recipient_id,
       EXISTS (
         SELECT 1 FROM "blocks" b
         WHERE b."user_id" = c."author_id" AND b."blocked_id" = $2
       ) AS blocked_by_recipient
     FROM "feedback_releases" fr
     INNER JOIN "work_feedbacks" wf ON wf."id" = fr."feedback_id"
     INNER JOIN "comments" c ON c."id" = wf."comment_id"
     WHERE fr."work_version_id" = $1
       AND c."status" = 'published'`,
    [versionId, verified.topic_author_id],
  );

  const groupedByRecipient = new Map<string, number>();
  for (const row of fbRes.rows) {
    if (row.recipient_id === verified.topic_author_id) continue;
    if (row.blocked_by_recipient) continue;
    groupedByRecipient.set(row.recipient_id, (groupedByRecipient.get(row.recipient_id) ?? 0) + 1);
  }

  const label = verified.version_label || versionLabel;
  for (const [recipientId, count] of groupedByRecipient.entries()) {
    const excerpt =
      count > 1
        ? `作品新版本 ${label} 已发布，回应了你的 ${count} 条建议，欢迎前往复测反馈。`
        : `作品新版本 ${label} 已发布，回应了你的建议，欢迎前往复测反馈。`;

    await insertNotificationIdempotent(deps.pool, {
      recipientId,
      eventKey: `work:version_published:${verified.work_id}:${versionId}:u:${recipientId}`,
      kind: "reply",
      target: {
        topicId: verified.topic_id,
        actorId: verified.topic_author_id,
        title: verified.topic_title,
        excerpt,
        link: buildWorkVersionHref(verified.topic_id, { versionId }),
      },
      now,
    });
  }

  logger.info("worker.work_version_published.completed", {
    workId: verified.work_id,
    versionId,
    notifiedUsers: groupedByRecipient.size,
  });
}

/**
 * 创建作品媒体安全扫描与版本发布异步消费者（供主控在 worker/jobs/index.ts 中接入）。
 * 严禁使用任何测试替身在生产路径签发 clean/ready；未配置真实 clamd 时严格失败关闭。
 */
export function createWorkMediaScanConsumer(
  deps: WorkerRuntimeDeps,
  options: WorkMediaScanConsumerOptions = {},
): RegisteredConsumer {
  const scanner = options.scanner ?? createWorkMediaScannerFromEnv();
  const storage = options.workMediaStorage ?? new LocalWorkMediaStorage();

  return {
    name: "work_media",
    eventKinds: ["work_media.scan", "work.version_published"],
    handler: async ({ event }) => {
      const now = deps.now ? deps.now() : new Date();

      if (event.kind === "work_media.scan") {
        const assetId =
          typeof event.payload.assetId === "string"
            ? event.payload.assetId
            : event.aggregateId;
        if (!/^[1-9][0-9]*$/.test(assetId)) {
          logger.warn("worker.work_media_scan.invalid_asset_id", { eventId: event.id, assetId });
          return;
        }

        const outcome = await processQuarantinedWorkMedia({
          db: deps.pool,
          assetId,
          scanner,
          storage,
          now,
        });

        logger.info("worker.work_media_scan.processed", {
          eventId: event.id,
          assetId,
          status: outcome.status,
          failureCategory: outcome.failureCategory,
          retryable: outcome.retryable,
          nextRetryAt: outcome.nextRetryAt,
        });

        // 当扫描器暂不可用或病毒库过期时，抛出可重试错误以触发 outbox 退避重投（严禁静默当通过）
        if (outcome.status === "scan_unavailable" && outcome.retryable) {
          throw new Error(outcome.failureReason || "作品图片扫描服务暂时不可用，等待退避重试");
        }
        return;
      }

      if (event.kind === "work.version_published") {
        await handleWorkVersionPublished(deps, event.payload, now);
      }
    },
  };
}
