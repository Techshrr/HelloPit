import { Meilisearch, type Index } from "meilisearch";
import type { Pool } from "pg";
import { logger } from "@/lib/logger";
import { quoteMeiliFilterValue, sanitizeNumericIds, stripMarkdownToPlainText } from "./text";
import {
  DEFAULT_MEILI_INDEX_NAME,
  MEILI_DEFAULT_TIMEOUT_MS,
  type MeiliSearchAdapter,
  type MeiliSearchCandidateResponse,
  type MeiliTopicDocument,
} from "./types";

interface CircuitBreakerState {
  consecutiveFailures: number;
  openUntilMs: number;
}

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_OPEN_DURATION_MS = 15_000;

const circuitBreaker: CircuitBreakerState = {
  consecutiveFailures: 0,
  openUntilMs: 0,
};

export function isMeiliCircuitOpen(nowMs = Date.now()): boolean {
  return circuitBreaker.openUntilMs > nowMs;
}

export function recordMeiliSuccess(): void {
  circuitBreaker.consecutiveFailures = 0;
  circuitBreaker.openUntilMs = 0;
}

export function recordMeiliFailure(nowMs = Date.now()): void {
  circuitBreaker.consecutiveFailures += 1;
  if (circuitBreaker.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    circuitBreaker.openUntilMs = nowMs + CIRCUIT_OPEN_DURATION_MS;
  }
}

export function resetMeiliCircuitBreaker(): void {
  circuitBreaker.consecutiveFailures = 0;
  circuitBreaker.openUntilMs = 0;
}

export function getMeiliConfig(): {
  url: string | null;
  searchKey: string | undefined;
  indexKey: string | undefined;
  indexName: string;
} {
  const url = process.env.MEILISEARCH_URL?.trim().replace(/\/+$/, "") || null;
  const searchKey =
    process.env.MEILISEARCH_SEARCH_KEY?.trim() ||
    process.env.MEILISEARCH_INDEX_KEY?.trim() ||
    process.env.MEILISEARCH_MASTER_KEY?.trim() ||
    undefined;
  const indexKey =
    process.env.MEILISEARCH_INDEX_KEY?.trim() ||
    process.env.MEILISEARCH_MASTER_KEY?.trim() ||
    undefined;
  const indexName =
    process.env.MEILISEARCH_INDEX_NAME?.trim() || DEFAULT_MEILI_INDEX_NAME;

  return { url, searchKey, indexKey, indexName };
}

export function createMeiliClient(host: string, apiKey?: string): Meilisearch {
  return new Meilisearch({ host, apiKey });
}

export class MeiliTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Meilisearch request exceeded ${timeoutMs}ms`);
    this.name = "MeiliTimeoutError";
  }
}

/**
 * 强超时包装：即使底层网络挂起，也确保在 timeoutMs 后立即 rejected，触发 PG 降级。
 */
export async function withHardTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          onTimeout?.();
          reject(new MeiliTimeoutError(timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function buildMeiliFilters(params: {
  category?: string;
  tag?: string;
  author?: string;
}): string[] {
  const filters: string[] = [];
  if (params.category) {
    filters.push(`categorySlug = ${quoteMeiliFilterValue(params.category)}`);
  }
  if (params.tag) {
    filters.push(`tagSlugs = ${quoteMeiliFilterValue(params.tag)}`);
  }
  if (params.author) {
    filters.push(`authorUsername = ${quoteMeiliFilterValue(params.author)}`);
  }
  return filters;
}

/**
 * 基于真实 Meilisearch HTTP API 的搜索适配器（强制 250ms 硬超时）。
 */
export function createHttpMeiliSearchAdapter(options: {
  host: string;
  apiKey?: string;
  indexName?: string;
}): MeiliSearchAdapter {
  const host = options.host.replace(/\/+$/, "");
  const indexName = options.indexName ?? DEFAULT_MEILI_INDEX_NAME;

  return {
    async searchTopicIds({
      query,
      filter,
      offset,
      limit,
      timeoutMs = MEILI_DEFAULT_TIMEOUT_MS,
    }): Promise<MeiliSearchCandidateResponse> {
      const controller = new AbortController();
      const url = `${host}/indexes/${encodeURIComponent(indexName)}/search`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (options.apiKey) {
        headers.Authorization = `Bearer ${options.apiKey}`;
      }

      const fetchTask = (async () => {
        const res = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify({
            q: query,
            filter: filter.length > 0 ? filter : undefined,
            offset,
            limit,
            // 仅返回 id，防止任何未复核的旧标题/摘要流经业务层
            attributesToRetrieve: ["id"],
          }),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`Meilisearch HTTP ${res.status}`);
        }
        const json = (await res.json()) as {
          hits?: Array<{ id?: string | number }>;
          estimatedTotalHits?: number;
        };
        const rawIds = Array.isArray(json.hits)
          ? json.hits.map((h) => String(h?.id ?? ""))
          : [];
        return {
          ids: sanitizeNumericIds(rawIds),
          estimatedTotalHits:
            typeof json.estimatedTotalHits === "number"
              ? json.estimatedTotalHits
              : rawIds.length,
        };
      })();

      return withHardTimeout(fetchTask, timeoutMs, () => controller.abort());
    },
  };
}

export async function configureTopicIndex(index: Index<MeiliTopicDocument>): Promise<void> {
  const task = await index.updateSettings({
    searchableAttributes: [
      "title",
      "tagNames",
      "bodyText",
      "categoryName",
      "authorDisplayName",
      "authorUsername",
    ],
    filterableAttributes: ["categorySlug", "tagSlugs", "authorUsername", "publishedAtMs"],
    sortableAttributes: ["updatedAtMs", "publishedAtMs"],
    rankingRules: [
      "words",
      "typo",
      "proximity",
      "attribute",
      "sort",
      "exactness",
    ],
    displayedAttributes: ["id"],
  });
  await index.tasks.waitForTask(task.taskUid);
}

/**
 * 将单条公开主题同步到 Meilisearch（非公开则应调用 deleteTopicFromIndex）。
 */
export async function upsertTopicDocument(
  doc: MeiliTopicDocument,
  options?: { host?: string; apiKey?: string; indexName?: string },
): Promise<boolean> {
  const cfg = getMeiliConfig();
  const host = options?.host ?? cfg.url;
  const apiKey = options?.apiKey ?? cfg.indexKey;
  const indexName = options?.indexName ?? cfg.indexName;
  if (!host || !apiKey) return false;

  const client = createMeiliClient(host, apiKey);
  const index = client.index<MeiliTopicDocument>(indexName);
  const task = await index.addDocuments([doc], { primaryKey: "id" });
  await index.tasks.waitForTask(task.taskUid);
  return true;
}

/**
 * 从 Meilisearch 删除指定主题文档（撤下/隐藏/删除事务后异步调用）。
 */
export async function deleteTopicFromIndex(
  topicId: string,
  options?: { host?: string; apiKey?: string; indexName?: string },
): Promise<boolean> {
  if (!/^[1-9][0-9]*$/.test(topicId)) return false;
  const cfg = getMeiliConfig();
  const host = options?.host ?? cfg.url;
  const apiKey = options?.apiKey ?? cfg.indexKey;
  const indexName = options?.indexName ?? cfg.indexName;
  if (!host || !apiKey) return false;

  const client = createMeiliClient(host, apiKey);
  const index = client.index<MeiliTopicDocument>(indexName);
  const task = await index.deleteDocument(topicId);
  await index.tasks.waitForTask(task.taskUid);
  return true;
}

interface PgTopicIndexRow {
  id: string;
  title: string;
  body_md: string;
  category_slug: string;
  category_name: string;
  author_username: string;
  author_display_name: string;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
  version: string;
  status: string;
  category_status: string;
}

async function mapRowsToDocuments(
  pool: Pool,
  rows: PgTopicIndexRow[],
): Promise<MeiliTopicDocument[]> {
  if (rows.length === 0) return [];
  const topicIds = rows.map((r) => r.id);
  const tagRes = await pool.query<{
    topic_id: string;
    slug: string;
    name: string;
  }>(
    `SELECT tt."topic_id"::text, tg."slug", tg."name"
     FROM "topic_tags" tt
     INNER JOIN "tags" tg ON tg."id" = tt."tag_id"
     WHERE tt."topic_id" = ANY($1::bigint[])
       AND tg."status" = 'active'
     ORDER BY tt."id" ASC`,
    [topicIds],
  );
  const tagMap = new Map<string, { slugs: string[]; names: string[] }>();
  for (const t of tagRes.rows) {
    const entry = tagMap.get(t.topic_id) ?? { slugs: [], names: [] };
    entry.slugs.push(t.slug);
    entry.names.push(t.name);
    tagMap.set(t.topic_id, entry);
  }

  return rows.map((r) => {
    const tags = tagMap.get(r.id) ?? { slugs: [], names: [] };
    const pubDate = r.published_at ?? r.created_at;
    return {
      id: r.id,
      title: r.title,
      bodyText: stripMarkdownToPlainText(r.body_md).slice(0, 20_000),
      categorySlug: r.category_slug,
      categoryName: r.category_name,
      tagSlugs: tags.slugs,
      tagNames: tags.names,
      authorUsername: r.author_username,
      authorDisplayName: r.author_display_name,
      publishedAtMs: pubDate.getTime(),
      updatedAtMs: r.updated_at.getTime(),
      version: Number(r.version),
    };
  });
}

export interface ReindexResult {
  indexName: string;
  stagingIndexName: string;
  indexedCount: number;
  incrementalUpserted: number;
  incrementalDeleted: number;
  swapped: boolean;
  dryRun: boolean;
  durationMs: number;
}

/**
 * 原子重建主题索引（docs/09）：
 * 1. 创建带时间戳的临时新索引并配置权重/筛选；
 * 2. 记录水位时间，分批游标扫描当前所有公开主题写入新索引；
 * 3. 追增量：补齐构建期间 updated_at >= watermark 的新增/编辑，并删除期间转非公开的文档；
 * 4. 原子 swapIndexes 切换主索引；
 * 5. 清理旧临时索引（swap 后原主索引已变成 stagingIndexName）。
 */
export async function reindexAllTopicsAtomic(params: {
  pool: Pool;
  host?: string;
  apiKey?: string;
  indexName?: string;
  batchSize?: number;
  dryRun?: boolean;
}): Promise<ReindexResult> {
  const startMs = Date.now();
  const cfg = getMeiliConfig();
  const host = params.host ?? cfg.url;
  const apiKey = params.apiKey ?? cfg.indexKey;
  const indexName = params.indexName ?? cfg.indexName;
  const batchSize = Math.min(1000, Math.max(50, Math.trunc(params.batchSize ?? 200)));

  if (!host || !apiKey) {
    throw new Error("缺少 MEILISEARCH_URL 或 MEILISEARCH_INDEX_KEY/MASTER_KEY，无法重建索引");
  }

  const watermarkRes = await params.pool.query<{ now_ts: Date }>(`SELECT now() AS now_ts`);
  const watermark = watermarkRes.rows[0]?.now_ts ?? new Date();

  if (params.dryRun) {
    const cntRes = await params.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE t."status" IN ('published', 'locked')
         AND c."status" = 'active'`,
    );
    return {
      indexName,
      stagingIndexName: `${indexName}_dryrun`,
      indexedCount: Number(cntRes.rows[0]?.count ?? "0"),
      incrementalUpserted: 0,
      incrementalDeleted: 0,
      swapped: false,
      dryRun: true,
      durationMs: Date.now() - startMs,
    };
  }

  const stagingIndexName = `${indexName}_build_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const client = createMeiliClient(host, apiKey);

  // 创建临时新索引并配置 settings
  const createTask = await client.createIndex(stagingIndexName, { primaryKey: "id" });
  await client.tasks.waitForTask(createTask.taskUid);
  const stagingIndex = client.index<MeiliTopicDocument>(stagingIndexName);
  await configureTopicIndex(stagingIndex);

  let lastId = "0";
  let indexedCount = 0;

  try {
    // 第 1 阶段：全量游标扫描公开主题
    while (true) {
      const batchRes = await params.pool.query<PgTopicIndexRow>(
        `SELECT
           t."id"::text,
           t."title",
           t."body_md",
           c."slug" AS category_slug,
           c."name" AS category_name,
           u."username" AS author_username,
           u."display_name" AS author_display_name,
           t."published_at",
           t."created_at",
           t."updated_at",
           t."version"::text,
           t."status",
           c."status" AS category_status
         FROM "topics" t
         INNER JOIN "categories" c ON c."id" = t."category_id"
         INNER JOIN "users" u ON u."id" = t."author_id"
         WHERE t."id" > $1::bigint
           AND t."status" IN ('published', 'locked')
           AND c."status" = 'active'
         ORDER BY t."id" ASC
         LIMIT $2`,
        [lastId, batchSize],
      );

      if (batchRes.rows.length === 0) break;
      const docs = await mapRowsToDocuments(params.pool, batchRes.rows);
      const task = await stagingIndex.addDocuments(docs, { primaryKey: "id" });
      await stagingIndex.tasks.waitForTask(task.taskUid);

      indexedCount += docs.length;
      lastId = batchRes.rows[batchRes.rows.length - 1]!.id;
      if (batchRes.rows.length < batchSize) break;
    }

    // 第 2 阶段：追增量（处理全量期间新增/编辑/隐藏的主题）
    const incRes = await params.pool.query<PgTopicIndexRow>(
      `SELECT
         t."id"::text,
         t."title",
         t."body_md",
         c."slug" AS category_slug,
         c."name" AS category_name,
         u."username" AS author_username,
         u."display_name" AS author_display_name,
         t."published_at",
         t."created_at",
         t."updated_at",
         t."version"::text,
         t."status",
         c."status" AS category_status
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       INNER JOIN "users" u ON u."id" = t."author_id"
       WHERE t."updated_at" >= $1
          OR c."updated_at" >= $1
       ORDER BY t."id" ASC`,
      [watermark],
    );

    const toUpsertRows: PgTopicIndexRow[] = [];
    const toDeleteIds: string[] = [];
    for (const row of incRes.rows) {
      if (
        (row.status === "published" || row.status === "locked") &&
        row.category_status === "active"
      ) {
        toUpsertRows.push(row);
      } else {
        toDeleteIds.push(row.id);
      }
    }

    if (toUpsertRows.length > 0) {
      const incDocs = await mapRowsToDocuments(params.pool, toUpsertRows);
      const upsertTask = await stagingIndex.addDocuments(incDocs, { primaryKey: "id" });
      await stagingIndex.tasks.waitForTask(upsertTask.taskUid);
    }
    if (toDeleteIds.length > 0) {
      const delTask = await stagingIndex.deleteDocuments(toDeleteIds);
      await stagingIndex.tasks.waitForTask(delTask.taskUid);
    }

    // 第 3 阶段：若主索引尚不存在，先创建空索引以确保 swapIndexes 成功
    let targetExists = false;
    try {
      await client.getRawIndex(indexName);
      targetExists = true;
    } catch {
      targetExists = false;
    }

    if (!targetExists) {
      const createMain = await client.createIndex(indexName, { primaryKey: "id" });
      await client.tasks.waitForTask(createMain.taskUid);
    }

    // 原子切换
    const swapTask = await client.swapIndexes([
      { indexes: [indexName, stagingIndexName], rename: false },
    ]);
    await client.tasks.waitForTask(swapTask.taskUid);

    // 切换完成后原旧数据在 stagingIndexName 上，清理旧索引
    await client.deleteIndex(stagingIndexName).then((t) => client.tasks.waitForTask(t.taskUid)).catch((err: unknown) => {
      logger.warn("search.reindex_cleanup_old_failed", {
        stagingIndexName,
        error: err,
      });
    });

    return {
      indexName,
      stagingIndexName,
      indexedCount,
      incrementalUpserted: toUpsertRows.length,
      incrementalDeleted: toDeleteIds.length,
      swapped: true,
      dryRun: false,
      durationMs: Date.now() - startMs,
    };
  } catch (err) {
    // 失败时尽力清理临时索引，不影响线上旧主索引
    await client.deleteIndex(stagingIndexName).then((t) => client.tasks.waitForTask(t.taskUid)).catch(() => {});
    throw err;
  }
}
