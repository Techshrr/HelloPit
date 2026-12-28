import type { Pool, PoolClient } from "pg";
import { logger } from "../lib/logger";
import { AUDIT_ONLY_EVENT_ALLOWLIST } from "./jobs/event-map";
import type { JobRegistry, OutboxEventRecord } from "./jobs/index";

export interface OutboxConsumerOptions {
  pool: Pool;
  registry: JobRegistry;
  /** 单批领取数量（固定默认 25，对齐 docs/02） */
  batchSize?: number;
  /** 租约时长（秒，默认 90，对齐 docs/02） */
  leaseSeconds?: number;
  /** 自动续租间隔（毫秒，默认 30_000） */
  renewIntervalMs?: number;
  /** 最大尝试次数，超出转 dead 死信 */
  maxAttempts?: number;
  /** 指数退避基数（秒） */
  baseBackoffSeconds?: number;
  /** 最大退避上限（秒） */
  maxBackoffSeconds?: number;
  /** 轮询间隔（毫秒） */
  pollIntervalMs?: number;
  /** 单个消费者执行超时（毫秒） */
  handlerTimeoutMs?: number;
  /** 只读审计白名单覆盖（默认使用 AUDIT_ONLY_EVENT_ALLOWLIST） */
  auditOnlyAllowlist?: ReadonlySet<string>;
  /** 注入随机函数以便测试确定性抖动 */
  random?: () => number;
}

export interface ProcessBatchResult {
  claimed: number;
  done: number;
  retried: number;
  dead: number;
  skippedDuplicateConsumers: number;
}

interface OutboxRow {
  id: string;
  event_key: string;
  kind: string;
  aggregate_id: string;
  revision: string | number;
  payload: Record<string, unknown> | null;
  attempts: number;
}

const CLAIM_SQL = `
WITH candidate AS (
  SELECT id
  FROM outbox
  WHERE (
    state IN ('pending', 'retry') AND next_at <= now()
  ) OR (
    state = 'leased' AND lease_until IS NOT NULL AND lease_until < now()
  )
  ORDER BY next_at ASC, id ASC
  LIMIT $1
  FOR UPDATE SKIP LOCKED
)
UPDATE outbox AS o
SET
  state = 'leased',
  lease_until = now() + ($2::integer * interval '1 second'),
  attempts = o.attempts + 1,
  updated_at = now()
FROM candidate
WHERE o.id = candidate.id
RETURNING o.id, o.event_key, o.kind, o.aggregate_id, o.revision, o.payload, o.attempts;
`;

const RENEW_LEASE_SQL = `
UPDATE outbox
SET lease_until = now() + ($2::integer * interval '1 second'), updated_at = now()
WHERE id = $1 AND state = 'leased';
`;

const MARK_DONE_SQL = `
UPDATE outbox
SET state = 'done', lease_until = NULL, updated_at = now()
WHERE id = $1 AND state = 'leased';
`;

const MARK_RETRY_SQL = `
UPDATE outbox
SET
  state = 'retry',
  lease_until = NULL,
  next_at = now() + ($2::integer * interval '1 second'),
  updated_at = now()
WHERE id = $1 AND state = 'leased';
`;

const MARK_DEAD_SQL = `
UPDATE outbox
SET state = 'dead', lease_until = NULL, updated_at = now()
WHERE id = $1 AND state = 'leased';
`;

const CHECK_DELIVERY_SQL = `
SELECT 1 AS ok FROM deliveries WHERE event_id = $1 AND consumer = $2 LIMIT 1;
`;

const RECORD_DELIVERY_SQL = `
INSERT INTO deliveries (event_id, consumer, finished_at)
VALUES ($1, $2, now())
ON CONFLICT (event_id, consumer) DO NOTHING;
`;

/** 计算指数退避 + 抖动（秒） */
export function computeBackoffSeconds(
  attempts: number,
  baseSeconds = 10,
  maxSeconds = 3600,
  randomFn: () => number = Math.random,
): number {
  const exp = Math.min(maxSeconds, baseSeconds * 2 ** Math.max(0, attempts - 1));
  // 全抖动 ±25%，最小 1 秒
  const jitterFactor = 0.75 + randomFn() * 0.5;
  return Math.max(1, Math.min(maxSeconds, Math.round(exp * jitterFactor)));
}

function mapOutboxRow(row: OutboxRow): OutboxEventRecord {
  return {
    id: String(row.id),
    eventKey: row.event_key,
    kind: row.kind,
    aggregateId: String(row.aggregate_id),
    revision: Number(row.revision),
    payload: row.payload && typeof row.payload === "object" ? row.payload : {},
    attempts: Number(row.attempts),
  };
}

export class OutboxConsumer {
  private readonly pool: Pool;
  private readonly registry: JobRegistry;
  private readonly batchSize: number;
  private readonly leaseSeconds: number;
  private readonly renewIntervalMs: number;
  private readonly maxAttempts: number;
  private readonly baseBackoffSeconds: number;
  private readonly maxBackoffSeconds: number;
  private readonly pollIntervalMs: number;
  private readonly handlerTimeoutMs: number;
  private readonly auditOnlyAllowlist: ReadonlySet<string>;
  private readonly random: () => number;

  private stopping = false;
  private loopTimer: NodeJS.Timeout | null = null;
  private inflight: Promise<ProcessBatchResult> | null = null;

  constructor(options: OutboxConsumerOptions) {
    this.pool = options.pool;
    this.registry = options.registry;
    this.batchSize = options.batchSize ?? 25;
    this.leaseSeconds = options.leaseSeconds ?? 90;
    this.renewIntervalMs = options.renewIntervalMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 6;
    this.baseBackoffSeconds = options.baseBackoffSeconds ?? 10;
    this.maxBackoffSeconds = options.maxBackoffSeconds ?? 3600;
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.handlerTimeoutMs = options.handlerTimeoutMs ?? 60_000;
    this.auditOnlyAllowlist = options.auditOnlyAllowlist ?? AUDIT_ONLY_EVENT_ALLOWLIST;
    this.random = options.random ?? Math.random;
  }

  /**
   * 原子领取一批待处理或租约已过期的 outbox 记录，提交事务后返回。
   */
  public async claimBatch(): Promise<OutboxEventRecord[]> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query<OutboxRow>(CLAIM_SQL, [
        this.batchSize,
        this.leaseSeconds,
      ]);
      await client.query("COMMIT");
      return res.rows.map(mapOutboxRow);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 执行单条已领取事件：
   * - 未注册消费者且不在只读审计白名单中时，严禁静默标 done，必须记错日志并进入 retry→dead
   * - 执行期间定期续租
   * - 对每个匹配消费者查重 `deliveries(event_id, consumer)`
   * - 成功后写 `deliveries` 并全部完成才标 `done`
   * - 失败按指数退避+抖动标 `retry`，超限标 `dead`
   */
  public async processEvent(
    event: OutboxEventRecord,
  ): Promise<{ outcome: "done" | "retry" | "dead"; skippedDuplicateConsumers: number }> {
    const consumers = this.registry.getConsumersForEvent(event.kind);
    let skippedDuplicateConsumers = 0;

    // 续租定时器
    let renewInFlight = false;
    const renewTimer = setInterval(() => {
      if (renewInFlight) return;
      renewInFlight = true;
      this.pool
        .query(RENEW_LEASE_SQL, [event.id, this.leaseSeconds])
        .catch((err: unknown) => {
          logger.warn("outbox.renew_failed", { eventId: event.id, error: err });
        })
        .finally(() => {
          renewInFlight = false;
        });
    }, this.renewIntervalMs);
    renewTimer.unref?.();

    try {
      if (consumers.length === 0) {
        if (this.auditOnlyAllowlist.has(event.kind)) {
          logger.debug("outbox.audit_only_skipped", {
            eventId: event.id,
            eventKey: event.eventKey,
            kind: event.kind,
          });
          await this.pool.query(MARK_DONE_SQL, [event.id]);
          return { outcome: "done", skippedDuplicateConsumers: 0 };
        }

        logger.error("outbox.unhandled_event_kind", {
          eventId: event.id,
          eventKey: event.eventKey,
          kind: event.kind,
          attempts: event.attempts,
        });
        throw new Error(`未处理的 outbox 事件类型: ${event.kind} (eventId=${event.id})`);
      }

      for (const consumer of consumers) {
        const exists = await this.pool.query(CHECK_DELIVERY_SQL, [
          event.id,
          consumer.name,
        ]);
        if (exists.rowCount && exists.rowCount > 0) {
          skippedDuplicateConsumers += 1;
          continue;
        }

        const controller = new AbortController();
        const timeoutHandle = setTimeout(() => controller.abort(), this.handlerTimeoutMs);
        timeoutHandle.unref?.();
        try {
          await consumer.handler({
            event,
            consumer: consumer.name,
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeoutHandle);
        }

        await this.pool.query(RECORD_DELIVERY_SQL, [event.id, consumer.name]);
      }

      await this.pool.query(MARK_DONE_SQL, [event.id]);
      return { outcome: "done", skippedDuplicateConsumers };
    } catch (err) {
      logger.warn("outbox.event_failed", {
        eventId: event.id,
        kind: event.kind,
        attempts: event.attempts,
        error: err,
      });

      if (event.attempts >= this.maxAttempts) {
        await this.pool.query(MARK_DEAD_SQL, [event.id]);
        logger.error("outbox.dead_letter", {
          eventId: event.id,
          kind: event.kind,
          attempts: event.attempts,
        });
        return { outcome: "dead", skippedDuplicateConsumers };
      }

      const delaySeconds = computeBackoffSeconds(
        event.attempts,
        this.baseBackoffSeconds,
        this.maxBackoffSeconds,
        this.random,
      );
      await this.pool.query(MARK_RETRY_SQL, [event.id, delaySeconds]);
      return { outcome: "retry", skippedDuplicateConsumers };
    } finally {
      clearInterval(renewTimer);
    }
  }

  /**
   * 领取并处理一批任务（事务已提交后执行业务回调）。
   */
  public async processOnce(): Promise<ProcessBatchResult> {
    const events = await this.claimBatch();
    const stats: ProcessBatchResult = {
      claimed: events.length,
      done: 0,
      retried: 0,
      dead: 0,
      skippedDuplicateConsumers: 0,
    };

    for (const event of events) {
      if (this.stopping) {
        // 停机中：不再开始新事件，留待下次重启租约过期自动回收
        break;
      }
      const res = await this.processEvent(event);
      stats.skippedDuplicateConsumers += res.skippedDuplicateConsumers;
      if (res.outcome === "done") stats.done += 1;
      else if (res.outcome === "retry") stats.retried += 1;
      else stats.dead += 1;
    }

    return stats;
  }

  public start(): void {
    this.stopping = false;
    const tick = async () => {
      if (this.stopping) return;
      try {
        this.inflight = this.processOnce();
        const stats = await this.inflight;
        if (stats.claimed > 0) {
          logger.info("outbox.batch_processed", { ...stats });
        }
      } catch (err) {
        logger.error("outbox.poll_error", { error: err });
      } finally {
        this.inflight = null;
      }
      if (!this.stopping) {
        const nextDelay = this.pollIntervalMs;
        this.loopTimer = setTimeout(() => {
          void tick();
        }, nextDelay);
      }
    };
    void tick();
  }

  /**
   * 优雅停机：阻止新轮询并等待当前正在处理的批次收尾。
   */
  public async stop(): Promise<void> {
    this.stopping = true;
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    if (this.inflight) {
      await this.inflight.catch(() => {});
    }
  }
}
