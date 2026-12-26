import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";
import {
  decryptEnvelope,
  encryptEnvelope,
  hashToken,
  loadKeyRingFromEnv,
} from "@/lib/crypto";
import {
  RateLimiter,
  createRateLimitRedisClient,
  type PgQueryExecutor,
  type RedisRateLimitClient,
} from "@/lib/rate-limit";
import { AppError } from "@/lib/http/errors";
import { JobRegistry } from "@/worker/jobs";
import { OutboxConsumer } from "@/worker/outbox";
import { SiteSettingsService, getDefaultSection, type SettingRow, type SiteRepository } from "@/modules/site";

describe("M1 基础设施集成验证 (Q008 / Q009)", () => {
  it("Redis 断路后自动降级至 PG rate_windows 且计数不丢失；两者全挂认证写入 503", async () => {
    const pgStore = new Map<string, number>();
    const fakePg: PgQueryExecutor = {
      async query<R extends Record<string, unknown>>(sql: string, params: unknown[] = []) {
        expect(sql).toContain("rate_windows");
        const key = `${String(params[0])}|${String(params[1])}`;
        const next = (pgStore.get(key) ?? 0) + 1;
        pgStore.set(key, next);
        return { rows: [{ count: next } as unknown as R] };
      },
    };

    const brokenRedis: RedisRateLimitClient = {
      async eval() {
        throw new Error("ECONNREFUSED redis");
      },
    };

    const limiter = new RateLimiter({
      redis: brokenRedis,
      pg: fakePg,
      circuitCooldownMs: 60_000,
    });

    const baseTime = Date.parse("2026-12-26T12:00:00Z");
    const r1 = await limiter.consume({
      bucket: "login:ip:203.0.113.10",
      limit: 2,
      windowSeconds: 60,
      isAuthWrite: true,
      nowMs: baseTime,
    });
    expect(r1.backend).toBe("postgres");
    expect(r1.allowed).toBe(true);
    expect(r1.count).toBe(1);
    expect(limiter.isRedisCircuitOpen(baseTime)).toBe(true);

    const r2 = await limiter.consume({
      bucket: "login:ip:203.0.113.10",
      limit: 2,
      windowSeconds: 60,
      isAuthWrite: true,
      nowMs: baseTime + 1000,
    });
    expect(r2.backend).toBe("postgres");
    expect(r2.allowed).toBe(true);
    expect(r2.count).toBe(2);

    const r3 = await limiter.consume({
      bucket: "login:ip:203.0.113.10",
      limit: 2,
      windowSeconds: 60,
      isAuthWrite: true,
      nowMs: baseTime + 2000,
    });
    expect(r3.backend).toBe("postgres");
    expect(r3.allowed).toBe(false);
    expect(r3.count).toBe(3);

    // PG 与 Redis 均不可用 -> 认证写入抛出 503 DEPENDENCY_UNAVAILABLE
    const deadLimiter = new RateLimiter({
      redis: brokenRedis,
      pg: {
        async query() {
          throw new Error("PG connection terminated");
        },
      },
    });
    await expect(
      deadLimiter.consume({
        bucket: "login:ip:1",
        limit: 5,
        windowSeconds: 60,
        isAuthWrite: true,
      }),
    ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", status: 503 });
  });

  it("Worker Outbox 过期租约可恢复、deliveries 去重不双执、超限进入 dead 死信", async () => {
    interface MemEvent {
      id: string;
      event_key: string;
      kind: string;
      aggregate_id: string;
      revision: number;
      payload: Record<string, unknown>;
      state: "pending" | "leased" | "done" | "retry" | "dead";
      lease_until: number | null;
      attempts: number;
      next_at: number;
    }

    const events: MemEvent[] = [
      {
        id: "1",
        event_key: "evt:recover:1",
        kind: "settings.published",
        aggregate_id: "10",
        revision: 1,
        payload: { section: "site" },
        // 模拟前一个 worker 崩溃留下的过期租约
        state: "leased",
        lease_until: Date.now() - 5000,
        attempts: 1,
        next_at: Date.now() - 10_000,
      },
      {
        id: "2",
        event_key: "evt:dead:2",
        kind: "mail.requested",
        aggregate_id: "20",
        revision: 1,
        payload: {},
        state: "pending",
        lease_until: null,
        attempts: 1,
        next_at: Date.now() - 1000,
      },
    ];
    // 模拟 consumerA 在崩溃前已写入 deliveries，恢复时不得重复执行
    const deliveries = new Set<string>(["1:consumerA"]);
    const execLog: string[] = [];

    const registry = new JobRegistry();
    registry.register({
      name: "consumerA",
      eventKinds: ["settings.published"],
      handler: async ({ event }) => {
        execLog.push(`A:${event.id}`);
      },
    });
    registry.register({
      name: "consumerB",
      eventKinds: ["settings.published"],
      handler: async ({ event }) => {
        execLog.push(`B:${event.id}`);
      },
    });
    registry.register({
      name: "flakyMail",
      eventKinds: ["mail.requested"],
      handler: async () => {
        throw new Error("SMTP temp failure");
      },
    });

    const queryImpl = async (sql: string, params: unknown[] = []) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("WITH candidate AS")) {
        const limit = Number(params[0]);
        const leaseSec = Number(params[1]);
        const now = Date.now();
        const picked = events
          .filter(
            (e) =>
              ((e.state === "pending" || e.state === "retry") && e.next_at <= now) ||
              (e.state === "leased" && e.lease_until !== null && e.lease_until < now),
          )
          .slice(0, limit);
        for (const e of picked) {
          e.state = "leased";
          e.lease_until = now + leaseSec * 1000;
          e.attempts += 1;
        }
        return { rows: picked.map((e) => ({ ...e })), rowCount: picked.length };
      }
      if (sql.includes("FROM deliveries WHERE event_id")) {
        const hit = deliveries.has(`${String(params[0])}:${String(params[1])}`);
        return { rows: hit ? [{ ok: 1 }] : [], rowCount: hit ? 1 : 0 };
      }
      if (sql.includes("INSERT INTO deliveries")) {
        deliveries.add(`${String(params[0])}:${String(params[1])}`);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SET state = 'done'")) {
        const e = events.find((x) => x.id === String(params[0]));
        if (e) {
          e.state = "done";
          e.lease_until = null;
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SET state = 'dead'")) {
        const e = events.find((x) => x.id === String(params[0]));
        if (e) {
          e.state = "dead";
          e.lease_until = null;
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SET\n  state = 'retry'")) {
        const e = events.find((x) => x.id === String(params[0]));
        if (e) {
          e.state = "retry";
          e.lease_until = null;
          e.next_at = Date.now() + Number(params[1]) * 1000;
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SET lease_until =")) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    };

    const fakePool = {
      query: queryImpl,
      connect: async () => ({
        query: queryImpl,
        release: () => {},
      }),
    } as unknown as Pool & { connect: () => Promise<PoolClient> };

    const worker = new OutboxConsumer({
      pool: fakePool,
      registry,
      batchSize: 25,
      leaseSeconds: 90,
      maxAttempts: 2,
      baseBackoffSeconds: 5,
    });

    const stats = await worker.processOnce();
    expect(stats.claimed).toBe(2);
    expect(stats.done).toBe(1);
    expect(stats.dead).toBe(1);
    expect(stats.skippedDuplicateConsumers).toBe(1);
    // consumerA 已完成，恢复时跳过不双执；仅执行 consumerB
    expect(execLog).toEqual(["B:1"]);
    expect(events[0]?.state).toBe("done");
    expect(events[1]?.state).toBe("dead");
  });

  it("密钥轮换端到端 + 并发修改站点配置修订一成一冲突 409", async () => {
    // 1. 密钥轮换可读
    const k1 = crypto.randomBytes(32).toString("hex");
    const k2 = crypto.randomBytes(32).toString("hex");
    const enc = encryptEnvelope("db-secret-payload", "settings.smtp", loadKeyRingFromEnv({ APP_KEY_ID: "k1", APP_ENCRYPTION_KEY: k1 }));
    expect(
      decryptEnvelope(
        enc.envelope,
        "settings.smtp",
        loadKeyRingFromEnv({ APP_KEY_ID: "k2", APP_ENCRYPTION_KEY: k2, APP_PREVIOUS_KEYS: `k1:${k1}` }),
      ),
    ).toBe("db-secret-payload");

    // 2. 并发修订同一配置：模拟互斥锁串行事务，先提交者成功，后提交者因版本过期返回 409
    let lock = Promise.resolve();
    const rows: SettingRow[] = [
      {
        id: "1",
        configKey: "site",
        value: getDefaultSection("site"),
        state: "published",
        editorId: "1",
        revision: 1,
        version: 1,
        updatedAt: new Date().toISOString(),
      },
    ];
    let seq = 2;

    const repo: SiteRepository = {
      async withTransaction(fn) {
        let release!: () => void;
        const prev = lock;
        lock = new Promise<void>((resolve) => {
          release = resolve;
        });
        await prev;
        try {
          return await fn({
            async findLatestByState(section, state) {
              const hit = rows.filter((r) => r.configKey === section && r.state === state).sort((a, b) => b.revision - a.revision)[0];
              return hit ? structuredClone(hit) : null;
            },
            async listPublishedHistory(section) {
              return rows.filter((r) => r.configKey === section).sort((a, b) => b.revision - a.revision).map((r) => structuredClone(r));
            },
            async findByRevision(section, revision) {
              const hit = rows.find((r) => r.configKey === section && r.revision === revision);
              return hit ? structuredClone(hit) : null;
            },
            async getNextRevision(section) {
              return rows.filter((r) => r.configKey === section).reduce((m, r) => Math.max(m, r.revision), 0) + 1;
            },
            async archivePublished(section) {
              for (const r of rows) {
                if (r.configKey === section && r.state === "published") {
                  r.state = "archived";
                  r.version += 1;
                }
              }
            },
            async insertRevision(input) {
              const row: SettingRow = {
                id: String(seq++),
                configKey: input.configKey,
                value: structuredClone(input.value),
                state: input.state,
                editorId: input.editorId,
                revision: input.revision,
                version: input.version ?? 1,
                updatedAt: new Date().toISOString(),
              };
              rows.push(row);
              return structuredClone(row);
            },
            async updateDraft() {
              return null;
            },
            async insertAudit() {},
            async insertOutbox() {},
          });
        } finally {
          release();
        }
      },
      async findLatestByState(section, state) {
        return rows.filter((r) => r.configKey === section && r.state === state).sort((a, b) => b.revision - a.revision)[0] ?? null;
      },
      async listPublishedHistory(section) {
        return rows.filter((r) => r.configKey === section).sort((a, b) => b.revision - a.revision);
      },
    };

    const service = new SiteSettingsService(repo);
    const base = getDefaultSection("site");
    const [a, b] = await Promise.allSettled([
      service.updateSection({
        section: "site",
        mode: "publish",
        fields: { ...base, name: "管理员甲修订" },
        reason: "管理员甲并发发布新站名",
        ifMatchHeader: '"1"',
        actorId: "1",
        requestId: "req_race_a",
      }),
      service.updateSection({
        section: "site",
        mode: "publish",
        fields: { ...base, name: "管理员乙修订" },
        reason: "管理员乙并发发布新站名",
        ifMatchHeader: '"1"',
        actorId: "2",
        requestId: "req_race_b",
      }),
    ]);

    const fulfilled = [a, b].filter((r) => r.status === "fulfilled");
    const rejected = [a, b].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(((rejected[0] as PromiseRejectedResult).reason as AppError).code).toBe("VERSION_CONFLICT");
    expect(((rejected[0] as PromiseRejectedResult).reason as AppError).status).toBe(409);
  });
});

function loadDotEnvValue(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return undefined;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    if (k === key) {
      return trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    }
  }
  return undefined;
}

const LIVE_DATABASE_URL = loadDotEnvValue("DATABASE_URL");
const LIVE_REDIS_URL = loadDotEnvValue("REDIS_URL");

describe.skipIf(!LIVE_DATABASE_URL)("M1 真实 PG/Redis 基础设施集成验证 (Q008)", () => {
  it("真实 PG rate_windows 降级计数 + 真实 Redis 滑动窗口 + 清理零残留", async () => {
    const pool = new Pool({ connectionString: LIVE_DATABASE_URL, max: 2 });
    const bucket = `m1-live-test:${crypto.randomUUID()}`;
    const pepper = "test-pepper-m1";
    const bucketHash = hashToken(bucket, pepper);
    const baseTime = Date.now();
    let redisClient: ReturnType<typeof createRateLimitRedisClient> | null = null;

    try {
      // 1. 若有 Redis，等待握手 ready 后验证真实 Lua 原子滑动窗口
      if (LIVE_REDIS_URL) {
        redisClient = createRateLimitRedisClient(LIVE_REDIS_URL);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("redis ready timeout")), 3000);
          redisClient!.once("ready", () => {
            clearTimeout(timer);
            resolve();
          });
          redisClient!.once("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
        });
        const redisLimiter = new RateLimiter({
          redis: redisClient,
          pg: pool,
          keyPrefix: "of:rl:test:",
          pepper,
        });
        const rr1 = await redisLimiter.consume({
          bucket,
          limit: 2,
          windowSeconds: 60,
          nowMs: baseTime,
        });
        const rr2 = await redisLimiter.consume({
          bucket,
          limit: 2,
          windowSeconds: 60,
          nowMs: baseTime + 100,
        });
        const rr3 = await redisLimiter.consume({
          bucket,
          limit: 2,
          windowSeconds: 60,
          nowMs: baseTime + 200,
        });
        expect(rr1.backend).toBe("redis");
        expect(rr1.allowed).toBe(true);
        expect(rr2.allowed).toBe(true);
        expect(rr3.allowed).toBe(false);
        await redisClient.del(`of:rl:test:${bucketHash}`);
      }

      // 2. 模拟 Redis 断路，验证真实 PG rate_windows 原子计数不丢
      const pgBucket = `m1-live-pg:${crypto.randomUUID()}`;
      const pgBucketHash = hashToken(pgBucket, pepper);
      const fallbackLimiter = new RateLimiter({
        redis: {
          async eval() {
            throw new Error("simulated redis outage");
          },
        },
        pg: pool,
        pepper,
      });

      const pr1 = await fallbackLimiter.consume({
        bucket: pgBucket,
        limit: 2,
        windowSeconds: 60,
        isAuthWrite: true,
        nowMs: baseTime,
      });
      const pr2 = await fallbackLimiter.consume({
        bucket: pgBucket,
        limit: 2,
        windowSeconds: 60,
        isAuthWrite: true,
        nowMs: baseTime + 50,
      });
      const pr3 = await fallbackLimiter.consume({
        bucket: pgBucket,
        limit: 2,
        windowSeconds: 60,
        isAuthWrite: true,
        nowMs: baseTime + 100,
      });
      expect(pr1.backend).toBe("postgres");
      expect(pr1.count).toBe(1);
      expect(pr2.count).toBe(2);
      expect(pr3.count).toBe(3);
      expect(pr3.allowed).toBe(false);

      await pool.query("DELETE FROM rate_windows WHERE bucket_hash = $1", [
        pgBucketHash,
      ]);
    } finally {
      if (redisClient) {
        await redisClient.quit().catch(() => redisClient?.disconnect());
      }
      await pool.end();
    }
  });

  it("真实 PG outbox/deliveries 过期租约恢复与去重不双执 + 清理零残留", async () => {
    const pool = new Pool({ connectionString: LIVE_DATABASE_URL, max: 2 });
    const eventKey = `m1-live-outbox:${crypto.randomUUID()}`;
    let eventId: string | null = null;
    const executed: string[] = [];

    try {
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO outbox (event_key, kind, aggregate_id, revision, payload, state, lease_until, attempts, next_at)
         VALUES ($1, 'm1.live.test', 999, 1, '{"ok":true}'::jsonb, 'leased', now() - interval '30 seconds', 1, now() - interval '60 seconds')
         RETURNING id`,
        [eventKey],
      );
      eventId = inserted.rows[0]?.id ?? null;
      expect(eventId).toBeTruthy();

      // 模拟崩溃前 consumerA 已执行完成写入 deliveries
      await pool.query(
        `INSERT INTO deliveries (event_id, consumer, finished_at)
         VALUES ($1, 'liveConsumerA', now())`,
        [eventId],
      );

      const registry = new JobRegistry();
      registry.register({
        name: "liveConsumerA",
        eventKinds: ["m1.live.test"],
        handler: async () => {
          executed.push("A");
        },
      });
      registry.register({
        name: "liveConsumerB",
        eventKinds: ["m1.live.test"],
        handler: async () => {
          executed.push("B");
        },
      });

      const consumer = new OutboxConsumer({
        pool,
        registry,
        batchSize: 25,
        leaseSeconds: 90,
      });

      const stats = await consumer.processOnce();
      expect(stats.claimed).toBeGreaterThanOrEqual(1);
      expect(executed).toEqual(["B"]);

      const row = await pool.query<{ state: string; lease_until: Date | null }>(
        `SELECT state, lease_until FROM outbox WHERE id = $1`,
        [eventId],
      );
      expect(row.rows[0]?.state).toBe("done");
      expect(row.rows[0]?.lease_until).toBeNull();
    } finally {
      if (eventId) {
        await pool.query(`DELETE FROM deliveries WHERE event_id = $1`, [eventId]);
        await pool.query(`DELETE FROM outbox WHERE id = $1`, [eventId]);
      }
      await pool.end();
    }
  });
});
