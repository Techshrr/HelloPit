import { logger } from "../lib/logger";

async function main(): Promise<void> {
  logger.info("worker.bootstrap", {
    status: "stub",
    message: "OpenForum worker Wave 0 placeholder; outbox consumer lands in M1-04.",
  });

  const keepAlive = setInterval(() => {
    logger.debug("worker.heartbeat", { status: "idle" });
  }, 60_000);

  const shutdown = (signal: string) => {
    clearInterval(keepAlive);
    logger.info("worker.shutdown", { signal });
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  logger.error("worker.fatal", { error: err });
  process.exit(1);
});
