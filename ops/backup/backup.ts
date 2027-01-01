import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";

export const RPO_TARGET_SECONDS = 15 * 60; // 15 分钟（900 秒）
export const RTO_TARGET_SECONDS = 2 * 60 * 60; // 2 小时（7200 秒）
export const DEFAULT_RETENTION_DAYS = 30;
export const BACKUP_DIR_PREFIX = "openforum-backup-";
export const REMOTE_PROTOCOL_PREFIXES = [
  "s3://",
  "rclone:",
  "sftp://",
  "rsync://",
  "remote:",
] as const;

export type RpoGuaranteeStatus =
  | "meets_target"
  | "exceeds_target_without_wal"
  | "unscheduled";

export type RemoteOffsiteStatus = "synced" | "failed" | "pending_unconfigured";

export interface RemoteOffsiteInfo {
  configured: boolean;
  status: RemoteOffsiteStatus;
  targetLabel: string | null;
}

export interface RpoEvaluationResult {
  scheduledBackupIntervalSeconds: number | null;
  walArchivingEnabled: boolean;
  guaranteedRpoSeconds: number | null;
  rpoTargetSeconds: number;
  rpoGuaranteeStatus: RpoGuaranteeStatus;
  rpoExplanation: string;
}

export interface BackupStatusFilePayload {
  lastAttemptAt: string;
  lastSuccessAt: string | null;
  lastStatus: "ok" | "failed";
  lastError: string | null;
  lastBackupId: string | null;
  backupCreatedAt: string | null;
  scheduledIntervalSeconds: number | null;
  walArchivingEnabled: boolean;
  guaranteedRpoSeconds: number | null;
  rpoTargetSeconds: number;
  rpoGuaranteeStatus: RpoGuaranteeStatus;
  rpoExplanation: string;
  uploadsFileCount: number | null;
  tableCount: number | null;
  diskUsedPercent: number | null;
  remoteOffsite: RemoteOffsiteInfo;
}

export interface BackupFileEntry {
  relativePath: string;
  sizeBytes: number;
  sha256: string;
}

export interface BackupManifest {
  formatVersion: "1.0";
  backupId: string;
  createdAt: string;
  finishedAt: string;
  durationMs: number;
  mode: "pg_dump" | "logical_pg";
  databaseName: string;
  schema: string;
  pgVersion: string;
  /** 备份创建时间 ISO（与 createdAt 一致，作为权威口径字段） */
  backupCreatedAt: string;
  /**
   * 本次校验/生成时刻距 backupCreatedAt 的秒数。
   * 仅代表样本新鲜度，**不等于持续可保证 RPO**。
   */
  backupAgeSeconds: number;
  /** 实际计划备份间隔秒数（如 21600 = 6 小时；未提供时为 null） */
  scheduledBackupIntervalSeconds: number | null;
  /** 是否已启用持续 WAL 归档（默认 false） */
  walArchivingEnabled: boolean;
  /** 实际可保证 RPO（无持续 WAL 归档时 = scheduledBackupIntervalSeconds；未配置计划间隔时为 null） */
  guaranteedRpoSeconds: number | null;
  rpoTargetSeconds: number;
  rtoTargetSeconds: number;
  rpoGuaranteeStatus: RpoGuaranteeStatus;
  rpoExplanation: string;
  remoteOffsite: RemoteOffsiteInfo;
  encrypted: boolean;
  encryptionAlgorithm: "aes-256-gcm" | null;
  dbFile: string;
  dbSizeBytes: number;
  dbSha256: string;
  tableCounts: Record<string, number>;
  uploadsPresent: boolean;
  uploadsFileCount: number;
  uploadsFiles: BackupFileEntry[];
  uploadsBundleFile: string | null;
  uploadsBundleSha256: string | null;
  giveawayWatermark: {
    latestDrawnAt: string | null;
    latestAwardDeliveredAt: string | null;
    totalAwards: number;
    totalTransfers: number;
  };
  excludesSecrets: true;
}

export interface RunBackupOptions {
  connectionString: string;
  outputDir: string;
  uploadsDir?: string;
  schema?: string;
  mode?: "auto" | "pg_dump" | "logical_pg";
  tables?: string[];
  encryptionKeyHex?: string;
  retentionDays?: number;
  backupId?: string;
  scheduledBackupIntervalSeconds?: number | null;
  walArchivingEnabled?: boolean;
  statusFile?: string;
  remoteTarget?: string | null;
  remoteOffsiteStatus?: RemoteOffsiteStatus;
  remoteSync?: (
    target: string,
    backupDir: string,
  ) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
  diskUsedPercentOverride?: number | null;
}

export interface RunBackupResult {
  backupDir: string;
  manifestPath: string;
  manifest: BackupManifest;
  prunedDirs: string[];
  statusFile?: string;
  statusPayload?: BackupStatusFilePayload;
}

export function sanitizeErrorMessage(raw: string): string {
  return raw
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[REDACTED_DSN]")
    .replace(/(password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, "$1[REDACTED]@")
    .slice(0, 300);
}

export function normalizePositiveIntervalSeconds(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num);
}

/**
 * 严格区分「单次备份样本年龄」与「持续可保证 RPO」。
 * 无持续 WAL 归档时，单次立即恢复的样本年龄不可作为持续 15 分钟 RPO 达标证据，
 * 实际可保证 RPO 严格等于计划备份间隔。
 */
export function evaluateRpoGuarantee(params: {
  scheduledBackupIntervalSeconds?: number | null;
  walArchivingEnabled?: boolean;
  rpoTargetSeconds?: number;
}): RpoEvaluationResult {
  const scheduled = normalizePositiveIntervalSeconds(params.scheduledBackupIntervalSeconds);
  const walEnabled = Boolean(params.walArchivingEnabled);
  const target = normalizePositiveIntervalSeconds(params.rpoTargetSeconds) ?? RPO_TARGET_SECONDS;

  if (walEnabled) {
    const guaranteed = scheduled !== null && scheduled < target ? scheduled : target;
    const scheduleText =
      scheduled !== null
        ? `${scheduled} 秒（约 ${(scheduled / 3600).toFixed(1)} 小时）`
        : "未指定";
    return {
      scheduledBackupIntervalSeconds: scheduled,
      walArchivingEnabled: true,
      guaranteedRpoSeconds: guaranteed,
      rpoTargetSeconds: target,
      rpoGuaranteeStatus: "meets_target",
      rpoExplanation: `已启用持续 WAL 归档，目标 RPO 为 ${target} 秒（${Math.round(target / 60)} 分钟），基础备份计划间隔为 ${scheduleText}；需持续监控 WAL 归档延迟，单次立即恢复样本年龄仍仅代表样本新鲜度，不等同于持续 RPO 证明。`,
    };
  }

  if (scheduled === null) {
    return {
      scheduledBackupIntervalSeconds: null,
      walArchivingEnabled: false,
      guaranteedRpoSeconds: null,
      rpoTargetSeconds: target,
      rpoGuaranteeStatus: "unscheduled",
      rpoExplanation: `未启用持续 WAL 归档且未提供计划备份间隔，无法保证持续 RPO。单次备份后立即恢复的样本年龄仅代表样本新鲜度，不可作为持续 ${Math.round(target / 60)} 分钟 RPO 达标证据。`,
    };
  }

  if (scheduled <= target) {
    return {
      scheduledBackupIntervalSeconds: scheduled,
      walArchivingEnabled: false,
      guaranteedRpoSeconds: scheduled,
      rpoTargetSeconds: target,
      rpoGuaranteeStatus: "meets_target",
      rpoExplanation: `未启用持续 WAL 归档，实际可保证 RPO 等于计划备份间隔 ${scheduled} 秒（满足 ${target} 秒目标）。单次立即恢复的样本年龄仅代表样本新鲜度，须依赖定时任务持续履约保障。`,
    };
  }

  const hoursLabel =
    scheduled >= 3600
      ? `约 ${(scheduled / 3600).toFixed(1)} 小时`
      : `约 ${Math.round(scheduled / 60)} 分钟`;
  return {
    scheduledBackupIntervalSeconds: scheduled,
    walArchivingEnabled: false,
    guaranteedRpoSeconds: scheduled,
    rpoTargetSeconds: target,
    rpoGuaranteeStatus: "exceeds_target_without_wal",
    rpoExplanation: `未启用持续 WAL 归档，实际可保证 RPO 等于计划备份间隔 ${scheduled} 秒（${hoursLabel}），超出 ${target} 秒（${Math.round(target / 60)} 分钟）目标。单次备份后立即恢复的样本年龄仅代表样本新鲜度，不可作为持续 ${Math.round(target / 60)} 分钟 RPO 达标证据。`,
  };
}

export interface RemoteTargetValidation {
  isRemote: boolean;
  protocol: (typeof REMOTE_PROTOCOL_PREFIXES)[number] | null;
  targetLabel: string | null;
  reason?: string;
}

function redactRemoteTargetLabel(raw: string): string {
  return raw
    .trim()
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, "$1")
    .split("?")[0]!
    .slice(0, 120);
}

/**
 * 严格校验异机备份目标：仅接受远程协议前缀（s3://、rclone:、sftp://、rsync:// 或显式 remote: 标记）。
 * 严禁把本机目录（如 /var/backups/...、./offsite、C:\...、file://...）冒充为异机备份。
 */
export function validateRemoteTarget(remoteTarget?: string | null): RemoteTargetValidation {
  const trimmed = remoteTarget?.trim() ?? "";
  if (!trimmed) {
    return {
      isRemote: false,
      protocol: null,
      targetLabel: null,
      reason: "未配置异机备份目标",
    };
  }

  const lower = trimmed.toLowerCase();
  const matchedPrefix = REMOTE_PROTOCOL_PREFIXES.find((prefix) => lower.startsWith(prefix)) ?? null;
  if (!matchedPrefix) {
    return {
      isRemote: false,
      protocol: null,
      targetLabel: "rejected-local-path",
      reason: `拒绝非远程目标：仅接受 ${REMOTE_PROTOCOL_PREFIXES.join(" / ")} 前缀，严禁将本机目录记为异机备份`,
    };
  }

  const remainder = trimmed.slice(matchedPrefix.length).trim();
  if (!remainder) {
    return {
      isRemote: false,
      protocol: null,
      targetLabel: "invalid-remote-target",
      reason: "远程目标前缀后缺少实际目标位置",
    };
  }

  return {
    isRemote: true,
    protocol: matchedPrefix,
    targetLabel: redactRemoteTargetLabel(trimmed),
  };
}

export function normalizeRemoteOffsite(params: {
  remoteTarget?: string | null;
  requestedStatus?: RemoteOffsiteStatus;
}): { info: RemoteOffsiteInfo; warning?: string } {
  const trimmed = params.remoteTarget?.trim() ?? "";
  if (!trimmed) {
    return {
      info: {
        configured: false,
        status: "pending_unconfigured",
        targetLabel: null,
      },
    };
  }

  const check = validateRemoteTarget(trimmed);
  if (!check.isRemote) {
    // 严禁把本机路径标记为 synced，即使外部强传 requestedStatus = "synced"
    return {
      info: {
        configured: false,
        status: "failed",
        targetLabel: check.targetLabel,
      },
      warning: check.reason,
    };
  }

  const status: RemoteOffsiteStatus = params.requestedStatus ?? "pending_unconfigured";
  return {
    info: {
      configured: true,
      status,
      targetLabel: check.targetLabel,
    },
  };
}

export function detectDiskUsedPercent(targetDir: string): number | null {
  try {
    let probe = path.resolve(targetDir);
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) return null;
      probe = parent;
    }
    const stat = fs.statfsSync(probe);
    const blocks = Number(stat.blocks);
    const bfree = Number(stat.bfree);
    const bavail = Number(stat.bavail);
    if (!Number.isFinite(blocks) || blocks <= 0) return null;
    const used = Math.max(0, blocks - bfree);
    const userTotal = used + Math.max(0, bavail);
    const ratio = userTotal > 0 ? used / userTotal : used / blocks;
    return Math.min(100, Math.max(0, Math.round(ratio * 1000) / 10));
  } catch {
    return null;
  }
}

export function readExistingStatusFile(statusFilePath: string): Partial<BackupStatusFilePayload> | null {
  try {
    if (!fs.existsSync(statusFilePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(statusFilePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Partial<BackupStatusFilePayload>;
  } catch {
    return null;
  }
}

/**
 * 原子写入备份状态 JSON（同目录临时文件 + fsync + rename），防止读取方读到半截 JSON。
 */
export function writeStatusFileAtomic(
  statusFilePath: string,
  payload: BackupStatusFilePayload,
): void {
  const absPath = path.resolve(statusFilePath);
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(absPath)}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString("hex")}`,
  );
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  let fd: number | null = null;
  try {
    // status.json 仅含脱敏元数据（零凭据/密钥），0o644 允许只读挂载的 web 容器 (uid 1001) 读取
    fd = fs.openSync(tmpPath, "w", 0o644);
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, absPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256File(filePath: string): string {
  return sha256Buffer(fs.readFileSync(filePath));
}

function quoteIdent(ident: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(ident)) {
    throw new Error(`非法 SQL 标识符: ${ident}`);
  }
  return `"${ident}"`;
}

function encryptAes256Gcm(plaintext: Buffer, keyHex: string): Buffer {
  const key = Buffer.from(keyHex.trim(), "hex");
  if (key.length !== 32) {
    throw new Error("BACKUP_ENCRYPTION_KEY 必须为 32 字节（64 位十六进制字符）");
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  // 格式: magic(4) + iv(12) + tag(16) + ciphertext
  return Buffer.concat([Buffer.from("OFBK"), iv, tag, ciphertext]);
}

function walkFiles(rootDir: string, currentDir = rootDir): BackupFileEntry[] {
  if (!fs.existsSync(rootDir)) return [];
  const entries: BackupFileEntry[] = [];
  for (const dirent of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, dirent.name);
    if (dirent.isDirectory()) {
      entries.push(...walkFiles(rootDir, full));
    } else if (dirent.isFile()) {
      const rel = path.relative(rootDir, full).replaceAll("\\", "/");
      const lower = rel.toLowerCase();
      // 严禁把明文 .env 或私钥文件纳入备份清单
      if (
        lower === ".env" ||
        lower.endsWith("/.env") ||
        lower.endsWith(".pem") ||
        lower.endsWith(".key")
      ) {
        continue;
      }
      const buf = fs.readFileSync(full);
      entries.push({
        relativePath: rel,
        sizeBytes: buf.length,
        sha256: sha256Buffer(buf),
      });
    }
  }
  entries.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return entries;
}

function serializeDbValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (Buffer.isBuffer(value)) return { __type: "buffer_base64", data: value.toString("base64") };
  return value;
}

function hasPgDumpBinary(): boolean {
  try {
    execFileSync("pg_dump", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function pruneExpiredBackups(outputDir: string, retentionDays: number): string[] {
  if (!fs.existsSync(outputDir) || retentionDays <= 0) return [];
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const pruned: string[] = [];
  for (const dirent of fs.readdirSync(outputDir, { withFileTypes: true })) {
    if (!dirent.isDirectory() || !dirent.name.startsWith(BACKUP_DIR_PREFIX)) continue;
    const full = path.join(outputDir, dirent.name);
    const manifestFile = path.join(full, "manifest.json");
    let ts = fs.statSync(full).mtimeMs;
    if (fs.existsSync(manifestFile)) {
      try {
        const m = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as { createdAt?: string };
        if (m.createdAt) {
          const parsed = Date.parse(m.createdAt);
          if (Number.isFinite(parsed)) ts = parsed;
        }
      } catch {
        // 跳过损坏清单，保留供人工排查
        continue;
      }
    }
    if (ts < cutoff) {
      fs.rmSync(full, { recursive: true, force: true });
      pruned.push(full);
    }
  }
  return pruned;
}

export async function runBackup(options: RunBackupOptions): Promise<RunBackupResult> {
  const startMs = Date.now();
  const createdAt = new Date(startMs).toISOString();
  const rpoEval = evaluateRpoGuarantee({
    scheduledBackupIntervalSeconds: options.scheduledBackupIntervalSeconds,
    walArchivingEnabled: options.walArchivingEnabled,
    rpoTargetSeconds: RPO_TARGET_SECONDS,
  });
  const remoteInit = normalizeRemoteOffsite({
    remoteTarget: options.remoteTarget,
    requestedStatus: options.remoteOffsiteStatus,
  });
  const initialDiskUsedPercent =
    options.diskUsedPercentOverride !== undefined
      ? options.diskUsedPercentOverride
      : detectDiskUsedPercent(options.outputDir);

  const persistFailedStatus = (err: unknown): void => {
    if (!options.statusFile) return;
    const prev = readExistingStatusFile(options.statusFile);
    const rawMsg = err instanceof Error ? err.message : String(err);
    const payload: BackupStatusFilePayload = {
      lastAttemptAt: new Date().toISOString(),
      lastSuccessAt: typeof prev?.lastSuccessAt === "string" ? prev.lastSuccessAt : null,
      lastStatus: "failed",
      lastError: sanitizeErrorMessage(rawMsg),
      lastBackupId: typeof prev?.lastBackupId === "string" ? prev.lastBackupId : null,
      backupCreatedAt: typeof prev?.backupCreatedAt === "string" ? prev.backupCreatedAt : null,
      scheduledIntervalSeconds: rpoEval.scheduledBackupIntervalSeconds,
      walArchivingEnabled: rpoEval.walArchivingEnabled,
      guaranteedRpoSeconds: rpoEval.guaranteedRpoSeconds,
      rpoTargetSeconds: rpoEval.rpoTargetSeconds,
      rpoGuaranteeStatus: rpoEval.rpoGuaranteeStatus,
      rpoExplanation: rpoEval.rpoExplanation,
      uploadsFileCount: typeof prev?.uploadsFileCount === "number" ? prev.uploadsFileCount : null,
      tableCount: typeof prev?.tableCount === "number" ? prev.tableCount : null,
      diskUsedPercent:
        options.diskUsedPercentOverride !== undefined
          ? options.diskUsedPercentOverride
          : detectDiskUsedPercent(options.outputDir) ?? initialDiskUsedPercent,
      remoteOffsite: remoteInit.info,
    };
    writeStatusFileAtomic(options.statusFile, payload);
  };

  try {
    const schema = options.schema?.trim() || "public";
    quoteIdent(schema);

    const safeStamp = createdAt.replace(/[:.]/g, "-");
    const backupId =
      options.backupId ?? `${BACKUP_DIR_PREFIX}${safeStamp}-${crypto.randomBytes(3).toString("hex")}`;
    const backupDir = path.join(options.outputDir, backupId);
    fs.mkdirSync(backupDir, { recursive: true });

    const pool = new Pool({ connectionString: options.connectionString, max: 2 });
    const tableCounts: Record<string, number> = {};
    let pgVersion = "unknown";
    let databaseName = "unknown";
    const giveawayWatermark: BackupManifest["giveawayWatermark"] = {
      latestDrawnAt: null,
      latestAwardDeliveredAt: null,
      totalAwards: 0,
      totalTransfers: 0,
    };

    let mode: "pg_dump" | "logical_pg";
    if (options.mode === "pg_dump") {
      if (!hasPgDumpBinary()) {
        await pool.end().catch(() => {});
        throw new Error("未检测到 pg_dump 二进制，请改用 mode=logical_pg 或在容器内执行 ops/backup/backup.sh");
      }
      mode = "pg_dump";
    } else if (options.mode === "logical_pg") {
      mode = "logical_pg";
    } else {
      mode = hasPgDumpBinary() ? "pg_dump" : "logical_pg";
    }

    let dbBuf: Buffer;
    let dbFileBase: string;

    try {
      const metaRes = await pool.query<{ ver: string; db: string }>(
        `SELECT version() AS ver, current_database() AS db`,
      );
      pgVersion = metaRes.rows[0]?.ver ?? "unknown";
      databaseName = metaRes.rows[0]?.db ?? "unknown";

      const tablesRes = await pool.query<{ table_name: string }>(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = $1 AND table_type = 'BASE TABLE'
         ORDER BY table_name ASC`,
        [schema],
      );
      let tableNames = tablesRes.rows.map((r) => r.table_name);
      if (options.tables && options.tables.length > 0) {
        const allowed = new Set(options.tables);
        tableNames = tableNames.filter((t) => allowed.has(t));
      }

      for (const tbl of tableNames) {
        const cRes = await pool.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM ${quoteIdent(schema)}.${quoteIdent(tbl)}`,
        );
        tableCounts[tbl] = Number(cRes.rows[0]?.cnt ?? "0");
      }

      // 记录发奖与转账水位线，供灾备恢复时核对是否旧于外部已发奖记录（X037 / Q068）
      if (tableNames.includes("draws")) {
        const r = await pool.query<{ dt: Date | null }>(
          `SELECT max("committed_at") AS dt FROM ${quoteIdent(schema)}."draws"`,
        );
        giveawayWatermark.latestDrawnAt = r.rows[0]?.dt ? new Date(r.rows[0].dt).toISOString() : null;
      }
      if (tableNames.includes("awards")) {
        const r = await pool.query<{ dt: Date | null; cnt: string }>(
          `SELECT max("delivered_at") AS dt, count(*)::text AS cnt FROM ${quoteIdent(schema)}."awards"`,
        );
        giveawayWatermark.latestAwardDeliveredAt = r.rows[0]?.dt
          ? new Date(r.rows[0].dt).toISOString()
          : null;
        giveawayWatermark.totalAwards = Number(r.rows[0]?.cnt ?? "0");
      }
      if (tableNames.includes("transfers")) {
        const r = await pool.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM ${quoteIdent(schema)}."transfers"`,
        );
        giveawayWatermark.totalTransfers = Number(r.rows[0]?.cnt ?? "0");
      }

      if (mode === "pg_dump") {
        dbFileBase = "database.dump";
        const tmpDump = path.join(backupDir, dbFileBase);
        const args = [
          "--format=custom",
          "--no-owner",
          "--no-privileges",
          `--schema=${schema}`,
          `--dbname=${options.connectionString}`,
          `--file=${tmpDump}`,
        ];
        if (options.tables && options.tables.length > 0) {
          for (const tbl of tableNames) {
            args.push(`--table=${schema}.${tbl}`);
          }
        }
        try {
          execFileSync("pg_dump", args, {
            env: { ...process.env, PGDATABASE: undefined, PGHOST: undefined, PGUSER: undefined },
            input: undefined,
            stdio: "pipe",
          });
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          throw new Error(`pg_dump 执行失败: ${sanitizeErrorMessage(rawMsg)}`);
        }
        dbBuf = fs.readFileSync(tmpDump);
        fs.unlinkSync(tmpDump);
      } else {
        dbFileBase = "database-logical.json";
        const tablesData: Record<
          string,
          {
            columns: string[];
            columnTypes: Record<string, string>;
            rows: Record<string, unknown>[];
          }
        > = {};
        for (const tbl of tableNames) {
          const colRes = await pool.query<{ column_name: string; data_type: string; udt_name: string }>(
            `SELECT column_name, data_type, udt_name
             FROM information_schema.columns
             WHERE table_schema = $1 AND table_name = $2
             ORDER BY ordinal_position ASC`,
            [schema, tbl],
          );
          const columns = colRes.rows.map((c) => c.column_name);
          const columnTypes: Record<string, string> = {};
          for (const c of colRes.rows) {
            columnTypes[c.column_name] = c.udt_name || c.data_type;
          }
          const rowRes = await pool.query<Record<string, unknown>>(
            `SELECT * FROM ${quoteIdent(schema)}.${quoteIdent(tbl)}`,
          );
          tablesData[tbl] = {
            columns,
            columnTypes,
            rows: rowRes.rows.map((row) => {
              const out: Record<string, unknown> = {};
              for (const col of columns) {
                out[col] = serializeDbValue(row[col]);
              }
              return out;
            }),
          };
        }
        const payload = {
          schema,
          databaseName,
          exportedAt: createdAt,
          tables: tablesData,
        };
        dbBuf = Buffer.from(JSON.stringify(payload), "utf8");
      }
    } finally {
      await pool.end().catch(() => {});
    }

    const encrypted = Boolean(options.encryptionKeyHex?.trim());
    const dbFile = encrypted ? `${dbFileBase}.enc` : dbFileBase;
    const dbOut = encrypted ? encryptAes256Gcm(dbBuf, options.encryptionKeyHex!) : dbBuf;
    fs.writeFileSync(path.join(backupDir, dbFile), dbOut);
    const dbSha256 = sha256Buffer(dbOut);

    // 备份附件目录（逐文件清单 + 归档副本，绝不包含 .env 与私钥）
    const uploadsPresent = Boolean(options.uploadsDir && fs.existsSync(options.uploadsDir));
    const uploadsFiles = uploadsPresent ? walkFiles(options.uploadsDir!) : [];
    let uploadsBundleFile: string | null = null;
    let uploadsBundleSha256: string | null = null;

    if (uploadsPresent) {
      const bundlePayload = {
        files: uploadsFiles.map((entry) => ({
          relativePath: entry.relativePath,
          sha256: entry.sha256,
          sizeBytes: entry.sizeBytes,
          dataBase64: fs.readFileSync(path.join(options.uploadsDir!, entry.relativePath)).toString("base64"),
        })),
      };
      const rawBundle = Buffer.from(JSON.stringify(bundlePayload), "utf8");
      uploadsBundleFile = encrypted ? "uploads-bundle.json.enc" : "uploads-bundle.json";
      const outBundle = encrypted
        ? encryptAes256Gcm(rawBundle, options.encryptionKeyHex!)
        : rawBundle;
      fs.writeFileSync(path.join(backupDir, uploadsBundleFile), outBundle);
      uploadsBundleSha256 = sha256Buffer(outBundle);
    }

    // 受控异机同步钩子（仅当目标通过远程协议前缀校验且提供 remoteSync 时执行）
    let remoteOffsite: RemoteOffsiteInfo = remoteInit.info;
    if (remoteInit.warning) {
      console.warn(`[backup] ${remoteInit.warning}`);
    }
    if (remoteOffsite.configured && options.remoteTarget && options.remoteSync) {
      try {
        const syncRes = await options.remoteSync(options.remoteTarget.trim(), backupDir);
        remoteOffsite = {
          configured: true,
          status: syncRes.ok ? "synced" : "failed",
          targetLabel: remoteOffsite.targetLabel,
        };
      } catch {
        remoteOffsite = {
          configured: true,
          status: "failed",
          targetLabel: remoteOffsite.targetLabel,
        };
      }
    }

    const finishedMs = Date.now();
    const finishedAt = new Date(finishedMs).toISOString();
    const backupAgeSeconds = Math.max(0, Math.round((finishedMs - startMs) / 1000));
    const manifest: BackupManifest = {
      formatVersion: "1.0",
      backupId,
      createdAt,
      finishedAt,
      durationMs: finishedMs - startMs,
      mode,
      databaseName,
      schema,
      pgVersion,
      backupCreatedAt: createdAt,
      backupAgeSeconds,
      scheduledBackupIntervalSeconds: rpoEval.scheduledBackupIntervalSeconds,
      walArchivingEnabled: rpoEval.walArchivingEnabled,
      guaranteedRpoSeconds: rpoEval.guaranteedRpoSeconds,
      rpoTargetSeconds: rpoEval.rpoTargetSeconds,
      rtoTargetSeconds: RTO_TARGET_SECONDS,
      rpoGuaranteeStatus: rpoEval.rpoGuaranteeStatus,
      rpoExplanation: rpoEval.rpoExplanation,
      remoteOffsite,
      encrypted,
      encryptionAlgorithm: encrypted ? "aes-256-gcm" : null,
      dbFile,
      dbSizeBytes: dbOut.length,
      dbSha256,
      tableCounts,
      uploadsPresent,
      uploadsFileCount: uploadsFiles.length,
      uploadsFiles,
      uploadsBundleFile,
      uploadsBundleSha256,
      giveawayWatermark,
      excludesSecrets: true,
    };

    const manifestPath = path.join(backupDir, "manifest.json");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

    // 生成配套 SHA256SUMS，供运维脚本校验
    const sumLines = [`${dbSha256}  ${dbFile}`, `${sha256File(manifestPath)}  manifest.json`];
    if (uploadsBundleFile && uploadsBundleSha256) {
      sumLines.push(`${uploadsBundleSha256}  ${uploadsBundleFile}`);
    }
    fs.writeFileSync(path.join(backupDir, "SHA256SUMS"), `${sumLines.join("\n")}\n`, "utf8");

    const prunedDirs = pruneExpiredBackups(
      options.outputDir,
      options.retentionDays ?? DEFAULT_RETENTION_DAYS,
    );

    let statusPayload: BackupStatusFilePayload | undefined;
    if (options.statusFile) {
      statusPayload = {
        lastAttemptAt: finishedAt,
        lastSuccessAt: finishedAt,
        lastStatus: "ok",
        lastError: null,
        lastBackupId: backupId,
        backupCreatedAt: createdAt,
        scheduledIntervalSeconds: rpoEval.scheduledBackupIntervalSeconds,
        walArchivingEnabled: rpoEval.walArchivingEnabled,
        guaranteedRpoSeconds: rpoEval.guaranteedRpoSeconds,
        rpoTargetSeconds: rpoEval.rpoTargetSeconds,
        rpoGuaranteeStatus: rpoEval.rpoGuaranteeStatus,
        rpoExplanation: rpoEval.rpoExplanation,
        uploadsFileCount: manifest.uploadsFileCount,
        tableCount: Object.keys(manifest.tableCounts).length,
        diskUsedPercent:
          options.diskUsedPercentOverride !== undefined
            ? options.diskUsedPercentOverride
            : detectDiskUsedPercent(options.outputDir),
        remoteOffsite,
      };
      writeStatusFileAtomic(options.statusFile, statusPayload);
    }

    return {
      backupDir,
      manifestPath,
      manifest,
      prunedDirs,
      statusFile: options.statusFile,
      statusPayload,
    };
  } catch (err) {
    persistFailedStatus(err);
    throw err;
  }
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

function parseBoolEnv(val?: string): boolean {
  if (!val) return false;
  const normalized = val.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

function parseRemoteStatusArg(val?: string): RemoteOffsiteStatus | undefined {
  if (!val) return undefined;
  const trimmed = val.trim();
  if (trimmed === "synced" || trimmed === "failed" || trimmed === "pending_unconfigured") {
    return trimmed;
  }
  return undefined;
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectExecution) {
  const connectionString =
    getArg("--db-url") ?? process.env.BACKUP_DATABASE_URL ?? process.env.DATABASE_URL ?? "";
  const outputDir =
    getArg("--out") ?? process.env.BACKUP_DESTINATION ?? path.join(process.cwd(), "data", "backups");
  const uploadsDir = getArg("--uploads") ?? process.env.UPLOAD_DIR;
  const schema = getArg("--schema") ?? "public";
  const modeArg = (getArg("--mode") ?? "logical_pg") as "auto" | "pg_dump" | "logical_pg";
  const retentionDays = Number(getArg("--retention-days") ?? DEFAULT_RETENTION_DAYS);
  const scheduleIntervalSeconds = normalizePositiveIntervalSeconds(
    getArg("--schedule-interval-seconds") ?? process.env.BACKUP_SCHEDULE_INTERVAL_SECONDS,
  );
  const walArchivingEnabled = parseBoolEnv(
    getArg("--wal-archiving") ?? process.env.BACKUP_WAL_ARCHIVING_ENABLED,
  );
  const statusFile = getArg("--status-file") ?? process.env.BACKUP_STATUS_FILE;
  const remoteTarget = getArg("--remote-target") ?? process.env.BACKUP_REMOTE_TARGET;
  const remoteOffsiteStatus = parseRemoteStatusArg(getArg("--remote-status"));
  const diskOverrideRaw = getArg("--disk-used-percent");
  const diskUsedPercentOverride =
    diskOverrideRaw !== undefined && Number.isFinite(Number(diskOverrideRaw))
      ? Number(diskOverrideRaw)
      : undefined;

  if (!connectionString) {
    if (statusFile) {
      const prev = readExistingStatusFile(statusFile);
      const rpoEval = evaluateRpoGuarantee({
        scheduledBackupIntervalSeconds: scheduleIntervalSeconds,
        walArchivingEnabled,
      });
      const remoteInit = normalizeRemoteOffsite({ remoteTarget, requestedStatus: remoteOffsiteStatus });
      writeStatusFileAtomic(statusFile, {
        lastAttemptAt: new Date().toISOString(),
        lastSuccessAt: typeof prev?.lastSuccessAt === "string" ? prev.lastSuccessAt : null,
        lastStatus: "failed",
        lastError: "缺少 --db-url 或 DATABASE_URL",
        lastBackupId: typeof prev?.lastBackupId === "string" ? prev.lastBackupId : null,
        backupCreatedAt: typeof prev?.backupCreatedAt === "string" ? prev.backupCreatedAt : null,
        scheduledIntervalSeconds: rpoEval.scheduledBackupIntervalSeconds,
        walArchivingEnabled: rpoEval.walArchivingEnabled,
        guaranteedRpoSeconds: rpoEval.guaranteedRpoSeconds,
        rpoTargetSeconds: rpoEval.rpoTargetSeconds,
        rpoGuaranteeStatus: rpoEval.rpoGuaranteeStatus,
        rpoExplanation: rpoEval.rpoExplanation,
        uploadsFileCount: typeof prev?.uploadsFileCount === "number" ? prev.uploadsFileCount : null,
        tableCount: typeof prev?.tableCount === "number" ? prev.tableCount : null,
        diskUsedPercent: diskUsedPercentOverride ?? detectDiskUsedPercent(outputDir),
        remoteOffsite: remoteInit.info,
      });
    }
    console.error("[backup] 缺少 --db-url 或 DATABASE_URL");
    process.exit(1);
  }

  runBackup({
    connectionString,
    outputDir,
    uploadsDir,
    schema,
    mode: modeArg,
    encryptionKeyHex: process.env.BACKUP_ENCRYPTION_KEY,
    retentionDays: Number.isFinite(retentionDays) ? retentionDays : DEFAULT_RETENTION_DAYS,
    scheduledBackupIntervalSeconds: scheduleIntervalSeconds,
    walArchivingEnabled,
    statusFile,
    remoteTarget,
    remoteOffsiteStatus,
    diskUsedPercentOverride,
  })
    .then((res) => {
      console.log(
        JSON.stringify(
          {
            ok: true,
            backupDir: res.backupDir,
            backupId: res.manifest.backupId,
            mode: res.manifest.mode,
            durationMs: res.manifest.durationMs,
            tableCount: Object.keys(res.manifest.tableCounts).length,
            uploadsFileCount: res.manifest.uploadsFileCount,
            encrypted: res.manifest.encrypted,
            prunedCount: res.prunedDirs.length,
            backupCreatedAt: res.manifest.backupCreatedAt,
            scheduledBackupIntervalSeconds: res.manifest.scheduledBackupIntervalSeconds,
            walArchivingEnabled: res.manifest.walArchivingEnabled,
            guaranteedRpoSeconds: res.manifest.guaranteedRpoSeconds,
            rpoGuaranteeStatus: res.manifest.rpoGuaranteeStatus,
            remoteOffsite: res.manifest.remoteOffsite,
            statusFile: res.statusFile ?? null,
          },
          null,
          2,
        ),
      );
    })
    .catch((err) => {
      console.error(
        "[backup] failed:",
        sanitizeErrorMessage(err instanceof Error ? err.message : String(err)),
      );
      process.exitCode = 1;
    });
}
