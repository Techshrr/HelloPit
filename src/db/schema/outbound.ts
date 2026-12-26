// 域: outbound（对照 contracts/model.def 与 contracts/data-dictionary.csv 生成并审阅）
// 复合外键、循环外键、CHECK、部分唯一索引与触发器见 drizzle/0001_constraints_and_triggers.sql。

import { sql } from "drizzle-orm";
import { boolean, date, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns, bigintString } from "./common";

export const outboundLinks = pgTable(
  "outbound_links",
  {
    ...baseColumns(),
    ref: text("ref").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: bigintString("source_id"),
    sourceVersion: bigintString("source_version"),
    sealedUrl: text("sealed_url").notNull(),
    hostAscii: text("host_ascii").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    state: text("state").notNull(),
  },
  (table) => [
    uniqueIndex("outbound_links_ref_uq").on(table.ref),
  ],
);

export const domainRules = pgTable(
  "domain_rules",
  {
    ...baseColumns(),
    hostAscii: text("host_ascii").notNull(),
    includeSubdomains: boolean("include_subdomains").notNull().default(false),
    revision: bigintString("revision").notNull().default(sql`'1'::bigint`),
    action: text("action").notNull(),
    reason: text("reason").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    status: text("status").notNull(),
    editorId: bigintString("editor_id").notNull(),
  },
  (table) => [
    uniqueIndex("domain_rules_host_ascii_include_subdomains_revision_uq").on(table.hostAscii, table.includeSubdomains, table.revision),
  ],
);

export const linkTotals = pgTable(
  "link_totals",
  {
    ...baseColumns(),
    day: date("day", { mode: "string" }).notNull(),
    decision: text("decision").notNull(),
    total: bigintString("total").notNull().default(sql`'0'::bigint`),
  },
  (table) => [
    uniqueIndex("link_totals_day_decision_uq").on(table.day, table.decision),
  ],
);

