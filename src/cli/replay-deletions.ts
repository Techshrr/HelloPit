import fs from "node:fs";
import path from "node:path";
import { closeAllPools } from "@/db/client";
import { replayErasureTombstones } from "@/modules/privacy";

function loadDotEnvIfPresent(): void {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (process.env[key] !== undefined) continue;
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

/**
 * 备份恢复后重放删除墓碑 CLI：
 * 用法：pnpm replay-deletions [--dry-run]
 */
async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const dryRun = process.argv.includes("--dry-run");
  try {
    const summary = await replayErasureTombstones({ dryRun });
    console.log(
      JSON.stringify(
        {
          ok: true,
          dryRun,
          checked: summary.checked,
          matched: summary.matched,
          replayedCount: summary.replayed.length,
        },
        null,
        2,
      ),
    );
  } finally {
    await closeAllPools();
  }
}

main().catch((err) => {
  console.error("[replay-deletions] failed:", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
