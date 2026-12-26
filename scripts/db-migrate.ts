import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";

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

interface JournalEntry {
  idx: number;
  tag: string;
}

interface JournalFile {
  entries: JournalEntry[];
}

const MIGRATION_LOCK_KEY = 71020261;

async function main(): Promise<void> {
  const repoRoot = process.cwd();
  loadDotEnvIfPresent(repoRoot);

  const connectionString = process.env.MIGRATION_DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error("[db:migrate] 缺少 MIGRATION_DATABASE_URL 环境变量");
  }

  const journalPath = path.join(repoRoot, "drizzle", "meta", "_journal.json");
  const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as JournalFile;

  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 10_000 });
  pool.on("error", (err: Error & { code?: string }) => {
    console.error(
      JSON.stringify({
        level: "warn",
        event: "db_migrate.pool_error",
        errorCode: err.code ?? "UNKNOWN",
      }),
    );
  });

  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS "_openforum_migrations" (
        "tag" text PRIMARY KEY,
        "checksum" text NOT NULL,
        "applied_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    const appliedRows = await client.query<{ tag: string; checksum: string }>(
      `SELECT "tag", "checksum" FROM "_openforum_migrations"`,
    );
    const appliedMap = new Map(appliedRows.rows.map((r) => [r.tag, r.checksum]));

    let appliedCount = 0;
    let skippedCount = 0;

    for (const entry of journal.entries) {
      const sqlFile = path.join(repoRoot, "drizzle", `${entry.tag}.sql`);
      const sqlContent = fs.readFileSync(sqlFile, "utf8");
      const checksum = crypto.createHash("sha256").update(sqlContent, "utf8").digest("hex");

      const existingChecksum = appliedMap.get(entry.tag);
      if (existingChecksum) {
        if (existingChecksum !== checksum) {
          throw new Error(
            `[db:migrate] 迁移 ${entry.tag} 校验和不匹配（已应用版本禁止原地篡改）`,
          );
        }
        skippedCount += 1;
        console.log(`[db:migrate] skip ${entry.tag} (already applied)`);
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(sqlContent);
        await client.query(
          `INSERT INTO "_openforum_migrations" ("tag", "checksum") VALUES ($1, $2)`,
          [entry.tag, checksum],
        );
        await client.query("COMMIT");
        appliedCount += 1;
        console.log(`[db:migrate] applied ${entry.tag}`);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    }

    // 迁移后幂等执行角色权限边界脚本（openforum_migrator 作为表 owner 可直接 GRANT/REVOKE）
    const rolesSqlPath = path.join(repoRoot, "ops", "db", "roles.sql");
    if (fs.existsSync(rolesSqlPath)) {
      const rolesSql = fs.readFileSync(rolesSqlPath, "utf8");
      await client.query("BEGIN");
      try {
        await client.query(rolesSql);
        await client.query("COMMIT");
        console.log("[db:migrate] applied ops/db/roles.sql");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    }

    console.log(
      JSON.stringify({
        ok: true,
        applied: appliedCount,
        skipped: skippedCount,
        total: journal.entries.length,
      }),
    );
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => {});
    client.release();
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error("[db:migrate] 失败:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
