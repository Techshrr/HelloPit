import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import { logger } from "@/lib/logger";
import * as schema from "./schema";

export type AppDatabase = NodePgDatabase<typeof schema>;

interface ManagedPool {
  url: string;
  pool: Pool;
  db: AppDatabase;
}

let appManaged: ManagedPool | null = null;
let migrationManaged: ManagedPool | null = null;

function createManagedPool(
  role: "app" | "migration",
  connectionString: string,
  extra: Partial<PoolConfig> = {},
): ManagedPool {
  const pool = new Pool({
    connectionString,
    max: role === "app" ? 15 : 4,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    ...extra,
  });

  // 必须监听 error 事件防止 PG 断连触发 uncaughtException 与原始对象转储
  pool.on("error", (err: Error & { code?: string }) => {
    logger.warn("db.pool_error", {
      role,
      errorCode: typeof err.code === "string" ? err.code : "UNKNOWN",
      errorName: err.name,
    });
  });

  const db = drizzle(pool, { schema });
  return { url: connectionString, pool, db };
}

function resolveConnectionUrl(envKey: "DATABASE_URL" | "MIGRATION_DATABASE_URL"): string {
  const value = process.env[envKey]?.trim();
  if (!value) {
    throw new Error(`[db] 缺少必要环境变量 ${envKey}`);
  }
  return value;
}

export function getAppPool(): Pool {
  const url = resolveConnectionUrl("DATABASE_URL");
  if (appManaged && appManaged.url === url) {
    return appManaged.pool;
  }
  if (appManaged) {
    void appManaged.pool.end().catch(() => {});
  }
  appManaged = createManagedPool("app", url);
  return appManaged.pool;
}

export function getAppDb(): AppDatabase {
  getAppPool();
  return appManaged!.db;
}

export function getMigrationPool(): Pool {
  const url = resolveConnectionUrl("MIGRATION_DATABASE_URL");
  if (migrationManaged && migrationManaged.url === url) {
    return migrationManaged.pool;
  }
  if (migrationManaged) {
    void migrationManaged.pool.end().catch(() => {});
  }
  migrationManaged = createManagedPool("migration", url);
  return migrationManaged.pool;
}

export function getMigrationDb(): AppDatabase {
  getMigrationPool();
  return migrationManaged!.db;
}

export async function closeAllPools(): Promise<void> {
  const pending: Promise<void>[] = [];
  if (appManaged) {
    const p = appManaged.pool;
    appManaged = null;
    pending.push(p.end().catch(() => {}));
  }
  if (migrationManaged) {
    const p = migrationManaged.pool;
    migrationManaged = null;
    pending.push(p.end().catch(() => {}));
  }
  await Promise.all(pending);
}
