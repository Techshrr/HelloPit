import fs from "node:fs";
import path from "node:path";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/logger";
import {
  AUDIT_ONLY_EVENT_ALLOWLIST,
  JobRegistry,
  OUTBOX_EVENT_MAP,
  RESERVED_CONSUMER_GROUPS,
  createDefaultJobRegistry,
  pollDueMailJobs,
} from "@/worker/jobs/index";
import { OutboxConsumer, computeBackoffSeconds } from "@/worker/outbox";

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx|mjs|js)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

/**
 * 扫描全仓 src/ 中全部 INSERT INTO outbox 语句，提取所有可能产生的 event kind。
 */
function scanRepoOutboxKinds(srcRoot: string): { kinds: string[]; sites: number } {
  const files = walkSourceFiles(srcRoot);
  const kinds = new Set<string>();
  let sites = 0;

  for (const file of files) {
    const rel = path.relative(process.cwd(), file).replace(/\\/g, "/");
    if (rel.startsWith("src/worker/")) continue;

    const text = fs.readFileSync(file, "utf8");
    const insertRegex = /INSERT\s+INTO\s+"?outbox"?\s*\([\s\S]*?VALUES\s*\(([\s\S]*?)\)/gi;
    let match: RegExpExecArray | null;
    while ((match = insertRegex.exec(text)) !== null) {
      sites += 1;
      const valuesExpr = match[1] ?? "";
      // 提取 VALUES 第二项字面量 kind（忽略 'pending' 等状态字面量）
      const secondArgMatch = valuesExpr.match(/^\s*[^,]+,\s*'([a-z][a-z0-9._-]+)'/i);
      if (secondArgMatch?.[1] && secondArgMatch[1] !== "pending") {
        kinds.add(secondArgMatch[1]);
        continue;
      }

      // 动态模板展开（对照实际代码约束）
      if (rel === "src/modules/giveaway-ops/review.ts") {
        for (const d of ["approve", "return", "pause", "resume", "cancel"]) {
          kinds.add(`giveaway.${d}`);
        }
      } else if (rel === "src/modules/identity/registration.ts") {
        kinds.add("mail.welcome");
        kinds.add("mail.welcome_seed");
      } else if (rel === "src/modules/community/topics.ts") {
        kinds.add("topic.answer_accepted");
        kinds.add("topic.acceptance_cleared");
      } else if (rel === "src/modules/site/repository.ts") {
        kinds.add("settings.published");
      } else {
        throw new Error(`发现未识别的动态 outbox kind 插入点: ${rel}`);
      }
    }
  }

  return { kinds: [...kinds].sort(), sites };
}

function createFakePool(handlers?: {
  onQuery?: (sql: string, params?: unknown[]) => { rows: unknown[]; rowCount: number } | undefined;
}): Pool {
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    const custom = handlers?.onQuery?.(sql, params);
    if (custom) return custom;
    return { rows: [], rowCount: 1 };
  });
  const connect = vi.fn(async () => ({
    query,
    release: vi.fn(),
  }));
  return { query, connect } as unknown as Pool;
}

describe("RC.1 P0-01 Worker 事件映射与消费者完整性", () => {
  it("全仓所有 INSERT INTO outbox 产生的 kind 100% 均有映射与真实消费者覆盖", () => {
    const srcRoot = path.join(process.cwd(), "src");
    const { kinds, sites } = scanRepoOutboxKinds(srcRoot);
    expect(sites).toBeGreaterThanOrEqual(30);
    expect(kinds.length).toBeGreaterThanOrEqual(35);

    const pool = createFakePool();
    const registry = createDefaultJobRegistry([], { pool });

    for (const kind of kinds) {
      const mapping = OUTBOX_EVENT_MAP[kind];
      expect(mapping, `缺少 OUTBOX_EVENT_MAP 映射: ${kind}`).toBeDefined();
      expect(mapping!.consumers.length, `事件 ${kind} 未绑定消费者`).toBeGreaterThan(0);

      const consumers = registry.getConsumersForEvent(kind);
      expect(
        consumers.length,
        `默认 JobRegistry 未覆盖事件 ${kind}`,
      ).toBeGreaterThan(0);
    }
  });

  it("OUTBOX_EVENT_MAP 每一项均包含完整的结构化契约字段", () => {
    const entries = Object.entries(OUTBOX_EVENT_MAP);
    expect(entries.length).toBeGreaterThanOrEqual(50);

    for (const [key, mapping] of entries) {
      expect(mapping.kind).toBe(key);
      expect(mapping.producers.length).toBeGreaterThan(0);
      expect(mapping.eventType.trim().length).toBeGreaterThan(0);
      if (!AUDIT_ONLY_EVENT_ALLOWLIST.has(key)) {
        expect(mapping.consumers.length, `非审计白名单事件 ${key} 必须有消费者`).toBeGreaterThan(0);
      }
      expect(mapping.sideEffects.trim().length).toBeGreaterThan(0);
      expect(mapping.retryPolicy.trim().length).toBeGreaterThan(0);
      expect(mapping.idempotencyStrategy.trim().length).toBeGreaterThan(0);
      expect(mapping.deadLetterPolicy.trim().length).toBeGreaterThan(0);
    }
  });

  it("createDefaultJobRegistry 拒绝缺少 deps 的空壳注册并挂载全部 7 组真实消费者", () => {
    expect(() => createDefaultJobRegistry()).toThrow(/缺少 WorkerRuntimeDeps/);

    const pool = createFakePool();
    const registry = createDefaultJobRegistry([], { pool });
    expect(registry.listConsumers().sort()).toEqual([...RESERVED_CONSUMER_GROUPS].sort());

    for (const kind of Object.keys(OUTBOX_EVENT_MAP)) {
      const consumers = registry.getConsumersForEvent(kind);
      expect(consumers.length).toBeGreaterThan(0);
      for (const c of consumers) {
        expect(typeof c.handler).toBe("function");
        // 确保不是 `async () => {}` 空壳函数体
        const fnBody = c.handler.toString().replace(/\s+/g, "");
        expect(fnBody).not.toBe("async()=>{}");
        expect(fnBody).not.toBe("()=>{}");
      }
    }
  });

  it("未注册且不在白名单中的事件必须记录 outbox.unhandled_event_kind 并进入 retry/dead，严禁标 done", async () => {
    const executedSql: string[] = [];
    const pool = createFakePool({
      onQuery: (sql) => {
        executedSql.push(sql);
        return { rows: [], rowCount: 1 };
      },
    });
    const registry = createDefaultJobRegistry([], { pool });
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});

    try {
      const consumerRetry = new OutboxConsumer({ pool, registry, maxAttempts: 3 });
      const resRetry = await consumerRetry.processEvent({
        id: "9001",
        eventKey: "unknown:9001",
        kind: "totally.unknown_event",
        aggregateId: "1",
        revision: 1,
        payload: {},
        attempts: 1,
      });

      expect(resRetry.outcome).toBe("retry");
      expect(errorSpy).toHaveBeenCalledWith(
        "outbox.unhandled_event_kind",
        expect.objectContaining({
          eventId: "9001",
          kind: "totally.unknown_event",
          attempts: 1,
        }),
      );
      expect(executedSql.some((s) => s.includes("state = 'done'"))).toBe(false);
      expect(executedSql.some((s) => s.includes("state = 'retry'"))).toBe(true);

      executedSql.length = 0;
      const resDead = await consumerRetry.processEvent({
        id: "9002",
        eventKey: "unknown:9002",
        kind: "totally.unknown_event",
        aggregateId: "1",
        revision: 1,
        payload: {},
        attempts: 3,
      });
      expect(resDead.outcome).toBe("dead");
      expect(executedSql.some((s) => s.includes("state = 'dead'"))).toBe(true);
      expect(executedSql.some((s) => s.includes("state = 'done'"))).toBe(false);
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("明确声明在 auditOnlyAllowlist 中的事件允许标 done", async () => {
    const executedSql: string[] = [];
    const pool = createFakePool({
      onQuery: (sql) => {
        executedSql.push(sql);
        return { rows: [], rowCount: 1 };
      },
    });
    const registry = new JobRegistry();
    registry.register({
      name: "dummy",
      eventKinds: ["other.event"],
      handler: async () => {},
    });

    const consumer = new OutboxConsumer({
      pool,
      registry,
      auditOnlyAllowlist: new Set(["audit.readonly_example"]),
    });
    const res = await consumer.processEvent({
      id: "9003",
      eventKey: "audit:9003",
      kind: "audit.readonly_example",
      aggregateId: "1",
      revision: 1,
      payload: {},
      attempts: 1,
    });

    expect(res.outcome).toBe("done");
    expect(executedSql.some((s) => s.includes("state = 'done'"))).toBe(true);
  });

  it("deliveries 已记录时跳过重复消费，确保幂等", async () => {
    const handler = vi.fn(async () => {});
    const pool = createFakePool({
      onQuery: (sql) => {
        if (sql.includes("FROM deliveries")) {
          return { rows: [{ ok: 1 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      },
    });
    const registry = new JobRegistry();
    registry.register({
      name: "search",
      eventKinds: ["topic.published"],
      handler,
    });

    const consumer = new OutboxConsumer({ pool, registry });
    const res = await consumer.processEvent({
      id: "9004",
      eventKey: "topic.published:1:v1",
      kind: "topic.published",
      aggregateId: "1",
      revision: 1,
      payload: { topicId: "1" },
      attempts: 2,
    });

    expect(res.outcome).toBe("done");
    expect(res.skippedDuplicateConsumers).toBe(1);
    expect(handler).not.toHaveBeenCalled();
  });

  it("computeBackoffSeconds 按指数退避并严格落在抖动边界内", () => {
    expect(computeBackoffSeconds(1, 10, 3600, () => 0)).toBe(8); // 10 * 0.75 = 7.5 -> 8
    expect(computeBackoffSeconds(1, 10, 3600, () => 1)).toBe(13); // 10 * 1.25 = 12.5 -> 13
    expect(computeBackoffSeconds(2, 10, 3600, () => 0.5)).toBe(20); // 20 * 1 = 20
    expect(computeBackoffSeconds(20, 10, 60, () => 1)).toBe(60); // 封顶 60s
  });

  it("pollDueMailJobs 先回收租约过期 sending 任务，未配置 SMTP 时安全返回", async () => {
    const queries: string[] = [];
    const pool = createFakePool({
      onQuery: (sql) => {
        queries.push(sql);
        if (sql.includes("SET \"status\" = 'retry_wait'")) {
          return { rows: [], rowCount: 2 };
        }
        return { rows: [], rowCount: 0 };
      },
    });

    const noSmtp = await pollDueMailJobs(pool, null);
    expect(noSmtp.claimed).toBe(0);
    expect(queries.length).toBe(0);

    const mockAdapter = {
      send: vi.fn(),
      verifyConnection: vi.fn(),
      close: vi.fn(),
    };
    const res = await pollDueMailJobs(pool, mockAdapter);
    expect(res.recoveredStale).toBe(2);
    expect(res.claimed).toBe(0);
    expect(queries[0]).toContain("WHERE \"status\" = 'sending'");
    expect(queries[1]).toContain("WHERE \"status\" IN ('queued', 'retry_wait')");
  });
});
