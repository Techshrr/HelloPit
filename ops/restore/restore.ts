import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import {
  RPO_TARGET_SECONDS,
  RTO_TARGET_SECONDS,
  evaluateRpoGuarantee,
  normalizeRemoteOffsite,
  type BackupManifest,
  type RemoteOffsiteInfo,
  type RpoGuaranteeStatus,
} from "../backup/backup";

export const FULL_SERVICE_RECOVERY_NOTE =
  "restoreScriptDurationSeconds 仅代表恢复脚本程序耗时（解密、导入隔离库、还原附件与校验 SHA-256），不等于完整服务恢复 RTO。完整服务恢复 RTO 还必须包含停服/冻结写入、拉取备份包与离线密钥、重放删除墓碑、清空会话与待发队列、账本/发奖快照对账、重建 Meilisearch 索引、人工抽验、解冻与切流全流程耗时。";

export interface RestoreReport {
  backupId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  targetSchema: string;
  targetDatabase: string;
  targetUploadsDir: string | null;
  checksumVerified: boolean;
  tableRowCounts: Record<string, { expected: number; restored: number; matched: boolean }>;
  allTableCountsMatched: boolean;
  attachmentChecks: {
    totalFiles: number;
    verifiedFiles: number;
    mismatchedFiles: string[];
  };
  /** 备份创建时间 ISO */
  backupCreatedAt: string;
  /**
   * 本次恢复/校验时刻距 backupCreatedAt 的秒数。
   * 仅代表样本新鲜度，**不等于持续可保证 RPO**。
   */
  backupAgeSeconds: number;
  /** 实际计划备份间隔秒数（如 21600 = 6 小时；未提供时 null） */
  scheduledBackupIntervalSeconds: number | null;
  /** 是否已启用持续 WAL 归档（默认 false） */
  walArchivingEnabled: boolean;
  /** 实际可保证 RPO（无持续 WAL 归档时 = scheduledBackupIntervalSeconds；未配置计划间隔时 null） */
  guaranteedRpoSeconds: number | null;
  rpoTargetSeconds: number;
  rtoTargetSeconds: number;
  rpoGuaranteeStatus: RpoGuaranteeStatus;
  rpoExplanation: string;
  /** 恢复脚本程序耗时（秒），不含完整停服/对账/索引重建/切流流程 */
  restoreScriptDurationSeconds: number;
  fullServiceRecoveryNote: string;
  remoteOffsite: RemoteOffsiteInfo;
  /** @deprecated 兼容旧字段：等同 backupAgeSeconds，仅代表样本新鲜度，不代表持续 RPO */
  rpoActualSeconds: number;
  /** @deprecated 兼容旧字段：等同 restoreScriptDurationSeconds，仅代表恢复脚本程序耗时 */
  rtoActualSeconds: number;
  /** @deprecated 兼容旧字段：仅反映样本年龄与目标之差，不代表持续 RPO 达标与否 */
  rpoGapSeconds: number;
  /** @deprecated 兼容旧字段：仅反映恢复脚本耗时与目标之差，不含完整服务恢复流程 */
  rtoGapSeconds: number;
  requiresReconciliation: boolean;
  postRestoreChecklist: string[];
}

export interface RunRestoreOptions {
  backupDir: string;
  targetConnectionString: string;
  targetSchema: string;
  targetUploadsDir?: string;
  encryptionKeyHex?: string;
  referenceTimeIso?: string;
  allowPublicSchema?: boolean;
  reportPath?: string;
  /** 可选覆盖：若旧清单未记录计划间隔，可在演练时显式传入 */
  scheduledBackupIntervalSeconds?: number | null;
  /** 可选覆盖：是否启用了持续 WAL 归档 */
  walArchivingEnabled?: boolean;
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function quoteIdent(ident: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(ident)) {
    throw new Error(`非法 SQL 标识符: ${ident}`);
  }
  return `"${ident}"`;
}

function decryptAes256Gcm(ciphertextBundle: Buffer, keyHex: string): Buffer {
  const key = Buffer.from(keyHex.trim(), "hex");
  if (key.length !== 32) {
    throw new Error("BACKUP_ENCRYPTION_KEY 必须为 32 字节（64 位十六进制字符）");
  }
  if (ciphertextBundle.length < 32 || ciphertextBundle.subarray(0, 4).toString("ascii") !== "OFBK") {
    throw new Error("备份密文格式无效或已损坏");
  }
  const iv = ciphertextBundle.subarray(4, 16);
  const tag = ciphertextBundle.subarray(16, 32);
  const ciphertext = ciphertextBundle.subarray(32);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function deserializeDbValue(value: unknown): unknown {
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as { __type?: string }).__type === "buffer_base64" &&
    typeof (value as { data?: unknown }).data === "string"
  ) {
    return Buffer.from((value as { data: string }).data, "base64");
  }
  return value;
}

export function ensureSafeTarget(
  databaseName: string,
  targetSchema: string,
  allowPublicSchema: boolean,
): void {
  const normalizedDb = databaseName.trim().toLowerCase();
  const normalizedSchema = targetSchema.trim().toLowerCase();
  if (normalizedDb === "openforum" && normalizedSchema === "public" && !allowPublicSchema) {
    throw new Error(
      "安全护栏拒绝恢复：严禁直接覆盖 openforum 主库 public schema！请指定隔离 targetSchema 或独立空库。",
    );
  }
}

export async function runRestore(options: RunRestoreOptions): Promise<RestoreReport> {
  const startMs = Date.now();
  const startedAt = new Date(startMs).toISOString();
  quoteIdent(options.targetSchema);

  const manifestPath = path.join(options.backupDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`备份清单不存在: ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Partial<BackupManifest> & {
    backupId: string;
    createdAt: string;
    mode: "pg_dump" | "logical_pg";
    schema: string;
    encrypted: boolean;
    dbFile: string;
    dbSha256: string;
    tableCounts: Record<string, number>;
    uploadsPresent: boolean;
    uploadsFileCount: number;
    uploadsBundleFile: string | null;
    uploadsBundleSha256: string | null;
  };

  // 1. 校验数据库备份文件 SHA-256
  const dbPath = path.join(options.backupDir, manifest.dbFile);
  if (!fs.existsSync(dbPath)) {
    throw new Error(`备份数据库文件缺失: ${dbPath}`);
  }
  const dbRaw = fs.readFileSync(dbPath);
  const dbDigest = sha256Buffer(dbRaw);
  if (dbDigest !== manifest.dbSha256) {
    throw new Error(`备份数据库 SHA-256 校验失败: expected=${manifest.dbSha256}, actual=${dbDigest}`);
  }

  // 2. 校验附件包 SHA-256（若存在）
  let uploadsRaw: Buffer | null = null;
  if (manifest.uploadsPresent && manifest.uploadsBundleFile) {
    const bundlePath = path.join(options.backupDir, manifest.uploadsBundleFile);
    if (!fs.existsSync(bundlePath)) {
      throw new Error(`备份附件归档缺失: ${bundlePath}`);
    }
    uploadsRaw = fs.readFileSync(bundlePath);
    const bundleDigest = sha256Buffer(uploadsRaw);
    if (bundleDigest !== manifest.uploadsBundleSha256) {
      throw new Error(
        `备份附件 SHA-256 校验失败: expected=${manifest.uploadsBundleSha256}, actual=${bundleDigest}`,
      );
    }
  }

  // 3. 如已加密则解密
  const dbPlain = manifest.encrypted
    ? decryptAes256Gcm(dbRaw, options.encryptionKeyHex ?? "")
    : dbRaw;
  const uploadsPlain =
    uploadsRaw && manifest.encrypted
      ? decryptAes256Gcm(uploadsRaw, options.encryptionKeyHex ?? "")
      : uploadsRaw;

  if (manifest.mode !== "logical_pg") {
    throw new Error(
      `当前 Node 恢复入口仅处理 logical_pg 格式；pg_dump 格式请在隔离容器使用 ops/restore/restore.sh`,
    );
  }

  const logicalPayload = JSON.parse(dbPlain.toString("utf8")) as {
    schema: string;
    databaseName: string;
    tables: Record<
      string,
      {
        columns: string[];
        columnTypes?: Record<string, string>;
        rows: Record<string, unknown>[];
      }
    >;
  };

  // 4. 在隔离目标库/schema 中真实恢复表结构（基于源 schema DDL 克隆无数据的空表结构）与数据
  const pool = new Pool({ connectionString: options.targetConnectionString, max: 2 });
  const tableRowCounts: RestoreReport["tableRowCounts"] = {};
  let targetDatabase = "unknown";

  try {
    const dbRes = await pool.query<{ db: string }>(`SELECT current_database() AS db`);
    targetDatabase = dbRes.rows[0]?.db ?? "unknown";
    ensureSafeTarget(targetDatabase, options.targetSchema, Boolean(options.allowPublicSchema));

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(options.targetSchema)}`);

      for (const [tableName, tableData] of Object.entries(logicalPayload.tables)) {
        const dstTable = `${quoteIdent(options.targetSchema)}.${quoteIdent(tableName)}`;
        const dstExistsRes = await client.query<{ exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM information_schema.tables
             WHERE table_schema = $1 AND table_name = $2
           ) AS exists`,
          [options.targetSchema, tableName],
        );

        if (!dstExistsRes.rows[0]?.exists) {
          const srcExistsRes = await client.query<{ exists: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM information_schema.tables
               WHERE table_schema = $1 AND table_name = $2
             ) AS exists`,
            [manifest.schema, tableName],
          );
          if (srcExistsRes.rows[0]?.exists) {
            await client.query(
              `CREATE TABLE ${dstTable} (LIKE ${quoteIdent(manifest.schema)}.${quoteIdent(tableName)} INCLUDING DEFAULTS)`,
            );
          } else {
            const colDefs = tableData.columns.map((c) => `${quoteIdent(c)} text`).join(", ");
            await client.query(`CREATE TABLE ${dstTable} (${colDefs})`);
          }
        } else {
          await client.query(`TRUNCATE TABLE ${dstTable} CASCADE`);
        }

        // 查询目标表列类型，确保 json/jsonb 数组与对象按 JSON 字符串写入而非 PG 数组格式
        const dstColTypeRes = await client.query<{
          column_name: string;
          data_type: string;
          udt_name: string;
        }>(
          `SELECT column_name, data_type, udt_name
           FROM information_schema.columns
           WHERE table_schema = $1 AND table_name = $2`,
          [options.targetSchema, tableName],
        );
        const colTypeMap = new Map<string, string>();
        for (const c of dstColTypeRes.rows) {
          colTypeMap.set(c.column_name, (c.udt_name || c.data_type).toLowerCase());
        }
        if (tableData.columnTypes) {
          for (const [k, v] of Object.entries(tableData.columnTypes)) {
            if (!colTypeMap.has(k)) {
              colTypeMap.set(k, v.toLowerCase());
            }
          }
        }

        const cols = tableData.columns;
        const colsSql = cols.map((c) => quoteIdent(c)).join(", ");
        const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
        const insertSql = `INSERT INTO ${dstTable} (${colsSql}) VALUES (${placeholders})`;

        for (const row of tableData.rows) {
          const values = cols.map((c) => {
            const rawVal = deserializeDbValue(row[c]);
            const colType = colTypeMap.get(c);
            if (colType === "json" || colType === "jsonb") {
              if (rawVal === null || rawVal === undefined) return null;
              return typeof rawVal === "string" ? rawVal : JSON.stringify(rawVal);
            }
            return rawVal;
          });
          await client.query(insertSql, values);
        }

        const cntRes = await client.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM ${dstTable}`,
        );
        const restored = Number(cntRes.rows[0]?.cnt ?? "0");
        const expected = manifest.tableCounts[tableName] ?? tableData.rows.length;
        tableRowCounts[tableName] = {
          expected,
          restored,
          matched: restored === expected,
        };
      }

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool.end().catch(() => {});
  }

  // 5. 恢复附件到隔离目录并逐文件校验 SHA-256
  const attachmentChecks: RestoreReport["attachmentChecks"] = {
    totalFiles: manifest.uploadsFileCount,
    verifiedFiles: 0,
    mismatchedFiles: [],
  };

  if (options.targetUploadsDir && uploadsPlain) {
    fs.mkdirSync(options.targetUploadsDir, { recursive: true });
    const parsedBundle = JSON.parse(uploadsPlain.toString("utf8")) as {
      files: Array<{
        relativePath: string;
        sha256: string;
        sizeBytes: number;
        dataBase64: string;
      }>;
    };
    const rootResolved = path.resolve(options.targetUploadsDir);
    for (const file of parsedBundle.files) {
      const targetPath = path.resolve(rootResolved, file.relativePath);
      if (!targetPath.startsWith(rootResolved + path.sep) && targetPath !== rootResolved) {
        throw new Error(`检测到越界附件路径，已拒绝恢复: ${file.relativePath}`);
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      const content = Buffer.from(file.dataBase64, "base64");
      fs.writeFileSync(targetPath, content);
      const actualDigest = sha256Buffer(content);
      if (actualDigest === file.sha256) {
        attachmentChecks.verifiedFiles += 1;
      } else {
        attachmentChecks.mismatchedFiles.push(file.relativePath);
      }
    }
  }

  const finishedMs = Date.now();
  const durationMs = finishedMs - startMs;
  const referenceMs = options.referenceTimeIso ? Date.parse(options.referenceTimeIso) : finishedMs;
  const backupCreatedAt = manifest.backupCreatedAt ?? manifest.createdAt;
  // 仅代表样本新鲜度，**不等于持续可保证 RPO**
  const backupAgeSeconds = Math.max(
    0,
    Math.round((referenceMs - Date.parse(backupCreatedAt)) / 1000),
  );
  const restoreScriptDurationSeconds = Number((durationMs / 1000).toFixed(3));

  const rpoTargetSeconds = manifest.rpoTargetSeconds ?? RPO_TARGET_SECONDS;
  const rtoTargetSeconds = manifest.rtoTargetSeconds ?? RTO_TARGET_SECONDS;
  const rpoEval = evaluateRpoGuarantee({
    scheduledBackupIntervalSeconds:
      options.scheduledBackupIntervalSeconds !== undefined
        ? options.scheduledBackupIntervalSeconds
        : manifest.scheduledBackupIntervalSeconds ?? null,
    walArchivingEnabled:
      options.walArchivingEnabled !== undefined
        ? options.walArchivingEnabled
        : manifest.walArchivingEnabled ?? false,
    rpoTargetSeconds,
  });

  const remoteOffsite: RemoteOffsiteInfo = manifest.remoteOffsite
    ? normalizeRemoteOffsite({
        remoteTarget: manifest.remoteOffsite.targetLabel,
        requestedStatus: manifest.remoteOffsite.status,
      }).info
    : {
        configured: false,
        status: "pending_unconfigured",
        targetLabel: null,
      };

  const allTableCountsMatched = Object.values(tableRowCounts).every((t) => t.matched);

  const report: RestoreReport = {
    backupId: manifest.backupId,
    startedAt,
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs,
    targetSchema: options.targetSchema,
    targetDatabase,
    targetUploadsDir: options.targetUploadsDir ?? null,
    checksumVerified: true,
    tableRowCounts,
    allTableCountsMatched,
    attachmentChecks,
    backupCreatedAt,
    backupAgeSeconds,
    scheduledBackupIntervalSeconds: rpoEval.scheduledBackupIntervalSeconds,
    walArchivingEnabled: rpoEval.walArchivingEnabled,
    guaranteedRpoSeconds: rpoEval.guaranteedRpoSeconds,
    rpoTargetSeconds,
    rtoTargetSeconds,
    rpoGuaranteeStatus: rpoEval.rpoGuaranteeStatus,
    rpoExplanation: rpoEval.rpoExplanation,
    restoreScriptDurationSeconds,
    fullServiceRecoveryNote: FULL_SERVICE_RECOVERY_NOTE,
    remoteOffsite,
    // 兼容旧字段
    rpoActualSeconds: backupAgeSeconds,
    rtoActualSeconds: restoreScriptDurationSeconds,
    rpoGapSeconds: backupAgeSeconds - rpoTargetSeconds,
    rtoGapSeconds: Number((restoreScriptDurationSeconds - rtoTargetSeconds).toFixed(3)),
    requiresReconciliation: true,
    postRestoreChecklist: [
      "1. 保持外发邮件与真实抽奖发奖开关处于冻结状态（features.giveaways=false）",
      "2. 执行 pnpm replay-deletions 重放删除墓碑",
      "3. 清空会话表 user_sessions 与待发邮件/风险队列",
      "4. 执行 pnpm reconcile --auto-freeze 核对双分录借贷平衡、成长 XP、签到与发奖快照水位",
      "5. 重建 Meilisearch 索引（pnpm reindex）并人工抽验附件与核心页面",
      "6. 审批确认后方可解冻发奖与切流",
    ],
  };

  if (options.reportPath) {
    fs.mkdirSync(path.dirname(options.reportPath), { recursive: true });
    fs.writeFileSync(options.reportPath, JSON.stringify(report, null, 2), "utf8");
  }

  return report;
}

function getArg(name: string): string | undefined {
  const prefix = `${name}=`;
  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === name && i + 1 < process.argv.length) {
      return process.argv[i + 1];
    }
    if (arg?.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectExecution) {
  const backupDir = getArg("--backup-dir");
  const targetConnectionString =
    getArg("--target-db-url") ?? process.env.RESTORE_DATABASE_URL ?? "";
  const targetSchema = getArg("--target-schema") ?? "";
  const targetUploadsDir = getArg("--target-uploads-dir");
  const reportPath = getArg("--report");
  const scheduleRaw = getArg("--schedule-interval-seconds");
  const scheduledBackupIntervalSeconds =
    scheduleRaw !== undefined && Number.isFinite(Number(scheduleRaw))
      ? Number(scheduleRaw)
      : undefined;
  const walRaw = getArg("--wal-archiving");
  const walArchivingEnabled =
    walRaw !== undefined
      ? ["true", "1", "yes"].includes(walRaw.trim().toLowerCase())
      : undefined;

  if (!backupDir || !targetConnectionString || !targetSchema) {
    console.error(
      "[restore] 用法: tsx ops/restore/restore.ts --backup-dir <dir> --target-db-url <url> --target-schema <isolated_schema> [--target-uploads-dir <dir>] [--report <file>] [--schedule-interval-seconds <sec>] [--wal-archiving true|false]",
    );
    process.exit(1);
  }

  runRestore({
    backupDir,
    targetConnectionString,
    targetSchema,
    targetUploadsDir,
    encryptionKeyHex: process.env.BACKUP_ENCRYPTION_KEY,
    reportPath,
    scheduledBackupIntervalSeconds,
    walArchivingEnabled,
  })
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.allTableCountsMatched || report.attachmentChecks.mismatchedFiles.length > 0) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error("[restore] failed:", err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
