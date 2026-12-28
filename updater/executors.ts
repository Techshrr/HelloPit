import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { runBackup } from "../ops/backup/backup";
import type { ReleaseManifest } from "./manifest";
import {
  ALL_UPDATER_CAPABILITIES,
  describeCapabilities,
  type UpdaterCapabilityName,
  type UpdaterHooks,
} from "./state-machine";

const execFileAsync = promisify(execFile);

export type UpdaterExecutionMode =
  | "disabled"
  | "managed_process"
  | "managed_local_containers";

export interface MaintenanceFileState {
  enabled: boolean;
  reason: string;
  jobId: string;
  updatedAt: string;
}

export interface ActiveStateFile {
  activeSlot: "previous" | "candidate";
  activeDigest: string;
  previousDigest: string | null;
  activeUrl: string;
  updatedAt: string;
  jobId: string;
  releaseId?: string;
}

export interface ControlledExecutorConfig {
  mode: UpdaterExecutionMode;
  backupDir?: string;
  workDir?: string;
  requiredDiskBytes?: number;
  maintenanceFile?: string;
  activeStateFile?: string;
  backupDatabaseUrl?: string;
  migrationDatabaseUrl?: string;
  migrationsDir?: string;
  uploadsDir?: string;
  backupEncryptionKey?: string;
  backupMode?: "auto" | "pg_dump" | "logical_pg";
  backupSchema?: string;
  backupTables?: string[];
  allowedProcessRoot?: string;
  candidateEntryScript?: string;
  previousEntryScript?: string;
  candidatePort?: number;
  previousPort?: number;
  healthTimeoutMs?: number;
  healthIntervalMs?: number;
  initialDigest?: string;
  allowedImageRepos?: string[];
  containerComposeFile?: string;
  containerProjectName?: string;
  candidateHealthUrl?: string;
  previousHealthUrl?: string;
}

export interface ControlledExecutorBundle {
  mode: UpdaterExecutionMode;
  hooks: UpdaterHooks;
  capabilities: Record<UpdaterCapabilityName, boolean>;
  missingCapabilities: UpdaterCapabilityName[];
  maintenanceFile: string | null;
  activeStateFile: string | null;
  cleanup: () => Promise<void>;
}

const IMMUTABLE_DIGEST_PATTERN = /^([a-z0-9./:_-]+)@sha256:([0-9a-f]{64})$/;
const SHELL_META_PATTERN = /[;&|`$<>(){}\[\]*?!]/;
const MIGRATION_LOCK_KEY = 71020261;

/**
 * 检测待执行 SQL 是否包含破坏性/不可逆 DDL。
 * 仅允许向后兼容的增量（expand）迁移通过在线升级器执行。
 */
const DESTRUCTIVE_SQL_PATTERNS: readonly RegExp[] = [
  /\bDROP\s+TABLE\b/i,
  /\bDROP\s+SCHEMA\b/i,
  /\bTRUNCATE\s+(?:TABLE\s+)?["a-zA-Z_]/i,
  /\bALTER\s+TABLE\b[\s\S]{0,160}\bDROP\s+COLUMN\b/i,
  /\bALTER\s+TABLE\b[\s\S]{0,160}\bDROP\s+CONSTRAINT\b/i,
  /\bALTER\s+TABLE\b[\s\S]{0,160}\bALTER\s+COLUMN\b[\s\S]{0,80}\bTYPE\b/i,
];

function makeCodedError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

function atomicWriteJson(filePath: string, payload: unknown): void {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, resolved);
}

export function writeMaintenanceState(
  filePath: string,
  state: Omit<MaintenanceFileState, "updatedAt">,
): MaintenanceFileState {
  const record: MaintenanceFileState = {
    enabled: state.enabled,
    reason: state.reason.slice(0, 240),
    jobId: state.jobId,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(filePath, record);
  return record;
}

export function readMaintenanceState(filePath: string | null | undefined): MaintenanceFileState | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as MaintenanceFileState;
    if (typeof parsed.enabled !== "boolean") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeActiveState(
  filePath: string,
  state: Omit<ActiveStateFile, "updatedAt">,
): ActiveStateFile {
  const record: ActiveStateFile = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(filePath, record);
  return record;
}

export function readActiveState(filePath: string | null | undefined): ActiveStateFile | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as ActiveStateFile;
    if (typeof parsed.activeDigest !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function findExistingParent(dirPath: string): string {
  let current = path.resolve(dirPath);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

function probeRealDiskFreeBytes(targetDir: string): number {
  const probePath = findExistingParent(targetDir);
  const stat = fs.statfsSync(probePath);
  return Number(stat.bavail) * Number(stat.bsize);
}

/**
 * 严格校验白名单进程入口脚本：
 * - 拒绝任何含 shell 元字符的字符串
 * - 仅允许本地已存在的 .js / .mjs 文件
 * - 若配置 allowedProcessRoot，强制 realpath 位于该根目录之内（防目录穿越）
 */
export function resolveAllowlistedScriptPath(
  rawEntry: string | undefined,
  allowedRoot?: string,
): string | null {
  if (!rawEntry) return null;
  const trimmed = rawEntry.trim();
  if (!trimmed) return null;
  if (SHELL_META_PATTERN.test(trimmed)) {
    throw makeCodedError("VALIDATION_ERROR", "进程入口路径包含非法字符");
  }
  if (!/\.(?:js|mjs)$/.test(trimmed)) {
    throw makeCodedError("VALIDATION_ERROR", "受控进程入口仅允许 .js 或 .mjs 脚本");
  }
  const abs = path.resolve(trimmed);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    return null;
  }
  const realScript = fs.realpathSync(abs);
  if (allowedRoot && allowedRoot.trim()) {
    const realRoot = fs.realpathSync(path.resolve(allowedRoot.trim()));
    const rel = path.relative(realRoot, realScript);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw makeCodedError("VALIDATION_ERROR", "受控进程入口超出服务端白名单根目录");
    }
  }
  return realScript;
}

function isDigestAllowed(digest: string, allowedRepos: readonly string[]): boolean {
  const match = IMMUTABLE_DIGEST_PATTERN.exec(digest.trim());
  if (!match || !match[1]) return false;
  const allowed = new Set(allowedRepos.map((r) => r.trim()).filter(Boolean));
  return allowed.has(match[1]);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchOk(url: string, timeoutMs: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(300, timeoutMs));
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      headers: { "cache-control": "no-store" },
      signal: controller.signal,
    });
    return res.status === 200;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function probeDualHealthEndpoints(
  baseUrl: string,
  timeoutMs = 2000,
): Promise<boolean> {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const [healthOk, readyOk] = await Promise.all([
    fetchOk(`${cleanBase}/api/healthz`, timeoutMs),
    fetchOk(`${cleanBase}/api/readyz`, timeoutMs),
  ]);
  return healthOk && readyOk;
}

async function waitForHealth(
  baseUrl: string,
  timeoutMs: number,
  intervalMs: number,
): Promise<boolean> {
  const deadline = Date.now() + Math.max(500, timeoutMs);
  while (Date.now() <= deadline) {
    const ok = await probeDualHealthEndpoints(baseUrl, Math.min(2000, timeoutMs));
    if (ok) return true;
    await sleep(Math.max(50, intervalMs));
  }
  return false;
}

function hasDestructiveSql(sqlContent: string): boolean {
  // 去掉单行与多行注释后再检测
  const stripped = sqlContent
    .replace(/--[^\r\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
  return DESTRUCTIVE_SQL_PATTERNS.some((pat) => pat.test(stripped));
}

async function executeExpandMigrations(config: {
  connectionString: string;
  migrationsDir?: string;
}): Promise<void> {
  const pool = new Pool({
    connectionString: config.connectionString,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    await client.query("SELECT 1");

    const migrationsRoot = path.resolve(
      config.migrationsDir ?? path.join(process.cwd(), "drizzle"),
    );
    const journalPath = path.join(migrationsRoot, "meta", "_journal.json");
    if (!fs.existsSync(journalPath)) {
      return;
    }

    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as {
      entries: Array<{ idx: number; tag: string }>;
    };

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

    for (const entry of journal.entries) {
      const sqlFile = path.join(migrationsRoot, `${entry.tag}.sql`);
      if (!fs.existsSync(sqlFile)) {
        throw makeCodedError("MIGRATION_MISSING", `缺少迁移文件: ${entry.tag}.sql`);
      }
      const sqlContent = fs.readFileSync(sqlFile, "utf8");
      const checksum = crypto.createHash("sha256").update(sqlContent, "utf8").digest("hex");
      const existing = appliedMap.get(entry.tag);
      if (existing) {
        if (existing !== checksum) {
          throw makeCodedError(
            "MIGRATION_CHECKSUM_MISMATCH",
            `迁移 ${entry.tag} 校验和不匹配`,
          );
        }
        continue;
      }

      if (hasDestructiveSql(sqlContent)) {
        throw makeCodedError(
          "IRREVERSIBLE_MIGRATION",
          `迁移 ${entry.tag} 包含破坏性 DDL，拒绝在线应用`,
        );
      }

      await client.query("BEGIN");
      try {
        await client.query(sqlContent);
        await client.query(
          `INSERT INTO "_openforum_migrations" ("tag", "checksum") VALUES ($1, $2)`,
          [entry.tag, checksum],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => {});
    client.release();
    await pool.end().catch(() => {});
  }
}

async function stopChildProcess(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise<void>((resolve) => {
    const forceTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 忽略已退出进程
      }
      resolve();
    }, 2000);
    child.once("exit", () => {
      clearTimeout(forceTimer);
      resolve();
    });
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(forceTimer);
      resolve();
    }
  });
}

function spawnManagedSlotProcess(params: {
  scriptPath: string;
  port: number;
  slot: "previous" | "candidate";
  digest: string;
}): ChildProcess {
  const child = spawn(process.execPath, [params.scriptPath], {
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH ?? "",
      NODE_ENV: process.env.NODE_ENV ?? "production",
      HOST: "127.0.0.1",
      PORT: String(params.port),
      APP_DIGEST: params.digest,
      UPDATER_SLOT: params.slot,
      SLOT_MODE: process.env.UPDATER_SLOT_MODE ?? "",
      CANDIDATE_HEALTH_MODE: process.env.UPDATER_CANDIDATE_HEALTH_MODE ?? "",
      PREVIOUS_HEALTH_MODE: process.env.UPDATER_PREVIOUS_HEALTH_MODE ?? "",
    },
  });
  child.unref();
  return child;
}

function buildMissing(hooks: UpdaterHooks): UpdaterCapabilityName[] {
  return ALL_UPDATER_CAPABILITIES.filter((cap) => typeof hooks[cap] !== "function");
}

function parseMode(raw: string | undefined): UpdaterExecutionMode {
  const val = (raw ?? "disabled").trim().toLowerCase();
  if (val === "managed_process") return "managed_process";
  if (val === "managed_local_containers") return "managed_local_containers";
  return "disabled";
}

/**
 * 构建受控真实执行器（零通用命令透传，Web 永不挂 Docker Socket）。
 */
export function createControlledUpdaterHooks(
  config: ControlledExecutorConfig,
): ControlledExecutorBundle {
  const maintenanceFile = config.maintenanceFile ? path.resolve(config.maintenanceFile) : null;
  const activeStateFile = config.activeStateFile ? path.resolve(config.activeStateFile) : null;

  if (config.mode === "disabled") {
    const emptyHooks: UpdaterHooks = {
      setMaintenanceMode: maintenanceFile
        ? async (enabled, reason, jobId) => {
            writeMaintenanceState(maintenanceFile, { enabled, reason, jobId });
          }
        : undefined,
    };
    return {
      mode: "disabled",
      hooks: emptyHooks,
      capabilities: describeCapabilities(emptyHooks),
      missingCapabilities: [...ALL_UPDATER_CAPABILITIES],
      maintenanceFile,
      activeStateFile,
      cleanup: async () => {},
    };
  }

  const backupDir = config.backupDir ? path.resolve(config.backupDir) : null;
  const workDir = config.workDir ? path.resolve(config.workDir) : backupDir ?? process.cwd();
  const requiredDiskBytes =
    typeof config.requiredDiskBytes === "number" && Number.isFinite(config.requiredDiskBytes) && config.requiredDiskBytes > 0
      ? config.requiredDiskBytes
      : 64 * 1024 * 1024;
  const healthTimeoutMs = config.healthTimeoutMs ?? 5000;
  const healthIntervalMs = config.healthIntervalMs ?? 120;

  const hooks: UpdaterHooks = {};

  if (maintenanceFile) {
    hooks.setMaintenanceMode = async (enabled, reason, jobId) => {
      writeMaintenanceState(maintenanceFile, { enabled, reason, jobId });
    };
  }

  // 1. 真实磁盘空间探测（fs.statfsSync）
  hooks.probeDiskSpace = async () => {
    const targetDir = backupDir ?? workDir;
    fs.mkdirSync(targetDir, { recursive: true });
    const freeBytes = probeRealDiskFreeBytes(targetDir);
    return { freeBytes, requiredBytes: requiredDiskBytes };
  };

  // 2. 真实 SHA-256 快照备份（复用 ops/backup/backup.ts）
  if (backupDir && config.backupDatabaseUrl) {
    const dbUrl = config.backupDatabaseUrl;
    const outDir = backupDir;
    hooks.createSnapshot = async (jobId, releaseId) => {
      const safeBackupId = `openforum-backup-upg-${releaseId}-${jobId}`
        .replace(/[^A-Za-z0-9_-]/g, "_")
        .slice(0, 96);
      const res = await runBackup({
        connectionString: dbUrl,
        outputDir: outDir,
        uploadsDir: config.uploadsDir,
        schema: config.backupSchema ?? "public",
        mode: config.backupMode ?? "logical_pg",
        tables: config.backupTables,
        encryptionKeyHex: config.backupEncryptionKey,
        backupId: safeBackupId,
      });
      return { backupRef: res.manifest.backupId };
    };
  }

  // 3. 真实增量兼容（expand）迁移校验与应用
  if (config.migrationDatabaseUrl) {
    const migUrl = config.migrationDatabaseUrl;
    hooks.runExpandMigration = async (_jobId, manifest: ReleaseManifest) => {
      if (manifest.migrationMode !== "expand") {
        throw makeCodedError("IRREVERSIBLE_MIGRATION", "仅允许执行 expand 兼容迁移");
      }
      await executeExpandMigrations({
        connectionString: migUrl,
        migrationsDir: config.migrationsDir,
      });
    };
  }

  let candidateChild: ChildProcess | null = null;
  let previousChild: ChildProcess | null = null;

  if (config.mode === "managed_process") {
    const candidateScript = resolveAllowlistedScriptPath(
      config.candidateEntryScript,
      config.allowedProcessRoot,
    );
    const previousScript = resolveAllowlistedScriptPath(
      config.previousEntryScript,
      config.allowedProcessRoot,
    );
    const candidatePort = config.candidatePort ?? 0;
    const previousPort = config.previousPort ?? 0;

    if (candidateScript && previousScript && candidatePort > 0 && previousPort > 0) {
      const candidateUrl = `http://127.0.0.1:${candidatePort}`;
      const previousUrl = `http://127.0.0.1:${previousPort}`;
      let activeCandidateDigest = "";
      let activePreviousDigest = config.initialDigest ?? "";

      hooks.switchToCandidate = async (_jobId, digest) => {
        await stopChildProcess(candidateChild);
        activeCandidateDigest = digest;
        candidateChild = spawnManagedSlotProcess({
          scriptPath: candidateScript,
          port: candidatePort,
          slot: "candidate",
          digest,
        });
      };

      hooks.probeCandidateHealth = async (_jobId, _digest, attempt) => {
        if (!candidateChild || candidateChild.exitCode !== null) return false;
        if (attempt === 1) {
          return waitForHealth(candidateUrl, healthTimeoutMs, healthIntervalMs);
        }
        await sleep(healthIntervalMs);
        return probeDualHealthEndpoints(candidateUrl, Math.min(2000, healthTimeoutMs));
      };

      hooks.onSwitchCommitted = async (jobId, releaseId, digest, previousDigest) => {
        activePreviousDigest = previousDigest;
        if (activeStateFile) {
          writeActiveState(activeStateFile, {
            activeSlot: "candidate",
            activeDigest: digest,
            previousDigest,
            activeUrl: candidateUrl,
            jobId,
            releaseId,
          });
        }
        // 切换成功后优雅停止旧版实例，保持单活跃槽位
        await stopChildProcess(previousChild);
        previousChild = null;
      };

      hooks.rollbackToPrevious = async (_jobId, digest) => {
        await stopChildProcess(candidateChild);
        candidateChild = null;
        if (!previousChild || previousChild.exitCode !== null) {
          activePreviousDigest = digest;
          previousChild = spawnManagedSlotProcess({
            scriptPath: previousScript,
            port: previousPort,
            slot: "previous",
            digest,
          });
        }
        return true;
      };

      hooks.probePreviousHealth = async (jobId, digest) => {
        const healthy = await waitForHealth(previousUrl, healthTimeoutMs, healthIntervalMs);
        if (healthy && activeStateFile) {
          writeActiveState(activeStateFile, {
            activeSlot: "previous",
            activeDigest: digest || activePreviousDigest || activeCandidateDigest,
            previousDigest: null,
            activeUrl: previousUrl,
            jobId,
          });
        }
        return healthy;
      };
    }
  } else if (config.mode === "managed_local_containers") {
    const composeFile = config.containerComposeFile
      ? path.resolve(config.containerComposeFile)
      : null;
    const projectName = config.containerProjectName?.trim() ?? "";
    const allowedRepos = config.allowedImageRepos ?? [];
    const candidateHealthUrl = config.candidateHealthUrl?.trim() ?? "";
    const previousHealthUrl = config.previousHealthUrl?.trim() ?? "";

    if (
      composeFile &&
      fs.existsSync(composeFile) &&
      /^[a-z0-9][a-z0-9_-]{0,47}$/.test(projectName) &&
      allowedRepos.length > 0 &&
      candidateHealthUrl &&
      previousHealthUrl
    ) {
      hooks.switchToCandidate = async (_jobId, digest) => {
        if (!isDigestAllowed(digest, allowedRepos)) {
          throw makeCodedError("REPO_NOT_ALLOWED", "目标镜像摘要不在服务端白名单内");
        }
        // 固定参数调用 docker compose，禁止任意命令透传
        await execFileAsync(
          "docker",
          [
            "compose",
            "-p",
            projectName,
            "-f",
            composeFile,
            "up",
            "-d",
            "--no-deps",
            "web-candidate",
          ],
          {
            env: { ...process.env, CANDIDATE_WEB_IMAGE: digest },
            timeout: 120_000,
          },
        );
      };

      hooks.probeCandidateHealth = async (_jobId, _digest, attempt) => {
        if (attempt === 1) {
          return waitForHealth(candidateHealthUrl, healthTimeoutMs, healthIntervalMs);
        }
        await sleep(healthIntervalMs);
        return probeDualHealthEndpoints(candidateHealthUrl, Math.min(2000, healthTimeoutMs));
      };

      hooks.onSwitchCommitted = async (jobId, releaseId, digest, previousDigest) => {
        if (!isDigestAllowed(digest, allowedRepos)) {
          throw makeCodedError("REPO_NOT_ALLOWED", "目标镜像摘要不在服务端白名单内");
        }
        await execFileAsync(
          "docker",
          [
            "compose",
            "-p",
            projectName,
            "-f",
            composeFile,
            "up",
            "-d",
            "--no-deps",
            "web",
          ],
          {
            env: { ...process.env, ACTIVE_WEB_IMAGE: digest },
            timeout: 120_000,
          },
        );
        if (activeStateFile) {
          writeActiveState(activeStateFile, {
            activeSlot: "candidate",
            activeDigest: digest,
            previousDigest,
            activeUrl: candidateHealthUrl,
            jobId,
            releaseId,
          });
        }
      };

      hooks.rollbackToPrevious = async (_jobId, digest) => {
        if (!isDigestAllowed(digest, allowedRepos)) {
          return false;
        }
        await execFileAsync(
          "docker",
          [
            "compose",
            "-p",
            projectName,
            "-f",
            composeFile,
            "up",
            "-d",
            "--no-deps",
            "web",
          ],
          {
            env: { ...process.env, ACTIVE_WEB_IMAGE: digest },
            timeout: 120_000,
          },
        );
        return true;
      };

      hooks.probePreviousHealth = async (jobId, digest) => {
        const healthy = await waitForHealth(previousHealthUrl, healthTimeoutMs, healthIntervalMs);
        if (healthy && activeStateFile) {
          writeActiveState(activeStateFile, {
            activeSlot: "previous",
            activeDigest: digest,
            previousDigest: null,
            activeUrl: previousHealthUrl,
            jobId,
          });
        }
        return healthy;
      };
    }
  }

  return {
    mode: config.mode,
    hooks,
    capabilities: describeCapabilities(hooks),
    missingCapabilities: buildMissing(hooks),
    maintenanceFile,
    activeStateFile,
    cleanup: async () => {
      await stopChildProcess(candidateChild);
      await stopChildProcess(previousChild);
      candidateChild = null;
      previousChild = null;
    },
  };
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * 仅从服务端环境变量装配受控真实执行器；默认处于 disabled 安全态。
 */
export function createControlledUpdaterHooksFromEnv(
  env: Record<string, string | undefined> = process.env,
): ControlledExecutorBundle {
  const mode = parseMode(env.UPDATER_EXECUTION_MODE);
  const allowedRepos = (env.ALLOWED_IMAGE_REPO ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const backupTables = (env.UPDATER_BACKUP_TABLES ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const backupModeRaw = (env.UPDATER_BACKUP_MODE ?? "logical_pg").trim();
  const backupMode: "auto" | "pg_dump" | "logical_pg" =
    backupModeRaw === "pg_dump" || backupModeRaw === "auto" ? backupModeRaw : "logical_pg";

  return createControlledUpdaterHooks({
    mode,
    backupDir: env.UPDATER_BACKUP_DIR ?? env.BACKUP_DESTINATION,
    workDir: env.UPDATER_WORK_DIR,
    requiredDiskBytes: parsePositiveInt(env.UPDATER_REQUIRED_DISK_BYTES),
    maintenanceFile: env.UPDATER_MAINTENANCE_FILE,
    activeStateFile: env.UPDATER_ACTIVE_STATE_FILE,
    backupDatabaseUrl: env.UPDATER_BACKUP_DATABASE_URL ?? env.BACKUP_DATABASE_URL ?? env.DATABASE_URL,
    migrationDatabaseUrl: env.UPDATER_MIGRATION_DATABASE_URL ?? env.MIGRATION_DATABASE_URL,
    migrationsDir: env.UPDATER_MIGRATIONS_DIR,
    uploadsDir: env.UPLOAD_DIR,
    backupEncryptionKey: env.BACKUP_ENCRYPTION_KEY,
    backupMode,
    backupSchema: env.UPDATER_BACKUP_SCHEMA ?? "public",
    backupTables: backupTables.length > 0 ? backupTables : undefined,
    allowedProcessRoot: env.UPDATER_ALLOWED_PROCESS_ROOT,
    candidateEntryScript: env.UPDATER_CANDIDATE_ENTRY ?? env.UPDATER_CANDIDATE_CMD,
    previousEntryScript: env.UPDATER_PREVIOUS_ENTRY ?? env.UPDATER_PREVIOUS_CMD,
    candidatePort: parsePositiveInt(env.UPDATER_CANDIDATE_PORT),
    previousPort: parsePositiveInt(env.UPDATER_PREVIOUS_PORT),
    healthTimeoutMs: parsePositiveInt(env.UPDATER_HEALTH_TIMEOUT_MS),
    healthIntervalMs: parsePositiveInt(env.UPDATER_HEALTH_INTERVAL_MS),
    initialDigest: env.UPDATER_INITIAL_DIGEST,
    allowedImageRepos: allowedRepos,
    containerComposeFile: env.UPDATER_CONTAINER_COMPOSE_FILE,
    containerProjectName: env.UPDATER_CONTAINER_PROJECT_NAME,
    candidateHealthUrl: env.UPDATER_CANDIDATE_HEALTH_URL,
    previousHealthUrl: env.UPDATER_PREVIOUS_HEALTH_URL,
  });
}
