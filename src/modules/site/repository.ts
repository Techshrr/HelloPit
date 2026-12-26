import type { Pool, PoolClient } from "pg";
import type { SettingsSection } from "@/contracts/settings";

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
