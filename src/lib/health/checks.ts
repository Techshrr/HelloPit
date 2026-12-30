import { Pool } from "pg";
import Redis from "ioredis";
import { logger } from "@/lib/logger";

export interface DependencyCheckResult {
  status: "ok" | "degraded" | "down" | "disabled";
  latencyMs?: number;
  errorCode?: string;
}

export interface ReadinessSnapshot {
  status: "ready" | "not_ready";
  checks: {
    database: DependencyCheckResult;
    redis: DependencyCheckResult;
  };
}

/** 默认应用版本（与 RC.4.2 R5 对齐，环境变量 APP_VERSION 可覆盖） */
export const DEFAULT_APP_VERSION = "1.2.0-rc4.2";

export function getAppVersion(): string {
  return process.env.APP_VERSION?.trim() || DEFAULT_APP_VERSION;
}

const CHECK_TIMEOUT_MS = 1500;

let pgPool: Pool | null = null;
let pgPoolUrl: string | null = null;

function getPgPool(connectionString: string): Pool {
  if (!pgPool || pgPoolUrl !== connectionString) {
    if (pgPool) {
      void pgPool.end().catch(() => {});
    }
    const nextPool = new Pool({
      connectionString,
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: CHECK_TIMEOUT_MS,
      statement_timeout: CHECK_TIMEOUT_MS,
    });
    // 防止 PG 重启/断连时空闲客户端抛出未处理的 error 事件导致 uncaughtException 及原始连接对象泄漏
    nextPool.on("error", (err) => {
      const maybeCode = (err as Error & { code?: unknown }).code;
      const code =
        typeof maybeCode === "string" ? maybeCode : "PG_POOL_ERROR";
      logger.warn("health.pg_pool_error", { errorCode: code });
    });
    pgPool = nextPool;
    pgPoolUrl = connectionString;
  }
  return pgPool;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("CHECK_TIMEOUT")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkDatabase(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
): Promise<DependencyCheckResult> {
  if (!databaseUrl) {
    return { status: "down", errorCode: "DATABASE_URL_MISSING" };
  }
  const start = Date.now();
  try {
    const pool = getPgPool(databaseUrl);
    await withTimeout(pool.query("SELECT 1"), CHECK_TIMEOUT_MS);
    return { status: "ok", latencyMs: Date.now() - start };
  } catch (err) {
    const code =
      err instanceof Error && err.message === "CHECK_TIMEOUT"
        ? "DATABASE_TIMEOUT"
        : "DATABASE_UNREACHABLE";
    return { status: "down", latencyMs: Date.now() - start, errorCode: code };
  }
}

export async function checkRedis(
  redisUrl: string | undefined = process.env.REDIS_URL,
): Promise<DependencyCheckResult> {
  if (!redisUrl) {
    return { status: "disabled" };
  }
  const start = Date.now();
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: CHECK_TIMEOUT_MS,
    commandTimeout: CHECK_TIMEOUT_MS,
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
    retryStrategy: () => null,
  });
  // 防止 ioredis 在断连时抛出未处理的 'error' 事件
  client.on("error", () => {});

  try {
    await withTimeout(client.connect(), CHECK_TIMEOUT_MS);
    const pong = await withTimeout(client.ping(), CHECK_TIMEOUT_MS);
    if (pong !== "PONG") {
      return {
        status: "degraded",
        latencyMs: Date.now() - start,
        errorCode: "REDIS_UNEXPECTED_RESPONSE",
      };
    }
    return { status: "ok", latencyMs: Date.now() - start };
  } catch (err) {
    const code =
      err instanceof Error && err.message === "CHECK_TIMEOUT"
        ? "REDIS_TIMEOUT"
        : "REDIS_UNREACHABLE";
    return { status: "degraded", latencyMs: Date.now() - start, errorCode: code };
  } finally {
    client.disconnect();
  }
}

export async function runReadinessChecks(): Promise<ReadinessSnapshot> {
  const [database, redis] = await Promise.all([checkDatabase(), checkRedis()]);
  return {
    status: database.status === "ok" ? "ready" : "not_ready",
    checks: { database, redis },
  };
}
