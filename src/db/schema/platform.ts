// 域: platform（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { sql } from "drizzle-orm";
import { integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const idempotency = pgTable(
  "idempotency",
  {
    ...baseColumns(),
    scope: text("scope").notNull(),
    idemKey: text("idem_key").notNull(),
    requestHash: text("request_hash").notNull(),
    resultRef: text("result_ref").notNull(),
    status: text("status").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("idempotency_scope_idem_key_uq").on(table.scope, table.idemKey),
  ],
);

export const outbox = pgTable(
  "outbox",
  {
    ...baseColumns(),
    eventKey: text("event_key").notNull(),
    kind: text("kind").notNull(),
    aggregateId: bigintString("aggregate_id").notNull(),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
    payload: jsonb("payload").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    state: text("state").notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true, mode: "date" }),
    attempts: integer("attempts").notNull().default(0),
    nextAt: timestamp("next_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("outbox_event_key_uq").on(table.eventKey),
  ],
);

export const deliveries = pgTable(
  "deliveries",
  {
    ...baseColumns(),
    eventId: bigintString("event_id").notNull(),
    consumer: text("consumer").notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("deliveries_event_id_consumer_uq").on(table.eventId, table.consumer),
  ],
);

export const audit = pgTable(
  "audit",
  {
    ...baseColumns(),
    actorId: bigintString("actor_id"),
    action: text("action").notNull(),
    target: text("target").notNull(),
    reason: text("reason"),
    maskedDiff: jsonb("masked_diff").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    requestId: text("request_id").notNull(),
    result: text("result").notNull(),
  },
);

export const releases = pgTable(
  "releases",
  {
    ...baseColumns(),
    versionTag: text("version_tag").notNull(),
    digest: text("digest").notNull(),
    manifest: jsonb("manifest").$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    state: text("state").notNull(),
    initiatedBy: bigintString("initiated_by").notNull(),
    backupRef: text("backup_ref"),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
  },
);

export const releaseEvents = pgTable(
  "release_events",
  {
    ...baseColumns(),
    releaseId: bigintString("release_id").notNull(),
    seq: bigintString("seq").notNull(),
    stage: text("stage").notNull(),
    percent: integer("percent").notNull().default(0),
    message: text("message").notNull(),
  },
  (table) => [
    uniqueIndex("release_events_release_id_seq_uq").on(table.releaseId, table.seq),
  ],
);

