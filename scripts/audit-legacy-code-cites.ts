/**
 * 历史存量旧版代码引用只读盘点脚本（R5.2 / 02）。
 *
 * 严格只读：
 * - 仅使用 `DATABASE_URL` 开启 `BEGIN READ ONLY` 事务并执行 `SELECT` 游标分页查询；
 * - 严禁任何 INSERT / UPDATE / DELETE / DDL 或自动删改人工文本；
 * - 输出汇总计数、脱敏记录位置清单（不含正文、标题、代码片段、用户名或邮箱）与人工处理建议。
 *
 * 运行示例：
 *   pnpm exec tsx scripts/audit-legacy-code-cites.ts
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { parseCodeCiteDirectiveLine } from "../src/lib/code-cite";

export type AuditTableName = "topics" | "comments" | "topic_updates";
export type LegacyCiteConfidence = "none" | "high_confidence_legacy" | "ambiguous_manual_mixed";

export interface LegacyCiteFindingLocation {
  startLine: number;
  endLine: number;
  confidence: Exclude<LegacyCiteConfidence, "none">;
  reasonCodes: string[];
}

export interface LegacyCiteClassification {
  confidence: LegacyCiteConfidence;
  structuredDirectiveCount: number;
  locations: LegacyCiteFindingLocation[];
}

export interface AuditFindingItem {
  table: AuditTableName;
  recordRef: string;
  topicRef: string;
  floor: number | null;
  status: string;
  confidence: Exclude<LegacyCiteConfidence, "none">;
  lineRanges: Array<{ startLine: number; endLine: number }>;
  reasonCodes: string[];
}

export interface LegacyCodeCiteAuditReport {
  generatedAt: string;
  readOnly: true;
  scanned: Record<AuditTableName, number>;
  summary: {
    structuredDirectiveRecords: number;
    highConfidenceLegacyRecords: number;
    ambiguousManualMixedRecords: number;
    totalFlaggedRecords: number;
  };
  findings: AuditFindingItem[];
  recommendations: string[];
}

const OLD_CITE_HEADER_RE =
  /^>[ \t]*\[引用(?:主楼|追加|回复|#[1-9][0-9]{0,9}[ \t]*楼)代码[^\]]*\]\([^)]*(?:\?cite=|#code-)[^)]*\)[ \t]*$/;
const ANY_CITE_MARKER_RE = /(?:\?cite=|#code-)/;
const OLD_QUOTED_INLINE_CODE_RE = /^>[ \t]*`[^`\r\n]*`[ \t]*$/;
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;

function loadDotEnvIfNeeded(): void {
  if (process.env.DATABASE_URL?.trim()) return;
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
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

function maskRecordId(prefix: string, rawId: string): string {
  const hash = crypto.createHash("sha256").update(`${prefix}:${rawId}`, "utf8").digest("hex").slice(0, 12);
  return `${prefix}:#${hash}`;
}

/**
 * 纯函数分类器：分析单条 Markdown 是否包含旧版自动粘贴代码引用，或无法可靠区分的人工混排引用。
 * - 自动跳过 fenced 代码块内部（示例文本不误报）；
 * - 区分「高置信度旧版自动引用」与「无法可靠区分/含人工文本」，避免误删人工内容。
 */
export function classifyLegacyCodeCiteMarkdown(bodyMd: string): LegacyCiteClassification {
  if (!bodyMd || (!bodyMd.includes("?cite=") && !bodyMd.includes("#code-"))) {
    return {
      confidence: "none",
      structuredDirectiveCount: 0,
      locations: [],
    };
  }

  const lines = bodyMd.replace(/\r\n/g, "\n").split("\n");
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let structuredDirectiveCount = 0;
  const locations: LegacyCiteFindingLocation[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (fenceChar !== null) {
      const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const openMatch = FENCE_OPEN_RE.exec(line);
    if (openMatch) {
      fenceChar = openMatch[1]![0] as "`" | "~";
      fenceLen = openMatch[1]!.length;
      continue;
    }

    const isStructured = parseCodeCiteDirectiveLine(line) !== null;
    const isOldHeader = OLD_CITE_HEADER_RE.test(line.trim());
    const hasCiteMarker = ANY_CITE_MARKER_RE.test(line);

    if (!isStructured && !isOldHeader && !hasCiteMarker) continue;

    // 情况 A：匹配旧版/新版本引用头行
    if (isStructured || isOldHeader) {
      let quotedCodeCount = 0;
      let j = i + 1;
      while (j < lines.length && quotedCodeCount < 5 && OLD_QUOTED_INLINE_CODE_RE.test(lines[j]!.trim())) {
        quotedCodeCount += 1;
        j += 1;
      }

      if (quotedCodeCount >= 1 && quotedCodeCount <= 4) {
        const nextLine = j < lines.length ? lines[j]!.trim() : "";
        const nextIsExtraQuote = nextLine.startsWith(">");
        const nextIsFence = FENCE_OPEN_RE.test(nextLine);
        if (!nextIsExtraQuote && !nextIsFence) {
          locations.push({
            startLine: i + 1,
            endLine: j,
            confidence: "high_confidence_legacy",
            reasonCodes: [
              isOldHeader ? "LEGACY_HEADER_MATCHED" : "DIRECTIVE_HEADER_MATCHED",
              `TRAILING_QUOTED_INLINE_CODE_${quotedCodeCount}`,
            ],
          });
          i = j - 1;
          continue;
        }
        locations.push({
          startLine: i + 1,
          endLine: Math.min(lines.length, j + 1),
          confidence: "ambiguous_manual_mixed",
          reasonCodes: [
            "QUOTED_CODE_FOLLOWED_BY_EXTRA_QUOTE_OR_FENCE",
          ],
        });
        i = j - 1;
        continue;
      }

      if (quotedCodeCount > 4) {
        locations.push({
          startLine: i + 1,
          endLine: j,
          confidence: "ambiguous_manual_mixed",
          reasonCodes: ["OVER_4_QUOTED_CODE_LINES"],
        });
        i = j - 1;
        continue;
      }

      // 检查紧随 1-6 行内是否存在围栏代码块或非空引用续行
      let hasNearbyFenceOrQuote = false;
      let endIdx = i;
      for (let k = i + 1; k < Math.min(lines.length, i + 7); k += 1) {
        const probe = lines[k]!;
        if (probe.trim() === "") continue;
        if (FENCE_OPEN_RE.test(probe)) {
          hasNearbyFenceOrQuote = true;
          endIdx = k;
          break;
        }
        if (/^>[ \t]*\S/.test(probe) && !OLD_CITE_HEADER_RE.test(probe.trim()) && !parseCodeCiteDirectiveLine(probe)) {
          hasNearbyFenceOrQuote = true;
          endIdx = k;
          break;
        }
        break;
      }

      if (hasNearbyFenceOrQuote) {
        locations.push({
          startLine: i + 1,
          endLine: endIdx + 1,
          confidence: "ambiguous_manual_mixed",
          reasonCodes: ["CITE_HEADER_NEAR_FENCE_OR_QUOTE"],
        });
        continue;
      }

      if (isStructured) {
        structuredDirectiveCount += 1;
      } else {
        locations.push({
          startLine: i + 1,
          endLine: i + 1,
          confidence: "ambiguous_manual_mixed",
          reasonCodes: ["NON_STANDARD_LEGACY_HEADER"],
        });
      }
      continue;
    }

    // 情况 B：普通行包含 ?cite= 或 #code-，且紧随 1-6 行内有围栏代码或引用块
    let nearbyEndIdx = -1;
    let nearbyReason = "";
    for (let k = i + 1; k < Math.min(lines.length, i + 7); k += 1) {
      const probe = lines[k]!;
      if (probe.trim() === "") continue;
      if (FENCE_OPEN_RE.test(probe)) {
        nearbyEndIdx = k;
        nearbyReason = "CITE_LINK_FOLLOWED_BY_FENCE";
        break;
      }
      if (/^>[ \t]*\S/.test(probe)) {
        nearbyEndIdx = k;
        nearbyReason = "CITE_LINK_FOLLOWED_BY_QUOTE";
        break;
      }
      break;
    }
    if (nearbyEndIdx >= 0) {
      locations.push({
        startLine: i + 1,
        endLine: nearbyEndIdx + 1,
        confidence: "ambiguous_manual_mixed",
        reasonCodes: [nearbyReason],
      });
    }
  }

  let confidence: LegacyCiteConfidence = "none";
  if (locations.some((loc) => loc.confidence === "ambiguous_manual_mixed")) {
    confidence = "ambiguous_manual_mixed";
  } else if (locations.some((loc) => loc.confidence === "high_confidence_legacy")) {
    confidence = "high_confidence_legacy";
  }

  return {
    confidence,
    structuredDirectiveCount,
    locations,
  };
}

const DEFAULT_RECOMMENDATIONS = [
  "先完整备份数据库与原始 body_md 快照，保留回退点；严禁凭文本相似度对历史记录执行批量删除或覆盖。",
  "对 high_confidence_legacy 条目：由站长/管理员在受控后台人工逐条核验后，决定是否将自动附带的 1–4 行引用副本替换为纯结构化引用指令行。",
  "对 ambiguous_manual_mixed 条目：可能混含用户自行粘贴或手写的补充代码/说明，须保留原文并逐条人工复核，禁止脚本自动删改。",
  "若相关原楼曾因隐私/敏感原因隐藏，请同步告知受影响用户：无法承诺撤回已送达的外部邮件或他人自行复制保存的文本。",
];

/**
 * 严格只读执行历史代码引用全量盘点（仅使用 SELECT，绝不写库）。
 */
export async function auditLegacyCodeCites(options: {
  databaseUrl: string;
  batchSize?: number;
}): Promise<LegacyCodeCiteAuditReport> {
  const batchSize = Math.min(1000, Math.max(50, Math.trunc(options.batchSize ?? 500)));
  const pool = new Pool({
    connectionString: options.databaseUrl,
    max: 1,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 10_000,
  });
  pool.on("error", () => {});

  const client = await pool.connect();
  const scanned: Record<AuditTableName, number> = {
    topics: 0,
    comments: 0,
    topic_updates: 0,
  };
  let structuredDirectiveRecords = 0;
  let highConfidenceLegacyRecords = 0;
  let ambiguousManualMixedRecords = 0;
  const findings: AuditFindingItem[] = [];

  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '30000ms'");

    const scanTable = async (table: AuditTableName) => {
      let lastId = "0";
      while (true) {
        const sql =
          table === "topics"
            ? `SELECT "id"::text, "id"::text AS topic_id, NULL::text AS floor, "status", "body_md"
               FROM "topics"
               WHERE "id" > $1::bigint
               ORDER BY "id" ASC
               LIMIT $2`
            : table === "comments"
              ? `SELECT "id"::text, "topic_id"::text, "floor"::text, "status", "body_md"
                 FROM "comments"
                 WHERE "id" > $1::bigint
                 ORDER BY "id" ASC
                 LIMIT $2`
              : `SELECT "id"::text, "topic_id"::text, NULL::text AS floor, "status", "body_md"
                 FROM "topic_updates"
                 WHERE "id" > $1::bigint
                 ORDER BY "id" ASC
                 LIMIT $2`;

        const res = await client.query<{
          id: string;
          topic_id: string;
          floor: string | null;
          status: string;
          body_md: string;
        }>(sql, [lastId, batchSize]);

        if (res.rows.length === 0) break;

        for (const row of res.rows) {
          scanned[table] += 1;
          const classification = classifyLegacyCodeCiteMarkdown(row.body_md);
          if (classification.structuredDirectiveCount > 0 && classification.confidence === "none") {
            structuredDirectiveRecords += 1;
          }
          if (classification.confidence === "none") continue;

          if (classification.confidence === "high_confidence_legacy") {
            highConfidenceLegacyRecords += 1;
          } else {
            ambiguousManualMixedRecords += 1;
          }

          const reasons = new Set<string>();
          for (const loc of classification.locations) {
            for (const code of loc.reasonCodes) reasons.add(code);
          }

          findings.push({
            table,
            recordRef: maskRecordId(table, row.id),
            topicRef: maskRecordId("topics", row.topic_id),
            floor: row.floor ? Number(row.floor) : null,
            status: row.status,
            confidence: classification.confidence,
            lineRanges: classification.locations.map((loc) => ({
              startLine: loc.startLine,
              endLine: loc.endLine,
            })),
            reasonCodes: [...reasons],
          });
        }

        lastId = res.rows[res.rows.length - 1]!.id;
        if (res.rows.length < batchSize) break;
      }
    };

    await scanTable("topics");
    await scanTable("comments");
    await scanTable("topic_updates");

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end().catch(() => {});
  }

  return {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    scanned,
    summary: {
      structuredDirectiveRecords,
      highConfidenceLegacyRecords,
      ambiguousManualMixedRecords,
      totalFlaggedRecords: highConfidenceLegacyRecords + ambiguousManualMixedRecords,
    },
    findings,
    recommendations: DEFAULT_RECOMMENDATIONS,
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

async function main(): Promise<void> {
  loadDotEnvIfNeeded();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    process.stderr.write("缺少 DATABASE_URL 环境变量，无法执行只读盘点。\n");
    process.exitCode = 1;
    return;
  }

  const report = await auditLegacyCodeCites({ databaseUrl });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (isMainModule()) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`只读盘点执行失败: ${message}\n`);
    process.exitCode = 1;
  });
}
