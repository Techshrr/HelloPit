import {
  RevertSettingsFieldsSchema,
  SETTINGS_SECTION_SCHEMAS,
  type AllSettings,
  type SettingsMode,
  type SettingsRevisionRecord,
  type SettingsSection,
} from "@/contracts/settings";
import { AppError } from "@/lib/http/errors";
import { parseIfMatch } from "@/lib/http/security";
import { logger } from "@/lib/logger";
import { cloneValue, getDefaultSection, loadDefaultSettings } from "./defaults";
import {
  applyStricterModerationThresholds,
  buildSettingsDiff,
  projectPublicSiteConfig,
  stripSecretKeys,
  tryParseSectionValue,
  validateSectionValue,
  type PublicSiteConfigDto,
  type SettingsDiffEntry,
} from "./policy";
import type { SettingRow, SiteRepository } from "./repository";

export interface UpdateSectionCommand {
  section: SettingsSection;
  mode: SettingsMode;
  fields: unknown;
  reason: string;
  ifMatchHeader: string | null | undefined;
  actorId: string | null;
  requestId: string;
}

export interface UpdateSectionResult {
  id: string;
  version: number;
  revision: number;
  status: "draft" | "published";
  diffPreview: SettingsDiffEntry[];
}

export class SiteSettingsService {
  constructor(private readonly repo: SiteRepository) {}

  /**
   * 读取某个配置分区的当前生效已发布值。
   * - 若当前已发布值校验失败，自动回退历史中最近一份通过校验的已发布版本
   * - 若全部缺失或无效，回退 `contracts/settings.json` 冻结默认值
   * - 若 `moderation` 分区触发回退，安全阈值与默认基线取较严值
   */
  public async getEffectiveSection<K extends SettingsSection>(
    section: K,
  ): Promise<{
    values: AllSettings[K];
    revision: number;
    version: number;
    state: "default" | "published";
    updatedAt: string | null;
    fallbackFromRevision?: number;
  }> {
    const history = await this.repo.listPublishedHistory(section, 10);
    const defaultValues = cloneValue(getDefaultSection(section)) as AllSettings[K];

    let failedTopRevision: number | undefined;

    for (let i = 0; i < history.length; i++) {
      const row = history[i];
      if (!row) continue;
      const sanitized = stripSecretKeys(row.value);
      const parsed = tryParseSectionValue(section, sanitized);
      if (parsed !== null) {
        let finalValues = parsed;
        if (section === "moderation" && failedTopRevision !== undefined) {
          finalValues = applyStricterModerationThresholds(
            parsed as unknown as AllSettings["moderation"],
            defaultValues as unknown as AllSettings["moderation"],
          ) as unknown as AllSettings[K];
        }
        return {
          values: finalValues,
          revision: row.revision,
          version: row.version,
          state: "published",
          updatedAt: row.updatedAt,
          ...(failedTopRevision !== undefined
            ? { fallbackFromRevision: failedTopRevision }
            : {}),
        };
      }

      if (i === 0) {
        failedTopRevision = row.revision;
      }
      logger.warn("site.settings_validation_fallback", {
        section,
        badRevision: row.revision,
      });
    }

    return {
      values: defaultValues,
      revision: 0,
      version: 0,
      state: "default",
      updatedAt: null,
      ...(failedTopRevision !== undefined
        ? { fallbackFromRevision: failedTopRevision }
        : {}),
    };
  }

  /**
   * 后台分节读取：优先返回最新已发布版（如无则默认），并附带当前与默认/上一版差异摘要。
   */
  public async getSectionForAdmin(
    section: SettingsSection,
  ): Promise<SettingsRevisionRecord> {
    const effective = await this.getEffectiveSection(section);
    const draftRow = await this.repo.findLatestByState(section, "draft");
    const defaultVal = getDefaultSection(section);

    let values: SettingsRevisionRecord["values"] = effective.values;
    let state: SettingsRevisionRecord["state"] = effective.state;
    let version = effective.version;
    let revision = effective.revision;
    let updatedAt = effective.updatedAt;

    if (draftRow && draftRow.revision > effective.revision) {
      const parsedDraft = tryParseSectionValue(section, stripSecretKeys(draftRow.value));
      if (parsedDraft !== null) {
        values = parsedDraft;
        state = "draft";
        version = draftRow.version;
        revision = draftRow.revision;
        updatedAt = draftRow.updatedAt;
      }
    }

    const diffPreview = buildSettingsDiff(defaultVal, values, section);
    return {
      section,
      revision,
      version,
      state,
      values: stripSecretKeys(values),
      updatedAt,
      diffPreview,
      ...(effective.fallbackFromRevision !== undefined
        ? { fallbackFromRevision: effective.fallbackFromRevision }
        : {}),
    };
  }

  /**
   * 公开非敏感配置投影（严禁包含密钥、密码、envelope、token）。
   */
  public async getPublicConfig(): Promise<PublicSiteConfigDto> {
    const sections = Object.keys(SETTINGS_SECTION_SCHEMAS) as SettingsSection[];
    const assembled = cloneValue(loadDefaultSettings()) as AllSettings;
    let maxRevision = 0;

    for (const section of sections) {
      const res = await this.getEffectiveSection(section);
      (assembled as Record<string, unknown>)[section] = res.values;
      if (res.revision > maxRevision) {
        maxRevision = res.revision;
      }
    }

    return projectPublicSiteConfig(assembled, maxRevision);
  }

  /**
   * 写入/保存草稿/发布/回退站点配置：
   * - 强制校验 `If-Match`（缺失 428 PRECONDITION_REQUIRED，不匹配 409 VERSION_CONFLICT）
   * - 严格按分区 Schema 校验输入，拒绝敏感字段写入
   * - 同事务写入 `audit` 与 `outbox`（发布/回退事件：`settings.published`）
   */
  public async updateSection(
    cmd: UpdateSectionCommand,
  ): Promise<UpdateSectionResult> {
    const expectedVersion = parseIfMatch(cmd.ifMatchHeader);

    return this.repo.withTransaction(async (tx) => {
      if (tx.lockSection) {
        await tx.lockSection(cmd.section);
      }
      const currentPublished = await tx.findLatestByState(cmd.section, "published");
      const currentDraft = await tx.findLatestByState(cmd.section, "draft");

      const currentVersion =
        cmd.mode === "draft"
          ? (currentDraft?.version ?? currentPublished?.version ?? 0)
          : (currentPublished?.version ?? 0);

      if (expectedVersion !== currentVersion) {
        throw new AppError("VERSION_CONFLICT", {
          message: "配置已被其他管理员更新，请刷新后重试",
          details: {
            section: cmd.section,
            expectedVersion,
            currentVersion,
          },
        });
      }

      const baselineValues =
        tryParseSectionValue(cmd.section, stripSecretKeys(currentPublished?.value)) ??
        cloneValue(getDefaultSection(cmd.section));

      if (cmd.mode === "revert") {
        const revertReq = RevertSettingsFieldsSchema.safeParse(cmd.fields);
        if (!revertReq.success) {
          throw new AppError("VALIDATION_ERROR", {
            message: "回退操作必须提供目标 revision",
          });
        }
        const targetRow = await tx.findByRevision(
          cmd.section,
          revertReq.data.revision,
        );
        if (!targetRow) {
          throw new AppError("NOT_FOUND", {
            message: "指定的历史配置修订不存在",
          });
        }
        const validatedTarget = validateSectionValue(
          cmd.section,
          stripSecretKeys(targetRow.value),
        );
        if (
          cmd.section === "site" &&
          (validatedTarget as AllSettings["site"]).public === true &&
          tx.assertLegalReadinessForPublic
        ) {
          await tx.assertLegalReadinessForPublic();
        }
        const nextRevision = await tx.getNextRevision(cmd.section);
        await tx.archivePublished(cmd.section);
        if (tx.archiveDrafts) {
          await tx.archiveDrafts(cmd.section);
        }
        const inserted = await tx.insertRevision({
          configKey: cmd.section,
          value: validatedTarget,
          state: "published",
          editorId: cmd.actorId,
          revision: nextRevision,
          version: nextRevision,
        });
        if (cmd.section === "brand" && tx.syncBrandAssetLinks) {
          await tx.syncBrandAssetLinks({
            settingsId: inserted.id,
            values: validatedTarget as AllSettings["brand"],
            actorId: cmd.actorId,
            mode: "revert",
          });
        }

        const diffPreview = buildSettingsDiff(
          baselineValues,
          validatedTarget,
          cmd.section,
        );
        await tx.insertAudit({
          actorId: cmd.actorId,
          action: "settings.revert",
          target: `settings:${cmd.section}`,
          reason: cmd.reason,
          maskedDiff: {
            revertedFromRevision: targetRow.revision,
            revision: inserted.revision,
            changes: diffPreview,
          },
          requestId: cmd.requestId,
          result: "ok",
        });
        await tx.insertOutbox({
          eventKey: `settings.published:${cmd.section}:${inserted.revision}`,
          kind: "settings.published",
          aggregateId: inserted.id,
          revision: inserted.revision,
          payload: {
            section: cmd.section,
            revision: inserted.revision,
            mode: "revert",
            revertedFromRevision: targetRow.revision,
          },
        });

        return {
          id: inserted.id,
          version: inserted.version,
          revision: inserted.revision,
          status: "published",
          diffPreview,
        };
      }

      // draft 或 publish 均先校验完整字段（同时拦截任何隐藏敏感键）
      const validatedValues = validateSectionValue(cmd.section, cmd.fields);
      const diffPreview = buildSettingsDiff(
        baselineValues,
        validatedValues,
        cmd.section,
      );

      if (cmd.mode === "draft") {
        let saved: SettingRow | null;
        if (currentDraft) {
          saved = await tx.updateDraft({
            id: currentDraft.id,
            expectedVersion,
            value: validatedValues,
            editorId: cmd.actorId,
          });
          if (!saved) {
            throw new AppError("VERSION_CONFLICT", {
              message: "草稿已更新，请刷新后重试",
            });
          }
        } else {
          const nextRevision = await tx.getNextRevision(cmd.section);
          saved = await tx.insertRevision({
            configKey: cmd.section,
            value: validatedValues,
            state: "draft",
            editorId: cmd.actorId,
            revision: nextRevision,
            version: nextRevision,
          });
        }
        if (cmd.section === "brand" && tx.syncBrandAssetLinks) {
          await tx.syncBrandAssetLinks({
            settingsId: saved.id,
            values: validatedValues as AllSettings["brand"],
            actorId: cmd.actorId,
            mode: "draft",
          });
        }

        await tx.insertAudit({
          actorId: cmd.actorId,
          action: "settings.draft",
          target: `settings:${cmd.section}`,
          reason: cmd.reason,
          maskedDiff: {
            revision: saved.revision,
            changes: diffPreview,
          },
          requestId: cmd.requestId,
          result: "ok",
        });

        return {
          id: saved.id,
          version: saved.version,
          revision: saved.revision,
          status: "draft",
          diffPreview,
        };
      }

      // mode === "publish"
      if (
        cmd.section === "site" &&
        (validatedValues as AllSettings["site"]).public === true &&
        tx.assertLegalReadinessForPublic
      ) {
        await tx.assertLegalReadinessForPublic();
      }
      const nextRevision = await tx.getNextRevision(cmd.section);
      await tx.archivePublished(cmd.section);
      if (tx.archiveDrafts) {
        await tx.archiveDrafts(cmd.section);
      }
      const published = await tx.insertRevision({
        configKey: cmd.section,
        value: validatedValues,
        state: "published",
        editorId: cmd.actorId,
        revision: nextRevision,
        version: nextRevision,
      });
      if (cmd.section === "brand" && tx.syncBrandAssetLinks) {
        await tx.syncBrandAssetLinks({
          settingsId: published.id,
          values: validatedValues as AllSettings["brand"],
          actorId: cmd.actorId,
          mode: "publish",
        });
      }

      await tx.insertAudit({
        actorId: cmd.actorId,
        action: "settings.publish",
        target: `settings:${cmd.section}`,
        reason: cmd.reason,
        maskedDiff: {
          revision: published.revision,
          changes: diffPreview,
        },
        requestId: cmd.requestId,
        result: "ok",
      });
      await tx.insertOutbox({
        eventKey: `settings.published:${cmd.section}:${published.revision}`,
        kind: "settings.published",
        aggregateId: published.id,
        revision: published.revision,
        payload: {
          section: cmd.section,
          revision: published.revision,
          mode: "publish",
        },
      });

      return {
        id: published.id,
        version: published.version,
        revision: published.revision,
        status: "published",
        diffPreview,
      };
    });
  }
}
