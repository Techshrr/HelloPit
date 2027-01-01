import { createCheckinConsumer } from "./checkin";
import { createCleanupConsumer } from "./cleanup";
import { AUDIT_ONLY_EVENT_ALLOWLIST, OUTBOX_EVENT_MAP, getEventMapping, getEventKindsForConsumer, type EventMapping } from "./event-map";
import { createGiveawayConsumer } from "./giveaway";
import { createGrowthConsumer } from "./growth";
import { createMailConsumer } from "./mail";
import { createPrivacyConsumer } from "./privacy";
import { createSearchConsumer } from "./search";
import { createWorkMediaScanConsumer } from "./work-media-scan";
import {
  RESERVED_CONSUMER_GROUPS,
  type JobContext,
  type JobHandler,
  type OutboxEventRecord,
  type RegisteredConsumer,
  type ReservedConsumerGroup,
  type SearchSyncOptions,
  type WorkerRuntimeDeps,
} from "./types";

export {
  AUDIT_ONLY_EVENT_ALLOWLIST,
  OUTBOX_EVENT_MAP,
  RESERVED_CONSUMER_GROUPS,
  getEventKindsForConsumer,
  getEventMapping,
  type EventMapping,
  type JobContext,
  type JobHandler,
  type OutboxEventRecord,
  type RegisteredConsumer,
  type ReservedConsumerGroup,
  type SearchSyncOptions,
  type WorkerRuntimeDeps,
};

export {
  createDynamicSmtpResolver,
  pollDueMailJobs,
  resetSmtpAdapterCache,
  resolveEffectiveSmtpConfigFromDb,
  resolveSmtpAdapterFromEnv,
  createMailConsumer,
  type DynamicSmtpResolver,
  type ResolvedSmtpSource,
} from "./mail";
export {
  runDigestMailTick,
  runGrowthMaturedTick,
  runModeratorExpiryTick,
  type DigestTickResult,
  type GrowthMaturedTickResult,
  type ModeratorExpiryTickResult,
} from "./scheduled";
export { syncTopicToSearch, resetSearchIndexConfigCache, createSearchConsumer } from "./search";
export { refreshRankingsTick, createGrowthConsumer } from "./growth";
export { createCheckinConsumer } from "./checkin";
export { runGiveawaySchedulerTick, createGiveawayConsumer } from "./giveaway";
export { runPrivacySchedulerTick, createPrivacyConsumer } from "./privacy";
export { runCleanupSchedulerTick, createCleanupConsumer } from "./cleanup";
export { createWorkMediaScanConsumer, type WorkMediaScanConsumerOptions } from "./work-media-scan";

/**
 * 可插拔 Outbox Job / Consumer 注册表。
 */
export class JobRegistry {
  private readonly consumers: RegisteredConsumer[] = [];
  private readonly consumerNames = new Set<string>();

  public register(consumer: RegisteredConsumer): void {
    const name = consumer.name.trim();
    if (!name) {
      throw new Error("消费者名称不能为空");
    }
    if (this.consumerNames.has(name)) {
      throw new Error(`重复注册消费者: ${name}`);
    }
    if (consumer.eventKinds.length === 0) {
      throw new Error(`消费者 ${name} 必须至少订阅一个事件类型`);
    }
    this.consumerNames.add(name);
    this.consumers.push({
      name,
      eventKinds: [...consumer.eventKinds],
      handler: consumer.handler,
    });
  }

  public getConsumersForEvent(kind: string): RegisteredConsumer[] {
    return this.consumers.filter(
      (c) => c.eventKinds.includes("*") || c.eventKinds.includes(kind),
    );
  }

  public listConsumers(): string[] {
    return [...this.consumerNames];
  }
}

/**
 * 创建挂载全部 7 组真实业务消费者的默认注册表（零空壳、零假 done）。
 * 调用方须传入 WorkerRuntimeDeps（含 pg Pool 等运行时依赖）；
 * 若某组已在 customConsumers 中自定义注册，则保留自定义实现。
 */
export function createDefaultJobRegistry(
  customConsumers: RegisteredConsumer[] = [],
  deps?: WorkerRuntimeDeps,
): JobRegistry {
  const registry = new JobRegistry();
  for (const consumer of customConsumers) {
    registry.register(consumer);
  }

  const existing = new Set(registry.listConsumers());
  const factories: Record<
    ReservedConsumerGroup,
    (runtimeDeps: WorkerRuntimeDeps) => RegisteredConsumer
  > = {
    mail: createMailConsumer,
    search: createSearchConsumer,
    growth: createGrowthConsumer,
    checkin: createCheckinConsumer,
    giveaway: createGiveawayConsumer,
    privacy: createPrivacyConsumer,
    cleanup: createCleanupConsumer,
    work_media: createWorkMediaScanConsumer,
  };

  for (const group of RESERVED_CONSUMER_GROUPS) {
    if (existing.has(group)) continue;
    if (!deps) {
      throw new Error(
        `createDefaultJobRegistry 缺少 WorkerRuntimeDeps，无法挂载真实消费者分组: ${group}`,
      );
    }
    registry.register(factories[group](deps));
  }

  return registry;
}
