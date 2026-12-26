import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { runSeed } from "../src/db/seed";

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (process.env[key] !== undefined) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

async function main(): Promise<void> {
  const repoRoot = process.cwd();
  loadDotEnvIfPresent(repoRoot);

  const connectionString =
    process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error("[db:seed] 缺少 MIGRATION_DATABASE_URL 或 DATABASE_URL 环境变量");
  }

  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 10_000 });
  pool.on("error", (err: Error & { code?: string }) => {
    console.error(
      JSON.stringify({
        level: "warn",
        event: "db_seed.pool_error",
        errorCode: err.code ?? "UNKNOWN",
      }),
    );
  });

  try {
    const summary = await runSeed(pool, repoRoot);
    console.log(JSON.stringify({ ok: true, inserted: summary }));
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error("[db:seed] 失败:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
