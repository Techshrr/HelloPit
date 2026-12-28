import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools } from "@/db/client";
import type { AuthActor } from "@/modules/identity/authorize";
import {
  UpdaterClient,
  applyReleaseUpgrade,
  getReleaseEventsForStream,
  listReleases,
  rollbackReleaseUpgrade,
  runReleaseCheck,
} from "@/modules/releases";
import { readActiveState, readMaintenanceState } from "../../updater/executors";
import { signUpdaterRequest } from "../../updater/hmac";
import { signManifestBytes, type ReleaseManifest } from "../../updater/manifest";

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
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

async function allocateFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("无法分配空闲端口"));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttpReady(url: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers: { "cache-control": "no-store" } });
      if (res.status === 200) return;
    } catch {
      // 等待进程监听
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Updater 进程未在 ${timeoutMs}ms 内就绪: ${url}`);
}

async function stopProcess(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 忽略已退出
      }
      resolve();
    }, 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

const SLOT_SERVER_CODE = `
import http from "node:http";
const port = Number.parseInt(process.env.PORT ?? "0", 10);
const host = process.env.HOST ?? "127.0.0.1";
const slot = process.env.UPDATER_SLOT ?? "unknown";
const digest = process.env.APP_DIGEST ?? "";
const mode = slot === "candidate"
  ? (process.env.CANDIDATE_HEALTH_MODE ?? "ok")
  : (process.env.PREVIOUS_HEALTH_MODE ?? "ok");
const server = http.createServer((req, res) => {
  const url = req.url ?? "/";
  if (url === "/api/healthz" || url === "/api/readyz") {
    const healthy = mode !== "fail";
    res.writeHead(healthy ? 200 : 503, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: healthy, slot, digest, endpoint: url }));
    return;
  }
  res.writeHead(404);
  res.end("not found");
});
process.once("SIGTERM", () => server.close(() => process.exit(0)));
server.listen(port, host);
`;

describe("RC.1 端到端集成测试 · 独立 Updater 编译产物进程演练", () => {
  const tag = `rc1upd_${crypto.randomBytes(4).toString("hex")}`;
  const backupSchema = `tmp_rc1_bk_${tag}`;
  const migSchema = `tmp_rc1_mig_${tag}`;
  const allowedRepo = "ghcr.io/openforum/web";
  const digestV1 = `${allowedRepo}@sha256:${"1".repeat(64)}`;
  const digestV2 = `${allowedRepo}@sha256:${"2".repeat(64)}`;
  const internalSecret = crypto.randomBytes(24).toString("hex");
  const keyPair = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const privateKeyPem = keyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  let migrationPool: Pool;
  let adminPool: Pool;
  let adminDbUrl = "";
  let migDbUrlWithSchema = "";
  let tmpRoot = "";
  let slotDir = "";
  let candidateScript = "";
  let previousScript = "";
  let migrationsDir = "";
  let ownerActor!: AuthActor;

  const createdUserIds: string[] = [];
  const createdReleaseIds: string[] = [];
  const spawnedChildren: ChildProcess[] = [];

  const updaterEntry = path.resolve(process.cwd(), "dist", "updater", "updater", "server.js");

  function makeManifest(overrides: Partial<ReleaseManifest> = {}): ReleaseManifest {
    const now = Date.now();
    return {
      version: "1.4.0",
      minimumFrom: "1.2.0",
      sequence: 20,
      issuedAt: new Date(now - 60_000).toISOString(),
      expiresAt: new Date(now + 3600_000).toISOString(),
      imageDigest: digestV2,
      migrationMode: "expand",
      workerCompatible: true,
      notes: "RC.1 independent updater process e2e",
      keyId: "rc1-e2e-key",
      ...overrides,
    };
  }

  async function spawnUpdater(extraEnv: Record<string, string | undefined>): Promise<{
    proc: ChildProcess;
    baseUrl: string;
    stderr: () => string;
  }> {
    const port = await allocateFreePort();
    let stderrBuf = "";
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? "",
      NODE_ENV: "production",
      UPDATER_HOST: "127.0.0.1",
      UPDATER_PORT: String(port),
      UPDATER_INTERNAL_SECRET: internalSecret,
      ALLOWED_IMAGE_REPO: allowedRepo,
      RELEASE_PUBLIC_KEY_ID: "rc1-e2e-key",
      RELEASE_PUBLIC_KEY: publicKeyPem,
      APP_VERSION: "1.2.0",
      APP_SEQUENCE: "10",
      UPDATER_INITIAL_DIGEST: digestV1,
      ...extraEnv,
    };
    const proc = spawn(process.execPath, [updaterEntry], {
      cwd: process.cwd(),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    spawnedChildren.push(proc);
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForHttpReady(`${baseUrl}/internal/healthz`);
    return { proc, baseUrl, stderr: () => stderrBuf };
  }

  async function insertRelease(versionTag: string, digest: string, manifestOverrides?: Partial<ReleaseManifest>) {
    const signedEnv = signManifestBytes(makeManifest({ imageDigest: digest, ...manifestOverrides }), privateKeyPem);
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "releases" ("version_tag", "digest", "manifest", "state", "initiated_by")
       VALUES ($1, $2, $3::jsonb, 'draft', $4)
       RETURNING "id"::text`,
      [versionTag, digest, JSON.stringify({ signedManifest: signedEnv }), ownerActor.id],
    );
    const id = res.rows[0]!.id;
    createdReleaseIds.push(id);
    return { id, signedEnv };
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    // 确保独立构建产物为最新 pure ESM 输出
    execFileSync("pnpm", ["updater:build"], {
      cwd: process.cwd(),
      stdio: "pipe",
      shell: process.platform === "win32",
    });
    expect(fs.existsSync(updaterEntry)).toBe(true);

    const migrationUrl = process.env.MIGRATION_DATABASE_URL?.trim();
    if (!migrationUrl) {
      throw new Error("缺少 MIGRATION_DATABASE_URL");
    }
    migrationPool = new Pool({ connectionString: migrationUrl, max: 4 });
    const parsedMig = new URL(migrationUrl);
    const adminUrlObj = new URL(migrationUrl);
    adminUrlObj.username = process.env.POSTGRES_USER?.trim() || "postgres";
    adminUrlObj.password = process.env.POSTGRES_PASSWORD ?? "";
    adminUrlObj.pathname = parsedMig.pathname;
    adminDbUrl = adminUrlObj.toString();
    adminPool = new Pool({ connectionString: adminDbUrl, max: 2 });

    // 为增量迁移准备独立的 search_path schema，避免污染 public._openforum_migrations
    const migUrlObj = new URL(adminDbUrl);
    migUrlObj.search = `?options=${encodeURIComponent(`-c search_path=${migSchema}`)}`;
    migDbUrlWithSchema = migUrlObj.toString();

    await adminPool.query(`CREATE SCHEMA "${backupSchema}"`);
    await adminPool.query(`
      CREATE TABLE "${backupSchema}"."snapshot_probe" (
        "id" integer PRIMARY KEY,
        "label" text NOT NULL
      );
      INSERT INTO "${backupSchema}"."snapshot_probe" VALUES (1, 'before-upgrade');
    `);
    await adminPool.query(`CREATE SCHEMA "${migSchema}"`);

    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `${tag}-`));
    slotDir = path.join(tmpRoot, "allowed-slots");
    migrationsDir = path.join(tmpRoot, "migrations");
    fs.mkdirSync(slotDir, { recursive: true });
    fs.mkdirSync(path.join(migrationsDir, "meta"), { recursive: true });

    candidateScript = path.join(slotDir, "candidate.mjs");
    previousScript = path.join(slotDir, "previous.mjs");
    fs.writeFileSync(candidateScript, SLOT_SERVER_CODE, "utf8");
    fs.writeFileSync(previousScript, SLOT_SERVER_CODE, "utf8");

    // 写入一条向后兼容的 expand 测试迁移 SQL
    fs.writeFileSync(
      path.join(migrationsDir, "meta", "_journal.json"),
      JSON.stringify({ entries: [{ idx: 0, tag: "0000_expand_probe" }] }, null, 2),
      "utf8",
    );
    fs.writeFileSync(
      path.join(migrationsDir, "0000_expand_probe.sql"),
      `CREATE TABLE IF NOT EXISTS "expand_probe" ("id" integer PRIMARY KEY, "note" text NOT NULL);\n`,
      "utf8",
    );

    const uname = `${tag}_own`.slice(0, 24);
    const email = `${tag}_own@example.invalid`;
    const uRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status", "auth_epoch", "verified_at", "sandbox_until")
       VALUES ($1, $2, $3, $4, 'owner', 'active', 1, now(), now() - interval '10 days')
       RETURNING "id"::text`,
      [uname, email, email.toLowerCase(), uname],
    );
    createdUserIds.push(uRes.rows[0]!.id);
    ownerActor = {
      id: uRes.rows[0]!.id,
      role: "owner",
      status: "active",
      mfaEnabled: true,
      recentlyElevated: true,
    };
  }, 60_000);

  afterAll(async () => {
    try {
      for (const proc of spawnedChildren.splice(0)) {
        await stopProcess(proc);
      }
      await adminPool.query(`DROP SCHEMA IF EXISTS "${backupSchema}" CASCADE`).catch(() => {});
      await adminPool.query(`DROP SCHEMA IF EXISTS "${migSchema}" CASCADE`).catch(() => {});
      if (createdReleaseIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "release_events" WHERE "release_id" = ANY($1::bigint[])`, [createdReleaseIds])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "releases" WHERE "id" = ANY($1::bigint[])`, [createdReleaseIds])
          .catch(() => {});
      }
      if (createdUserIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[]) OR "request_id" LIKE $2`, [
            createdUserIds,
            `%${tag}%`,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
      }
    } finally {
      await adminPool.end().catch(() => {});
      await migrationPool.end().catch(() => {});
      await closeAllPools();
      if (tmpRoot && fs.existsSync(tmpRoot)) {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    }
  });

  it("场景1：默认 disabled 模式下独立 Updater 进程明确拒绝 check / apply（绝不假成功）", async () => {
    const { proc, baseUrl } = await spawnUpdater({});
    const client = new UpdaterClient({ baseUrl, internalSecret });
    try {
      const health = await client.getHealth();
      expect(health?.ok).toBe(true);
      expect(health?.mode).toBe("disabled");
      expect(health?.missingCapabilities.length).toBeGreaterThan(0);

      const rel = await insertRelease(`v1.4.0-dis-${tag}`, digestV2);
      await expect(
        runReleaseCheck({
          actor: ownerActor,
          requestId: `req_dis_chk_${tag}`,
          releaseId: rel.id,
          updaterClient: client,
        }),
      ).rejects.toMatchObject({
        status: 503,
        details: expect.objectContaining({ code: "EXECUTION_MODE_DISABLED" }),
      });

      await expect(
        applyReleaseUpgrade({
          actor: ownerActor,
          requestId: `req_dis_app_${tag}`,
          releaseId: rel.id,
          reason: "验证默认 disabled 拒绝升级",
          updaterClient: client,
        }),
      ).rejects.toMatchObject({
        status: 503,
        details: expect.objectContaining({ code: "EXECUTION_MODE_DISABLED" }),
      });
    } finally {
      await stopProcess(proc);
    }
  });

  it("场景2/5/6：managed_process 真实双版本切换 + 快照写回 backup_ref + 迁移 + SSE 重放 + 全部安全拒绝", async () => {
    const candidatePort = await allocateFreePort();
    const previousPort = await allocateFreePort();
    const backupDir = path.join(tmpRoot, "backups-ok");
    const maintFile = path.join(tmpRoot, "state-ok", "maintenance.json");
    const activeFile = path.join(tmpRoot, "state-ok", "active.json");

    const { proc, baseUrl } = await spawnUpdater({
      UPDATER_EXECUTION_MODE: "managed_process",
      UPDATER_BACKUP_DIR: backupDir,
      UPDATER_BACKUP_DATABASE_URL: adminDbUrl,
      UPDATER_BACKUP_SCHEMA: backupSchema,
      UPDATER_BACKUP_MODE: "logical_pg",
      UPDATER_MIGRATION_DATABASE_URL: migDbUrlWithSchema,
      UPDATER_MIGRATIONS_DIR: migrationsDir,
      UPDATER_REQUIRED_DISK_BYTES: "1024",
      UPDATER_MAINTENANCE_FILE: maintFile,
      UPDATER_ACTIVE_STATE_FILE: activeFile,
      UPDATER_ALLOWED_PROCESS_ROOT: slotDir,
      UPDATER_CANDIDATE_ENTRY: candidateScript,
      UPDATER_PREVIOUS_ENTRY: previousScript,
      UPDATER_CANDIDATE_PORT: String(candidatePort),
      UPDATER_PREVIOUS_PORT: String(previousPort),
      UPDATER_HEALTH_TIMEOUT_MS: "5000",
      UPDATER_HEALTH_INTERVAL_MS: "80",
      UPDATER_CANDIDATE_HEALTH_MODE: "ok",
      UPDATER_PREVIOUS_HEALTH_MODE: "ok",
    });
    const client = new UpdaterClient({ baseUrl, internalSecret });

    try {
      const listing = await listReleases({ actor: ownerActor, updaterClient: client });
      expect(listing.updaterConfigured).toBe(true);
      expect(listing.updaterMode).toBe("managed_process");
      expect(listing.missingCapabilities).toEqual([]);

      const rel = await insertRelease(`v1.4.0-ok-${tag}`, digestV2);

      // 完整 check -> apply -> rollback
      const chk = await runReleaseCheck({
        actor: ownerActor,
        requestId: `req_ok_chk_${tag}`,
        releaseId: rel.id,
        updaterClient: client,
      });
      expect(chk.stage).toBe("succeeded");

      const app = await applyReleaseUpgrade({
        actor: ownerActor,
        requestId: `req_ok_app_${tag}`,
        releaseId: rel.id,
        reason: "RC.1 端到端真实升级演练",
        updaterClient: client,
      });
      expect(app.stage).toBe("succeeded");
      expect(app.backupRef).toBeTruthy();

      // 核验真实 SHA-256 备份快照落盘
      const snapDir = path.join(backupDir, app.backupRef!);
      expect(fs.existsSync(path.join(snapDir, "manifest.json"))).toBe(true);
      expect(fs.existsSync(path.join(snapDir, "SHA256SUMS"))).toBe(true);

      // 核验 PostgreSQL releases.backup_ref 真实持久化
      const dbRel = await migrationPool.query<{ backup_ref: string | null; state: string }>(
        `SELECT "backup_ref", "state" FROM "releases" WHERE "id" = $1`,
        [rel.id],
      );
      expect(dbRel.rows[0]?.backup_ref).toBe(app.backupRef);
      expect(dbRel.rows[0]?.state).toBe("succeeded");

      // 核验隔离 schema 中 expand 迁移真实生效
      const migCheck = await adminPool.query<{ exists: boolean }>(
        `SELECT EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = $1 AND table_name = 'expand_probe'
        ) AS exists`,
        [migSchema],
      );
      expect(migCheck.rows[0]?.exists).toBe(true);

      // 核验活跃指针文件已切换至 candidate 且维护态已解除
      const activeState = readActiveState(activeFile);
      expect(activeState?.activeSlot).toBe("candidate");
      expect(activeState?.activeDigest).toBe(digestV2);
      expect(readMaintenanceState(maintFile)?.enabled).toBe(false);

      // 回滚验证
      const rb = await rollbackReleaseUpgrade({
        actor: ownerActor,
        requestId: `req_ok_rb_${tag}`,
        releaseId: rel.id,
        reason: "RC.1 端到端回滚演练",
        updaterClient: client,
      });
      expect(rb.stage).toBe("rolled_back");
      expect(readActiveState(activeFile)?.activeSlot).toBe("previous");

      // 核验 release_events 全局单调递增 seq 零丢帧 & SSE Last-Event-ID 增量重放
      const allDbEvents = await getReleaseEventsForStream({ releaseId: rel.id, lastEventSeq: 0 });
      const seqs = allDbEvents.map((e) => e.seq);
      expect(seqs).toEqual(seqs.map((_, i) => i + 1));
      expect(seqs.length).toBeGreaterThanOrEqual(10);

      const sseResp = await client.openStream(app.jobId, "2");
      expect(sseResp.status).toBe(200);
      const sseText = await sseResp.text();
      expect(sseText).toContain("id: 3");
      expect(sseText).not.toContain("id: 1\n");
      expect(sseText).toContain("event: done");

      // === 安全拒绝验证（真实独立进程） ===
      // 1) 无 HMAC 鉴权拒绝
      const noHmac = await fetch(`${baseUrl}/internal/check`, { method: "POST", body: "{}" });
      expect(noHmac.status).toBe(401);

      // 2) 非白名单命令端点 404
      const execEndpoint = await fetch(`${baseUrl}/internal/exec`, { method: "POST" });
      expect(execEndpoint.status).toBe(404);

      // 3) Nonce 重放拒绝
      const replayBody = JSON.stringify({
        releaseId: rel.id,
        jobId: "j_replay_1",
        signedManifest: rel.signedEnv,
      });
      const replaySigned = signUpdaterRequest({
        secret: internalSecret,
        method: "POST",
        canonicalPath: "/internal/check",
        body: replayBody,
      });
      const firstReq = await fetch(`${baseUrl}/internal/check`, {
        method: "POST",
        headers: { "content-type": "application/json", ...replaySigned.headers },
        body: replayBody,
      });
      expect(firstReq.status).toBe(200);
      const secondReq = await fetch(`${baseUrl}/internal/check`, {
        method: "POST",
        headers: { "content-type": "application/json", ...replaySigned.headers },
        body: replayBody,
      });
      expect(secondReq.status).toBe(401);
      expect(((await secondReq.json()) as { error: { code: string } }).error.code).toBe(
        "NONCE_REPLAYED",
      );

      // 4) 额外未授权字段拒绝
      const extraBody = JSON.stringify({
        releaseId: rel.id,
        jobId: "j_extra",
        command: "whoami",
        signedManifest: rel.signedEnv,
      });
      const extraSigned = signUpdaterRequest({
        secret: internalSecret,
        method: "POST",
        canonicalPath: "/internal/check",
        body: extraBody,
      });
      const extraRes = await fetch(`${baseUrl}/internal/check`, {
        method: "POST",
        headers: { "content-type": "application/json", ...extraSigned.headers },
        body: extraBody,
      });
      expect(extraRes.status).toBe(400);

      // 5) 篡改签名 / 过期清单 / 错仓库 / 不可逆迁移全部拒绝
      const badCases: Array<{ name: string; env: ReturnType<typeof signManifestBytes>; code: string }> = [
        {
          name: "tampered",
          env: {
            rawManifest: rel.signedEnv.rawManifest.replace("1.4.0", "1.4.9"),
            signatureBase64: rel.signedEnv.signatureBase64,
          },
          code: "SIGNATURE_INVALID",
        },
        {
          name: "expired",
          env: signManifestBytes(
            makeManifest({
              issuedAt: new Date(Date.now() - 7200_000).toISOString(),
              expiresAt: new Date(Date.now() - 1000).toISOString(),
            }),
            privateKeyPem,
          ),
          code: "MANIFEST_EXPIRED",
        },
        {
          name: "badrepo",
          env: signManifestBytes(
            makeManifest({ imageDigest: `evil.registry/web@sha256:${"f".repeat(64)}` }),
            privateKeyPem,
          ),
          code: "REPO_NOT_ALLOWED",
        },
        {
          name: "irreversible",
          env: signManifestBytes(makeManifest({ migrationMode: "irreversible" }), privateKeyPem),
          code: "IRREVERSIBLE_MIGRATION",
        },
      ];

      for (const tc of badCases) {
        const res = await client.check(rel.id, `j_bad_${tc.name}`, tc.env);
        expect(res.status).toBe(422);
        expect(res.body.error?.code).toBe(tc.code);
      }
    } finally {
      await stopProcess(proc);
    }
  }, 45_000);

  it("场景3：候选健康检查返回 503 → 自动回退健康旧版并解除维护态", async () => {
    const candidatePort = await allocateFreePort();
    const previousPort = await allocateFreePort();
    const backupDir = path.join(tmpRoot, "backups-rb");
    const maintFile = path.join(tmpRoot, "state-rb", "maintenance.json");
    const activeFile = path.join(tmpRoot, "state-rb", "active.json");

    const { proc, baseUrl } = await spawnUpdater({
      UPDATER_EXECUTION_MODE: "managed_process",
      UPDATER_BACKUP_DIR: backupDir,
      UPDATER_BACKUP_DATABASE_URL: adminDbUrl,
      UPDATER_BACKUP_SCHEMA: backupSchema,
      UPDATER_BACKUP_MODE: "logical_pg",
      UPDATER_MIGRATION_DATABASE_URL: migDbUrlWithSchema,
      UPDATER_MIGRATIONS_DIR: migrationsDir,
      UPDATER_REQUIRED_DISK_BYTES: "1024",
      UPDATER_MAINTENANCE_FILE: maintFile,
      UPDATER_ACTIVE_STATE_FILE: activeFile,
      UPDATER_ALLOWED_PROCESS_ROOT: slotDir,
      UPDATER_CANDIDATE_ENTRY: candidateScript,
      UPDATER_PREVIOUS_ENTRY: previousScript,
      UPDATER_CANDIDATE_PORT: String(candidatePort),
      UPDATER_PREVIOUS_PORT: String(previousPort),
      UPDATER_HEALTH_TIMEOUT_MS: "2000",
      UPDATER_HEALTH_INTERVAL_MS: "80",
      UPDATER_CANDIDATE_HEALTH_MODE: "fail",
      UPDATER_PREVIOUS_HEALTH_MODE: "ok",
    });
    const client = new UpdaterClient({ baseUrl, internalSecret });

    try {
      const rel = await insertRelease(`v1.4.0-rb-${tag}`, digestV2);
      const res = await applyReleaseUpgrade({
        actor: ownerActor,
        requestId: `req_rb_cand_${tag}`,
        releaseId: rel.id,
        reason: "候选 503 自动回退演练",
        updaterClient: client,
      });
      expect(res.stage).toBe("rolled_back");
      expect(res.backupRef).toBeTruthy();
      expect(readMaintenanceState(maintFile)?.enabled).toBe(false);
      expect(readActiveState(activeFile)?.activeSlot).toBe("previous");
    } finally {
      await stopProcess(proc);
    }
  }, 30_000);

  it("场景4：候选与旧版均返回 503 → 停留在安全维护态（503 + Retry-After: 15 + 维护标志文件落盘）", async () => {
    const candidatePort = await allocateFreePort();
    const previousPort = await allocateFreePort();
    const backupDir = path.join(tmpRoot, "backups-maint");
    const maintFile = path.join(tmpRoot, "state-maint", "maintenance.json");
    const activeFile = path.join(tmpRoot, "state-maint", "active.json");

    const { proc, baseUrl } = await spawnUpdater({
      UPDATER_EXECUTION_MODE: "managed_process",
      UPDATER_BACKUP_DIR: backupDir,
      UPDATER_BACKUP_DATABASE_URL: adminDbUrl,
      UPDATER_BACKUP_SCHEMA: backupSchema,
      UPDATER_BACKUP_MODE: "logical_pg",
      UPDATER_MIGRATION_DATABASE_URL: migDbUrlWithSchema,
      UPDATER_MIGRATIONS_DIR: migrationsDir,
      UPDATER_REQUIRED_DISK_BYTES: "1024",
      UPDATER_MAINTENANCE_FILE: maintFile,
      UPDATER_ACTIVE_STATE_FILE: activeFile,
      UPDATER_ALLOWED_PROCESS_ROOT: slotDir,
      UPDATER_CANDIDATE_ENTRY: candidateScript,
      UPDATER_PREVIOUS_ENTRY: previousScript,
      UPDATER_CANDIDATE_PORT: String(candidatePort),
      UPDATER_PREVIOUS_PORT: String(previousPort),
      UPDATER_HEALTH_TIMEOUT_MS: "1500",
      UPDATER_HEALTH_INTERVAL_MS: "80",
      UPDATER_CANDIDATE_HEALTH_MODE: "fail",
      UPDATER_PREVIOUS_HEALTH_MODE: "fail",
    });

    try {
      const rel = await insertRelease(`v1.4.0-maint-${tag}`, digestV2);
      const rawBody = JSON.stringify({
        releaseId: rel.id,
        jobId: `j_maint_${tag}`,
        signedManifest: rel.signedEnv,
      });
      const signed = signUpdaterRequest({
        secret: internalSecret,
        method: "POST",
        canonicalPath: "/internal/apply",
        body: rawBody,
      });
      const resp = await fetch(`${baseUrl}/internal/apply`, {
        method: "POST",
        headers: { "content-type": "application/json", ...signed.headers },
        body: rawBody,
      });

      expect(resp.status).toBe(503);
      expect(resp.headers.get("retry-after")).toBe("15");
      const json = (await resp.json()) as { ok: boolean; data: { stage: string; maintenanceMode: boolean } };
      expect(json.ok).toBe(false);
      expect(json.data.stage).toBe("maintenance");
      expect(json.data.maintenanceMode).toBe(true);

      const maintState = readMaintenanceState(maintFile);
      expect(maintState?.enabled).toBe(true);
      expect(maintState?.jobId).toBe(`j_maint_${tag}`);

      const healthResp = await fetch(`${baseUrl}/internal/healthz`);
      const health = (await healthResp.json()) as { maintenanceMode: boolean };
      expect(health.maintenanceMode).toBe(true);
    } finally {
      await stopProcess(proc);
    }
  }, 30_000);
});
