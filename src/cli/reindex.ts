import fs from "node:fs";
import path from "node:path";
import { closeAllPools, getAppPool } from "@/db/client";
import { parseEnv } from "@/lib/env";
import { reindexAllTopicsAtomic } from "@/modules/search";

function loadDotEnvIfPresent(): void {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (process.env[key] !== undefined) continue;
    process.env[key] = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
}

function parseArgs(argv: string[]): {
  indexName?: string;
  batchSize?: number;
  dryRun: boolean;
} {
  let indexName: string | undefined;
  let batchSize: number | undefined;
  let dryRun = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--index" && argv[i + 1]) {
      indexName = argv[++i];
    } else if (arg === "--batch-size" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i] ?? "", 10);
      if (Number.isInteger(parsed) && parsed > 0) {
        batchSize = parsed;
      }
    }
  }

  return { indexName, batchSize, dryRun };
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  parseEnv("cli");
  const args = parseArgs(process.argv.slice(2));
  const pool = getAppPool();

  try {
    const result = await reindexAllTopicsAtomic({
      pool,
      indexName: args.indexName,
      batchSize: args.batchSize,
      dryRun: args.dryRun,
    });

    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          ...result,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    await closeAllPools();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "索引重建失败";
  process.stderr.write(`[reindex] 错误: ${message}\n`);
  process.exitCode = 1;
});
