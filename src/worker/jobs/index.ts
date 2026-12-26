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
] as const;

export type ReservedConsumerGroup = (typeof RESERVED_CONSUMER_GROUPS)[number];

/**
 * 可插拔 Outbox Job / Consumer 注册表。
 * 业务模块在各自阶段注册真实消费者，避免跨模块硬耦合。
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
 * 创建带基础生命周期钩子占位（mail/search/growth/checkin/giveaway/privacy/cleanup）的默认注册表。
 * 占位消费者只记录接收状态而不吞掉真实业务；后续里程碑可注入具体实现替换。
 */
export function createDefaultJobRegistry(
  customConsumers: RegisteredConsumer[] = [],
): JobRegistry {
  const registry = new JobRegistry();
  for (const consumer of customConsumers) {
    registry.register(consumer);
  }

  // 若调用方尚未注册任何消费者，预留基础消费者分组定义供诊断与后续挂载。
  const existing = new Set(registry.listConsumers());
  const defaultBindings: Array<{
    group: ReservedConsumerGroup;
    kinds: string[];
  }> = [
    { group: "mail", kinds: ["user.created", "identity.changed", "password.changed", "mail.requested", "settings.published"] },
    { group: "search", kinds: ["topic.published", "comment.published", "content.changed", "content.removed"] },
    { group: "growth", kinds: ["content.matured", "vote.matured", "answer.matured", "reward.reversed", "task.completed", "level.changed"] },
    { group: "checkin", kinds: ["checkin.recorded"] },
    { group: "giveaway", kinds: ["giveaway.approved", "giveaway.frozen", "giveaway.drawn", "award.offered", "award.expiring", "award.claimed", "award.delivered"] },
    { group: "privacy", kinds: ["privacy.requested", "privacy.erased"] },
    { group: "cleanup", kinds: ["link.reported", "domain.policy.changed", "release.finished"] },
  ];

  for (const binding of defaultBindings) {
    if (!existing.has(binding.group)) {
      registry.register({
        name: binding.group,
        eventKinds: binding.kinds,
        handler: async () => {
          // Wave 1 预留钩子：具体投递/投影逻辑将在 M2–M6 挂载。
        },
      });
    }
  }

  return registry;
}
