import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { closeAllPools } from "../db/client";
import { parseEnv } from "../lib/env";
import { logger } from "../lib/logger";
import {
  createDefaultJobRegistry,
  createDynamicSmtpResolver,
  pollDueMailJobs,
  refreshRankingsTick,
  resetSearchIndexConfigCache,
  resetSmtpAdapterCache,
  runCleanupSchedulerTick,
  runDigestMailTick,
  runGiveawaySchedulerTick,
  runGrowthMaturedTick,
  runModeratorExpiryTick,
  runPrivacySchedulerTick,
} from "./jobs/index";
import { OutboxConsumer } from "./outbox";

function readPositiveIntEnv(key: string, fallback: number, min = 100): number {
  const raw = process.env[key]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

interface PeriodicLoopHandle {
  name: string;
  stop: () => Promise<void>;
}

function startPeriodicLoop(
  name: string,
  intervalMs: number,
  runTick: () => Promise<void>,
  options: { runImmediately?: boolean } = {},
): PeriodicLoopHandle {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let inflight: Promise<void> | null = null;

  const scheduleNext = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      void execute();
    }, intervalMs);
    timer.unref?.();
  };

  const execute = async () => {
    if (stopped) return;
    inflight = (async () => {
      try {
        await runTick();
      } catch (err) {
        logger.error("worker.periodic_task_error", { task: name, error: err });
      }
    })();
    await inflight;
    inflight = null;
    scheduleNext();
  };

  if (options.runImmediately) {
    void execute();
  } else {
    scheduleNext();
  }

  return {
    name,
    stop: async () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (inflight) {
        await inflight.catch(() => {});
      }
    },
  };
}

async function main(): Promise<void> {
  const env = parseEnv("worker");

  const outboxPollMs = readPositiveIntEnv("WORKER_OUTBOX_POLL_MS", 2_000, 100);
  const mailPollMs = readPositiveIntEnv("WORKER_MAIL_POLL_MS", 2_000, 100);
  const giveawayIntervalMs = readPositiveIntEnv("WORKER_GIVEAWAY_INTERVAL_MS", 60_000, 200);
  const privacyIntervalMs = readPositiveIntEnv("WORKER_PRIVACY_INTERVAL_MS", 60_000, 200);
  const cleanupIntervalMs = readPositiveIntEnv("WORKER_CLEANUP_INTERVAL_MS", 300_000, 200);
  const rankingsIntervalMs = readPositiveIntEnv("WORKER_RANKINGS_INTERVAL_MS", 900_000, 500);
  const modExpiryIntervalMs = readPositiveIntEnv("WORKER_MOD_EXPIRY_INTERVAL_MS", 60_000, 200);
  const growthMaturedIntervalMs = readPositiveIntEnv("WORKER_GROWTH_MATURED_INTERVAL_MS", 300_000, 200);
  const digestIntervalMs = readPositiveIntEnv("WORKER_DIGEST_INTERVAL_MS", 900_000, 200);
  const smtpCacheTtlMs = readPositiveIntEnv("WORKER_SMTP_CACHE_TTL_MS", 30_000, 1000);
  const batchSize = readPositiveIntEnv("WORKER_OUTBOX_BATCH_SIZE", 25, 1);
  const leaseSeconds = readPositiveIntEnv("WORKER_OUTBOX_LEASE_SECONDS", 90, 5);
  const maxAttempts = readPositiveIntEnv("WORKER_OUTBOX_MAX_ATTEMPTS", 6, 1);

  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: 6,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  pool.on("error", (err) => {
    logger.error("worker.pg_pool_error", { error: err });
  });

  const smtpResolver = createDynamicSmtpResolver(pool, { ttlMs: smtpCacheTtlMs });

  const registry = createDefaultJobRegistry([], {
    pool,
    resolveSmtpAdapter: smtpResolver.resolve,
    onSettingsChanged: () => {
      resetSmtpAdapterCache();
      resetSearchIndexConfigCache();
    },
  });

  const consumer = new OutboxConsumer({
    pool,
    registry,
    batchSize,
    leaseSeconds,
    renewIntervalMs: Math.max(1_000, Math.floor((leaseSeconds * 1000) / 3)),
    maxAttempts,
    pollIntervalMs: outboxPollMs,
  });

  const loops: PeriodicLoopHandle[] = [
    startPeriodicLoop(
      "mail_jobs",
      mailPollMs,
      async () => {
        const res = await pollDueMailJobs(pool, undefined, {
          batchSize,
          resolveAdapter: smtpResolver.resolve,
        });
        if (res.claimed > 0 || res.recoveredStale > 0) {
          logger.info("worker.mail_jobs_polled", { ...res });
        }
      },
      { runImmediately: true },
    ),
    startPeriodicLoop(
      "giveaway_scheduler",
      giveawayIntervalMs,
      async () => {
        const res = await runGiveawaySchedulerTick(pool);
        logger.debug("worker.giveaway_tick", res);
      },
      { runImmediately: true },
    ),
    startPeriodicLoop(
      "privacy_scheduler",
      privacyIntervalMs,
      async () => {
        const res = await runPrivacySchedulerTick(pool);
        if (
          res.exportsBuilt > 0 ||
          res.exportsFailed > 0 ||
          res.exportsCleaned > 0 ||
          res.deletionsExecuted > 0
        ) {
          logger.info("worker.privacy_tick", { ...res });
        }
      },
      { runImmediately: true },
    ),
    startPeriodicLoop(
      "cleanup_scheduler",
      cleanupIntervalMs,
      async () => {
        const res = await runCleanupSchedulerTick(pool);
        const total =
          res.orphanAssetsDeleted +
          res.fulfilmentContactsPurged +
          res.expiredDraftsDeleted +
          res.expiredTempOutboundDeleted +
          res.expiredChallengesDeleted +
          res.expiredPendingSignupsDeleted +
          res.expiredIdempotencyDeleted +
          res.expiredRateWindowsDeleted +
          res.expiredSessionsDeleted;
        if (total > 0) {
          logger.info("worker.cleanup_tick", { ...res });
        }
      },
      { runImmediately: true },
    ),
    startPeriodicLoop(
      "rankings_scheduler",
      rankingsIntervalMs,
      async () => {
        const res = await refreshRankingsTick(pool);
        logger.debug("worker.rankings_tick", { ...res });
      },
      { runImmediately: false },
    ),
    startPeriodicLoop(
      "moderator_expiry_scheduler",
      modExpiryIntervalMs,
      async () => {
        const res = await runModeratorExpiryTick(pool);
        if (res.expiredCount > 0 || res.releasedCases > 0) {
          logger.info("worker.moderator_expiry_tick", { ...res });
        }
      },
      { runImmediately: true },
    ),
    startPeriodicLoop(
      "growth_matured_scheduler",
      growthMaturedIntervalMs,
      async () => {
        const res = await runGrowthMaturedTick(pool);
        if (res.settled > 0 || res.duplicates > 0) {
          logger.info("worker.growth_matured_tick", { ...res });
        }
      },
      { runImmediately: false },
    ),
    startPeriodicLoop(
      "digest_scheduler",
      digestIntervalMs,
      async () => {
        const res = await runDigestMailTick(pool);
        if (res.enqueued > 0 || res.deduplicated > 0) {
          logger.info("worker.digest_tick", { ...res });
        }
      },
      { runImmediately: false },
    ),
  ];

  const initialSmtpAdapter = await smtpResolver.resolve().catch(() => null);

  logger.info("worker.started", {
    env: env.APP_ENV,
    version: env.APP_VERSION,
    consumers: registry.listConsumers(),
    smtpConfigured: Boolean(initialSmtpAdapter),
    meiliConfigured: Boolean(env.MEILISEARCH_URL),
    batchSize,
    leaseSeconds,
    maxAttempts,
    intervalsMs: {
      outboxPollMs,
      mailPollMs,
      giveawayIntervalMs,
      privacyIntervalMs,
      cleanupIntervalMs,
      rankingsIntervalMs,
      modExpiryIntervalMs,
      growthMaturedIntervalMs,
      digestIntervalMs,
      smtpCacheTtlMs,
    },
  });

  consumer.start();

  const heartbeatFile =
    process.env.WORKER_HEARTBEAT_FILE?.trim() || path.join(os.tmpdir(), "openforum-worker-heartbeat");
  const writeHeartbeat = () => {
    try {
      fs.writeFileSync(heartbeatFile, String(Date.now()), "utf8");
    } catch {
      // 只读环境忽略心跳文件写入失败
    }
  };
  writeHeartbeat();

  const heartbeat = setInterval(() => {
    writeHeartbeat();
    logger.debug("worker.heartbeat", { status: "running" });
  }, 30_000);
  heartbeat.unref?.();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(heartbeat);
    logger.info("worker.shutdown_start", { signal });
    try {
      await Promise.all([
        consumer.stop(),
        ...loops.map((loop) => loop.stop()),
      ]);
      smtpResolver.close();
      await closeAllPools();
      await pool.end();
      logger.info("worker.shutdown_complete", { signal });
      process.exit(0);
    } catch (err) {
      logger.error("worker.shutdown_error", { signal, error: err });
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
}

main().catch((err: unknown) => {
  logger.error("worker.fatal", { error: err });
  process.exit(1);
});
