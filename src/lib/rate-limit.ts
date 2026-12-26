import crypto from "node:crypto";
import Redis from "ioredis";
import type { Pool } from "pg";
import { hashToken } from "./crypto";
import { AppError } from "./http/errors";
import { logger } from "./logger";

export interface RateLimitInput {
  /** 逻辑限流桶键（内部会做 SHA-256 哈希，不将明文 IP/邮箱落库） */
  bucket: string;
  /** 窗口内允许的最大请求数 */
  limit: number;
  /** 滑动窗口长度（秒） */
  windowSeconds: number;
  /** 若为认证/安全写入且 Redis 与 PG 均不可用，抛出 503 DEPENDENCY_UNAVAILABLE */
  isAuthWrite?: boolean;
  /** 当前时间戳（便于测试确定性控制） */
  nowMs?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
  backend: "redis" | "postgres" | "bypass";
}

export interface RedisRateLimitClient {
  eval(
    script: string,
    numKeys: number,
    ...args: (string | number)[]
  ): Promise<unknown>;
}

export interface PgQueryExecutor {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: R[] }>;
}

/**
 * Redis 原子滑动窗口 Lua 脚本（Sorted Set）。
 * 返回数组：[allowed (0|1), currentCount, retryAfterSeconds]
 */
export const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now_ms = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now_ms - window_ms)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry_after = 1
  if oldest[2] then
    local diff_ms = window_ms - (now_ms - tonumber(oldest[2]))
    if diff_ms > 0 then
      retry_after = math.ceil(diff_ms / 1000)
    end
  end
  return {0, count, retry_after}
end

redis.call('ZADD', key, now_ms, member)
redis.call('PEXPIRE', key, window_ms + 1000)
return {1, count + 1, 0}
`;

const PG_INCREMENT_SQL = `
INSERT INTO rate_windows (bucket_hash, window_start, count, expires_at)
VALUES ($1, $2, 1, $3)
ON CONFLICT (bucket_hash, window_start)
DO UPDATE SET
  count = rate_windows.count + 1,
  expires_at = GREATEST(rate_windows.expires_at, EXCLUDED.expires_at),
  updated_at = now()
RETURNING count;
`;

export interface RateLimiterOptions {
  redis?: RedisRateLimitClient | null;
  pg?: PgQueryExecutor | null;
  keyPrefix?: string;
  /** Redis 连续失败后的断路冷却毫秒数 */
  circuitCooldownMs?: number;
  /** 仅用于构造桶摘要，不落明文 */
  pepper?: string;
}

export class RateLimiter {
  private readonly redis: RedisRateLimitClient | null;
  private readonly pg: PgQueryExecutor | null;
  private readonly keyPrefix: string;
  private readonly circuitCooldownMs: number;
  private readonly pepper: string;
  private redisDisabledUntil = 0;

  constructor(options: RateLimiterOptions) {
    this.redis = options.redis ?? null;
    this.pg = options.pg ?? null;
    this.keyPrefix = options.keyPrefix ?? "of:rl:";
    this.circuitCooldownMs = options.circuitCooldownMs ?? 15_000;
    this.pepper = options.pepper ?? process.env.SESSION_PEPPER ?? "";
  }

  public isRedisCircuitOpen(nowMs = Date.now()): boolean {
    return nowMs < this.redisDisabledUntil;
  }

  public async consume(input: RateLimitInput): Promise<RateLimitResult> {
    const nowMs = input.nowMs ?? Date.now();
    const windowMs = Math.max(1, input.windowSeconds) * 1000;
    const bucketHash = hashToken(input.bucket, this.pepper || undefined);

    // 1. 优先尝试 Redis 滑动窗口
    if (this.redis && !this.isRedisCircuitOpen(nowMs)) {
      try {
        const key = `${this.keyPrefix}${bucketHash}`;
        const member = `${nowMs}:${crypto.randomUUID()}`;
        const raw = await this.redis.eval(
          SLIDING_WINDOW_LUA,
          1,
          key,
          nowMs,
          windowMs,
          input.limit,
          member,
        );
        if (Array.isArray(raw) && raw.length >= 3) {
          const allowed = Number(raw[0]) === 1;
          const count = Number(raw[1]);
          const retryAfterSeconds = Math.max(0, Number(raw[2]));
          return {
            allowed,
            count,
            limit: input.limit,
            remaining: Math.max(0, input.limit - count),
            resetAtMs: nowMs + windowMs,
            retryAfterSeconds: allowed ? 0 : Math.max(1, retryAfterSeconds),
            backend: "redis",
          };
        }
        throw new Error("Redis 限流脚本返回值异常");
      } catch (err) {
        this.redisDisabledUntil = nowMs + this.circuitCooldownMs;
        logger.warn("rate_limit.redis_degraded", {
          error: err,
          cooldownMs: this.circuitCooldownMs,
        });
      }
    }

    // 2. Redis 故障/断路时自动降级到 PG rate_windows 表
    if (this.pg) {
      try {
        const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
        const windowStart = new Date(windowStartMs);
        const expiresAt = new Date(windowStartMs + windowMs * 2);
        const result = await this.pg.query<{ count: number | string }>(
          PG_INCREMENT_SQL,
          [bucketHash, windowStart.toISOString(), expiresAt.toISOString()],
        );
        const row = result.rows[0];
        const count = Number(row?.count ?? 1);
        const allowed = count <= input.limit;
        const resetAtMs = windowStartMs + windowMs;
        const retryAfterSeconds = allowed
          ? 0
          : Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
        return {
          allowed,
          count,
          limit: input.limit,
          remaining: Math.max(0, input.limit - count),
          resetAtMs,
          retryAfterSeconds,
          backend: "postgres",
        };
      } catch (err) {
        logger.error("rate_limit.pg_failed", { error: err });
        if (input.isAuthWrite) {
          throw new AppError("DEPENDENCY_UNAVAILABLE", {
            message: "限流存储暂不可用，认证写入已暂停以保护账号安全",
            retryAfter: 5,
          });
        }
      }
    }

    // 3. 均不可用：认证写入 fail-closed (503)，普通只读 fail-open 并记录告警
    if (input.isAuthWrite) {
      throw new AppError("DEPENDENCY_UNAVAILABLE", {
        message: "限流服务暂不可用，请稍后重试",
        retryAfter: 5,
      });
    }

    logger.warn("rate_limit.bypass", { windowSeconds: input.windowSeconds });
    return {
      allowed: true,
      count: 0,
      limit: input.limit,
      remaining: input.limit,
      resetAtMs: nowMs + windowMs,
      retryAfterSeconds: 0,
      backend: "bypass",
    };
  }

  /**
   * 断言限流通过，超限抛出 429 RATE_LIMITED（携带 retryAfter）。
   */
  public async assertAllowed(input: RateLimitInput): Promise<RateLimitResult> {
    const result = await this.consume(input);
    if (!result.allowed) {
      throw new AppError("RATE_LIMITED", {
        retryAfter: result.retryAfterSeconds,
        details: {
          limit: result.limit,
          windowSeconds: input.windowSeconds,
        },
      });
    }
    return result;
  }
}

/**
 * 创建独立且带 error 监听的 ioredis 客户端（短超时，防止故障拖垮请求）。
 */
export function createRateLimitRedisClient(redisUrl: string): Redis {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    commandTimeout: 1000,
    enableOfflineQueue: false,
    lazyConnect: false,
    retryStrategy: (times) => Math.min(times * 500, 10_000),
  });
  client.on("error", (err) => {
    logger.warn("rate_limit.redis_error", { error: err });
  });
  return client;
}

export function createRateLimiterFromEnv(pg?: Pool | null): {
  limiter: RateLimiter;
  close: () => Promise<void>;
} {
  const redisUrl = process.env.REDIS_URL?.trim();
  const redisClient = redisUrl ? createRateLimitRedisClient(redisUrl) : null;
  const limiter = new RateLimiter({
    redis: redisClient,
    pg: pg ?? null,
  });
  return {
    limiter,
    close: async () => {
      if (redisClient) {
        await redisClient.quit().catch(() => {
          redisClient.disconnect();
        });
      }
    },
  };
}
