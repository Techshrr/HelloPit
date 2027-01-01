import crypto from "node:crypto";
import { getAppPool } from "@/db/client";
import { decryptEnvelope, encryptEnvelope, generateToken, hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { sanitizeReturnTo } from "@/lib/http/security";
import type { DbQueryable } from "@/modules/identity/session";
import {
  classifyOutbound,
  type OutboundClassification,
} from "./classify";
import { listActiveDomainRules, recordLinkTotal } from "./rules";

export const LEGACY_REF_TTL_MS = 10 * 60 * 1000; // 10 分钟
export const OUTBOUND_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 分钟
export const WORK_OUTBOUND_NOTICE =
  "该链接来自作品版本，本站未进行外部信誉检测。离开本站后目标内容可能变化，请自行判断风险。";
const OUTBOUND_REF_BYTES = 24; // 192 位随机引用 (> 128 位)

export interface OutboundPageViewModel {
  status: "ready" | "blocked" | "invalid" | "expired" | "unavailable" | "policy_unavailable";
  ref?: string;
  policyRevision?: number;
  classification?: OutboundClassification;
  backHref: string;
  backLabel: string;
  sourceUnavailableMessage?: string;
  workNotice?: string;
  urlDigest?: string;
}

/**
 * 严格解析旧式 `/jump?to=` 查询串（X029）：
 * - 仅允许单一 `to` 参数
 * - 拒绝重复键、额外参数、空值
 * - 外层编码仅解一次，保留 URL 内部合法百分号编码
 */
export function parseLegacyJumpQuery(rawSearch: string): {
  ok: true;
  target: string;
} | {
  ok: false;
  reasonCode: string;
  reason: string;
} {
  const cleaned = rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch;
  if (!cleaned) {
    return { ok: false, reasonCode: "missing_to", reason: "链接格式不正确：缺少目标地址" };
  }
  const params = new URLSearchParams(cleaned);
  const allKeys = [...params.keys()];
  if (allKeys.length === 0) {
    return { ok: false, reasonCode: "missing_to", reason: "链接格式不正确：缺少目标地址" };
  }
  if (allKeys.some((k) => k !== "to")) {
    return { ok: false, reasonCode: "extra_params", reason: "链接格式不正确：包含不允许的额外参数" };
  }
  const values = params.getAll("to");
  if (values.length !== 1) {
    return { ok: false, reasonCode: "duplicate_to", reason: "链接格式不正确：禁止重复的 to 参数" };
  }
  const target = (values[0] ?? "").trim();
  if (!target) {
    return { ok: false, reasonCode: "empty_to", reason: "链接格式不正确：目标地址为空" };
  }
  return { ok: true, target };
}

/**
 * 生成 10 分钟临时外链引用（用于 `/jump?to=` 兼容入口，不记录浏览轨迹）。
 */
export async function createTemporaryOutboundRef(params: {
  rawUrl: string;
  origin: string;
  db?: DbQueryable;
  now?: Date;
}): Promise<{
  ref: string;
  classification: OutboundClassification;
}> {
  const db = params.db ?? getAppPool();
  const now = params.now ?? new Date();
  const { rules } = await listActiveDomainRules(db, now);
  const classification = classifyOutbound(params.rawUrl, {
    origin: params.origin,
    rules,
    now,
  });

  if (classification.decision === "invalid") {
    await recordLinkTotal("invalid", db).catch(() => undefined);
    throw new AppError("VALIDATION_ERROR", {
      message: classification.reason,
      details: { reasonCode: classification.reasonCode },
    });
  }

  if (classification.decision === "internal") {
    throw new AppError("VALIDATION_ERROR", {
      message: "站内地址无需通过外链跳转页访问",
      details: { reasonCode: "same_origin", href: classification.normalizedUrl },
    });
  }

  // 即便被阻断也允许生成短期引用以便安全呈现「此链接已被限制」并支持举报/返回
  const ref = crypto.randomBytes(OUTBOUND_REF_BYTES).toString("base64url");
  const urlToSeal =
    classification.normalizedUrl ??
    `https://${classification.hostAscii}${classification.displayPath ?? "/"}`;
  const sealedUrl = encryptEnvelope(urlToSeal, `outbound_link:${ref}`).envelope;
  const expiresAt = new Date(now.getTime() + LEGACY_REF_TTL_MS);

  await db.query(
    `INSERT INTO "outbound_links"
       ("ref", "source_type", "source_id", "source_version", "sealed_url", "host_ascii", "expires_at", "state")
     VALUES ($1, 'legacy', NULL, NULL, $2, $3, $4, 'active')`,
    [ref, sealedUrl, classification.hostAscii ?? "", expiresAt],
  );

  return { ref, classification };
}

/**
 * 为作品版本（source_type = 'work_version'）幂等查找或创建加密密封外链引用：
 * - 若该版本已存在指向相同规范 URL 的 active 引用，直接复用；
 * - 若目标 URL 已变更（或历史密文不可解），先撤回旧 ref（state = 'revoked'）再签发新 ref；
 * - 有效期不写死 expires_at，而是在打开确认页与最终确认瞬间实时核验作品/域名/版本/7 天复核态。
 */
export async function ensureWorkVersionOutboundRef(params: {
  versionId: string;
  rawUrl: string;
  origin: string;
  db?: DbQueryable;
  now?: Date;
}): Promise<{
  ref: string;
  hostAscii: string;
  reused: boolean;
}> {
  const now = params.now ?? new Date();

  const runWithDb = async (db: DbQueryable, useAdvisoryLock: boolean) => {
    const { rules } = await listActiveDomainRules(db, now);
    const classification = classifyOutbound(params.rawUrl, {
      origin: params.origin,
      rules,
      now,
    });

    if (classification.decision === "invalid" || classification.decision === "internal") {
      throw new AppError("VALIDATION_ERROR", {
        message: classification.reason,
        details: { reasonCode: classification.reasonCode },
      });
    }
    if (classification.decision === "deny" || !classification.normalizedUrl || !classification.hostAscii) {
      throw new AppError("OUTBOUND_BLOCKED", {
        message: classification.reason,
        details: { reasonCode: classification.reasonCode },
      });
    }

    const normalizedUrl = classification.normalizedUrl;
    const hostAscii = classification.hostAscii;

    if (useAdvisoryLock) {
      await db.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`outbound_work_version:${params.versionId}`],
      );
    }

    const existingRes = await db.query<{
      id: string;
      ref: string;
      sealed_url: string;
      host_ascii: string;
    }>(
      `SELECT "id"::text, "ref", "sealed_url", "host_ascii"
       FROM "outbound_links"
       WHERE "source_type" = 'work_version'
         AND "source_id" = $1
         AND "state" = 'active'
       ORDER BY "id" DESC`,
      [params.versionId],
    );

    const latest = existingRes.rows[0];
    if (latest) {
      let decoded: string | null = null;
      try {
        decoded = decryptEnvelope(latest.sealed_url, `outbound_link:${latest.ref}`);
      } catch {
        decoded = null;
      }
      if (decoded === normalizedUrl) {
        if (existingRes.rows.length > 1) {
          const redundantIds = existingRes.rows.slice(1).map((r) => r.id);
          await db.query(
            `UPDATE "outbound_links"
             SET "state" = 'revoked', "version" = "version" + 1, "updated_at" = $2
             WHERE "id" = ANY($1::bigint[])`,
            [redundantIds, now],
          );
        }
        return { ref: latest.ref, hostAscii: latest.host_ascii, reused: true };
      }

      // 目标 URL 变更或密文失效：先撤回全部旧 active 引用，绝不保留旧跳链
      await db.query(
        `UPDATE "outbound_links"
         SET "state" = 'revoked', "version" = "version" + 1, "updated_at" = $2
         WHERE "source_type" = 'work_version'
           AND "source_id" = $1
           AND "state" = 'active'`,
        [params.versionId, now],
      );
    }

    const ref = crypto.randomBytes(OUTBOUND_REF_BYTES).toString("base64url");
    const sealedUrl = encryptEnvelope(normalizedUrl, `outbound_link:${ref}`).envelope;

    await db.query(
      `INSERT INTO "outbound_links"
         ("ref", "source_type", "source_id", "source_version", "sealed_url", "host_ascii", "expires_at", "state", "created_at", "updated_at")
       VALUES ($1, 'work_version', $2, NULL, $3, $4, NULL, 'active', $5, $5)`,
      [ref, params.versionId, sealedUrl, hostAscii, now],
    );

    return { ref, hostAscii, reused: false };
  };

  if (params.db) {
    return runWithDb(params.db, false);
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    const result = await runWithDb(client, true);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 复核引用来源的实时可见性与版本（X030 / X031）。
 * 返回来源返回路径；若来源已删、隐藏、私有或版本已变更，返回 available: false。
 */
async function checkOutboundSourceVisibility(
  db: DbQueryable,
  row: {
    ref: string;
    source_type: string;
    source_id: string | null;
    source_version: string | null;
  },
  origin: string,
  now: Date,
): Promise<{
  available: boolean;
  backHref: string;
  backLabel: string;
  categoryId: string | null;
  unavailableMessage?: string;
}> {
  if (row.source_type === "legacy") {
    return {
      available: true,
      backHref: "/",
      backLabel: "返回首页",
      categoryId: null,
    };
  }
  if (!row.source_id) {
    return { available: false, backHref: "/", backLabel: "返回首页", categoryId: null };
  }

  if (row.source_type === "topic") {
    const res = await db.query<{
      status: string;
      version: string;
      category_id: string;
      body_html: string;
    }>(
      `SELECT "status", "version"::text, "category_id"::text, "body_html" FROM "topics" WHERE "id" = $1 LIMIT 1`,
      [row.source_id],
    );
    const topic = res.rows[0];
    if (!topic || topic.status !== "published") {
      return { available: false, backHref: "/", backLabel: "返回首页", categoryId: null };
    }
    // RC2-F009：仅改标题/置顶/精华等非正文元数据操作也会递增 version，若当前正文仍包含 /jump/{ref} 则保持有效
    if (
      row.source_version &&
      topic.version !== row.source_version &&
      !topic.body_html.includes(`/jump/${row.ref}`)
    ) {
      return { available: false, backHref: `/t/${row.source_id}`, backLabel: "返回原帖", categoryId: topic.category_id };
    }
    return {
      available: true,
      backHref: `/t/${row.source_id}`,
      backLabel: "返回原帖",
      categoryId: topic.category_id,
    };
  }

  if (row.source_type === "comment") {
    const res = await db.query<{
      status: string;
      version: string;
      topic_id: string;
      floor: string | null;
      body_html: string;
      topic_status: string;
      category_id: string;
    }>(
      `SELECT c."status", c."version"::text, c."topic_id"::text, c."floor"::text, c."body_html",
              t."status" AS topic_status, t."category_id"::text
       FROM "comments" c
       INNER JOIN "topics" t ON t."id" = c."topic_id"
       WHERE c."id" = $1 LIMIT 1`,
      [row.source_id],
    );
    const c = res.rows[0];
    if (!c || c.status !== "published" || c.topic_status !== "published") {
      return { available: false, backHref: "/", backLabel: "返回首页", categoryId: null };
    }
    const anchor = c.floor ? `#floor-${c.floor}` : "";
    const backHref = sanitizeReturnTo(`/t/${c.topic_id}${anchor}`, "/");
    // RC2-F009：非正文元数据递增 version 时，若正文仍引用该 /jump/{ref} 则保持有效
    if (
      row.source_version &&
      c.version !== row.source_version &&
      !c.body_html.includes(`/jump/${row.ref}`)
    ) {
      return { available: false, backHref, backLabel: "返回原帖", categoryId: c.category_id };
    }
    return {
      available: true,
      backHref,
      backLabel: "返回原帖",
      categoryId: c.category_id,
    };
  }

  if (row.source_type === "update") {
    const res = await db.query<{
      status: string;
      topic_id: string;
      topic_status: string;
      category_id: string;
    }>(
      `SELECT u."status", u."topic_id"::text, t."status" AS topic_status, t."category_id"::text
       FROM "topic_updates" u
       INNER JOIN "topics" t ON t."id" = u."topic_id"
       WHERE u."id" = $1 LIMIT 1`,
      [row.source_id],
    );
    const u = res.rows[0];
    if (!u || u.status !== "published" || u.topic_status !== "published") {
      return { available: false, backHref: "/", backLabel: "返回首页", categoryId: null };
    }
    return {
      available: true,
      backHref: sanitizeReturnTo(`/t/${u.topic_id}`, "/"),
      backLabel: "返回原帖",
      categoryId: u.category_id,
    };
  }

  if (row.source_type === "announcement") {
    const res = await db.query<{ status: string; category_id: string | null }>(
      `SELECT "status", "category_id"::text FROM "announcements" WHERE "id" = $1 LIMIT 1`,
      [row.source_id],
    );
    const a = res.rows[0];
    if (!a || a.status !== "published") {
      return { available: false, backHref: "/", backLabel: "返回首页", categoryId: null };
    }
    return {
      available: true,
      backHref: "/",
      backLabel: "返回首页",
      categoryId: a.category_id,
    };
  }

  if (row.source_type === "work_version") {
    const metaRes = await db.query<{
      version_id: string;
      topic_id: string;
      category_id: string;
      topic_status: string;
      revoked_at: Date | null;
    }>(
      `SELECT v."id"::text AS version_id,
              w."topic_id"::text AS topic_id,
              t."category_id"::text AS category_id,
              t."status" AS topic_status,
              v."revoked_at"
       FROM "work_versions" v
       INNER JOIN "works" w ON w."id" = v."work_id"
       INNER JOIN "topics" t ON t."id" = w."topic_id"
       WHERE v."id" = $1
       LIMIT 1`,
      [row.source_id],
    );
    const meta = metaRes.rows[0];
    const topicVisible =
      meta !== undefined && (meta.topic_status === "published" || meta.topic_status === "locked");
    const backHref = topicVisible ? sanitizeReturnTo(`/t/${meta.topic_id}`, "/") : "/";
    const backLabel = topicVisible ? "返回原帖" : "返回首页";
    const categoryId = meta?.category_id ?? null;

    if (!meta) {
      return {
        available: false,
        backHref: "/",
        backLabel: "返回首页",
        categoryId: null,
        unavailableMessage: "作品版本不存在",
      };
    }

    // 动态导入避免 works/service -> outbound/service -> works/versions 静态循环引用
    const { getWorkVersionRuntimeStatus } = await import("@/modules/works/versions");
    const runtime = await getWorkVersionRuntimeStatus({
      versionId: row.source_id,
      appUrl: origin,
      now,
    });

    if (!runtime.allowed) {
      return {
        available: false,
        backHref,
        backLabel,
        categoryId,
        unavailableMessage: runtime.reason,
      };
    }

    if (meta.revoked_at !== null) {
      return {
        available: false,
        backHref,
        backLabel,
        categoryId,
        unavailableMessage: "该作品版本已被撤销，无法继续访问外部链接",
      };
    }

    return {
      available: true,
      backHref,
      backLabel,
      categoryId,
    };
  }

  return { available: true, backHref: "/", backLabel: "返回首页", categoryId: null };
}

interface OutboundLinkRow {
  id: string;
  ref: string;
  source_type: string;
  source_id: string | null;
  source_version: string | null;
  sealed_url: string;
  host_ascii: string;
  expires_at: Date | null;
  state: string;
}

/**
 * 解析 `/jump/[ref]` 确认页视图模型（每次实时重查来源与规则版本，绝不泄漏已删/过期主机）。
 */
export async function resolveOutboundRefForPage(params: {
  ref: string;
  origin: string;
  db?: DbQueryable;
  now?: Date;
  recordStat?: boolean;
}): Promise<OutboundPageViewModel & { linkId?: string; categoryId?: string | null }> {
  const db = params.db ?? getAppPool();
  const now = params.now ?? new Date();
  const recordStat = params.recordStat ?? true;

  if (!/^[A-Za-z0-9_-]{16,128}$/.test(params.ref)) {
    if (recordStat) await recordLinkTotal("invalid", db).catch(() => undefined);
    return {
      status: "invalid",
      backHref: "/",
      backLabel: "返回首页",
    };
  }

  const res = await db.query<OutboundLinkRow>(
    `SELECT "id"::text, "ref", "source_type", "source_id"::text, "source_version"::text,
            "sealed_url", "host_ascii", "expires_at", "state"
     FROM "outbound_links"
     WHERE "ref" = $1
     LIMIT 1`,
    [params.ref],
  );
  const row = res.rows[0];
  if (!row) {
    if (recordStat) await recordLinkTotal("expired", db).catch(() => undefined);
    return {
      status: "expired",
      backHref: "/",
      backLabel: "返回首页",
    };
  }

  // 检查是否已撤回（编辑或删除后旧引用失效，X030 / X031）
  if (row.state !== "active") {
    if (recordStat) await recordLinkTotal("expired", db).catch(() => undefined);
    return {
      status: "unavailable",
      backHref: "/",
      backLabel: "返回首页",
      sourceUnavailableMessage: "来源内容已不可见或链接已随编辑更新，请从原文重新打开。",
    };
  }

  // 检查短期引用过期
  if (row.expires_at && row.expires_at.getTime() <= now.getTime()) {
    if (recordStat) await recordLinkTotal("expired", db).catch(() => undefined);
    return {
      status: "expired",
      backHref: "/",
      backLabel: "返回首页",
    };
  }

  // 实时复核来源可见性与版本（绝不泄旧主机；状态/策略查询异常时 fail-closed 返回 policy_unavailable）
  let source: Awaited<ReturnType<typeof checkOutboundSourceVisibility>>;
  try {
    source = await checkOutboundSourceVisibility(db, row, params.origin, now);
  } catch {
    return {
      status: "policy_unavailable",
      backHref: "/",
      backLabel: "返回首页",
    };
  }
  if (!source.available) {
    if (recordStat) await recordLinkTotal("expired", db).catch(() => undefined);
    return {
      status: "unavailable",
      backHref: source.backHref,
      backLabel: source.backLabel,
      sourceUnavailableMessage:
        source.unavailableMessage ?? "来源内容已不可见、已删除或已修改，无法继续访问原链接。",
    };
  }

  // 解密目标 URL
  let rawUrl: string;
  try {
    rawUrl = decryptEnvelope(row.sealed_url, `outbound_link:${row.ref}`);
  } catch {
    if (recordStat) await recordLinkTotal("invalid", db).catch(() => undefined);
    return {
      status: "unavailable",
      backHref: source.backHref,
      backLabel: source.backLabel,
      sourceUnavailableMessage: "链接校验失败，请从原文重新打开。",
    };
  }

  // 读取最新域名策略并重新分类（策略服务异常返回 policy_unavailable）
  let revision: number;
  let classification: OutboundClassification;
  try {
    const active = await listActiveDomainRules(db, now);
    revision = active.revision;
    classification = classifyOutbound(rawUrl, {
      origin: params.origin,
      rules: active.rules,
      now,
    });
  } catch {
    return {
      status: "policy_unavailable",
      backHref: source.backHref,
      backLabel: source.backLabel,
    };
  }

  if (classification.decision === "invalid" || classification.decision === "internal") {
    if (recordStat) await recordLinkTotal("invalid", db).catch(() => undefined);
    return {
      status: "invalid",
      backHref: source.backHref,
      backLabel: source.backLabel,
    };
  }

  if (classification.decision === "deny") {
    if (recordStat) await recordLinkTotal("deny", db).catch(() => undefined);
    return {
      status: "blocked",
      ref: row.ref,
      linkId: row.id,
      categoryId: source.categoryId,
      policyRevision: revision,
      classification: { ...classification, normalizedUrl: undefined },
      backHref: source.backHref,
      backLabel: source.backLabel,
    };
  }

  if (recordStat) {
    await recordLinkTotal(classification.decision, db).catch(() => undefined);
  }

  const urlDigest = hashToken(`outbound_url:${classification.normalizedUrl}`);
  return {
    status: "ready",
    ref: row.ref,
    linkId: row.id,
    categoryId: source.categoryId,
    policyRevision: revision,
    classification,
    backHref: source.backHref,
    backLabel: source.backLabel,
    ...(row.source_type === "work_version" ? { workNotice: WORK_OUTBOUND_NOTICE } : {}),
    urlDigest,
  };
}

/**
 * 签发 5 分钟一次性外链确认挑战，绑定 browserHash + ref + policyRevision + urlDigest。
 */
export async function issueOutboundChallenge(params: {
  ref: string;
  browserHash: string;
  policyRevision: number;
  urlDigest: string;
  userId?: string | null;
  db?: DbQueryable;
  now?: Date;
}): Promise<string> {
  const db = params.db ?? getAppPool();
  const now = params.now ?? new Date();
  const rawChallenge = generateToken(24);
  const digest = hashToken(`outbound_confirm:${rawChallenge}`);
  const expiresAt = new Date(now.getTime() + OUTBOUND_CHALLENGE_TTL_MS);
  const payload = JSON.stringify({
    ref: params.ref,
    policyRevision: params.policyRevision,
    urlDigest: params.urlDigest,
  });
  const sealedPayload = encryptEnvelope(payload, `auth_challenge:${digest}`).envelope;

  await db.query(
    `INSERT INTO "auth_challenges"
       ("digest", "kind", "user_id", "browser_hash", "sealed_payload", "expires_at")
     VALUES ($1, 'outbound_confirm', $2, $3, $4, $5)`,
    [digest, params.userId ?? null, params.browserHash, sealedPayload, expiresAt],
  );

  return rawChallenge;
}

export interface OutboundContinueOutcome {
  ok: true;
  redirectUrl: string;
  decision: "confirm" | "warn";
}

export interface OutboundContinueFailure {
  ok: false;
  status: number;
  code: string;
  message: string;
  backHref: string;
  backLabel: string;
  classification?: OutboundClassification;
}

/**
 * 校验并原子消费 `/jump/[ref]/continue` 确认请求：
 * - 仅接受服务端保存的目标地址（无视任何客户端 URL）
 * - 校验一次性挑战（5m）、browserHash、ref、policyRevision 与 urlDigest
 * - 实时重查来源与最新域名策略；若中途被阻断或策略变更，返回 409 POLICY_CHANGED（X034）
 * - warn 场景强制 acknowledged === "1"（X028）
 */
export async function confirmOutboundContinue(params: {
  ref: string;
  challenge: string;
  browserHash: string;
  acknowledged?: string | null;
  origin: string;
  now?: Date;
}): Promise<OutboundContinueOutcome | OutboundContinueFailure> {
  const now = params.now ?? new Date();
  const challenge = params.challenge.trim();
  if (!challenge || challenge.length < 24 || challenge.length > 256) {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_INVALID",
      message: "确认凭据缺失或无效，请返回确认页重试。",
      backHref: `/jump/${params.ref}`,
      backLabel: "返回确认页",
    };
  }

  const digest = hashToken(`outbound_confirm:${challenge}`);
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const chRes = await client.query<{
      id: string;
      browser_hash: string | null;
      sealed_payload: string | null;
      expires_at: Date;
      consumed_at: Date | null;
    }>(
      `SELECT "id"::text, "browser_hash", "sealed_payload", "expires_at", "consumed_at"
       FROM "auth_challenges"
       WHERE "digest" = $1 AND "kind" = 'outbound_confirm'
       LIMIT 1
       FOR UPDATE`,
      [digest],
    );
    const ch = chRes.rows[0];
    if (!ch || ch.consumed_at || ch.expires_at.getTime() <= now.getTime()) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 410,
        code: "LINK_EXPIRED",
        message: "确认凭据已过期或已使用，请重新打开确认页。",
        backHref: `/jump/${params.ref}`,
        backLabel: "返回确认页",
      };
    }

    if (!ch.browser_hash || ch.browser_hash !== params.browserHash || !ch.sealed_payload) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        message: "确认凭据与当前浏览器上下文不匹配。",
        backHref: `/jump/${params.ref}`,
        backLabel: "返回确认页",
      };
    }

    let bound: { ref: string; policyRevision: number; urlDigest: string };
    try {
      const raw = decryptEnvelope(ch.sealed_payload, `auth_challenge:${digest}`);
      bound = JSON.parse(raw) as { ref: string; policyRevision: number; urlDigest: string };
    } catch {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 403,
        code: "CHALLENGE_INVALID",
        message: "确认凭据校验失败，请重新打开确认页。",
        backHref: `/jump/${params.ref}`,
        backLabel: "返回确认页",
      };
    }

    if (bound.ref !== params.ref) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        message: "确认凭据与当前跳转引用不匹配。",
        backHref: `/jump/${params.ref}`,
        backLabel: "返回确认页",
      };
    }

    // 实时重查引用、来源与最新规则版本
    const resolved = await resolveOutboundRefForPage({
      ref: params.ref,
      origin: params.origin,
      db: client,
      now,
      recordStat: false,
    });

    if (resolved.status !== "ready" || !resolved.classification?.normalizedUrl) {
      if (resolved.status === "policy_unavailable") {
        await client.query("ROLLBACK").catch(() => undefined);
        return {
          ok: false,
          status: 503,
          code: "POLICY_UNAVAILABLE",
          message: "暂时无法核对链接，请稍后重试。",
          backHref: resolved.backHref,
          backLabel: resolved.backLabel,
        };
      }

      // 消耗挑战，防止重放
      await client.query(
        `UPDATE "auth_challenges" SET "consumed_at" = $2, "updated_at" = now() WHERE "id" = $1`,
        [ch.id, now],
      );
      await client.query("COMMIT");

      if (resolved.status === "blocked") {
        return {
          ok: false,
          status: 409,
          code: "POLICY_CHANGED",
          message: "此链接已被最新安全策略限制，无法继续访问。",
          backHref: resolved.backHref,
          backLabel: resolved.backLabel,
          classification: resolved.classification,
        };
      }
      if (resolved.status === "expired") {
        return {
          ok: false,
          status: 410,
          code: "LINK_EXPIRED",
          message: "链接已失效，请从原文重新打开。",
          backHref: resolved.backHref,
          backLabel: resolved.backLabel,
        };
      }
      if (resolved.status === "unavailable") {
        return {
          ok: false,
          status: 404,
          code: "SOURCE_UNAVAILABLE",
          message: resolved.sourceUnavailableMessage ?? "来源内容已不可见或已修改。",
          backHref: resolved.backHref,
          backLabel: resolved.backLabel,
        };
      }
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        message: "链接格式不正确。",
        backHref: resolved.backHref,
        backLabel: resolved.backLabel,
      };
    }

    // 校验目标摘要与政策版本一致性（管理员中途变更规则返回 409，X034）
    if (resolved.urlDigest !== bound.urlDigest) {
      await client.query(
        `UPDATE "auth_challenges" SET "consumed_at" = $2, "updated_at" = now() WHERE "id" = $1`,
        [ch.id, now],
      );
      await client.query("COMMIT");
      return {
        ok: false,
        status: 409,
        code: "SOURCE_CHANGED",
        message: "原链接目标已变化，请返回重新核对。",
        backHref: resolved.backHref,
        backLabel: resolved.backLabel,
      };
    }

    if ((resolved.policyRevision ?? 0) !== bound.policyRevision) {
      await client.query(
        `UPDATE "auth_challenges" SET "consumed_at" = $2, "updated_at" = now() WHERE "id" = $1`,
        [ch.id, now],
      );
      await client.query("COMMIT");
      return {
        ok: false,
        status: 409,
        code: "POLICY_CHANGED",
        message: "安全策略已更新，请重新查看最新提示后再决定是否继续。",
        backHref: `/jump/${params.ref}`,
        backLabel: "重新查看确认页",
        classification: resolved.classification,
      };
    }

    // 风险提醒场景服务端强制校验 acknowledged === "1"（X028）
    if (resolved.classification.decision === "warn" && params.acknowledged !== "1") {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 400,
        code: "ACK_REQUIRED",
        message: "请先勾选「我已核对域名，仍要继续」后再提交。",
        backHref: `/jump/${params.ref}`,
        backLabel: "返回确认页",
        classification: resolved.classification,
      };
    }

    // 原子消费一次性挑战
    await client.query(
      `UPDATE "auth_challenges" SET "consumed_at" = $2, "updated_at" = now() WHERE "id" = $1`,
      [ch.id, now],
    );
    await client.query("COMMIT");

    return {
      ok: true,
      redirectUrl: resolved.classification.normalizedUrl,
      decision: resolved.classification.decision === "warn" ? "warn" : "confirm",
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 举报外链或提交误拦申诉（复用 cases kind='outbound' + reports 表）。
 */
export async function reportOutboundLink(params: {
  ref: string;
  reporterId: string;
  reason: "phishing" | "download" | "spam" | "false_positive";
  detail?: string;
  origin: string;
}): Promise<{ caseId: string; created: boolean }> {
  const resolved = await resolveOutboundRefForPage({
    ref: params.ref,
    origin: params.origin,
    recordStat: false,
  });

  if (!resolved.linkId) {
    throw new AppError("LINK_EXPIRED", {
      message: "跳转链接已失效或来源不可用，无法关联举报。",
    });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const openCase = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "cases"
       WHERE "kind" = 'outbound' AND "resource_id" = $1
         AND "status" IN ('open', 'claimed', 'appealed')
       LIMIT 1
       FOR UPDATE`,
      [resolved.linkId],
    );

    let caseId = openCase.rows[0]?.id;
    let created = false;
    if (!caseId) {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO "cases" ("kind", "resource_id", "category_id", "status", "priority")
         VALUES ('outbound', $1, $2, 'open', $3)
         RETURNING "id"::text`,
        [
          resolved.linkId,
          resolved.categoryId ?? null,
          params.reason === "phishing" || params.reason === "download" ? 2 : 1,
        ],
      );
      caseId = ins.rows[0]!.id;
      created = true;
    }

    await client.query(
      `INSERT INTO "reports" ("case_id", "reporter_id", "reason", "detail", "eligible")
       VALUES ($1, $2, $3, $4, true)
       ON CONFLICT ("case_id", "reporter_id")
       DO UPDATE SET "reason" = EXCLUDED."reason", "detail" = EXCLUDED."detail", "updated_at" = now()`,
      [caseId, params.reporterId, params.reason, params.detail?.trim() || null],
    );

    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'link.reported', $2, 1, $3::jsonb, 'pending', now())
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `link.reported:${caseId}:${params.reporterId}:${params.reason}`,
        caseId,
        JSON.stringify({
          caseId,
          linkId: resolved.linkId,
          reason: params.reason,
        }),
      ],
    );

    await client.query("COMMIT");
    return { caseId, created };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
