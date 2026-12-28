import fs from "node:fs";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import type { AllSettings, SettingsMode, SettingsSection } from "@/contracts/settings";
import { AppError } from "@/lib/http/errors";
import { validateLegalPublicationReadiness, type EnabledServiceDisclosures } from "@/modules/legal/service";
import { MANDATORY_LEGAL_SLUGS, OperatorConfigSchema } from "@/modules/legal/templates";

export type SettingRowState = "draft" | "published" | "archived";

export interface SettingRow {
  id: string;
  configKey: SettingsSection;
  value: unknown;
  state: SettingRowState;
  editorId: string | null;
  revision: number;
  version: number;
  updatedAt: string;
}

export interface SiteAuditWriteInput {
  actorId: string | null;
  action: string;
  target: string;
  reason: string;
  maskedDiff: Record<string, unknown>;
  requestId: string;
  result: "ok" | "denied" | "error";
}

export interface SiteOutboxWriteInput {
  eventKey: string;
  kind: string;
  aggregateId: string;
  revision: number;
  payload: Record<string, unknown>;
}

/**
 * 可注入事务客户端（便于 PG 实现与单元测试共用）。
 */
export interface SiteRepositoryTx {
  lockSection?(section: SettingsSection): Promise<void>;
  findLatestByState(
    section: SettingsSection,
    state: SettingRowState,
  ): Promise<SettingRow | null>;
  listPublishedHistory(section: SettingsSection, limit?: number): Promise<SettingRow[]>;
  findByRevision(
    section: SettingsSection,
    revision: number,
  ): Promise<SettingRow | null>;
  getNextRevision(section: SettingsSection): Promise<number>;
  archivePublished(section: SettingsSection): Promise<void>;
  archiveDrafts?(section: SettingsSection): Promise<void>;
  insertRevision(input: {
    configKey: SettingsSection;
    value: unknown;
    state: SettingRowState;
    editorId: string | null;
    revision: number;
    version?: number;
  }): Promise<SettingRow>;
  updateDraft(input: {
    id: string;
    expectedVersion: number;
    value: unknown;
    editorId: string | null;
  }): Promise<SettingRow | null>;
  insertAudit(entry: SiteAuditWriteInput): Promise<void>;
  insertOutbox(entry: SiteOutboxWriteInput): Promise<void>;
  /** 可选：同步 brand 分区 4 个槽位（logo/dark_logo/icon/og）的 asset_links 与资源状态。 */
  syncBrandAssetLinks?(input: {
    settingsId: string;
    values: AllSettings["brand"];
    actorId: string | null;
    mode: SettingsMode;
  }): Promise<void>;
  /** 可选：发布 site.public=true 前校验法律主体与必选已发布法律文档。 */
  assertLegalReadinessForPublic?(): Promise<void>;
}

export interface SiteRepository {
  withTransaction<T>(fn: (tx: SiteRepositoryTx) => Promise<T>): Promise<T>;
  findLatestByState(
    section: SettingsSection,
    state: SettingRowState,
  ): Promise<SettingRow | null>;
  listPublishedHistory(section: SettingsSection, limit?: number): Promise<SettingRow[]>;
}

interface PgSettingRow {
  id: string;
  config_key: string;
  value: unknown;
  state: SettingRowState;
  editor_id: string | null;
  revision: string | number;
  version: string | number;
  updated_at: Date | string;
}

function mapPgRow(row: PgSettingRow): SettingRow {
  return {
    id: String(row.id),
    configKey: row.config_key as SettingsSection,
    value: row.value,
    state: row.state,
    editorId: row.editor_id === null ? null : String(row.editor_id),
    revision: Number(row.revision),
    version: Number(row.version),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
  };
}

class PgSiteRepositoryTx implements SiteRepositoryTx {
  constructor(private readonly client: PoolClient) {}

  public async lockSection(section: SettingsSection): Promise<void> {
    await this.client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      `openforum:settings:${section}`,
    ]);
  }

  public async findLatestByState(
    section: SettingsSection,
    state: SettingRowState,
  ): Promise<SettingRow | null> {
    const res = await this.client.query<PgSettingRow>(
      `SELECT id, config_key, value, state, editor_id, revision, version, updated_at
       FROM settings
       WHERE config_key = $1 AND state = $2
       ORDER BY revision DESC, id DESC
       LIMIT 1`,
      [section, state],
    );
    return res.rows[0] ? mapPgRow(res.rows[0]) : null;
  }

  public async listPublishedHistory(
    section: SettingsSection,
    limit = 20,
  ): Promise<SettingRow[]> {
    const res = await this.client.query<PgSettingRow>(
      `SELECT id, config_key, value, state, editor_id, revision, version, updated_at
       FROM settings
       WHERE config_key = $1 AND state IN ('published', 'archived')
       ORDER BY revision DESC, id DESC
       LIMIT $2`,
      [section, limit],
    );
    return res.rows.map(mapPgRow);
  }

  public async findByRevision(
    section: SettingsSection,
    revision: number,
  ): Promise<SettingRow | null> {
    const res = await this.client.query<PgSettingRow>(
      `SELECT id, config_key, value, state, editor_id, revision, version, updated_at
       FROM settings
       WHERE config_key = $1 AND revision = $2
       LIMIT 1`,
      [section, revision],
    );
    return res.rows[0] ? mapPgRow(res.rows[0]) : null;
  }

  public async getNextRevision(section: SettingsSection): Promise<number> {
    const res = await this.client.query<{ max_rev: string | number | null }>(
      `SELECT MAX(revision) AS max_rev FROM settings WHERE config_key = $1`,
      [section],
    );
    const maxRev = Number(res.rows[0]?.max_rev ?? 0);
    return maxRev + 1;
  }

  public async archivePublished(section: SettingsSection): Promise<void> {
    await this.client.query(
      `UPDATE settings
       SET state = 'archived', version = version + 1, updated_at = now()
       WHERE config_key = $1 AND state = 'published'`,
      [section],
    );
  }

  public async archiveDrafts(section: SettingsSection): Promise<void> {
    await this.client.query(
      `UPDATE settings
       SET state = 'archived', version = version + 1, updated_at = now()
       WHERE config_key = $1 AND state = 'draft'`,
      [section],
    );
  }

  public async insertRevision(input: {
    configKey: SettingsSection;
    value: unknown;
    state: SettingRowState;
    editorId: string | null;
    revision: number;
    version?: number;
  }): Promise<SettingRow> {
    const res = await this.client.query<PgSettingRow>(
      `INSERT INTO settings (config_key, value, state, editor_id, revision, version)
       VALUES ($1, $2::jsonb, $3, $4, $5, $6)
       RETURNING id, config_key, value, state, editor_id, revision, version, updated_at`,
      [
        input.configKey,
        JSON.stringify(input.value),
        input.state,
        input.editorId,
        input.revision,
        input.version ?? 1,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error("写入 settings 修订失败");
    }
    return mapPgRow(row);
  }

  public async updateDraft(input: {
    id: string;
    expectedVersion: number;
    value: unknown;
    editorId: string | null;
  }): Promise<SettingRow | null> {
    const res = await this.client.query<PgSettingRow>(
      `UPDATE settings
       SET value = $3::jsonb, editor_id = $4, version = version + 1, updated_at = now()
       WHERE id = $1 AND state = 'draft' AND version = $2
       RETURNING id, config_key, value, state, editor_id, revision, version, updated_at`,
      [input.id, input.expectedVersion, JSON.stringify(input.value), input.editorId],
    );
    return res.rows[0] ? mapPgRow(res.rows[0]) : null;
  }

  public async insertAudit(entry: SiteAuditWriteInput): Promise<void> {
    await this.client.query(
      `INSERT INTO audit (actor_id, action, target, reason, masked_diff, request_id, result)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [
        entry.actorId,
        entry.action,
        entry.target,
        entry.reason,
        JSON.stringify(entry.maskedDiff),
        entry.requestId,
        entry.result,
      ],
    );
  }

  public async insertOutbox(entry: SiteOutboxWriteInput): Promise<void> {
    await this.client.query(
      `INSERT INTO outbox (event_key, kind, aggregate_id, revision, payload, state, attempts, next_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'pending', 0, now())
       ON CONFLICT (event_key) DO NOTHING`,
      [
        entry.eventKey,
        entry.kind,
        entry.aggregateId,
        entry.revision,
        JSON.stringify(entry.payload),
      ],
    );
  }

  public async syncBrandAssetLinks(input: {
    settingsId: string;
    values: AllSettings["brand"];
    actorId: string | null;
    mode: SettingsMode;
  }): Promise<void> {
    // 仅清理当前 settings 修订行的旧关联，绝不删除历史已归档版本的引用
    await this.client.query(
      `DELETE FROM "asset_links"
       WHERE "kind" = 'brand' AND "resource_id" = $1`,
      [input.settingsId],
    );

    const slots: Array<{ slot: string; assetId: string | null }> = [
      { slot: "logo", assetId: input.values.logoId ?? null },
      { slot: "dark_logo", assetId: input.values.darkLogoId ?? null },
      { slot: "icon", assetId: input.values.iconId ?? null },
      { slot: "og", assetId: input.values.ogId ?? null },
    ];

    const nonEmptySlots = slots.filter(
      (s): s is { slot: string; assetId: string } =>
        typeof s.assetId === "string" && s.assetId.trim().length > 0,
    );
    if (nonEmptySlots.length === 0) return;

    const uniqueIds = [...new Set(nonEmptySlots.map((s) => s.assetId.trim()))].sort((a, b) =>
      BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0,
    );

    const assetRes = await this.client.query<{
      id: string;
      owner_id: string;
      object_key: string;
      status: string;
      was_brand: boolean;
    }>(
      `SELECT
         a."id"::text,
         a."owner_id"::text,
         a."object_key",
         a."status",
         EXISTS (
           SELECT 1 FROM "asset_links" al
           WHERE al."asset_id" = a."id" AND al."kind" = 'brand'
         ) AS was_brand
       FROM "assets" a
       WHERE a."id" = ANY($1::bigint[])
       ORDER BY a."id" ASC
       FOR UPDATE`,
      [uniqueIds],
    );

    const assetMap = new Map(assetRes.rows.map((r) => [r.id, r]));
    const promoteToReady = input.mode === "publish" || input.mode === "revert";

    for (const id of uniqueIds) {
      const asset = assetMap.get(id);
      if (!asset) {
        throw new AppError("VALIDATION_ERROR", {
          message: `品牌素材 ID ${id} 不存在或已被清理`,
          details: { assetId: id },
        });
      }
      const isOwnedByActor = Boolean(input.actorId && asset.owner_id === input.actorId);
      const isBrandObject = asset.object_key.startsWith("brand/");
      if (!isOwnedByActor && !isBrandObject && !asset.was_brand) {
        throw new AppError("FORBIDDEN", {
          message: `无权将非品牌私有素材（ID ${id}）绑定为站点品牌资源`,
          details: { assetId: id },
        });
      }
      if (asset.status !== "quarantined" && asset.status !== "ready") {
        throw new AppError("VALIDATION_ERROR", {
          message: `品牌素材 ID ${id} 当前状态不可用`,
          details: { assetId: id, status: asset.status },
        });
      }
      if (promoteToReady && asset.status === "quarantined") {
        await this.client.query(
          `UPDATE "assets" SET "status" = 'ready', "updated_at" = now() WHERE "id" = $1`,
          [id],
        );
      }
    }

    for (const { slot, assetId } of nonEmptySlots) {
      await this.client.query(
        `INSERT INTO "asset_links" ("asset_id", "kind", "resource_id", "slot")
         VALUES ($1, 'brand', $2, $3)
         ON CONFLICT ("asset_id", "kind", "resource_id", "slot") DO NOTHING`,
        [assetId.trim(), input.settingsId, slot],
      );
    }
  }

  public async assertLegalReadinessForPublic(): Promise<void> {
    const operatorPath = path.join(process.cwd(), "legal", "operator.json");
    if (!fs.existsSync(operatorPath)) {
      throw new AppError("VALIDATION_ERROR", {
        message: "缺少 legal/operator.json 运营主体配置，暂不可公开站点",
      });
    }
    let parsedOperator;
    try {
      const raw = JSON.parse(fs.readFileSync(operatorPath, "utf8")) as unknown;
      parsedOperator = OperatorConfigSchema.parse(raw);
    } catch {
      throw new AppError("VALIDATION_ERROR", {
        message: "legal/operator.json 格式无效，暂不可公开站点",
      });
    }

    const featRes = await this.client.query<{ value: Record<string, unknown> }>(
      `SELECT value FROM settings
       WHERE config_key = 'features' AND state = 'published'
       ORDER BY revision DESC, id DESC LIMIT 1`,
    );
    const featVal = featRes.rows[0]?.value ?? {};
    const enabledServices: EnabledServiceDisclosures = {
      google: Boolean(featVal.google),
      github: Boolean(featVal.github),
      oneTap: Boolean(featVal.oneTap),
      turnstile: Boolean(featVal.turnstile),
      analytics: Boolean(featVal.analytics),
      editorTelemetry: Boolean(featVal.editorTelemetry),
      s3Storage: (process.env.STORAGE_DRIVER ?? "local").trim().toLowerCase() === "s3",
      meilisearch: Boolean(featVal.meilisearch),
    };

    const readiness = validateLegalPublicationReadiness({
      operator: parsedOperator,
      enabledServices,
      isProduction: (process.env.APP_ENV ?? "").trim().toLowerCase() === "production",
    });

    const pubDocsRes = await this.client.query<{ slug: string }>(
      `SELECT DISTINCT slug FROM legal_documents WHERE status = 'published'`,
    );
    const publishedSlugs = new Set(pubDocsRes.rows.map((r) => r.slug));
    const missingDocs = [...MANDATORY_LEGAL_SLUGS].filter((slug) => !publishedSlugs.has(slug));

    if (!readiness.allowedToPublishPublic || missingDocs.length > 0) {
      throw new AppError("VALIDATION_ERROR", {
        message: "尚未满足站点公开的法律主体与必选条款要求，请补齐并发布后再开启公开",
        details: {
          issues: readiness.issues.map((i) => i.message).slice(0, 20),
          missingMandatoryDocuments: missingDocs,
        },
      });
    }
  }
}

export class PgSiteRepository implements SiteRepository {
  constructor(private readonly pool: Pool) {}

  public async withTransaction<T>(fn: (tx: SiteRepositoryTx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(new PgSiteRepositoryTx(client));
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async findLatestByState(
    section: SettingsSection,
    state: SettingRowState,
  ): Promise<SettingRow | null> {
    const client = await this.pool.connect();
    try {
      return await new PgSiteRepositoryTx(client).findLatestByState(section, state);
    } finally {
      client.release();
    }
  }

  public async listPublishedHistory(
    section: SettingsSection,
    limit = 20,
  ): Promise<SettingRow[]> {
    const client = await this.pool.connect();
    try {
      return await new PgSiteRepositoryTx(client).listPublishedHistory(section, limit);
    } finally {
      client.release();
    }
  }
}
