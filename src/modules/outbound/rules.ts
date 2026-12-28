import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import type { DbQueryable } from "@/modules/identity/session";
import {
  assertVersionMatches,
  normalizePage,
  parseOptionalIfMatch,
  withPgTransaction,
  writeAdminAudit,
} from "@/modules/admin/guard";
import type { DomainPolicyAction, VerdictDto } from "@/contracts/outbound";
import {
  classifyOutbound,
  matchesDomainRuleHost,
  normalizeRuleHost,
  type DomainRuleEntry,
} from "./classify";

export interface DomainRuleRecord {
  id: string;
  hostAscii: string;
  includeSubdomains: boolean;
  action: DomainPolicyAction;
  revision: number;
  version: number;
  status: "published" | "archived" | "disabled";
  reason: string;
  expiresAt: string | null;
  editorId: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * 读取当前全局外链规则版本号（最大 revision，无规则则为 0）。
 */
export async function getCurrentPolicyRevision(
  db: DbQueryable = getAppPool(),
): Promise<number> {
  const res = await db.query<{ max_rev: string }>(
    `SELECT COALESCE(MAX("revision"), 0)::text AS max_rev FROM "domain_rules"`,
  );
  return Number(res.rows[0]?.max_rev ?? "0");
}

/**
 * 读取所有当前生效的 domain_rules（published 且未过期）。
 * 若历史 seo.blockedDomains 存在且未迁移为 domain_rules，一并只读并入为 deny（以防遗漏）。
 */
export async function listActiveDomainRules(
  db: DbQueryable = getAppPool(),
  now: Date = new Date(),
): Promise<{ revision: number; rules: DomainRuleEntry[] }> {
  const revRes = await db.query<{ max_rev: string }>(
    `SELECT COALESCE(MAX("revision"), 0)::text AS max_rev FROM "domain_rules"`,
  );
  const rulesRes = await db.query<{
    id: string;
    host_ascii: string;
    include_subdomains: boolean;
    action: DomainPolicyAction;
    reason: string;
    expires_at: Date | null;
    revision: string;
  }>(
    `SELECT "id"::text, "host_ascii", "include_subdomains", "action", "reason", "expires_at", "revision"::text
     FROM "domain_rules"
     WHERE "status" = 'published'
       AND ("expires_at" IS NULL OR "expires_at" > $1)
     ORDER BY "revision" DESC, "id" DESC`,
    [now],
  );
  const legacyRes = await db.query<{ value: unknown }>(
    `SELECT "value" FROM "settings" WHERE "config_key" = 'seo' AND "state" = 'published' LIMIT 1`,
  );

  const rules: DomainRuleEntry[] = rulesRes.rows.map((r) => ({
    id: r.id,
    host: r.host_ascii,
    includeSubdomains: r.include_subdomains,
    action: r.action,
    reason: r.reason,
    expiresAt: r.expires_at,
    revision: Number(r.revision),
  }));

  // 旧配置 seo.blockedDomains 仅只读合并为 deny（如果尚未被规则管理接管）
  const seoVal = legacyRes.rows[0]?.value as { blockedDomains?: unknown } | undefined;
  const legacyList = Array.isArray(seoVal?.blockedDomains) ? seoVal.blockedDomains : [];
  for (const item of legacyList) {
    if (typeof item !== "string") continue;
    const norm = normalizeRuleHost(item);
    if (!norm) continue;
    const overridden = rules.some(
      (r) => r.host === norm && r.includeSubdomains === true,
    );
    if (!overridden) {
      rules.push({
        host: norm,
        includeSubdomains: true,
        action: "deny",
        reason: "历史拦截域名配置（只读）",
        revision: 0,
      });
    }
  }

  return {
    revision: Number(revRes.rows[0]?.max_rev ?? "0"),
    rules,
  };
}

/**
 * 统计规则对当前活跃外链引用的影响数（仅按 host_ascii 聚合，不泄漏目标全文）。
 */
async function countAffectedActiveLinks(
  client: PoolClient | DbQueryable,
  hostAscii: string,
  includeSubdomains: boolean,
): Promise<number> {
  if (!includeSubdomains) {
    const res = await client.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM "outbound_links"
       WHERE "state" = 'active' AND lower("host_ascii") = $1`,
      [hostAscii],
    );
    return Number(res.rows[0]?.cnt ?? "0");
  }
  const res = await client.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "outbound_links"
     WHERE "state" = 'active'
       AND (lower("host_ascii") = $1 OR lower("host_ascii") LIKE $2)`,
    [hostAscii, `%.${hostAscii}`],
  );
  return Number(res.rows[0]?.cnt ?? "0");
}

/**
 * 后台列表：返回当前有效规则、历史版本与只读 legacy 域名列表。
 */
export async function listDomainRulesForAdmin(params: {
  action?: DomainPolicyAction;
  page?: number;
  pageSize?: number;
  includeHistory?: boolean;
}) {
  const db = getAppPool();
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize ?? 25);

  const conditions: string[] = [];
  const values: unknown[] = [];

  if (!params.includeHistory) {
    conditions.push(`"status" = 'published'`);
  }
  if (params.action) {
    values.push(params.action);
    conditions.push(`"action" = $${values.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const [countRes, rowsRes, revRes, legacyRes] = await Promise.all([
    db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "domain_rules" ${where}`,
      values,
    ),
    db.query<{
      id: string;
      host_ascii: string;
      include_subdomains: boolean;
      action: DomainPolicyAction;
      revision: string;
      version: string;
      status: "published" | "archived" | "disabled";
      reason: string;
      expires_at: Date | null;
      editor_id: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT "id"::text, "host_ascii", "include_subdomains", "action",
              "revision"::text, "version"::text, "status", "reason",
              "expires_at", "editor_id"::text, "created_at", "updated_at"
       FROM "domain_rules"
       ${where}
       ORDER BY "revision" DESC, "id" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize, offset],
    ),
    getCurrentPolicyRevision(db),
    db.query<{ value: unknown }>(
      `SELECT "value" FROM "settings" WHERE "config_key" = 'seo' AND "state" = 'published' LIMIT 1`,
    ),
  ]);

  const seoVal = legacyRes.rows[0]?.value as { blockedDomains?: unknown } | undefined;
  const legacyBlockedDomains = Array.isArray(seoVal?.blockedDomains)
    ? seoVal.blockedDomains.filter((x): x is string => typeof x === "string")
    : [];

  return {
    items: rowsRes.rows.map((r): DomainRuleRecord => ({
      id: r.id,
      hostAscii: r.host_ascii,
      includeSubdomains: r.include_subdomains,
      action: r.action,
      revision: Number(r.revision),
      version: Number(r.version),
      status: r.status,
      reason: r.reason,
      expiresAt: r.expires_at ? r.expires_at.toISOString() : null,
      editorId: r.editor_id,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    })),
    total: Number(countRes.rows[0]?.cnt ?? "0"),
    page,
    pageSize,
    policyRevision: revRes,
    legacyBlockedDomains,
  };
}

/**
 * 读取指定主机范围的历史版本（供回退弹窗选择）。
 */
export async function listDomainRuleHistory(ruleId: string) {
  const db = getAppPool();
  const baseRes = await db.query<{
    host_ascii: string;
    include_subdomains: boolean;
  }>(
    `SELECT "host_ascii", "include_subdomains" FROM "domain_rules" WHERE "id" = $1`,
    [ruleId],
  );
  const base = baseRes.rows[0];
  if (!base) {
    throw new AppError("NOT_FOUND", { message: "规则不存在" });
  }
  const res = await db.query<{
    id: string;
    host_ascii: string;
    include_subdomains: boolean;
    action: DomainPolicyAction;
    revision: string;
    version: string;
    status: "published" | "archived" | "disabled";
    reason: string;
    expires_at: Date | null;
    editor_id: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT "id"::text, "host_ascii", "include_subdomains", "action",
            "revision"::text, "version"::text, "status", "reason",
            "expires_at", "editor_id"::text, "created_at", "updated_at"
     FROM "domain_rules"
     WHERE "host_ascii" = $1 AND "include_subdomains" = $2
     ORDER BY "revision" DESC`,
    [base.host_ascii, base.include_subdomains],
  );
  return res.rows.map((r): DomainRuleRecord => ({
    id: r.id,
    hostAscii: r.host_ascii,
    includeSubdomains: r.include_subdomains,
    action: r.action,
    revision: Number(r.revision),
    version: Number(r.version),
    status: r.status,
    reason: r.reason,
    expiresAt: r.expires_at ? r.expires_at.toISOString() : null,
    editorId: r.editor_id,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));
}

/**
 * 原子新增域名规则（按全局 revision 递增，旧同范围规则归档为 archived）。
 */
export async function createDomainRule(params: {
  host: string;
  includeSubdomains: boolean;
  action: DomainPolicyAction;
  reason: string;
  expiresAt?: string | null;
  actorId: string;
  requestId: string;
  ifMatchHeader?: string | null;
  dryRun?: boolean;
}): Promise<{ rule?: DomainRuleRecord; affectedLinks: number; policyRevision: number }> {
  const hostAscii = normalizeRuleHost(params.host);
  if (!hostAscii) {
    throw new AppError("VALIDATION_ERROR", {
      message: "host 必须是有效的纯域名（禁止 IP、协议、端口、路径、通配符或整段公共后缀）",
    });
  }
  const expiresAtDate = params.expiresAt ? new Date(params.expiresAt) : null;
  if (expiresAtDate && Number.isNaN(expiresAtDate.getTime())) {
    throw new AppError("VALIDATION_ERROR", { message: "到期时间格式无效" });
  }

  return withPgTransaction(async (client) => {
    const affectedLinks = await countAffectedActiveLinks(
      client,
      hostAscii,
      params.includeSubdomains,
    );

    const revRes = await client.query<{ max_rev: string }>(
      `SELECT COALESCE(MAX("revision"), 0)::text AS max_rev FROM "domain_rules"`,
    );
    const currentRevision = Number(revRes.rows[0]?.max_rev ?? "0");

    if (params.ifMatchHeader) {
      const expected = parseOptionalIfMatch(params.ifMatchHeader);
      if (expected !== null) {
        assertVersionMatches(currentRevision, expected);
      }
    }

    if (params.dryRun) {
      return { affectedLinks, policyRevision: currentRevision };
    }

    // 归档同范围当前已发布规则
    await client.query(
      `UPDATE "domain_rules"
       SET "status" = 'archived', "updated_at" = now()
       WHERE "host_ascii" = $1 AND "include_subdomains" = $2 AND "status" = 'published'`,
      [hostAscii, params.includeSubdomains],
    );

    const nextRevision = currentRevision + 1;
    const inserted = await client.query<{
      id: string;
      host_ascii: string;
      include_subdomains: boolean;
      action: DomainPolicyAction;
      revision: string;
      version: string;
      status: "published";
      reason: string;
      expires_at: Date | null;
      editor_id: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO "domain_rules"
         ("host_ascii", "include_subdomains", "revision", "action", "reason", "expires_at", "status", "editor_id")
       VALUES ($1, $2, $3, $4, $5, $6, 'published', $7)
       RETURNING "id"::text, "host_ascii", "include_subdomains", "action",
                 "revision"::text, "version"::text, "status", "reason",
                 "expires_at", "editor_id"::text, "created_at", "updated_at"`,
      [
        hostAscii,
        params.includeSubdomains,
        String(nextRevision),
        params.action,
        params.reason.trim(),
        expiresAtDate,
        params.actorId,
      ],
    );
    const row = inserted.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actorId,
      action: "domain_rule.create",
      target: `domain_rule:${hostAscii}:${params.includeSubdomains ? "sub" : "exact"}`,
      reason: params.reason,
      maskedDiff: {
        revision: nextRevision,
        action: params.action,
        includeSubdomains: params.includeSubdomains,
        affectedLinks,
        expiresAt: expiresAtDate?.toISOString() ?? null,
      },
      requestId: params.requestId,
      result: "ok",
    });

    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'domain.policy.changed', $2, $3, $4::jsonb, 'pending', now())`,
      [
        `domain.policy.changed:r${nextRevision}`,
        row.id,
        String(nextRevision),
        JSON.stringify({
          ruleId: row.id,
          hostAscii,
          includeSubdomains: params.includeSubdomains,
          action: params.action,
          revision: nextRevision,
          affectedLinks,
        }),
      ],
    );

    return {
      rule: {
        id: row.id,
        hostAscii: row.host_ascii,
        includeSubdomains: row.include_subdomains,
        action: row.action,
        revision: Number(row.revision),
        version: Number(row.version),
        status: row.status,
        reason: row.reason,
        expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
        editorId: row.editor_id,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      },
      affectedLinks,
      policyRevision: nextRevision,
    };
  });
}

/**
 * 更新或停用规则（严格不可变 revision：生成全新 revision 行，旧行归档为 archived）。
 */
export async function updateDomainRule(params: {
  id: string;
  action?: DomainPolicyAction;
  enabled?: boolean;
  expiresAt?: string | null;
  reason: string;
  actorId: string;
  requestId: string;
  ifMatchHeader?: string | null;
}): Promise<{ rule: DomainRuleRecord; affectedLinks: number; policyRevision: number }> {
  return withPgTransaction(async (client) => {
    const existingRes = await client.query<{
      id: string;
      host_ascii: string;
      include_subdomains: boolean;
      action: DomainPolicyAction;
      revision: string;
      version: string;
      status: string;
      reason: string;
      expires_at: Date | null;
    }>(
      `SELECT "id"::text, "host_ascii", "include_subdomains", "action",
              "revision"::text, "version"::text, "status", "reason", "expires_at"
       FROM "domain_rules"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError("NOT_FOUND", { message: "规则不存在" });
    }

    const expectedVer = parseOptionalIfMatch(params.ifMatchHeader);
    if (expectedVer !== null) {
      // 允许传行 version 或行 revision
      if (expectedVer !== Number(existing.version) && expectedVer !== Number(existing.revision)) {
        assertVersionMatches(Number(existing.revision), expectedVer);
      }
    }

    const nextAction = params.action ?? existing.action;
    const nextStatus: "published" | "disabled" =
      params.enabled === false ? "disabled" : "published";
    const nextExpires =
      params.expiresAt === undefined
        ? existing.expires_at
        : params.expiresAt === null
          ? null
          : new Date(params.expiresAt);
    if (nextExpires && Number.isNaN(nextExpires.getTime())) {
      throw new AppError("VALIDATION_ERROR", { message: "到期时间格式无效" });
    }

    // 归档同范围当前已发布版本
    await client.query(
      `UPDATE "domain_rules"
       SET "status" = 'archived', "updated_at" = now()
       WHERE "host_ascii" = $1 AND "include_subdomains" = $2 AND "status" = 'published'`,
      [existing.host_ascii, existing.include_subdomains],
    );

    const revRes = await client.query<{ max_rev: string }>(
      `SELECT COALESCE(MAX("revision"), 0)::text AS max_rev FROM "domain_rules"`,
    );
    const nextRevision = Number(revRes.rows[0]?.max_rev ?? "0") + 1;
    const affectedLinks = await countAffectedActiveLinks(
      client,
      existing.host_ascii,
      existing.include_subdomains,
    );

    const inserted = await client.query<{
      id: string;
      host_ascii: string;
      include_subdomains: boolean;
      action: DomainPolicyAction;
      revision: string;
      version: string;
      status: "published" | "disabled";
      reason: string;
      expires_at: Date | null;
      editor_id: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO "domain_rules"
         ("host_ascii", "include_subdomains", "revision", "action", "reason", "expires_at", "status", "editor_id")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING "id"::text, "host_ascii", "include_subdomains", "action",
                 "revision"::text, "version"::text, "status", "reason",
                 "expires_at", "editor_id"::text, "created_at", "updated_at"`,
      [
        existing.host_ascii,
        existing.include_subdomains,
        String(nextRevision),
        nextAction,
        params.reason.trim(),
        nextExpires,
        nextStatus,
        params.actorId,
      ],
    );
    const row = inserted.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actorId,
      action: nextStatus === "disabled" ? "domain_rule.disable" : "domain_rule.update",
      target: `domain_rule:${existing.host_ascii}:${existing.include_subdomains ? "sub" : "exact"}`,
      reason: params.reason,
      maskedDiff: {
        previousRevision: Number(existing.revision),
        revision: nextRevision,
        action: { before: existing.action, after: nextAction },
        status: { before: existing.status, after: nextStatus },
        affectedLinks,
      },
      requestId: params.requestId,
      result: "ok",
    });

    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'domain.policy.changed', $2, $3, $4::jsonb, 'pending', now())`,
      [
        `domain.policy.changed:r${nextRevision}`,
        row.id,
        String(nextRevision),
        JSON.stringify({
          ruleId: row.id,
          hostAscii: existing.host_ascii,
          includeSubdomains: existing.include_subdomains,
          action: nextAction,
          status: nextStatus,
          revision: nextRevision,
          affectedLinks,
        }),
      ],
    );

    return {
      rule: {
        id: row.id,
        hostAscii: row.host_ascii,
        includeSubdomains: row.include_subdomains,
        action: row.action,
        revision: Number(row.revision),
        version: Number(row.version),
        status: row.status,
        reason: row.reason,
        expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
        editorId: row.editor_id,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      },
      affectedLinks,
      policyRevision: nextRevision,
    };
  });
}

/**
 * 不可变回退规则（X035）：按目标历史 revision 生成全新 revision，保留全部审计与旧版记录。
 */
export async function revertDomainRule(params: {
  id: string;
  targetRevision: number;
  reason: string;
  actorId: string;
  requestId: string;
}): Promise<{ rule: DomainRuleRecord; affectedLinks: number; policyRevision: number }> {
  return withPgTransaction(async (client) => {
    const baseRes = await client.query<{
      host_ascii: string;
      include_subdomains: boolean;
    }>(
      `SELECT "host_ascii", "include_subdomains" FROM "domain_rules" WHERE "id" = $1`,
      [params.id],
    );
    const base = baseRes.rows[0];
    if (!base) {
      throw new AppError("NOT_FOUND", { message: "规则不存在" });
    }

    const targetRes = await client.query<{
      action: DomainPolicyAction;
      status: string;
      reason: string;
      expires_at: Date | null;
    }>(
      `SELECT "action", "status", "reason", "expires_at"
       FROM "domain_rules"
       WHERE "host_ascii" = $1 AND "include_subdomains" = $2 AND "revision" = $3
       LIMIT 1`,
      [base.host_ascii, base.include_subdomains, String(params.targetRevision)],
    );
    const target = targetRes.rows[0];
    if (!target) {
      throw new AppError("NOT_FOUND", {
        message: `未找到该域名对应的历史版本 r${params.targetRevision}`,
      });
    }

    await client.query(
      `UPDATE "domain_rules"
       SET "status" = 'archived', "updated_at" = now()
       WHERE "host_ascii" = $1 AND "include_subdomains" = $2 AND "status" = 'published'`,
      [base.host_ascii, base.include_subdomains],
    );

    const revRes = await client.query<{ max_rev: string }>(
      `SELECT COALESCE(MAX("revision"), 0)::text AS max_rev FROM "domain_rules"`,
    );
    const nextRevision = Number(revRes.rows[0]?.max_rev ?? "0") + 1;
    const nextStatus: "published" | "disabled" =
      target.status === "disabled" ? "disabled" : "published";
    const affectedLinks = await countAffectedActiveLinks(
      client,
      base.host_ascii,
      base.include_subdomains,
    );

    const inserted = await client.query<{
      id: string;
      host_ascii: string;
      include_subdomains: boolean;
      action: DomainPolicyAction;
      revision: string;
      version: string;
      status: "published" | "disabled";
      reason: string;
      expires_at: Date | null;
      editor_id: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO "domain_rules"
         ("host_ascii", "include_subdomains", "revision", "action", "reason", "expires_at", "status", "editor_id")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING "id"::text, "host_ascii", "include_subdomains", "action",
                 "revision"::text, "version"::text, "status", "reason",
                 "expires_at", "editor_id"::text, "created_at", "updated_at"`,
      [
        base.host_ascii,
        base.include_subdomains,
        String(nextRevision),
        target.action,
        params.reason.trim(),
        target.expires_at,
        nextStatus,
        params.actorId,
      ],
    );
    const row = inserted.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actorId,
      action: "domain_rule.revert",
      target: `domain_rule:${base.host_ascii}:${base.include_subdomains ? "sub" : "exact"}`,
      reason: params.reason,
      maskedDiff: {
        revertedFromRevision: params.targetRevision,
        revision: nextRevision,
        action: target.action,
        status: nextStatus,
        affectedLinks,
      },
      requestId: params.requestId,
      result: "ok",
    });

    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'domain.policy.changed', $2, $3, $4::jsonb, 'pending', now())`,
      [
        `domain.policy.changed:r${nextRevision}`,
        row.id,
        String(nextRevision),
        JSON.stringify({
          ruleId: row.id,
          hostAscii: base.host_ascii,
          includeSubdomains: base.include_subdomains,
          revertedFromRevision: params.targetRevision,
          revision: nextRevision,
        }),
      ],
    );

    return {
      rule: {
        id: row.id,
        hostAscii: row.host_ascii,
        includeSubdomains: row.include_subdomains,
        action: row.action,
        revision: Number(row.revision),
        version: Number(row.version),
        status: row.status,
        reason: row.reason,
        expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
        editorId: row.editor_id,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      },
      affectedLinks,
      policyRevision: nextRevision,
    };
  });
}

/**
 * 后台模拟判定（不访问网络、不留存/不回显原始 URL 全文）。
 */
export async function inspectOutboundForAdmin(params: {
  url: string;
  origin: string;
}): Promise<VerdictDto> {
  const { revision, rules } = await listActiveDomainRules(getAppPool());
  const result = classifyOutbound(params.url, { origin: params.origin, rules });
  const mappedDecision: VerdictDto["decision"] =
    result.decision === "internal" ? "confirm" : result.decision;
  return {
    ...(result.hostAscii ? { hostAscii: result.hostAscii } : {}),
    ...(result.hostUnicode ? { hostUnicode: result.hostUnicode } : {}),
    decision: mappedDecision,
    reason: result.reason.slice(0, 200),
    revision,
  };
}

/**
 * 记录去标识的日汇总统计（link_totals，不含用户/IP/完整 URL）。
 */
export async function recordLinkTotal(
  decision: "invalid" | "expired" | "deny" | "warn" | "confirm",
  db: DbQueryable = getAppPool(),
  day?: string,
): Promise<void> {
  const targetDay = day ?? new Date().toISOString().slice(0, 10);
  await db.query(
    `INSERT INTO "link_totals" ("day", "decision", "total")
     VALUES ($1::date, $2, 1)
     ON CONFLICT ("day", "decision")
     DO UPDATE SET "total" = "link_totals"."total" + 1, "updated_at" = now()`,
    [targetDay, decision],
  );
}

/**
 * 读取去标识外链趋势统计（保留 30 日聚合）。
 */
export async function getLinkStats(params: { from: string; to: string }) {
  const db = getAppPool();
  const res = await db.query<{
    day: string;
    decision: "invalid" | "expired" | "deny" | "warn" | "confirm";
    total: string;
  }>(
    `SELECT "day"::text, "decision", "total"::text
     FROM "link_totals"
     WHERE "day" >= $1::date AND "day" <= $2::date
     ORDER BY "day" ASC, "decision" ASC`,
    [params.from, params.to],
  );
  return res.rows.map((r) => ({
    day: r.day,
    decision: r.decision,
    total: Number(r.total),
  }));
}

/**
 * 查询外链举报队列（复用 cases kind='outbound'，版主仅看本区）。
 */
export async function listLinkReports(params: {
  page?: number;
  pageSize?: number;
  status?: string;
  scopedCategoryIds?: readonly string[] | null;
}) {
  const db = getAppPool();
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize ?? 25);
  const conditions: string[] = [`c."kind" = 'outbound'`];
  const values: unknown[] = [];

  if (params.status) {
    values.push(params.status);
    conditions.push(`c."status" = $${values.length}`);
  }
  if (params.scopedCategoryIds) {
    if (params.scopedCategoryIds.length === 0) {
      return { items: [], total: 0, page, pageSize };
    }
    values.push([...params.scopedCategoryIds]);
    conditions.push(`c."category_id" = ANY($${values.length}::bigint[])`);
  }

  const where = `WHERE ${conditions.join(" AND ")}`;
  const [countRes, rowsRes] = await Promise.all([
    db.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM "cases" c ${where}`, values),
    db.query<{
      id: string;
      resource_id: string;
      category_id: string | null;
      status: string;
      decision: string | null;
      reason: string | null;
      created_at: Date;
      report_count: string;
      reasons: string[] | null;
      host_ascii: string | null;
    }>(
      `SELECT
         c."id"::text,
         c."resource_id"::text,
         c."category_id"::text,
         c."status",
         c."decision",
         c."reason",
         c."created_at",
         (SELECT count(*)::text FROM "reports" r WHERE r."case_id" = c."id") AS report_count,
         ARRAY(SELECT DISTINCT r."reason" FROM "reports" r WHERE r."case_id" = c."id") AS reasons,
         ol."host_ascii"
       FROM "cases" c
       LEFT JOIN "outbound_links" ol ON ol."id" = c."resource_id"
       ${where}
       ORDER BY c."created_at" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize, offset],
    ),
  ]);

  return {
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      linkId: r.resource_id,
      hostAscii: r.host_ascii ?? "(来源不可用)",
      categoryId: r.category_id,
      status: r.status,
      decision: r.decision,
      reason: r.reason,
      reportCount: Number(r.report_count),
      reportReasons: r.reasons ?? [],
      createdAt: r.created_at.toISOString(),
    })),
    total: Number(countRes.rows[0]?.cnt ?? "0"),
    page,
    pageSize,
  };
}

export { matchesDomainRuleHost };
