import fs from "node:fs";
import path from "node:path";
import { closeAllPools } from "@/db/client";
import { runReconciliation } from "@/modules/releases";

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

function getArg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return undefined;
}

/**
 * 账本、成长、签到、抽奖发奖对账与发奖前快照自动冻结 CLI（M7-05, Q068, X037）：
 * 用法：
 *   pnpm reconcile [--auto-freeze] [--freeze-checkins] [--snapshot-at <ISO>] [--external-issued-at <ISO>]
 */
async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const autoFreeze = !process.argv.includes("--no-freeze");
  const freezeCheckinsOnError = process.argv.includes("--freeze-checkins");
  const snapshotAtIso = getArg("--snapshot-at");
  const externalIssuedAtIso = getArg("--external-issued-at");

  try {
    const report = await runReconciliation({
      autoFreeze,
      freezeCheckinsOnError,
      snapshotAtIso,
      externalIssuedAtIso,
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) {
      process.exitCode = 1;
    }
  } finally {
    await closeAllPools();
  }
}

main().catch((err) => {
  console.error("[reconcile] failed:", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
