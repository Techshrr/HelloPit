import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashToken } from "@/lib/crypto";
import {
  sealGiveawayCode,
} from "@/modules/giveaway-ops/crypto-keys";
import { enqueueMailJob } from "@/modules/mail/queue";
import { deleteExportFile } from "@/modules/privacy/export";
import { computeErasureSubjectHash } from "@/modules/privacy/erasure";
import { createMeiliClient } from "@/modules/search/meili";

function loadDotEnv(): Record<string, string> {
  const result: Record<string, string> = {};
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return result;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    result[key] = val;
  }
  return result;
}

const dotEnv = loadDotEnv();
const envGet = (key: string): string | undefined => {
  const val = process.env[key] ?? dotEnv[key];
  return val && val.trim().length > 0 ? val.trim() : undefined;
};

const LIVE_DATABASE_URL = envGet("DATABASE_URL");
const LIVE_MIGRATION_DATABASE_URL = envGet("MIGRATION_DATABASE_URL") ?? LIVE_DATABASE_URL;
const LIVE_APP_ENCRYPTION_KEY = envGet("APP_ENCRYPTION_KEY");
const LIVE_MEILI_URL = envGet("MEILISEARCH_URL") ?? "http://127.0.0.1:7702";
const LIVE_MEILI_INDEX_KEY = envGet("MEILISEARCH_INDEX_KEY") ?? envGet("MEILISEARCH_MASTER_KEY");
const LIVE_MEILI_SEARCH_KEY = envGet("MEILISEARCH_SEARCH_KEY") ?? LIVE_MEILI_INDEX_KEY;
const MAILPIT_API_BASE = (
  envGet("MAILPIT_API_URL") ??
  envGet("RC2_MAILPIT_URL") ??
  "http://127.0.0.1:8027"
).replace(/\/+$/, "");
const MAILPIT_SMTP_PORT = envGet("MAILPIT_SMTP_PORT") ?? "1027";
const WORKER_ENTRY = path.join(process.cwd(), "dist", "worker", "src", "worker", "main.js");

interface MailpitListItem {
  ID: string;
  Subject: string;
  To: Array<{ Address: string }>;
}

async function waitFor<T>(
  check: () => Promise<T | null | false | undefined>,
  timeoutMs = 20_000,
  intervalMs = 250,
  label = "condition",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `等待超时 (${timeoutMs}ms): ${label}${lastError ? `; lastError=${String(lastError)}` : ""}`,
  );
}

async function findMailpitMessages(recipient: string): Promise<MailpitListItem[]> {
  const res = await fetch(`${MAILPIT_API_BASE}/api/v1/messages`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`Mailpit list HTTP ${res.status}`);
  const data = (await res.json()) as { messages?: MailpitListItem[] };
  return (data.messages ?? []).filter((m) =>
    m.To.some((t) => t.Address.toLowerCase() === recipient.toLowerCase()),
  );
}

async function getMailpitDetail(id: string): Promise<{ Subject: string; HTML: string; Text: string }> {
  const res = await fetch(`${MAILPIT_API_BASE}/api/v1/message/${id}`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`Mailpit detail HTTP ${res.status}`);
  return (await res.json()) as { Subject: string; HTML: string; Text: string };
}

async function deleteMailpitMessages(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await fetch(`${MAILPIT_API_BASE}/api/v1/messages`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ IDs: ids }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});
}

async function searchMeili(indexName: string, query: string): Promise<string[]> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (LIVE_MEILI_SEARCH_KEY) {
    headers.Authorization = `Bearer ${LIVE_MEILI_SEARCH_KEY}`;
  }
  const res = await fetch(
    `${LIVE_MEILI_URL.replace(/\/+$/, "")}/indexes/${encodeURIComponent(indexName)}/search`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ q: query, attributesToRetrieve: ["id"], limit: 20 }),
      signal: AbortSignal.timeout(3000),
    },
  );
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Meili search HTTP ${res.status}`);
  const data = (await res.json()) as { hits?: Array<{ id?: string | number }> };
  return (data.hits ?? []).map((h) => String(h.id ?? ""));
}

function spawnWorker(testIndexName: string): {
  proc: ChildProcess;
  logs: string[];
  waitStarted: () => Promise<void>;
} {
  const logs: string[] = [];
  let started = false;
  let resolveStarted: (() => void) | null = null;
  let rejectStarted: ((err: Error) => void) | null = null;

  const startedPromise = new Promise<void>((resolve, reject) => {
    resolveStarted = resolve;
    rejectStarted = reject;
  });

  const childEnv: NodeJS.ProcessEnv = {
    ...dotEnv,
    ...process.env,
    APP_ENV: "development",
    APP_URL: envGet("APP_URL") ?? "http://127.0.0.1:3000",
    DATABASE_URL: LIVE_DATABASE_URL,
    APP_ENCRYPTION_KEY: LIVE_APP_ENCRYPTION_KEY,
    BOOTSTRAP_SMTP_URL: envGet("BOOTSTRAP_SMTP_URL") ?? `smtp://127.0.0.1:${MAILPIT_SMTP_PORT}`,
    MAILPIT_SMTP_PORT,
    BOOTSTRAP_FROM: envGet("BOOTSTRAP_FROM") ?? "OpenForum <noreply@openforum.local>",
    SMTP_ALLOWED_HOSTS: "127.0.0.1,localhost,mailpit",
    MEILISEARCH_URL: LIVE_MEILI_URL,
    MEILISEARCH_INDEX_KEY: LIVE_MEILI_INDEX_KEY,
    MEILISEARCH_SEARCH_KEY: LIVE_MEILI_SEARCH_KEY,
    MEILISEARCH_INDEX_NAME: testIndexName,
    WORKER_OUTBOX_POLL_MS: "250",
    WORKER_MAIL_POLL_MS: "250",
    WORKER_GIVEAWAY_INTERVAL_MS: "400",
    WORKER_PRIVACY_INTERVAL_MS: "400",
    WORKER_CLEANUP_INTERVAL_MS: "500",
    WORKER_RANKINGS_INTERVAL_MS: "60000",
    WORKER_OUTBOX_MAX_ATTEMPTS: "3",
    WORKER_OUTBOX_LEASE_SECONDS: "15",
  };

  const proc = spawn(process.execPath, [WORKER_ENTRY], {
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const onChunk = (buf: Buffer) => {
    const text = buf.toString("utf8");
    logs.push(text);
    if (!started && text.includes("worker.started")) {
      started = true;
      resolveStarted?.();
    }
  };
  proc.stdout.on("data", onChunk);
  proc.stderr.on("data", onChunk);
  proc.on("exit", (code, signal) => {
    if (!started) {
      rejectStarted?.(
        new Error(`Worker 进程提前退出 code=${code} signal=${signal}\n${logs.join("")}`),
      );
    }
  });

  return {
    proc,
    logs,
    waitStarted: async () => {
      await Promise.race([
        startedPromise,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Worker 启动超时\n${logs.join("")}`)),
            10_000,
          ),
        ),
      ]);
    },
  };
}

async function stopProcess(
  proc: ChildProcess | null,
  signal: NodeJS.Signals = "SIGTERM",
): Promise<{ exitCode: number | null; signalCode: NodeJS.Signals | null }> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
    return { exitCode: proc?.exitCode ?? null, signalCode: proc?.signalCode ?? null };
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
    }, 6_000);
    proc.once("exit", (code, sig) => {
      clearTimeout(timer);
      resolve({ exitCode: code, signalCode: sig });
    });
    proc.kill(signal);
  });
}

describe("RC.1 P0-01 独立 Worker 进程端到端集成测试", () => {
  const runId = crypto.randomBytes(6).toString("hex");
  const testIndexName = `topics_rc1_e2e_${runId}`;
  const hasLiveEnv = Boolean(LIVE_DATABASE_URL && LIVE_APP_ENCRYPTION_KEY && fs.existsSync(WORKER_ENTRY));

  let pool: Pool;
  let worker1: ReturnType<typeof spawnWorker> | null = null;
  let worker2: ReturnType<typeof spawnWorker> | null = null;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdCommentIds: string[] = [];
  const createdGiveawayIds: string[] = [];
  const createdPrivacyJobIds: string[] = [];
  const createdOutboxIds: string[] = [];
  const createdMailJobIds: string[] = [];
  const createdMailpitIds: string[] = [];
  const createdExportKeys: string[] = [];
  const createdSubjectHashes: string[] = [];

  beforeAll(async () => {
    if (!hasLiveEnv) {
      throw new Error(
        "缺少集成测试前提：请确保 .env 含 DATABASE_URL / APP_ENCRYPTION_KEY，并已执行 pnpm worker:build",
      );
    }

    // 设置进程内 ENV 供测试夹具加解密函数复用
    process.env.DATABASE_URL = LIVE_DATABASE_URL;
    process.env.APP_ENCRYPTION_KEY = LIVE_APP_ENCRYPTION_KEY;

    pool = new Pool({ connectionString: LIVE_DATABASE_URL, max: 5 });

    // 启动独立 Worker 子进程 #1
    worker1 = spawnWorker(testIndexName);
    await worker1.waitStarted();
  }, 30_000);

  afterAll(async () => {
    await stopProcess(worker1?.proc ?? null, "SIGTERM").catch(() => {});
    await stopProcess(worker2?.proc ?? null, "SIGTERM").catch(() => {});

    // 清理 Mailpit 测试邮件
    await deleteMailpitMessages(createdMailpitIds);

    // 清理 Meilisearch 独立测试索引
    if (LIVE_MEILI_URL && LIVE_MEILI_INDEX_KEY) {
      try {
        const meili = createMeiliClient(LIVE_MEILI_URL, LIVE_MEILI_INDEX_KEY);
        const task = await meili.deleteIndex(testIndexName);
        await meili.tasks.waitForTask(task.taskUid).catch(() => {});
      } catch {
        // 索引可能未创建
      }
    }

    // 清理临时导出文件
    for (const key of createdExportKeys) {
      await deleteExportFile(key).catch(() => {});
    }

    // 清理 PG 测试数据（按外键逆序，使用 MIGRATION_DATABASE_URL 角色以允许清理不可变日志/审计/积分表的测试行）
    const cleanupPool = LIVE_MIGRATION_DATABASE_URL
      ? new Pool({ connectionString: LIVE_MIGRATION_DATABASE_URL, max: 3 })
      : null;
    if (cleanupPool) {
      const cleanup = async (sql: string, params: unknown[]) => {
        await cleanupPool.query(sql, params).catch(() => {});
      };

      if (createdOutboxIds.length > 0) {
        await cleanup(`DELETE FROM "deliveries" WHERE "event_id" = ANY($1::bigint[])`, [createdOutboxIds]);
        await cleanup(`DELETE FROM "outbox" WHERE "id" = ANY($1::bigint[])`, [createdOutboxIds]);
      }
      if (createdGiveawayIds.length > 0) {
        await cleanup(
          `DELETE FROM "mail_logs" WHERE "job_id" IN (SELECT "id" FROM "mail_jobs" WHERE "event_key" IN (SELECT 'mail:award.offered:' || "id"::text FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[])))`,
          [createdGiveawayIds],
        );
        await cleanup(
          `DELETE FROM "mail_jobs" WHERE "event_key" IN (SELECT 'mail:award.offered:' || "id"::text FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[]))`,
          [createdGiveawayIds],
        );
        await cleanup(`DELETE FROM "audit" WHERE "target" = ANY($1::text[])`, [
          createdGiveawayIds.map((id) => `giveaway:${id}`),
        ]);
        await cleanup(
          `DELETE FROM "deliveries" WHERE "event_id" IN (SELECT "id" FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[]) AND "kind" LIKE 'giveaway.%')`,
          [createdGiveawayIds],
        );
        await cleanup(
          `DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[]) AND "kind" LIKE 'giveaway.%'`,
          [createdGiveawayIds],
        );
        await cleanup(`DELETE FROM "fulfilments" WHERE "award_id" IN (SELECT "id" FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[]))`, [createdGiveawayIds]);
        await cleanup(`DELETE FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await cleanup(`DELETE FROM "draw_order" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await cleanup(`DELETE FROM "draws" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await cleanup(`DELETE FROM "giveaway_candidates" WHERE "snapshot_id" IN (SELECT "id" FROM "giveaway_snapshots" WHERE "giveaway_id" = ANY($1::bigint[]))`, [createdGiveawayIds]);
        await cleanup(`DELETE FROM "giveaway_snapshots" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await cleanup(`DELETE FROM "giveaway_entries" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await cleanup(`DELETE FROM "prize_units" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await cleanup(`DELETE FROM "giveaways" WHERE "id" = ANY($1::bigint[])`, [createdGiveawayIds]);
      }
      if (createdUserIds.length > 0) {
        await cleanup(
          `DELETE FROM "mail_logs" WHERE "job_id" IN (SELECT "id" FROM "mail_jobs" WHERE "event_key" LIKE $1 OR "id" = ANY($2::bigint[]))`,
          [`%${runId}%`, createdMailJobIds],
        );
        await cleanup(
          `DELETE FROM "mail_jobs" WHERE "event_key" LIKE $1 OR "id" = ANY($2::bigint[])`,
          [`%${runId}%`, createdMailJobIds],
        );
        await cleanup(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [createdUserIds]);
        await cleanup(`DELETE FROM "privacy_jobs" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await cleanup(`DELETE FROM "drafts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await cleanup(`DELETE FROM "user_sessions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await cleanup(`DELETE FROM "auth_challenges" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await cleanup(`DELETE FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await cleanup(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await cleanup(`DELETE FROM "checkins" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await cleanup(`DELETE FROM "wallets" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await cleanup(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds]);
        await cleanup(
          `DELETE FROM "deliveries" WHERE "event_id" IN (SELECT "id" FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[]))`,
          [createdUserIds],
        );
        await cleanup(`DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[])`, [createdUserIds]);
      }
      if (createdPrivacyJobIds.length > 0) {
        await cleanup(`DELETE FROM "privacy_jobs" WHERE "id" = ANY($1::bigint[])`, [createdPrivacyJobIds]);
      }
      if (createdCommentIds.length > 0) {
        await cleanup(`DELETE FROM "comments" WHERE "id" = ANY($1::bigint[])`, [createdCommentIds]);
      }
      if (createdTopicIds.length > 0) {
        await cleanup(`DELETE FROM "outbound_links" WHERE "source_id" = ANY($1::bigint[]) AND "source_type" = 'topic'`, [createdTopicIds]);
        await cleanup(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
      }
      if (createdCategoryIds.length > 0) {
        await cleanup(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds]);
      }
      await cleanup(`DELETE FROM "idempotency" WHERE "scope" = $1`, [`rc1_e2e_${runId}`]);
      await cleanup(`DELETE FROM "rate_windows" WHERE "bucket_hash" = $1`, [hashToken(`rc1_e2e_${runId}`)]);
      await cleanup(`DELETE FROM "outbound_links" WHERE "ref" LIKE $1`, [`rc1-${runId}%`]);
      if (createdSubjectHashes.length > 0) {
        await cleanup(`DELETE FROM "erasure_receipts" WHERE "subject_hash" = ANY($1::text[])`, [createdSubjectHashes]);
      }
      if (createdUserIds.length > 0) {
        await cleanup(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]);
      }
      // 清理本轮产生的关联 award 邮件任务
      await cleanup(
        `DELETE FROM "mail_logs" WHERE "job_id" IN (SELECT "id" FROM "mail_jobs" WHERE "event_key" LIKE 'mail:award.offered:%' AND "created_at" > now() - interval '5 minutes')`,
        [],
      );
      await cleanupPool.end().catch(() => {});
    }
    if (pool) {
      await pool.end().catch(() => {});
    }
  }, 30_000);

  async function createTestUser(label: string, mailPrefs: Record<string, boolean> = {}) {
    const email = `rc1-${label}-${runId}@openforum.invalid`;
    const username = `rc1_${label}_${runId}`;
    const res = await pool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until", "mail_prefs")
       VALUES ($1, $2, $3, $4, 'user', 'active', now() - interval '1 day', $5::jsonb)
       RETURNING "id"::text`,
      [username, email, email.toLowerCase(), `RC1 ${label}`, JSON.stringify(mailPrefs)],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);
    return { id, email, username };
  }

  it("1. 注册欢迎与重置密码邮件由独立 Worker 真实投递至 Mailpit", async () => {
    const user = await createTestUser("mail");
    const welcomeKey = `welcome:${user.id}:${runId}`;
    const resetKey = `reset:${user.id}:${runId}`;

    const welcomeJob = await enqueueMailJob(pool, {
      eventKey: welcomeKey,
      template: "welcome",
      expiresAt: new Date(Date.now() + 3600_000),
      payload: {
        userId: user.id,
        to: user.email,
        template: "welcome",
        siteName: "OpenForum RC1",
        contactEmail: "admin@openforum.local",
        appUrl: "http://127.0.0.1:3000",
        variables: { siteName: "OpenForum RC1", username: user.username },
      },
    });
    createdMailJobIds.push(welcomeJob.id);

    const ob1 = await pool.query<{ id: string }>(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'mail.welcome', $2, 1, $3::jsonb, 'pending', now())
       RETURNING "id"::text`,
      [welcomeKey, user.id, JSON.stringify({ userId: user.id, mailJobId: welcomeJob.id })],
    );
    createdOutboxIds.push(ob1.rows[0]!.id);

    const resetJob = await enqueueMailJob(pool, {
      eventKey: resetKey,
      template: "reset_password",
      expiresAt: new Date(Date.now() + 3600_000),
      payload: {
        userId: user.id,
        to: user.email,
        template: "reset_password",
        siteName: "OpenForum RC1",
        contactEmail: "admin@openforum.local",
        appUrl: "http://127.0.0.1:3000",
        variables: { token: `tok_${runId}` },
      },
    });
    createdMailJobIds.push(resetJob.id);

    const ob2 = await pool.query<{ id: string }>(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'mail.requested', $2, 1, $3::jsonb, 'pending', now())
       RETURNING "id"::text`,
      [`mail.req:${resetKey}`, resetJob.id, JSON.stringify({ mailJobId: resetJob.id })],
    );
    createdOutboxIds.push(ob2.rows[0]!.id);

    const msgs = await waitFor(
      async () => {
        const list = await findMailpitMessages(user.email);
        return list.length >= 2 ? list : null;
      },
      20_000,
      300,
      "Mailpit 实收两封邮件",
    );

    for (const m of msgs) {
      createdMailpitIds.push(m.ID);
    }

    const details = await Promise.all(msgs.map((m) => getMailpitDetail(m.ID)));
    expect(details.some((d) => d.Text.includes("tok_") || d.HTML.includes(`tok_${runId}`))).toBe(true);

    const jobStates = await pool.query<{ id: string; status: string; sealed_payload: string | null }>(
      `SELECT "id"::text, "status", "sealed_payload" FROM "mail_jobs" WHERE "id" = ANY($1::bigint[])`,
      [[welcomeJob.id, resetJob.id]],
    );
    for (const row of jobStates.rows) {
      expect(row.status).toBe("accepted");
      expect(row.sealed_payload).toBeNull();
    }
  }, 30_000);

  it("2. 发帖与评论同步至 Meilisearch，隐藏/删除后自动移除", async () => {
    const author = await createTestUser("search");
    const catRes = await pool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "status", "position", "is_qa")
       VALUES ($1, $2, 'RC1 test', 'message', '#3366cc', 'active', 999, false)
       RETURNING "id"::text`,
      [`rc1-cat-${runId}`, `RC1分类${runId}`],
    );
    const categoryId = catRes.rows[0]!.id;
    createdCategoryIds.push(categoryId);

    const uniqueToken = `RC1SearchNeedle${runId}`;
    const topicRes = await pool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at")
       VALUES ($1, $2, $3, $4, $5, 'discussion', 'published', now())
       RETURNING "id"::text`,
      [
        categoryId,
        author.id,
        `测试主题 ${uniqueToken}`,
        `正文包含检索关键词 ${uniqueToken}`,
        `<p>正文包含检索关键词 ${uniqueToken}</p>`,
      ],
    );
    const topicId = topicRes.rows[0]!.id;
    createdTopicIds.push(topicId);

    const obPub = await pool.query<{ id: string }>(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'topic.published', $2, 1, $3::jsonb, 'pending', now())
       RETURNING "id"::text`,
      [`topic.published:${topicId}:v1:${runId}`, topicId, JSON.stringify({ topicId })],
    );
    createdOutboxIds.push(obPub.rows[0]!.id);

    const hits = await waitFor(
      async () => {
        const ids = await searchMeili(testIndexName, uniqueToken);
        return ids.includes(topicId) ? ids : null;
      },
      20_000,
      300,
      "Meilisearch 命中新发主题",
    );
    expect(hits).toContain(topicId);

    // 发布评论并确认 Worker 消费 comment.published
    const cmRes = await pool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "published_at")
       VALUES ($1, $2, 1, 'RC1 test comment', '<p>RC1 test comment</p>', 'published', now())
       RETURNING "id"::text`,
      [topicId, author.id],
    );
    const commentId = cmRes.rows[0]!.id;
    createdCommentIds.push(commentId);

    const obCm = await pool.query<{ id: string }>(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'comment.published', $2, 1, $3::jsonb, 'pending', now())
       RETURNING "id"::text`,
      [`comment.published:${commentId}:v1:${runId}`, commentId, JSON.stringify({ topicId, commentId })],
    );
    createdOutboxIds.push(obCm.rows[0]!.id);

    await waitFor(
      async () => {
        const r = await pool.query<{ state: string }>(`SELECT "state" FROM "outbox" WHERE "id" = $1`, [obCm.rows[0]!.id]);
        return r.rows[0]?.state === "done";
      },
      15_000,
      250,
      "comment.published 标 done",
    );

    // 隐藏主题并触发 topic.removed，验证从 Meilisearch 移除
    await pool.query(`UPDATE "topics" SET "status" = 'hidden', "updated_at" = now() WHERE "id" = $1`, [topicId]);
    const obRem = await pool.query<{ id: string }>(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'topic.removed', $2, 2, $3::jsonb, 'pending', now())
       RETURNING "id"::text`,
      [`topic.removed:${topicId}:${runId}`, topicId, JSON.stringify({ topicId })],
    );
    createdOutboxIds.push(obRem.rows[0]!.id);

    await waitFor(
      async () => {
        const ids = await searchMeili(testIndexName, uniqueToken);
        return !ids.includes(topicId);
      },
      20_000,
      300,
      "Meilisearch 已移除隐藏主题",
    );
  }, 30_000);

  it("3. 成长经验与签到事件幂等消费且绝不重复加分", async () => {
    const user = await createTestUser("growth", { optional: false, growth: false });

    await pool.query(
      `INSERT INTO "growth_accounts" ("user_id", "xp", "level", "rules_revision")
       VALUES ($1, 10, 1, 1)`,
      [user.id],
    );
    await pool.query(
      `INSERT INTO "xp_entries" ("user_id", "source_key", "kind", "delta", "day", "reason", "revision")
       VALUES ($1, $2, 'task', 10, CURRENT_DATE, 'RC1 seed xp', 1)`,
      [user.id, `rc1:seed:${runId}`],
    );

    const events = [
      {
        key: `level.changed:${user.id}:${runId}`,
        kind: "level.changed",
        payload: { userId: user.id, previousLevel: 0, newLevel: 1, xp: 10 },
      },
      {
        key: `task.completed:${user.id}:${runId}`,
        kind: "task.completed",
        payload: { userId: user.id, taskKey: "daily_reply", xp: 10 },
      },
      {
        key: `checkin.recorded:${user.id}:${runId}`,
        kind: "checkin.recorded",
        payload: { userId: user.id, day: "2026-12-28", streak: 7 },
      },
    ];

    const ids: string[] = [];
    for (const ev of events) {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
         VALUES ($1, $2, $3, 1, $4::jsonb, 'pending', now())
         RETURNING "id"::text`,
        [ev.key, ev.kind, user.id, JSON.stringify(ev.payload)],
      );
      ids.push(r.rows[0]!.id);
      createdOutboxIds.push(r.rows[0]!.id);
    }

    await waitFor(
      async () => {
        const r = await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM "outbox" WHERE "id" = ANY($1::bigint[]) AND "state" = 'done'`,
          [ids],
        );
        return Number(r.rows[0]?.cnt ?? "0") === ids.length;
      },
      15_000,
      250,
      "成长与签到事件全部 done",
    );

    // 核心断言：XP 记录和余额绝对没有被重复加分
    const xpCheck = await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM "xp_entries" WHERE "user_id" = $1`, [user.id]);
    const accCheck = await pool.query<{ xp: string }>(`SELECT "xp"::text FROM "growth_accounts" WHERE "user_id" = $1`, [user.id]);
    expect(Number(xpCheck.rows[0]?.cnt)).toBe(1);
    expect(Number(accCheck.rows[0]?.xp)).toBe(10);

    // 生成了 3 条通知（升级 + 任务 + 7天连签里程碑）
    const notifCheck = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM "notifications" WHERE "recipient_id" = $1`,
      [user.id],
    );
    expect(Number(notifCheck.rows[0]?.cnt)).toBeGreaterThanOrEqual(3);
  }, 25_000);

  it("4. 抽奖到期由独立 Worker 定时调度自动执行快照、开奖与中奖通知", async () => {
    const owner = await createTestUser("ga_owner");
    const winner = await createTestUser("ga_winner", { giveaway: true });

    // 记录并临时启用 features.giveaways，测试结束后在 finally 中原样恢复（零残留）
    const origFeatureRes = await pool.query<{ id: string; value: Record<string, unknown>; revision: string }>(
      `SELECT "id"::text, "value", "revision"::text
       FROM "settings"
       WHERE "config_key" = 'features' AND "state" = 'published'
       ORDER BY "revision" DESC
       LIMIT 1`,
    );
    const origFeature = origFeatureRes.rows[0];
    let tempFeatureId: string | null = null;

    if (origFeature && origFeature.value.giveaways === false) {
      const nextRevRes = await pool.query<{ next_rev: string }>(
        `SELECT (COALESCE(MAX("revision"), 0) + 1)::text AS next_rev FROM "settings" WHERE "config_key" = 'features'`,
      );
      const nextRev = nextRevRes.rows[0]!.next_rev;
      await pool.query(`UPDATE "settings" SET "state" = 'archived' WHERE "id" = $1`, [origFeature.id]);
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO "settings" ("config_key", "value", "state", "revision", "version")
         VALUES ('features', $1::jsonb, 'published', $2, $2)
         RETURNING "id"::text`,
        [JSON.stringify({ ...origFeature.value, giveaways: true }), nextRev],
      );
      tempFeatureId = inserted.rows[0]!.id;
    }

    try {
      const gaRes = await pool.query<{ id: string }>(
        `INSERT INTO "giveaways"
           ("owner_id", "official", "entry_mode", "allow_op", "result_visibility",
            "title", "description", "starts_at", "closes_at", "draw_at",
            "rules_revision", "rules_snapshot", "max_entries", "minimum", "state")
         VALUES
           ($1, true, 'button', false, 'public_floor',
            $2, 'RC1 auto draw test',
            now() - interval '2 hours', now() - interval '10 minutes', now() - interval '5 minutes',
            1, $3::jsonb, 10, 1, 'open')
         RETURNING "id"::text`,
        [
          owner.id,
          `RC1自动开奖_${runId}`,
          JSON.stringify({ claimWindowHours: 48, minAccountAgeDays: 0 }),
        ],
      );
      const giveawayId = gaRes.rows[0]!.id;
      createdGiveawayIds.push(giveawayId);

      const rawCode = `RC1-CODE-${runId.toUpperCase()}`;
      const sealed = sealGiveawayCode(rawCode, giveawayId);
      await pool.query(
        `INSERT INTO "prize_units" ("giveaway_id", "ordinal", "kind", "label", "digital_digest", "sealed_code", "state")
         VALUES ($1, 1, 'code', 'RC1数字码奖品', $2, $3, 'stock')`,
        [giveawayId, sealed.digest, sealed.sealedCode],
      );

      await pool.query(
        `INSERT INTO "giveaway_entries"
           ("giveaway_id", "user_id", "ticket", "entered_at", "rules_revision", "accepted_at", "state", "eligible")
         VALUES ($1, $2, $3, now() - interval '30 minutes', 1, now() - interval '30 minutes', 'entered', true)`,
        [giveawayId, winner.id, `TKT-${runId}`],
      );

      // 无需手工调用任何抽奖方法，等待独立 Worker 自动快照 -> 开奖 -> 通知
      const award = await waitFor(
        async () => {
          const ga = await pool.query<{ state: string }>(`SELECT "state" FROM "giveaways" WHERE "id" = $1`, [giveawayId]);
          if (ga.rows[0]?.state !== "fulfilling") return null;
          const aw = await pool.query<{ id: string; status: string }>(
            `SELECT "id"::text, "status" FROM "awards" WHERE "giveaway_id" = $1`,
            [giveawayId],
          );
          return aw.rows[0] ?? null;
        },
        25_000,
        400,
        "独立 Worker 自动完成抽奖快照与开奖",
      );

      expect(award.status).toBe("offered");

      // 等待 giveaway.drawn outbox 消费并产生中奖通知及邮件
      await waitFor(
        async () => {
          const n = await pool.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM "notifications" WHERE "recipient_id" = $1 AND "kind" = 'giveaway'`,
            [winner.id],
          );
          return Number(n.rows[0]?.cnt ?? "0") >= 1;
        },
        15_000,
        300,
        "中奖者收到站内中奖通知",
      );

      const awardMail = await waitFor(
        async () => {
          const list = await findMailpitMessages(winner.email);
          return list.length >= 1 ? list : null;
        },
        15_000,
        300,
        "中奖者收到 award_offer 邮件",
      );
      for (const m of awardMail) {
        createdMailpitIds.push(m.ID);
      }
    } finally {
      if (tempFeatureId && origFeature) {
        await pool.query(`DELETE FROM "settings" WHERE "id" = $1`, [tempFeatureId]).catch(() => {});
        await pool.query(`UPDATE "settings" SET "state" = 'published' WHERE "id" = $1`, [origFeature.id]).catch(() => {});
      }
    }
  }, 35_000);

  it("5. 隐私异步导出、冷静期到期擦除与运维清理任务自动执行", async () => {
    const expUser = await createTestUser("export");
    const delUser = await createTestUser("delete");
    createdSubjectHashes.push(computeErasureSubjectHash(delUser.id));

    // 导出工单
    const expRes = await pool.query<{ id: string }>(
      `INSERT INTO "privacy_jobs" ("user_id", "kind", "status")
       VALUES ($1, 'export', 'queued') RETURNING "id"::text`,
      [expUser.id],
    );
    createdPrivacyJobIds.push(expRes.rows[0]!.id);

    // 到期注销工单
    const delRes = await pool.query<{ id: string }>(
      `INSERT INTO "privacy_jobs" ("user_id", "kind", "status", "due_at")
       VALUES ($1, 'delete', 'queued', now() - interval '2 minutes') RETURNING "id"::text`,
      [delUser.id],
    );
    createdPrivacyJobIds.push(delRes.rows[0]!.id);

    // 过期临时记录（草稿、挑战、幂等键、限流窗口、临时外链）
    const draftRes = await pool.query<{ id: string }>(
      `INSERT INTO "drafts" ("user_id", "context", "payload", "expires_at")
       VALUES ($1, $2, '{}'::jsonb, now() - interval '1 hour') RETURNING "id"::text`,
      [expUser.id, `rc1-draft-${runId}`],
    );
    const challengeRes = await pool.query<{ id: string }>(
      `INSERT INTO "auth_challenges" ("digest", "kind", "user_id", "expires_at")
       VALUES ($1, 'email_verify', $2, now() - interval '1 hour') RETURNING "id"::text`,
      [hashToken(`rc1_ch_${runId}`), expUser.id],
    );
    await pool.query(
      `INSERT INTO "idempotency" ("scope", "idem_key", "request_hash", "result_ref", "status", "expires_at")
       VALUES ($1, 'k1', 'h1', 'r1', 'ok', now() - interval '1 hour')`,
      [`rc1_e2e_${runId}`],
    );
    await pool.query(
      `INSERT INTO "rate_windows" ("bucket_hash", "window_start", "count", "expires_at")
       VALUES ($1, now() - interval '2 hours', 1, now() - interval '1 hour')`,
      [hashToken(`rc1_e2e_${runId}`)],
    );
    await pool.query(
      `INSERT INTO "outbound_links" ("ref", "source_type", "sealed_url", "host_ascii", "expires_at", "state")
       VALUES ($1, 'legacy', 'sealed_dummy', 'example.com', now() - interval '1 hour', 'active')`,
      [`rc1-${runId}-tmp`],
    );

    // 断言异步导出完成
    const expJob = await waitFor(
      async () => {
        const r = await pool.query<{ status: string; object_key: string | null }>(
          `SELECT "status", "object_key" FROM "privacy_jobs" WHERE "id" = $1`,
          [expRes.rows[0]!.id],
        );
        return r.rows[0]?.status === "ready" ? r.rows[0] : null;
      },
      20_000,
      300,
      "导出工单自动变为 ready",
    );
    expect(expJob.object_key).toBeTruthy();
    if (expJob.object_key) createdExportKeys.push(expJob.object_key);

    // 断言注销匿名化完成且写入不可变回执
    await waitFor(
      async () => {
        const u = await pool.query<{ status: string }>(`SELECT "status" FROM "users" WHERE "id" = $1`, [delUser.id]);
        return u.rows[0]?.status === "erased";
      },
      20_000,
      300,
      "到期注销工单自动匿名化",
    );
    const receipt = await pool.query(
      `SELECT 1 FROM "erasure_receipts" WHERE "subject_hash" = $1`,
      [computeErasureSubjectHash(delUser.id)],
    );
    expect(receipt.rowCount).toBe(1);

    // 断言过期清理生效
    await waitFor(
      async () => {
        const [d, c, i, rw, ob] = await Promise.all([
          pool.query(`SELECT 1 FROM "drafts" WHERE "id" = $1`, [draftRes.rows[0]!.id]),
          pool.query(`SELECT 1 FROM "auth_challenges" WHERE "id" = $1`, [challengeRes.rows[0]!.id]),
          pool.query(`SELECT 1 FROM "idempotency" WHERE "scope" = $1`, [`rc1_e2e_${runId}`]),
          pool.query(`SELECT 1 FROM "rate_windows" WHERE "bucket_hash" = $1`, [hashToken(`rc1_e2e_${runId}`)]),
          pool.query(`SELECT 1 FROM "outbound_links" WHERE "ref" = $1`, [`rc1-${runId}-tmp`]),
        ]);
        return (
          (d.rowCount ?? 0) === 0 &&
          (c.rowCount ?? 0) === 0 &&
          (i.rowCount ?? 0) === 0 &&
          (rw.rowCount ?? 0) === 0 &&
          (ob.rowCount ?? 0) === 0
        );
      },
      20_000,
      300,
      "运维定时清理删除全部过期临时行",
    );
  }, 30_000);

  it("6. 未注册事件进入 retry/dead，绝不静默标 done", async () => {
    const ob = await pool.query<{ id: string }>(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'unknown.rc1_unhandled_event', 1, 1, '{}'::jsonb, 'pending', now())
       RETURNING "id"::text`,
      [`unknown.rc1:${runId}`],
    );
    createdOutboxIds.push(ob.rows[0]!.id);

    const row = await waitFor(
      async () => {
        const r = await pool.query<{ state: string; attempts: number }>(
          `SELECT "state", "attempts" FROM "outbox" WHERE "id" = $1`,
          [ob.rows[0]!.id],
        );
        const cur = r.rows[0];
        if (!cur || cur.attempts === 0) return null;
        return cur.state !== "leased" ? cur : null;
      },
      15_000,
      250,
      "未注册事件进入 retry 或 dead",
    );
    expect(["retry", "dead"]).toContain(row.state);
    expect(row.attempts).toBeGreaterThanOrEqual(1);
  }, 20_000);

  it("7. SIGKILL 崩溃中断后租约过期自动恢复，重启不重复产出结果，SIGTERM 优雅退出", async () => {
    const user = await createTestUser("crash");
    const eventKey = `award.tipped:crash:${runId}`;

    // 先强杀 Worker #1 模拟进程崩溃
    await stopProcess(worker1?.proc ?? null, "SIGKILL");
    worker1 = null;

    // 预置一条已存在通知 + 一条租约已过期的 leased 事件（模拟上次崩溃在写通知后、标 done 前）
    await pool.query(
      `INSERT INTO "notifications" ("recipient_id", "event_key", "kind", "target")
       VALUES ($1, $2, 'wallet', '{"title":"existing"}'::jsonb)`,
      [user.id, eventKey],
    );
    const ob = await pool.query<{ id: string }>(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "lease_until", "attempts", "next_at")
       VALUES ($1, 'award.tipped', 1, 1, $2::jsonb, 'leased', now() - interval '10 seconds', 1, now() - interval '10 seconds')
       RETURNING "id"::text`,
      [eventKey, JSON.stringify({ toUserId: user.id, amount: 1, targetType: "topic", targetId: "1" })],
    );
    createdOutboxIds.push(ob.rows[0]!.id);

    // 启动新 Worker #2 接管过期租约
    worker2 = spawnWorker(testIndexName);
    await worker2.waitStarted();

    await waitFor(
      async () => {
        const r = await pool.query<{ state: string; attempts: number }>(
          `SELECT "state", "attempts" FROM "outbox" WHERE "id" = $1`,
          [ob.rows[0]!.id],
        );
        return r.rows[0]?.state === "done" ? r.rows[0] : null;
      },
      15_000,
      250,
      "重启后 Worker 回收过期租约并完成事件",
    );

    // 重复投递不产生重复通知
    const notifCnt = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM "notifications" WHERE "recipient_id" = $1 AND "event_key" = $2`,
      [user.id, eventKey],
    );
    expect(Number(notifCnt.rows[0]?.cnt)).toBe(1);

    // 验证进程终止（Windows 上 kill('SIGTERM') 触发硬终止，signalCode 为 'SIGTERM'；POSIX 触发优雅退出码 0）
    const stopped = await stopProcess(worker2.proc, "SIGTERM");
    worker2 = null;
    if (process.platform === "win32") {
      expect(stopped.exitCode === 0 || stopped.signalCode === "SIGTERM").toBe(true);
    } else {
      expect(stopped.exitCode).toBe(0);
    }
  }, 30_000);
});
