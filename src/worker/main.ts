import { Pool } from "pg";
import { parseEnv } from "../lib/env";
import { logger } from "../lib/logger";
import { createDefaultJobRegistry } from "./jobs";
import { OutboxConsumer } from "./outbox";

async function main(): Promise<void> {
  const env = parseEnv("worker");
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  pool.on("error", (err) => {
    logger.error("worker.pg_pool_error", { error: err });
  });

  const registry = createDefaultJobRegistry();
  const consumer = new OutboxConsumer({
    pool,
    registry,
    batchSize: 25,
    leaseSeconds: 90,
    renewIntervalMs: 30_000,
    maxAttempts: 6,
    pollIntervalMs: 2_000,
  });

  logger.info("worker.started", {
    env: env.APP_ENV,
    version: env.APP_VERSION,
    consumers: registry.listConsumers(),
    batchSize: 25,
    leaseSeconds: 90,
  });

  consumer.start();

  const heartbeat = setInterval(() => {
    logger.debug("worker.heartbeat", { status: "running" });
  }, 60_000);
  heartbeat.unref?.();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(heartbeat);
    logger.info("worker.shutdown_start", { signal });
    try {
      await consumer.stop();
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
