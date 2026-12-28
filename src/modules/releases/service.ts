import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { normalizePage, writeAdminAudit } from "@/modules/admin/guard";
import type { AuthActor } from "@/modules/identity/authorize";
import { UpdaterClient } from "./updater-client";
import type { SignedReleaseEnvelope } from "./manifest";
import { sanitizeEventMessage, type UpgradeEvent, type UpgradeJobRecord } from "../../../updater/state-machine";

export interface ReleaseRow {
  id: string;
  versionTag: string;
  digest: string;
  manifest: unknown;
  state: string;
  initiatedBy: string;
  backupRef: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface ReleaseEventRow {
  id: string;
  releaseId: string;
  seq: number;
  stage: string;
  percent: number;
  message: string;
  at: string;
}

function mapReleaseRow(r: {
  id: string;
  version_tag: string;
  digest: string;
  manifest: unknown;
  state: string;
  initiated_by: string;
  backup_ref: string | null;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
}): ReleaseRow {
  return {
    id: r.id,
    versionTag: r.version_tag,
    digest: r.digest,
    manifest: r.manifest,
    state: r.state,
    initiatedBy: r.initiated_by,
    backupRef: r.backup_ref,
    startedAt: r.started_at ? r.started_at.toISOString() : null,
    finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  };
}

function assertOwnerUpgradeActor(actor: AuthActor, requireRecentElevation: boolean): void {
  if (!actor.id || actor.role !== "owner") {
    throw new AppError("FORBIDDEN", { message: "在线升级操作仅限站点所有者执行" });
  }
  if (!actor.mfaEnabled) {
    throw new AppError("MFA_REQUIRED", { message: "请先完成二步验证" });
  }
  if (requireRecentElevation && !actor.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", { message: "请先完成近期身份验证后再执行升级或回滚" });
  }
}

export async function listReleases(params: {
  actor: AuthActor;
  page?: number;
}): Promise<{
  items: ReleaseRow[];
  total: number;
  page: number;
  pageSize: number;
  updaterConfigured: boolean;
}> {
  assertOwnerUpgradeActor(params.actor, false);
  const pool = getAppPool();
  const { page, pageSize, offset } = normalizePage(params.page);

  const countRes = await pool.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM "releases"`);
  const total = Number(countRes.rows[0]?.cnt ?? "0");

  const res = await pool.query<{
    id: string;
    version_tag: string;
    digest: string;
    manifest: unknown;
    state: string;
    initiated_by: string;
    backup_ref: string | null;
    started_at: Date | null;
    finished_at: Date | null;
    created_at: Date;
  }>(
    `SELECT "id"::text, "version_tag", "digest", "manifest", "state",
            "initiated_by"::text, "backup_ref", "started_at", "finished_at", "created_at"
     FROM "releases"
     ORDER BY "id" DESC
     LIMIT $1 OFFSET $2`,
    [pageSize, offset],
  );

  const client = new UpdaterClient();
  return {
    items: res.rows.map(mapReleaseRow),
    total,
    page,
    pageSize,
    updaterConfigured: client.isConfigured(),
  };
}

/**
 * 从 releases.manifest 中提取离线签名信封（支持 { rawManifest, signatureBase64 } 直接存放或嵌套 signedManifest）。
 */
export function extractSignedManifestEnvelope(manifest: unknown): SignedReleaseEnvelope | undefined {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return undefined;
  }
  const obj = manifest as Record<string, unknown>;
  if (typeof obj.rawManifest === "string" && typeof obj.signatureBase64 === "string") {
    return {
      rawManifest: obj.rawManifest,
      signatureBase64: obj.signatureBase64,
    };
  }
  const nested = obj.signedManifest;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    const n = nested as Record<string, unknown>;
    if (typeof n.rawManifest === "string" && typeof n.signatureBase64 === "string") {
      return {
        rawManifest: n.rawManifest,
        signatureBase64: n.signatureBase64,
      };
    }
  }
  return undefined;
}

/**
 * 持久化升级事件：在同一 release_id 下基于既有 MAX(seq) 顺延分配全局单调递增 seq，
 * 避免 check → apply → rollback 多次任务从 seq=1 起算导致 ON CONFLICT 静默丢帧。
 */
async function persistJobEvents(releaseId: string, events: readonly UpgradeEvent[]): Promise<void> {
  if (events.length === 0) return;
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT "id" FROM "releases" WHERE "id" = $1 FOR UPDATE`, [releaseId]);
    const maxRes = await client.query<{ max_seq: string }>(
      `SELECT COALESCE(max("seq"::bigint), 0)::text AS max_seq
       FROM "release_events"
       WHERE "release_id" = $1`,
      [releaseId],
    );
    let nextSeq = Number.parseInt(maxRes.rows[0]?.max_seq ?? "0", 10);
    if (!Number.isFinite(nextSeq) || nextSeq < 0) nextSeq = 0;

    for (const ev of events) {
      nextSeq += 1;
      await client.query(
        `INSERT INTO "release_events" ("release_id", "seq", "stage", "percent", "message")
         VALUES ($1, $2, $3, $4, $5)`,
        [
          releaseId,
          String(nextSeq),
          ev.stage,
          Math.max(0, Math.min(100, Math.round(ev.percent))),
          sanitizeEventMessage(ev.message),
        ],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function fetchReleaseById(releaseId: string): Promise<{
  id: string;
  version_tag: string;
  digest: string;
  manifest: unknown;
  state: string;
}> {
  const pool = getAppPool();
  const res = await pool.query<{
    id: string;
    version_tag: string;
    digest: string;
    manifest: unknown;
    state: string;
  }>(
    `SELECT "id"::text, "version_tag", "digest", "manifest", "state"
     FROM "releases"
     WHERE "id" = $1`,
    [releaseId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError("NOT_FOUND", { message: "指定发布记录不存在" });
  }
  return row;
}

export async function runReleaseCheck(params: {
  actor: AuthActor;
  requestId: string;
  releaseId?: string;
  signedManifest?: SignedReleaseEnvelope;
  updaterClient?: UpdaterClient;
}): Promise<{ jobId: string; releaseId: string; stage: string; job?: UpgradeJobRecord }> {
  assertOwnerUpgradeActor(params.actor, true);
  const pool = getAppPool();
  const client = params.updaterClient ?? new UpdaterClient();

  let releaseId = params.releaseId;
  if (!releaseId) {
    const latestRes = await pool.query<{ id: string }>(
      `SELECT "id"::text FROM "releases" ORDER BY "id" DESC LIMIT 1`,
    );
    releaseId = latestRes.rows[0]?.id;
  }

  if (!releaseId) {
    throw new AppError("NOT_FOUND", {
      message: "当前暂无可预检的签名发布清单",
    });
  }

  const rel = await fetchReleaseById(releaseId);
  const envelope = params.signedManifest ?? extractSignedManifestEnvelope(rel.manifest);
  const jobId = `chk_${releaseId}_${Date.now()}`;
  const resp = await client.check(releaseId, jobId, envelope);
  if (resp.body.data) {
    await persistJobEvents(releaseId, resp.body.data.events);
    await pool.query(
      `UPDATE "releases" SET "state" = $2, "updated_at" = now() WHERE "id" = $1`,
      [releaseId, resp.body.data.stage === "succeeded" ? "checked" : "check_failed"],
    );
  }

  await writeAdminAudit(pool, {
    actorId: params.actor.id,
    action: "upgrade.check",
    target: `release:${releaseId}`,
    reason: "执行发布清单离线验签与升级预检",
    maskedDiff: { jobId, status: resp.status, stage: resp.body.data?.stage ?? resp.body.error?.code },
    requestId: params.requestId,
    result: resp.body.ok ? "ok" : "error",
  });

  if (!resp.body.ok) {
    throw new AppError("VALIDATION_ERROR", {
      status: resp.status >= 400 ? resp.status : 422,
      message: resp.body.error?.message ?? "升级预检未通过",
      details: { code: resp.body.error?.code, jobId },
    });
  }

  return {
    jobId,
    releaseId,
    stage: resp.body.data?.stage ?? "succeeded",
    job: resp.body.data,
  };
}

export async function applyReleaseUpgrade(params: {
  actor: AuthActor;
  requestId: string;
  releaseId: string;
  reason: string;
  signedManifest?: SignedReleaseEnvelope;
  updaterClient?: UpdaterClient;
}): Promise<{ jobId: string; releaseId: string; stage: string; job?: UpgradeJobRecord }> {
  assertOwnerUpgradeActor(params.actor, true);
  const pool = getAppPool();
  const rel = await fetchReleaseById(params.releaseId);
  const client = params.updaterClient ?? new UpdaterClient();
  const jobId = `app_${rel.id}_${Date.now()}`;

  await pool.query(
    `UPDATE "releases"
     SET "state" = 'switching', "started_at" = COALESCE("started_at", now()), "updated_at" = now()
     WHERE "id" = $1`,
    [rel.id],
  );

  const envelope = params.signedManifest ?? extractSignedManifestEnvelope(rel.manifest);
  const resp = await client.apply(rel.id, jobId, envelope);
  const stage = resp.body.data?.stage ?? (resp.body.ok ? "succeeded" : "maintenance");
  if (resp.body.data) {
    await persistJobEvents(rel.id, resp.body.data.events);
  }
  await pool.query(
    `UPDATE "releases"
     SET "state" = $2, "finished_at" = now(), "updated_at" = now()
     WHERE "id" = $1`,
    [rel.id, stage],
  );

  await writeAdminAudit(pool, {
    actorId: params.actor.id,
    action: "upgrade.apply",
    target: `release:${rel.id}`,
    reason: params.reason,
    maskedDiff: { jobId, versionTag: rel.version_tag, stage },
    requestId: params.requestId,
    result: stage === "succeeded" ? "ok" : "error",
  });

  if (resp.status === 503 || stage === "maintenance") {
    throw new AppError("MAINTENANCE_MODE", {
      message: resp.body.error?.message ?? "升级失败，系统已停留在安全维护态（503）",
      retryAfter: 15,
      details: { jobId, stage },
    });
  }

  return {
    jobId,
    releaseId: rel.id,
    stage,
    job: resp.body.data,
  };
}

export async function rollbackReleaseUpgrade(params: {
  actor: AuthActor;
  requestId: string;
  releaseId: string;
  reason: string;
  signedManifest?: SignedReleaseEnvelope;
  updaterClient?: UpdaterClient;
}): Promise<{ jobId: string; releaseId: string; stage: string; job?: UpgradeJobRecord }> {
  assertOwnerUpgradeActor(params.actor, true);
  const pool = getAppPool();
  const rel = await fetchReleaseById(params.releaseId);
  const client = params.updaterClient ?? new UpdaterClient();
  const jobId = `rb_${rel.id}_${Date.now()}`;

  const envelope = params.signedManifest ?? extractSignedManifestEnvelope(rel.manifest);
  const resp = await client.rollback(rel.id, jobId, envelope);
  const stage = resp.body.data?.stage ?? (resp.body.ok ? "rolled_back" : "maintenance");
  if (resp.body.data) {
    await persistJobEvents(rel.id, resp.body.data.events);
  }
  await pool.query(
    `UPDATE "releases"
     SET "state" = $2, "finished_at" = now(), "updated_at" = now()
     WHERE "id" = $1`,
    [rel.id, stage],
  );

  await writeAdminAudit(pool, {
    actorId: params.actor.id,
    action: "upgrade.rollback",
    target: `release:${rel.id}`,
    reason: params.reason,
    maskedDiff: { jobId, versionTag: rel.version_tag, stage },
    requestId: params.requestId,
    result: stage === "rolled_back" ? "ok" : "error",
  });

  if (resp.status === 503 || stage === "maintenance") {
    throw new AppError("MAINTENANCE_MODE", {
      message: "回滚健康校验失败，系统停留在安全维护态（503）",
      retryAfter: 15,
      details: { jobId, stage },
    });
  }

  return {
    jobId,
    releaseId: rel.id,
    stage,
    job: resp.body.data,
  };
}

/**
 * 读取 release_events 用于 SSE 断点续传（Last-Event-ID 重放）。
 */
export async function getReleaseEventsForStream(params: {
  releaseId: string;
  lastEventSeq?: number;
}): Promise<ReleaseEventRow[]> {
  const pool = getAppPool();
  const startSeq = Math.max(0, Math.trunc(params.lastEventSeq ?? 0));
  const res = await pool.query<{
    id: string;
    release_id: string;
    seq: string;
    stage: string;
    percent: number;
    message: string;
    created_at: Date;
  }>(
    `SELECT "id"::text, "release_id"::text, "seq"::text, "stage", "percent", "message", "created_at"
     FROM "release_events"
     WHERE "release_id" = $1 AND "seq"::bigint > $2::bigint
     ORDER BY "seq"::bigint ASC`,
    [params.releaseId, String(startSeq)],
  );
  return res.rows.map((r) => ({
    id: r.id,
    releaseId: r.release_id,
    seq: Number(r.seq),
    stage: r.stage,
    percent: r.percent,
    message: sanitizeEventMessage(r.message),
    at: r.created_at.toISOString(),
  }));
}

/**
 * 将 release_events 编码为标准 SSE 响应（支持 Last-Event-ID 重放）。
 */
export function buildReleaseSseResponse(params: {
  jobId: string;
  events: readonly ReleaseEventRow[];
  terminalStage?: string;
}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const ev of params.events) {
        const chunk = `id: ${ev.seq}\nevent: progress\ndata: ${JSON.stringify(ev)}\n\n`;
        controller.enqueue(encoder.encode(chunk));
      }
      if (params.terminalStage) {
        const done = `event: done\ndata: ${JSON.stringify({ jobId: params.jobId, stage: params.terminalStage })}\n\n`;
        controller.enqueue(encoder.encode(done));
      }
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "private, no-store, no-transform",
      connection: "keep-alive",
      "x-content-type-options": "nosniff",
    },
  });
}
