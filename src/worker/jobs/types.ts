import type { Pool } from "pg";
import type { SmtpTransportAdapter } from "../../modules/mail/smtp";
import type { StorageAdapter } from "../../modules/media/storage";

export interface OutboxEventRecord {
  id: string;
  eventKey: string;
  kind: string;
  aggregateId: string;
  revision: number;
  payload: Record<string, unknown>;
  attempts: number;
}

export interface JobContext {
  event: OutboxEventRecord;
  consumer: string;
  signal: AbortSignal;
}

export type JobHandler = (ctx: JobContext) => Promise<void>;

export interface RegisteredConsumer {
  name: string;
  eventKinds: readonly string[];
  handler: JobHandler;
}

export const RESERVED_CONSUMER_GROUPS = [
  "mail",
  "search",
  "growth",
  "checkin",
  "giveaway",
  "privacy",
  "cleanup",
  "work_media",
] as const;

export type ReservedConsumerGroup = (typeof RESERVED_CONSUMER_GROUPS)[number];

export interface SearchSyncOptions {
  host?: string;
  apiKey?: string;
  indexName?: string;
}

export interface WorkerRuntimeDeps {
  pool: Pool;
  smtpAdapter?: SmtpTransportAdapter | null;
  /** 动态 SMTP 适配器解析器（优先读取 DB /admin/smtp 加密配置并支持热刷新） */
  resolveSmtpAdapter?: () => Promise<SmtpTransportAdapter | null>;
  search?: SearchSyncOptions;
  storage?: StorageAdapter;
  repoRoot?: string;
  onSettingsChanged?: (payload: Record<string, unknown>) => Promise<void> | void;
  /** 可选时钟注入（供确定性测试） */
  now?: () => Date;
}
