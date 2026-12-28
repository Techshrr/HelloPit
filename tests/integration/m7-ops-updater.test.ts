import crypto from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools } from "@/db/client";
import { isAppError } from "@/lib/http/errors";
import { runBackup } from "../../ops/backup/backup";
import { runRestore } from "../../ops/restore/restore";
import { createUpdaterServer } from "../../updater/server";
import { signManifestBytes } from "../../updater/manifest";
import {
  UpdaterClient,
  applyReleaseUpgrade,
  getReleaseEventsForStream,
  listReleases,
  rollbackReleaseUpgrade,
  runReconciliation,
  runReleaseCheck,
} from "@/modules/releases";
import type { AuthActor } from "@/modules/identity/authorize";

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

describe("M7 集成测试 · 备份恢复 / 受控升级器 / 灾备对账与自动冻结 (Q047–Q049, Q068, X037)", () => {
  const tag = `m7ops_${crypto.randomBytes(4).toString("hex")}`;
  const srcSchema = `tmp_src_${tag}`;
  const dstSchema = `tmp_dst_${tag}`;
  let migrationPool: Pool;
  let adminPool: Pool;
  let adminDbUrl = "";
  let tmpRoot = "";
  let savedFeatures: { existed: boolean; id?: string; value?: unknown; editorId?: string | null } = { existed: false };

  const createdUserIds: string[] = [];
  const createdReleaseIds: string[] = [];
  const createdWalletIds: string[] = [];
  const createdTransferIds: string[] = [];
  const createdGiveawayIds: string[] = [];
  let ownerActor!: AuthActor;
  let adminActor!: AuthActor;

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    const migrationUrl = process.env.MIGRATION_DATABASE_URL?.trim();
    if (!migrationUrl) {
      throw new Error("缺少 MIGRATION_DATABASE_URL");
    }
    migrationPool = new Pool({ connectionString: migrationUrl, max: 4 });
    const parsedMig = new URL(migrationUrl);
    const pgUser = process.env.POSTGRES_USER?.trim() || "postgres";
    const pgPass = process.env.POSTGRES_PASSWORD ?? "";
    const adminUrlObj = new URL(migrationUrl);
    adminUrlObj.username = pgUser;
    adminUrlObj.password = pgPass;
    adminUrlObj.pathname = parsedMig.pathname;
    adminDbUrl = adminUrlObj.toString();
    adminPool = new Pool({ connectionString: adminDbUrl, max: 2 });
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `${tag}-`));

    // 保存原 features 设置（含 editor_id），测试结束后原样还原
    const featRes = await migrationPool.query<{ id: string; value: unknown; editor_id: string | null }>(
      `SELECT "id"::text, "value", "editor_id"::text FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published' LIMIT 1`,
    );
    if (featRes.rows[0]) {
      savedFeatures = {
        existed: true,
        id: featRes.rows[0].id,
        value: featRes.rows[0].value,
        editorId: featRes.rows[0].editor_id,
      };
    }

    // 创建 owner 与 admin 测试账号
    const insertUser = async (suffix: string, role: "owner" | "admin") => {
      const uname = `${tag}_${suffix}`.slice(0, 24);
      const email = `${tag}_${suffix}@example.invalid`;
      const res = await migrationPool.query<{ id: string }>(
        `INSERT INTO "users"
           ("username", "email", "email_key", "display_name", "role", "status", "auth_epoch", "verified_at", "sandbox_until")
         VALUES ($1, $2, $3, $4, $5, 'active', 1, now(), now() - interval '10 days')
         RETURNING "id"::text`,
        [uname, email, email.toLowerCase(), uname, role],
      );
      const id = res.rows[0]!.id;
      createdUserIds.push(id);
      return id;
    };

    const ownerId = await insertUser("own", "owner");
    const adminId = await insertUser("adm", "admin");
    ownerActor = { id: ownerId, role: "owner", status: "active", mfaEnabled: true, recentlyElevated: true };
    adminActor = { id: adminId, role: "admin", status: "active", mfaEnabled: true, recentlyElevated: true };
  });

  afterAll(async () => {
    try {
      // 彻底清理临时隔离 schema
      await adminPool.query(`DROP SCHEMA IF EXISTS "${srcSchema}" CASCADE`);
      await adminPool.query(`DROP SCHEMA IF EXISTS "${dstSchema}" CASCADE`);

      // 恢复原 features 设置（含 editor_id，避免外键阻断用户清理）
      if (savedFeatures.existed && savedFeatures.id) {
        await migrationPool.query(
          `UPDATE "settings" SET "value" = $2::jsonb, "editor_id" = $3 WHERE "id" = $1`,
          [savedFeatures.id, JSON.stringify(savedFeatures.value), savedFeatures.editorId ?? null],
        );
      } else {
        await migrationPool.query(
          `DELETE FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published'`,
        );
      }

      // 清理本测试创建的审计/邮件/发布/抽奖/账本/用户数据
      if (createdReleaseIds.length > 0) {
        const mailKeys = createdReleaseIds.map((id) => `mail:system_upgrade_report:${id}:%`);
        for (const pattern of mailKeys) {
          await migrationPool.query(
            `DELETE FROM "mail_logs" WHERE "job_id" IN (SELECT "id" FROM "mail_jobs" WHERE "event_key" LIKE $1)`,
            [pattern],
          );
          await migrationPool.query(`DELETE FROM "mail_jobs" WHERE "event_key" LIKE $1`, [pattern]);
        }
        await migrationPool.query(`DELETE FROM "release_events" WHERE "release_id" = ANY($1::bigint[])`, [createdReleaseIds]);
        await migrationPool.query(`DELETE FROM "releases" WHERE "id" = ANY($1::bigint[])`, [createdReleaseIds]);
      }
      if (createdGiveawayIds.length > 0) {
        await migrationPool.query(`DELETE FROM "prize_units" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "giveaways" WHERE "id" = ANY($1::bigint[])`, [createdGiveawayIds]);
      }
      if (createdTransferIds.length > 0) {
        await migrationPool.query(`DELETE FROM "entries" WHERE "transfer_id" = ANY($1::bigint[])`, [createdTransferIds]);
        await migrationPool.query(`DELETE FROM "transfers" WHERE "id" = ANY($1::bigint[])`, [createdTransferIds]);
      }
      if (createdWalletIds.length > 0) {
        await migrationPool.query(`DELETE FROM "wallets" WHERE "id" = ANY($1::bigint[])`, [createdWalletIds]);
      }
      if (createdUserIds.length > 0) {
        await migrationPool.query(`DELETE FROM "checkins" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[]) OR "request_id" LIKE $2`, [
          createdUserIds,
          `%${tag}%`,
        ]);
        await migrationPool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]);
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

  it("Q047: 加密备份(排除.env) → 篡改拒绝 → 空白隔离 schema 与附件目录真实恢复并记录 RPO/RTO", async () => {
    const encKeyHex = crypto.randomBytes(32).toString("hex");
    const srcUploads = path.join(tmpRoot, "uploads-src");
    const backupOut = path.join(tmpRoot, "backups");
    const dstUploads = path.join(tmpRoot, "uploads-dst");
    fs.mkdirSync(path.join(srcUploads, "img"), { recursive: true });
    fs.writeFileSync(path.join(srcUploads, "img", "sample.txt"), "openforum-attachment-ok", "utf8");
    // 放入诱饵 .env，验证备份清单严禁纳入
    fs.writeFileSync(path.join(srcUploads, ".env"), "SECRET_DO_NOT_BACKUP=1", "utf8");

    // 1. 创建隔离源 schema 并写入含 jsonb 对象与 JSON 数组的测试数据（绝不触碰 public）
    await adminPool.query(`CREATE SCHEMA "${srcSchema}"`);
    await adminPool.query(`
      CREATE TABLE "${srcSchema}"."ledger_sample" (
        "id" bigint PRIMARY KEY,
        "label" text NOT NULL,
        "amount" integer NOT NULL,
        "tags_arr" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "meta_obj" jsonb NOT NULL DEFAULT '{}'::jsonb
      );
      INSERT INTO "${srcSchema}"."ledger_sample" VALUES
        (1, 'alpha', 100, '["review","lock","report"]'::jsonb, '{"nested":[1,2],"ok":true}'::jsonb),
        (2, 'beta', -40, '[]'::jsonb, '{"note":"empty-array"}'::jsonb);
    `);

    const backup = await runBackup({
      connectionString: adminDbUrl,
      outputDir: backupOut,
      uploadsDir: srcUploads,
      schema: srcSchema,
      mode: "logical_pg",
      encryptionKeyHex: encKeyHex,
    });

    expect(backup.manifest.encrypted).toBe(true);
    expect(backup.manifest.tableCounts.ledger_sample).toBe(2);
    expect(backup.manifest.uploadsFileCount).toBe(1);
    expect(backup.manifest.uploadsFiles.some((f) => f.relativePath.includes(".env"))).toBe(false);

    // 2. 篡改备份包密文后恢复必须拒绝
    const tamperedDir = path.join(tmpRoot, "backups-tampered");
    fs.cpSync(backup.backupDir, tamperedDir, { recursive: true });
    const dbFilePath = path.join(tamperedDir, backup.manifest.dbFile);
    const bytes = fs.readFileSync(dbFilePath);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
    fs.writeFileSync(dbFilePath, bytes);
    await expect(
      runRestore({
        backupDir: tamperedDir,
        targetConnectionString: adminDbUrl,
        targetSchema: dstSchema,
        targetUploadsDir: dstUploads,
        encryptionKeyHex: encKeyHex,
      }),
    ).rejects.toThrow(/SHA-256 校验失败/);

    // 3. 真实恢复至全新的空白隔离 schema 与新附件目录
    const reportPath = path.join(tmpRoot, "restore-report.json");
    const report = await runRestore({
      backupDir: backup.backupDir,
      targetConnectionString: adminDbUrl,
      targetSchema: dstSchema,
      targetUploadsDir: dstUploads,
      encryptionKeyHex: encKeyHex,
      reportPath,
    });

    expect(report.checksumVerified).toBe(true);
    expect(report.allTableCountsMatched).toBe(true);
    expect(report.tableRowCounts.ledger_sample?.restored).toBe(2);
    expect(report.attachmentChecks.verifiedFiles).toBe(1);
    expect(report.attachmentChecks.mismatchedFiles).toHaveLength(0);
    expect(report.requiresReconciliation).toBe(true);
    expect(typeof report.rpoGapSeconds).toBe("number");
    expect(typeof report.rtoGapSeconds).toBe("number");
    expect(fs.existsSync(reportPath)).toBe(true);

    // 直接从恢复后的隔离 schema 读取验证真实可读（含 jsonb 数组与对象完全一致）
    const readRes = await adminPool.query<{
      id: string;
      label: string;
      amount: number;
      tags_arr: unknown;
      meta_obj: unknown;
    }>(
      `SELECT "id"::text, "label", "amount", "tags_arr", "meta_obj" FROM "${dstSchema}"."ledger_sample" ORDER BY "id" ASC`,
    );
    expect(readRes.rows).toEqual([
      { id: "1", label: "alpha", amount: 100, tags_arr: ["review", "lock", "report"], meta_obj: { nested: [1, 2], ok: true } },
      { id: "2", label: "beta", amount: -40, tags_arr: [], meta_obj: { note: "empty-array" } },
    ]);
    expect(fs.readFileSync(path.join(dstUploads, "img", "sample.txt"), "utf8")).toBe(
      "openforum-attachment-ok",
    );
    expect(fs.existsSync(path.join(dstUploads, ".env"))).toBe(false);
  });

  it("Q048/Q049: 真实 Updater HTTP 服务 + HMAC 客户端 + SSE Last-Event-ID + 权限与无命令接口校验", async () => {
    const internalSecret = crypto.randomBytes(24).toString("hex");
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const allowedRepo = "ghcr.io/openforum/web";
    const digestV2 = `${allowedRepo}@sha256:${"d".repeat(64)}`;

    const signedEnv = signManifestBytes(
      {
        version: "1.3.0",
        minimumFrom: "1.2.0",
        sequence: 20,
        issuedAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        imageDigest: digestV2,
        migrationMode: "expand",
        workerCompatible: true,
        notes: "integration test release",
        keyId: "k1",
      },
      privateKeyPem,
    );

    // 预插入 release 记录（将签名信封直接存进 releases.manifest，验证 service 自动提取透传）
    const relRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "releases" ("version_tag", "digest", "manifest", "state", "initiated_by")
       VALUES ($1, $2, $3::jsonb, 'draft', $4)
       RETURNING "id"::text`,
      [
        `v1.3.0-${tag}`,
        digestV2,
        JSON.stringify({ sequence: 20, signedManifest: signedEnv }),
        ownerActor.id,
      ],
    );
    const releaseId = relRes.rows[0]!.id;
    createdReleaseIds.push(releaseId);

    // 启动隔离本地 updater 服务（传入完整受控 hooks 以匹配严格 CAPABILITY_MISSING 语义）
    const { server } = createUpdaterServer({
      internalSecret,
      trustedPublicKeys: { k1: publicKeyPem },
      allowedRepos: [allowedRepo],
      currentVersion: "1.2.0",
      currentSequence: 10,
      executionMode: "custom",
      hooks: {
        probeDiskSpace: async () => ({ freeBytes: 5000, requiredBytes: 1000 }),
        createSnapshot: async (jobId) => ({ backupRef: `bk_${jobId}` }),
        runExpandMigration: async () => {},
        switchToCandidate: async () => {},
        probeCandidateHealth: async () => true,
        rollbackToPrevious: async () => true,
        probePreviousHealth: async () => true,
      },
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const client = new UpdaterClient({ baseUrl, internalSecret });

    try {
      // 1. 严禁通用命令端点
      const execResp = await fetch(`${baseUrl}/internal/exec`, { method: "POST" });
      expect(execResp.status).toBe(404);

      // 2. 无 HMAC 签名访问拒绝
      const unauthResp = await fetch(`${baseUrl}/internal/check`, { method: "POST", body: "{}" });
      expect(unauthResp.status).toBe(401);

      // 3. 非 owner 或未近期二步验证拒绝
      await expect(listReleases({ actor: adminActor })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        runReleaseCheck({
          actor: { ...ownerActor, recentlyElevated: false },
          requestId: `req_noelev_${tag}`,
          releaseId,
          updaterClient: client,
        }),
      ).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });

      // 4. 所有者正常预检 + 应用升级 + 回滚（不显式传 signedManifest，验证自动提取透传与 seq 顺延无丢帧）
      const checkRes = await runReleaseCheck({
        actor: ownerActor,
        requestId: `req_chk_${tag}`,
        releaseId,
        updaterClient: client,
      });
      expect(checkRes.stage).toBe("succeeded");

      const applyRes = await applyReleaseUpgrade({
        actor: ownerActor,
        requestId: `req_app_${tag}`,
        releaseId,
        reason: "Wave 7 集成测试受控升级",
        updaterClient: client,
      });
      expect(applyRes.stage).toBe("succeeded");

      const rbRes = await rollbackReleaseUpgrade({
        actor: ownerActor,
        requestId: `req_rb_${tag}`,
        releaseId,
        reason: "Wave 7 集成测试受控回滚",
        updaterClient: client,
      });
      expect(rbRes.stage).toBe("rolled_back");

      // 验证 RC1-F007：升级成功与回滚均向活跃 owner 入队强制 system_upgrade_report 邮件
      if (process.env.APP_ENCRYPTION_KEY?.trim()) {
        const reportJobs = await migrationPool.query<{ template: string; event_key: string; status: string }>(
          `SELECT "template", "event_key", "status"
           FROM "mail_jobs"
           WHERE "event_key" LIKE $1
           ORDER BY "id" ASC`,
          [`mail:system_upgrade_report:${releaseId}:%`],
        );
        expect(reportJobs.rows.length).toBeGreaterThanOrEqual(2);
        expect(reportJobs.rows.every((r) => r.template === "system_upgrade_report")).toBe(true);
        expect(reportJobs.rows.some((r) => r.event_key.includes(`:${applyRes.jobId}:succeeded:`))).toBe(true);
        expect(reportJobs.rows.some((r) => r.event_key.includes(`:${rbRes.jobId}:rolled_back:`))).toBe(true);
      }

      // 验证持久化 release_events: check(2) + apply(6) + rollback(4) = 12 条且 seq 严格 1..12
      const allDbEvents = await getReleaseEventsForStream({ releaseId, lastEventSeq: 0 });
      expect(allDbEvents.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      expect(allDbEvents[allDbEvents.length - 1]?.stage).toBe("rolled_back");
      const tailEvents = await getReleaseEventsForStream({ releaseId, lastEventSeq: 9 });
      expect(tailEvents.map((e) => e.seq)).toEqual([10, 11, 12]);

      // 5. 验证 Updater SSE 按 jobId 与回退按 releaseId 均可断点续传
      const sseResp = await client.openStream(applyRes.jobId, "3");
      expect(sseResp.status).toBe(200);
      const sseText = await sseResp.text();
      expect(sseText).toContain("id: 4");
      expect(sseText).toContain("id: 6");
      expect(sseText).not.toContain("id: 1\n");
      expect(sseText).toContain("event: done");

      const sseByRelease = await client.openStream(releaseId, "1");
      expect(sseByRelease.status).toBe(200);
      const sseRelText = await sseByRelease.text();
      expect(sseRelText).toContain("rolled_back");
      expect(sseRelText).toContain("event: done");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("Q068/X037: 双分录/成长XP/签到一致性核验 + 发奖前快照恢复自动冻结发奖开关 + 重放零重复", async () => {
    const userId = ownerActor.id!;
    const peerId = adminActor.id!;

    // 构造平衡的双分录钱包与转账
    const w1 = await migrationPool.query<{ id: string }>(
      `INSERT INTO "wallets" ("user_id", "balance", "frozen", "kind")
       VALUES ($1, 0, 0, 'user')
       ON CONFLICT ("user_id") WHERE "user_id" IS NOT NULL DO UPDATE SET "balance" = 0
       RETURNING "id"::text`,
      [userId],
    );
    const w2 = await migrationPool.query<{ id: string }>(
      `INSERT INTO "wallets" ("user_id", "balance", "frozen", "kind")
       VALUES ($1, 0, 0, 'user')
       ON CONFLICT ("user_id") WHERE "user_id" IS NOT NULL DO UPDATE SET "balance" = 0
       RETURNING "id"::text`,
      [peerId],
    );
    const w1Id = w1.rows[0]!.id;
    const w2Id = w2.rows[0]!.id;
    createdWalletIds.push(w1Id, w2Id);

    // 构造一致的成长账户 + XP 流水 + 实签记录（重放同 source_key / day 必须零重复）
    await migrationPool.query(
      `INSERT INTO "xp_entries" ("user_id", "source_key", "kind", "delta", "day", "reason")
       VALUES ($1, $2, 'checkin', 5, '2026-12-20', '测试实签')
       ON CONFLICT ("user_id", "source_key") DO NOTHING`,
      [userId, `checkin:${tag}:2026-12-20`],
    );
    await migrationPool.query(
      `INSERT INTO "xp_entries" ("user_id", "source_key", "kind", "delta", "day", "reason")
       VALUES ($1, $2, 'checkin', 5, '2026-12-20', '重放幂等测试')
       ON CONFLICT ("user_id", "source_key") DO NOTHING`,
      [userId, `checkin:${tag}:2026-12-20`],
    );
    await migrationPool.query(
      `INSERT INTO "checkins" ("user_id", "day", "kind", "action_month", "outcome")
       VALUES ($1, '2026-12-20', 'actual', '2026-12', '{}'::jsonb)
       ON CONFLICT ("user_id", "day") DO NOTHING`,
      [userId],
    );
    await migrationPool.query(
      `INSERT INTO "checkins" ("user_id", "day", "kind", "action_month", "outcome")
       VALUES ($1, '2026-12-20', 'actual', '2026-12', '{}'::jsonb)
       ON CONFLICT ("user_id", "day") DO NOTHING`,
      [userId],
    );
    await migrationPool.query(
      `INSERT INTO "growth_accounts" ("user_id", "xp", "level", "actual_total", "actual_streak", "display_streak", "longest")
       VALUES ($1, 5, 1, 1, 1, 1, 1)
       ON CONFLICT ("user_id") DO UPDATE SET "xp" = 5, "level" = 1, "actual_total" = 1`,
      [userId],
    );

    // 验证重放零重复
    const xpCnt = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "xp_entries" WHERE "user_id" = $1`,
      [userId],
    );
    const ckCnt = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "checkins" WHERE "user_id" = $1`,
      [userId],
    );
    expect(Number(xpCnt.rows[0]!.cnt)).toBe(1);
    expect(Number(ckCnt.rows[0]!.cnt)).toBe(1);

    // 1. 先启用 features.giveaways=true，再模拟从“发奖前快照”恢复（外部已发放时间晚于快照时间）
    const existingFeat = await migrationPool.query<{ id: string }>(
      `SELECT "id"::text FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published' LIMIT 1`,
    );
    if (existingFeat.rows[0]) {
      await migrationPool.query(
        `UPDATE "settings" SET "value" = jsonb_set("value", '{giveaways}', 'true'::jsonb) WHERE "id" = $1`,
        [existingFeat.rows[0].id],
      );
    } else {
      await migrationPool.query(
        `INSERT INTO "settings" ("config_key", "value", "state", "editor_id", "revision")
         VALUES ('features', '{"giveaways": true, "checkin": true}'::jsonb, 'published', $1, 1)`,
        [userId],
      );
    }

    const report = await runReconciliation({
      pool: migrationPool,
      autoFreeze: true,
      freezeCheckinsOnError: false,
      snapshotAtIso: "2026-12-20T00:00:00.000Z",
      externalIssuedAtIso: "2026-12-21T12:00:00.000Z",
      actorId: userId,
      requestId: `req_rec_${tag}`,
      scopeUserIds: [userId],
    });

    expect(report.ok).toBe(false);
    expect(report.recoveryCheck.snapshotOlderThanExternal).toBe(true);
    expect(report.frozenTriggered).toBe(true);
    expect(report.frozenGiveaways).toBe(true);
    expect(report.checkinChecks.duplicateRows).toBe(0);
    expect(report.checkinChecks.actualTotalMismatches).toBe(0);
    expect(report.growthChecks.xpMismatches).toBe(0);
    expect(report.growthChecks.levelMismatches).toBe(0);

    // 核验 DB 中 features.giveaways 已被自动置为 false
    const afterFeat = await migrationPool.query<{ value: { giveaways?: boolean } }>(
      `SELECT "value" FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published' LIMIT 1`,
    );
    expect(afterFeat.rows[0]?.value?.giveaways).toBe(false);
    // 仅记录 isAppError 引用避免 unused lint
    expect(isAppError(new Error("x"))).toBe(false);
  });
});
