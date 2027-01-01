import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools, getAppPool } from "@/db/client";
import { encryptEnvelope, hashToken } from "@/lib/crypto";
import { isAppError } from "@/lib/http/errors";
import { clearRuntimeSettingsCache } from "@/modules/community/runtime-settings";
import type { AuthActor } from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import {
  claimCase,
  createReport,
  getCaseDetail,
  listModerationQueue,
} from "@/modules/moderation";
import { getModeratorWorkbench } from "@/modules/moderators";
import {
  confirmOutboundContinue,
  ensureWorkVersionOutboundRef,
  issueOutboundChallenge,
  resolveOutboundRefForPage,
} from "@/modules/outbound";
import {
  applyWorkEmergencyControl,
  createWorkDraftForTopic,
  createWorkVersion,
  getWorkDetail,
  patchWorkAdminState,
  reviewWorkVersion,
  submitWorkVersion,
} from "@/modules/works";

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (process.env[key] !== undefined) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

describe("RC.4.2 R5.1 PG 集成测试：作品版本风险举报闭环（06）与版本绑定离站安全闭环（07）", () => {
  const repoRoot = process.cwd();
  const tag = `r51sec_${crypto.randomBytes(4).toString("hex")}`;
  const origin = "https://community.example.org";
  const savedAppUrl = process.env.APP_URL;

  let migrationPool: Pool;
  let prevFeaturesRow: { id: string; state: string } | null = null;
  let insertedFeaturesSettingsId: string | null = null;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdCommentIds: string[] = [];
  const createdWorkIds: string[] = [];
  const createdWorkVersionIds: string[] = [];
  const createdCaseIds: string[] = [];
  const createdOutboundRefs: string[] = [];
  const createdControlDomains: string[] = [];
  const createdBrowserHashes: string[] = [];
  const linkTotalsSnapshot = new Map<string, number>();

  let catAId = "";
  let catBId = "";

  let authorActor!: AuthActor;
  let reporter1Actor!: AuthActor;
  let reporter2Actor!: AuthActor;
  let modAActor!: AuthActor;
  let modBActor!: AuthActor;
  let adminActor!: AuthActor;

  async function createUser(
    suffix: string,
    role: "user" | "moderator" | "admin" | "owner",
    options: { mfaEnabled?: boolean; reputation?: number } = {},
  ): Promise<AuthActor> {
    const username = `${tag}_${suffix}`.slice(0, 24);
    const email = `${tag}_${suffix}@example.invalid`;
    const mfaEnabled = options.mfaEnabled ?? role !== "user";
    const reputation = options.reputation ?? 150;
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status",
          "reputation", "sandbox_until", "password_hash")
       VALUES ($1, $2, $3, $4, $5, 'active', $6, now() - interval '30 days', 'test_hash')
       RETURNING "id"::text`,
      [username, email, email, `测试_${suffix}`, role, reputation],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);
    if (mfaEnabled) {
      const sealedMfa = encryptEnvelope("JBSWY3DPEHPK3PXP", `mfa:${id}`).envelope;
      await migrationPool.query(
        `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
         VALUES ($1, $2, 0, now())`,
        [id, sealedMfa],
      );
    }
    return {
      id,
      role,
      status: "active",
      mfaEnabled,
      recentlyElevated: true,
    };
  }

  async function createCategory(slugSuffix: string, name: string): Promise<string> {
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, 'R5.1 test category', 'Code2', '#2563eb', 95, false, 'active')
       RETURNING "id"::text`,
      [`${tag}-${slugSuffix}`.replaceAll("_", "-").slice(0, 40), name],
    );
    const id = res.rows[0]!.id;
    createdCategoryIds.push(id);
    return id;
  }

  async function createPublishedTopic(params: {
    categoryId: string;
    authorId: string;
    title: string;
    bodyMd?: string;
  }): Promise<string> {
    const bodyMd = params.bodyMd ?? "这是 R5.1 作品安全闭环集成测试主题正文。";
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at")
       VALUES ($1, $2, $3, $4, $5, 'discussion', 'published', now())
       RETURNING "id"::text`,
      [params.categoryId, params.authorId, params.title, bodyMd, `<p>${bodyMd}</p>`],
    );
    const id = res.rows[0]!.id;
    createdTopicIds.push(id);
    return id;
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(repoRoot);
    process.env.APP_URL = origin;
    if (!process.env.APP_ENCRYPTION_KEY) {
      process.env.APP_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    }
    const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!migrationUrl) throw new Error("缺少数据库环境变量");
    migrationPool = new Pool({ connectionString: migrationUrl, max: 4 });
    migrationPool.on("error", () => {});

    // 备份并开启作品相关功能开关
    const fRes = await migrationPool.query<{
      id: string;
      revision: string;
      state: string;
      value: Record<string, unknown>;
    }>(
      `SELECT "id"::text, "revision"::text, "state", "value"
       FROM "settings"
       WHERE "config_key" = 'features' AND "state" = 'published'
       ORDER BY "revision" DESC
       LIMIT 1`,
    );
    const baseFeatures = fRes.rows[0]?.value ?? {};
    const nextRevision = Number(fRes.rows[0]?.revision ?? "0") + 1;
    if (fRes.rows[0]) {
      prevFeaturesRow = { id: fRes.rows[0].id, state: fRes.rows[0].state };
      await migrationPool.query(`UPDATE "settings" SET "state" = 'archived' WHERE "id" = $1`, [
        fRes.rows[0].id,
      ]);
    }

    const enabledFeatures = {
      ...baseFeatures,
      works: true,
      workSubmissions: true,
      workRuntime: true,
      workFeatured: true,
      workSampleGallery: true,
      workImageUpload: false,
    };
    const insFeat = await migrationPool.query<{ id: string }>(
      `INSERT INTO "settings" ("config_key", "revision", "state", "value")
       VALUES ('features', $1, 'published', $2::jsonb)
       RETURNING "id"::text`,
      [nextRevision, JSON.stringify(enabledFeatures)],
    );
    insertedFeaturesSettingsId = insFeat.rows[0]!.id;
    clearRuntimeSettingsCache();

    // 快照 link_totals 便于 afterAll 恢复
    const ltSnap = await migrationPool.query<{ day: string; decision: string; total: number }>(
      `SELECT "day"::text AS "day", "decision", "total" FROM "link_totals"`,
    );
    for (const row of ltSnap.rows) {
      linkTotalsSnapshot.set(`${row.day}|${row.decision}`, row.total);
    }

    catAId = await createCategory("cata", `作品测试区A_${tag}`);
    catBId = await createCategory("catb", `作品测试区B_${tag}`);

    authorActor = await createUser("auth", "user");
    reporter1Actor = await createUser("rep1", "user");
    reporter2Actor = await createUser("rep2", "user");
    modAActor = await createUser("moda", "moderator", { mfaEnabled: true });
    modBActor = await createUser("modb", "moderator", { mfaEnabled: true });
    adminActor = await createUser("adm", "admin", { mfaEnabled: true });

    // 为 modA 分配 catA 任期，为 modB 分配 catB 任期
    await migrationPool.query(
      `INSERT INTO "moderator_scopes"
         ("user_id", "category_id", "permissions", "state", "starts_at", "ends_at",
          "accept_until", "assigned_by", "accepted_at", "reason")
       VALUES
         ($1, $2, '["review","report","lock"]'::jsonb, 'active', now() - interval '1 day', now() + interval '30 days', now() + interval '7 days', $5, now() - interval '1 day', 'R5.1 test scope A'),
         ($3, $4, '["review","report","lock"]'::jsonb, 'active', now() - interval '1 day', now() + interval '30 days', now() + interval '7 days', $5, now() - interval '1 day', 'R5.1 test scope B')`,
      [modAActor.id, catAId, modBActor.id, catBId, adminActor.id],
    );
  });

  afterAll(async () => {
    process.env.APP_URL = savedAppUrl;
    if (migrationPool) {
      try {
        if (insertedFeaturesSettingsId) {
          await migrationPool
            .query(`DELETE FROM "settings" WHERE "id" = $1`, [insertedFeaturesSettingsId])
            .catch(() => {});
        }
        if (prevFeaturesRow) {
          await migrationPool
            .query(`UPDATE "settings" SET "state" = $2 WHERE "id" = $1`, [
              prevFeaturesRow.id,
              prevFeaturesRow.state,
            ])
            .catch(() => {});
        }
        clearRuntimeSettingsCache();

        if (createdControlDomains.length > 0) {
          await migrationPool
            .query(
              `DELETE FROM "work_module_controls" WHERE "scope" = 'domain' AND "target_key" = ANY($1::text[])`,
              [createdControlDomains],
            )
            .catch(() => {});
        }

        if (createdBrowserHashes.length > 0) {
          await migrationPool
            .query(`DELETE FROM "auth_challenges" WHERE "browser_hash" = ANY($1::text[])`, [
              createdBrowserHashes,
            ])
            .catch(() => {});
        }

        if (createdOutboundRefs.length > 0) {
          await migrationPool
            .query(`DELETE FROM "outbound_links" WHERE "ref" = ANY($1::text[])`, [
              createdOutboundRefs,
            ])
            .catch(() => {});
        }
        if (createdWorkVersionIds.length > 0) {
          await migrationPool
            .query(
              `DELETE FROM "outbound_links" WHERE "source_type" = 'work_version' AND "source_id" = ANY($1::bigint[])`,
              [createdWorkVersionIds],
            )
            .catch(() => {});
        }
        if (createdTopicIds.length > 0) {
          await migrationPool
            .query(
              `DELETE FROM "outbound_links" WHERE "source_type" = 'topic' AND "source_id" = ANY($1::bigint[])`,
              [createdTopicIds],
            )
            .catch(() => {});
        }

        // 清理案件与举报（含由 work_version 产生的案件）
        const allCaseIds = new Set(createdCaseIds);
        if (createdWorkVersionIds.length > 0) {
          const cRes = await migrationPool
            .query<{ id: string }>(
              `SELECT "id"::text FROM "cases" WHERE "kind" = 'report_work_version' AND "resource_id" = ANY($1::bigint[])`,
              [createdWorkVersionIds],
            )
            .catch(() => ({ rows: [] as { id: string }[] }));
          for (const r of cRes.rows) allCaseIds.add(r.id);
        }
        const caseIdArr = Array.from(allCaseIds);
        if (caseIdArr.length > 0) {
          await migrationPool
            .query(`DELETE FROM "reports" WHERE "case_id" = ANY($1::bigint[])`, [caseIdArr])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "rulings" WHERE "case_id" = ANY($1::bigint[])`, [caseIdArr])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "appeals" WHERE "case_id" = ANY($1::bigint[])`, [caseIdArr])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "cases" WHERE "id" = ANY($1::bigint[])`, [caseIdArr])
            .catch(() => {});
        }

        if (createdWorkIds.length > 0) {
          await migrationPool
            .query(`DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::text[])`, [createdWorkIds])
            .catch(() => {});
          await migrationPool
            .query(`UPDATE "works" SET "current_version_id" = NULL WHERE "id" = ANY($1::bigint[])`, [
              createdWorkIds,
            ])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "work_versions" WHERE "work_id" = ANY($1::bigint[])`, [
              createdWorkIds,
            ])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "works" WHERE "id" = ANY($1::bigint[])`, [createdWorkIds])
            .catch(() => {});
        }

        if (createdCommentIds.length > 0) {
          await migrationPool
            .query(`DELETE FROM "comments" WHERE "id" = ANY($1::bigint[])`, [createdCommentIds])
            .catch(() => {});
        }

        if (createdTopicIds.length > 0) {
          await migrationPool
            .query(`DELETE FROM "comments" WHERE "topic_id" = ANY($1::bigint[])`, [
              createdTopicIds,
            ])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds])
            .catch(() => {});
        }

        if (createdUserIds.length > 0) {
          await migrationPool
            .query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [
              createdUserIds,
            ])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "moderator_scopes" WHERE "user_id" = ANY($1::bigint[])`, [
              createdUserIds,
            ])
            .catch(() => {});
          await migrationPool
            .query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds])
            .catch(() => {});
        }

        if (createdCategoryIds.length > 0) {
          await migrationPool
            .query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [
              createdCategoryIds,
            ])
            .catch(() => {});
        }

        // 恢复 link_totals
        const ltNow = await migrationPool
          .query<{ day: string; decision: string; total: number }>(
            `SELECT "day"::text AS "day", "decision", "total" FROM "link_totals"`,
          )
          .catch(() => ({ rows: [] as { day: string; decision: string; total: number }[] }));
        for (const row of ltNow.rows) {
          const key = `${row.day}|${row.decision}`;
          const prev = linkTotalsSnapshot.get(key);
          if (prev === undefined) {
            await migrationPool
              .query(`DELETE FROM "link_totals" WHERE "day" = $1::date AND "decision" = $2`, [
                row.day,
                row.decision,
              ])
              .catch(() => {});
          } else if (prev !== row.total) {
            await migrationPool
              .query(
                `UPDATE "link_totals" SET "total" = $3 WHERE "day" = $1::date AND "decision" = $2`,
                [row.day, row.decision, prev],
              )
              .catch(() => {});
          }
        }
      } finally {
        await migrationPool.end().catch(() => {});
        await closeAllPools().catch(() => {});
      }
    }
  });

  it("06 · 历史版本举报严格绑定旧 version.id（不落到最新版）、防自报、防重复、辖区隔离、回避与停用保留讨论/举报记录", async () => {
    const topicId = await createPublishedTopic({
      categoryId: catAId,
      authorId: authorActor.id!,
      title: `作品举报测试_${tag}`,
    });

    // 1) 创建作品与 v1.0 并发布
    const appPool = getAppPool();
    const draftV1 = await createWorkDraftForTopic(appPool, {
      topicId,
      actorId: authorActor.id!,
      draft: {
        kind: "simulator",
        label: "v1.0",
        tagline: "初始版本演示",
        changeNote: "首个发布版本",
        ask: "请测试参数边界",
        privacyNote: "仅本地运行",
        runtimeNote: "纯本地受控模块",
        delivery: "local_module",
        moduleKey: "tide-lab",
        manifest: { moduleKey: "tide-lab", schemaVersion: 1, defaultFreq: 2, defaultPhase: 45 },
        coverAlt: "",
        mediaAssetIds: [],
        rightsConfirmed: true,
      },
      appUrl: origin,
    });
    createdWorkIds.push(draftV1.workId);
    createdWorkVersionIds.push(draftV1.versionId);

    await submitWorkVersion({
      versionId: draftV1.versionId,
      actor: authorActor,
      rightsConfirmed: true,
      appUrl: origin,
    });
    await reviewWorkVersion({
      versionId: draftV1.versionId,
      actor: adminActor,
      action: "approve",
      reason: "测试通过 v1.0 发布",
      requestId: `${tag}-ap-v1`,
      appUrl: origin,
    });

    // 2) 创建 v2.0 并发布，使 works.current_version_id 指向 v2.0
    const v2 = await createWorkVersion({
      workId: draftV1.workId,
      actor: authorActor,
      input: {
        label: "v2.0",
        tagline: "升级版本演示",
        changeNote: "优化波形参数",
        ask: "欢迎体验新版",
        privacyNote: "仅本地运行",
        runtimeNote: "纯本地受控模块",
        delivery: "local_module",
        moduleKey: "tide-lab",
        manifest: { moduleKey: "tide-lab", schemaVersion: 1, defaultFreq: 4, defaultPhase: 90 },
        coverAssetId: null,
        coverAlt: "",
        mediaAssetIds: [],
        feedbackIds: [],
        rightsConfirmed: true,
      },
      appUrl: origin,
    });
    createdWorkVersionIds.push(v2.id);

    await submitWorkVersion({
      versionId: v2.id,
      actor: authorActor,
      rightsConfirmed: true,
      appUrl: origin,
    });
    await reviewWorkVersion({
      versionId: v2.id,
      actor: adminActor,
      action: "approve",
      reason: "测试通过 v2.0 发布",
      requestId: `${tag}-ap-v2`,
      appUrl: origin,
    });

    // 插入一条正常讨论评论
    const cmRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "body_md", "body_html", "floor", "status", "published_at")
       VALUES ($1, $2, '这个演示思路很清晰', '<p>这个演示思路很清晰</p>', 1, 'published', now())
       RETURNING "id"::text`,
      [topicId, reporter2Actor.id!],
    );
    const commentId = cmRes.rows[0]!.id;
    createdCommentIds.push(commentId);

    // 3) 严禁自报
    let selfReportErr: unknown = null;
    try {
      await createReport({
        actor: authorActor,
        targetType: "work_version",
        targetId: draftV1.versionId,
        reason: "other",
        detail: "作者尝试自报",
        requestId: `${tag}-self`,
      });
    } catch (err) {
      selfReportErr = err;
    }
    expect(isAppError(selfReportErr)).toBe(true);
    if (isAppError(selfReportErr)) {
      expect(selfReportErr.code).toBe("FORBIDDEN");
    }

    // 4) 举报历史版本 v1.0：必须严格绑定 draftV1.versionId，绝不落到最新版 v2.id
    const repV1 = await createReport({
      actor: reporter1Actor,
      targetType: "work_version",
      targetId: draftV1.versionId,
      reason: "sensitive",
      detail: "v1.0 存在风险内容",
      requestId: `${tag}-rep-v1-1`,
    });
    createdCaseIds.push(repV1.caseId);
    expect(repV1.duplicate).toBe(false);

    // 验证 DB 案件绑定关系
    const caseRowRes = await migrationPool.query<{
      kind: string;
      resource_id: string;
      category_id: string | null;
    }>(`SELECT "kind", "resource_id"::text, "category_id"::text FROM "cases" WHERE "id" = $1`, [
      repV1.caseId,
    ]);
    expect(caseRowRes.rows[0]).toEqual({
      kind: "report_work_version",
      resource_id: draftV1.versionId,
      category_id: catAId,
    });
    expect(caseRowRes.rows[0]?.resource_id).not.toBe(v2.id);
    // 注：全新空库下 works.id 与 work_versions.id 各自从 1 自增可能相等，须由 kind='report_work_version' + resource_id=draftV1.versionId 保证绑定版本而非作品

    // 5) 同一用户重复举报同版本幂等返回 duplicate: true 与同一 caseId
    const repV1Dup = await createReport({
      actor: reporter1Actor,
      targetType: "work_version",
      targetId: draftV1.versionId,
      reason: "sensitive",
      detail: "再次提交",
      requestId: `${tag}-rep-v1-dup`,
    });
    expect(repV1Dup.duplicate).toBe(true);
    expect(repV1Dup.caseId).toBe(repV1.caseId);

    // 6) 另一用户举报同一历史版本归并到同案件；举报 v2.0 产生独立案件
    const repV1Other = await createReport({
      actor: reporter2Actor,
      targetType: "work_version",
      targetId: draftV1.versionId,
      reason: "other",
      detail: "补充风险说明",
      requestId: `${tag}-rep-v1-2`,
    });
    expect(repV1Other.duplicate).toBe(false);
    expect(repV1Other.caseId).toBe(repV1.caseId);

    const repV2ByModA = await createReport({
      actor: modAActor,
      targetType: "work_version",
      targetId: v2.id,
      reason: "other",
      detail: "测试举报者回避",
      requestId: `${tag}-rep-v2-moda`,
    });
    createdCaseIds.push(repV2ByModA.caseId);
    expect(repV2ByModA.caseId).not.toBe(repV1.caseId);

    // 7) 辖区版主可见性隔离 + 详情透出版本标签与直达字段
    const queueModA = await listModerationQueue({ actor: modAActor, status: "open" });
    const foundInModA = queueModA.items.find((item) => item.id === repV1.caseId);
    expect(foundInModA).toBeDefined();
    expect(foundInModA?.kind).toBe("report_work_version");
    expect(foundInModA?.workVersionLabel).toBe("v1.0");
    expect(foundInModA?.workId).toBe(draftV1.workId);
    expect(foundInModA?.topicId).toBe(topicId);

    const wbModA = await getModeratorWorkbench({ actor: modAActor, tab: "reports" });
    const foundWbA = wbModA.items.find((item) => item.id === repV1.caseId);
    expect(foundWbA).toBeDefined();
    expect(foundWbA?.kindLabel).toBe("作品版本风险");

    const queueModB = await listModerationQueue({ actor: modBActor, status: "open" });
    expect(queueModB.items.some((item) => item.id === repV1.caseId)).toBe(false);

    const wbModB = await getModeratorWorkbench({ actor: modBActor, tab: "reports" });
    expect(wbModB.items.some((item) => item.id === repV1.caseId)).toBe(false);

    let modBDetailErr: unknown = null;
    try {
      await getCaseDetail({ actor: modBActor, caseId: repV1.caseId });
    } catch (err) {
      modBDetailErr = err;
    }
    expect(isAppError(modBDetailErr)).toBe(true);
    if (isAppError(modBDetailErr)) {
      expect(modBDetailErr.code).toBe("NOT_FOUND");
    }

    // 8) 利益冲突回避：modA 亲自举报了 v2.0，因此查 v2.0 案件必须触发 needsRecusal 且禁止 claim
    const v2DetailForModA = await getCaseDetail({ actor: modAActor, caseId: repV2ByModA.caseId });
    expect(v2DetailForModA.targetType).toBe("work_version");
    expect(v2DetailForModA.workVersionLabel).toBe("v2.0");
    expect(v2DetailForModA.workId).toBe(draftV1.workId);
    expect(v2DetailForModA.topicId).toBe(topicId);
    expect(v2DetailForModA.needsRecusal).toBe(true);

    let recusalErr: unknown = null;
    try {
      await claimCase({ actor: modAActor, caseId: repV2ByModA.caseId, requestId: `${tag}-claim-recusal` });
    } catch (err) {
      recusalErr = err;
    }
    expect(isAppError(recusalErr)).toBe(true);
    if (isAppError(recusalErr)) {
      expect(recusalErr.code).toBe("RECUSAL_REQUIRED");
    }

    // 9) 管理员停用作品后，原正常讨论（主题+评论）与举报记录均完整保留
    await patchWorkAdminState({
      workId: draftV1.workId,
      actor: adminActor,
      requestId: `${tag}-disable-work`,
      displayStatus: "disabled",
      disabledReason: "核查风险暂时停用作品运行",
    });

    const topicAfter = await migrationPool.query<{ status: string }>(
      `SELECT "status" FROM "topics" WHERE "id" = $1`,
      [topicId],
    );
    const commentAfter = await migrationPool.query<{ status: string }>(
      `SELECT "status" FROM "comments" WHERE "id" = $1`,
      [commentId],
    );
    expect(topicAfter.rows[0]?.status).toBe("published");
    expect(commentAfter.rows[0]?.status).toBe("published");

    const caseDetailAfterDisable = await getCaseDetail({ actor: adminActor, caseId: repV1.caseId });
    expect(caseDetailAfterDisable.id).toBe(repV1.caseId);
    expect(caseDetailAfterDisable.resourceId).toBe(draftV1.versionId);
    expect(caseDetailAfterDisable.workVersionLabel).toBe("v1.0");
    expect(caseDetailAfterDisable.reportSummary.totalCount).toBe(2);
  });

  it("07 · 作品版本绑定离站安全闭环（正常放行/中途停用/域名停用/7天过期/版本撤销/依赖异常fail-closed/恢复/普通外链零退化）", async () => {
    const t0 = new Date("2026-06-01T00:00:00.000Z");
    const targetDomain = `ext-${tag.replaceAll("_", "-")}.example.net`;
    const targetUrl = `https://${targetDomain}/launch?mode=demo#frag`;
    const changedUrl = `https://changed-${tag.replaceAll("_", "-")}.example.net/v2`;
    createdControlDomains.push(targetDomain);

    const browserHash = hashToken(`r51-browser:${tag}`);
    createdBrowserHashes.push(browserHash);

    const workTopicId = await createPublishedTopic({
      categoryId: catAId,
      authorId: authorActor.id!,
      title: `外链作品测试_${tag}`,
    });

    const appPool = getAppPool();
    const draft = await createWorkDraftForTopic(appPool, {
      topicId: workTopicId,
      actorId: authorActor.id!,
      draft: {
        kind: "tool",
        label: "v1.0",
        tagline: "外部工具作品",
        changeNote: "首次发布",
        ask: "欢迎反馈体验",
        privacyNote: "将离开本站访问外部工具",
        runtimeNote: "独立外部网站",
        delivery: "external_web",
        externalUrl: targetUrl,
        externalRequiresLogin: false,
        coverAlt: "",
        mediaAssetIds: [],
        rightsConfirmed: true,
      },
      appUrl: origin,
      now: t0,
    });
    createdWorkIds.push(draft.workId);
    createdWorkVersionIds.push(draft.versionId);

    await submitWorkVersion({
      versionId: draft.versionId,
      actor: authorActor,
      rightsConfirmed: true,
      appUrl: origin,
      now: t0,
    });
    await reviewWorkVersion({
      versionId: draft.versionId,
      actor: adminActor,
      action: "approve",
      reason: "外链作品审核通过",
      requestId: `${tag}-ap-ext`,
      appUrl: origin,
      now: t0,
    });

    // 1) getWorkDetail 生成并幂等复用版本绑定 externalJumpRef
    const detail1 = await getWorkDetail({
      workId: draft.workId,
      actor: reporter1Actor,
      appUrl: origin,
      now: t0,
    });
    const ref1 = detail1.activeVersion?.externalJumpRef ?? null;
    expect(ref1).toBeTruthy();
    createdOutboundRefs.push(ref1!);

    const detail2 = await getWorkDetail({
      workId: draft.workId,
      actor: reporter1Actor,
      appUrl: origin,
      now: t0,
    });
    expect(detail2.activeVersion?.externalJumpRef).toBe(ref1);

    // 2) resolveOutboundRefForPage 正常放行且附带 workNotice
    const pageOk = await resolveOutboundRefForPage({
      ref: ref1!,
      origin,
      now: t0,
      recordStat: false,
    });
    expect(pageOk.status).toBe("ready");
    expect(pageOk.backHref).toBe(`/t/${workTopicId}`);
    expect(pageOk.backLabel).toBe("返回原帖");
    expect(pageOk.workNotice).toBe(
      "该链接来自作品版本，本站未进行外部信誉检测。离开本站后目标内容可能变化，请自行判断风险。",
    );
    expect(pageOk.classification?.hostAscii).toBe(targetDomain);

    const chOk = await issueOutboundChallenge({
      ref: ref1!,
      browserHash,
      policyRevision: pageOk.policyRevision ?? 0,
      urlDigest: pageOk.urlDigest!,
      now: t0,
    });
    const contOk = await confirmOutboundContinue({
      ref: ref1!,
      challenge: chOk,
      browserHash,
      origin,
      now: t0,
    });
    expect(contOk.ok).toBe(true);
    if (contOk.ok) {
      expect(contOk.redirectUrl).toBe(targetUrl);
    }

    // 3) 目标 URL 变更时撤回旧 ref 并签发新 ref；旧 ref 拒绝访问且不泄旧主机
    const changed = await ensureWorkVersionOutboundRef({
      versionId: draft.versionId,
      rawUrl: changedUrl,
      origin,
      now: t0,
    });
    createdOutboundRefs.push(changed.ref);
    expect(changed.ref).not.toBe(ref1);

    const oldRefResolved = await resolveOutboundRefForPage({
      ref: ref1!,
      origin,
      now: t0,
      recordStat: false,
    });
    expect(oldRefResolved.status).toBe("unavailable");
    expect(oldRefResolved.classification).toBeUndefined();

    // 切回原目标 URL，获取当前有效 ref
    const restored = await ensureWorkVersionOutboundRef({
      versionId: draft.versionId,
      rawUrl: targetUrl,
      origin,
      now: t0,
    });
    const activeRef = restored.ref;
    createdOutboundRefs.push(activeRef);

    // 4) 打开确认页后中途「停用作品」-> 拒绝确认且绝不重定向，恢复后重新可跳
    const pageBeforeDisable = await resolveOutboundRefForPage({
      ref: activeRef,
      origin,
      now: t0,
      recordStat: false,
    });
    expect(pageBeforeDisable.status).toBe("ready");
    const chMidDisable = await issueOutboundChallenge({
      ref: activeRef,
      browserHash,
      policyRevision: pageBeforeDisable.policyRevision ?? 0,
      urlDigest: pageBeforeDisable.urlDigest!,
      now: t0,
    });

    await patchWorkAdminState({
      workId: draft.workId,
      actor: adminActor,
      requestId: `${tag}-mid-disable`,
      displayStatus: "disabled",
      disabledReason: "中途发现风险立即停用作品",
      now: t0,
    });

    const pageWhileDisabled = await resolveOutboundRefForPage({
      ref: activeRef,
      origin,
      now: t0,
      recordStat: false,
    });
    expect(pageWhileDisabled.status).toBe("unavailable");
    expect(pageWhileDisabled.classification).toBeUndefined();
    expect(pageWhileDisabled.sourceUnavailableMessage).toContain("暂停");

    const contMidDisable = await confirmOutboundContinue({
      ref: activeRef,
      challenge: chMidDisable,
      browserHash,
      origin,
      now: t0,
    });
    expect(contMidDisable.ok).toBe(false);
    if (!contMidDisable.ok) {
      expect([404, 409, 410]).toContain(contMidDisable.status);
    }

    // 恢复作品发布
    await patchWorkAdminState({
      workId: draft.workId,
      actor: adminActor,
      requestId: `${tag}-mid-restore`,
      displayStatus: "published",
      now: t0,
    });
    const pageAfterRestore = await resolveOutboundRefForPage({
      ref: activeRef,
      origin,
      now: t0,
      recordStat: false,
    });
    expect(pageAfterRestore.status).toBe("ready");

    // 5) 打开确认页后中途「域名停用」-> 拒绝确认且 getWorkDetail 返回 null，恢复域名后重新可跳
    const chMidDomain = await issueOutboundChallenge({
      ref: activeRef,
      browserHash,
      policyRevision: pageAfterRestore.policyRevision ?? 0,
      urlDigest: pageAfterRestore.urlDigest!,
      now: t0,
    });

    await applyWorkEmergencyControl({
      actor: adminActor,
      scope: "domain",
      targetKey: targetDomain,
      enabled: false,
      reason: "应急停用外部测试域名",
      requestId: `${tag}-dom-off`,
      now: t0,
    });

    const detailDomDisabled = await getWorkDetail({
      workId: draft.workId,
      actor: reporter1Actor,
      appUrl: origin,
      now: t0,
    });
    expect(detailDomDisabled.activeVersion?.externalJumpRef).toBeNull();

    const pageDomDisabled = await resolveOutboundRefForPage({
      ref: activeRef,
      origin,
      now: t0,
      recordStat: false,
    });
    expect(pageDomDisabled.status).toBe("unavailable");
    expect(pageDomDisabled.classification).toBeUndefined();
    expect(pageDomDisabled.sourceUnavailableMessage).toContain("停用");

    const contMidDomain = await confirmOutboundContinue({
      ref: activeRef,
      challenge: chMidDomain,
      browserHash,
      origin,
      now: t0,
    });
    expect(contMidDomain.ok).toBe(false);
    if (!contMidDomain.ok) {
      expect([404, 409, 410]).toContain(contMidDomain.status);
    }

    // 恢复域名
    await applyWorkEmergencyControl({
      actor: adminActor,
      scope: "domain",
      targetKey: targetDomain,
      enabled: true,
      reason: "复核完成恢复域名",
      requestId: `${tag}-dom-on`,
      now: t0,
    });
    const pageDomRestored = await resolveOutboundRefForPage({
      ref: activeRef,
      origin,
      now: t0,
      recordStat: false,
    });
    expect(pageDomRestored.status).toBe("ready");

    // 6) 7 天过期前放行，跨过 7 天后确认页与中途确认均拒绝；续期后恢复可跳
    const tBeforeExpiry = new Date(t0.getTime() + 7 * 24 * 3600_000 - 60_000);
    const tAfterExpiry = new Date(t0.getTime() + 7 * 24 * 3600_000 + 1_000);

    const pageBeforeExp = await resolveOutboundRefForPage({
      ref: activeRef,
      origin,
      now: tBeforeExpiry,
      recordStat: false,
    });
    expect(pageBeforeExp.status).toBe("ready");

    const chBeforeExp = await issueOutboundChallenge({
      ref: activeRef,
      browserHash,
      policyRevision: pageBeforeExp.policyRevision ?? 0,
      urlDigest: pageBeforeExp.urlDigest!,
      now: tBeforeExpiry,
    });

    const pageAfterExp = await resolveOutboundRefForPage({
      ref: activeRef,
      origin,
      now: tAfterExpiry,
      recordStat: false,
    });
    expect(pageAfterExp.status).toBe("unavailable");
    expect(pageAfterExp.classification).toBeUndefined();
    expect(pageAfterExp.sourceUnavailableMessage).toContain("7 天");

    const contAfterExp = await confirmOutboundContinue({
      ref: activeRef,
      challenge: chBeforeExp,
      browserHash,
      origin,
      now: tAfterExpiry,
    });
    expect(contAfterExp.ok).toBe(false);
    if (!contAfterExp.ok) {
      expect([404, 409, 410]).toContain(contAfterExp.status);
    }

    // 续期 7 天后恢复可跳
    await migrationPool.query(
      `UPDATE "work_versions"
       SET "external_verified_at" = $2, "external_expires_at" = $3
       WHERE "id" = $1`,
      [draft.versionId, tAfterExpiry, new Date(tAfterExpiry.getTime() + 7 * 24 * 3600_000)],
    );
    const pageRenewed = await resolveOutboundRefForPage({
      ref: activeRef,
      origin,
      now: tAfterExpiry,
      recordStat: false,
    });
    expect(pageRenewed.status).toBe("ready");
    const chRenewed = await issueOutboundChallenge({
      ref: activeRef,
      browserHash,
      policyRevision: pageRenewed.policyRevision ?? 0,
      urlDigest: pageRenewed.urlDigest!,
      now: tAfterExpiry,
    });
    const contRenewed = await confirmOutboundContinue({
      ref: activeRef,
      challenge: chRenewed,
      browserHash,
      origin,
      now: tAfterExpiry,
    });
    expect(contRenewed.ok).toBe(true);

    // 7) 依赖异常 fail-closed：策略/状态查询抛错时返回 policy_unavailable，绝不放行
    const realRowRes = await migrationPool.query(
      `SELECT "id"::text, "ref", "source_type", "source_id"::text, "source_version"::text,
              "sealed_url", "host_ascii", "expires_at", "state"
       FROM "outbound_links" WHERE "ref" = $1 LIMIT 1`,
      [activeRef],
    );
    let queryCount = 0;
    const failingDb = {
      async query(text: string, values?: unknown[]) {
        queryCount += 1;
        if (queryCount === 1 && text.includes(`FROM "outbound_links"`)) {
          return { rows: realRowRes.rows };
        }
        throw new Error(`simulated dependency outage: ${String(values?.length ?? 0)}`);
      },
    } as unknown as DbQueryable;
    const failClosedRes = await resolveOutboundRefForPage({
      ref: activeRef,
      origin,
      db: failingDb,
      now: tAfterExpiry,
      recordStat: false,
    });
    expect(failClosedRes.status).toBe("policy_unavailable");
    expect(failClosedRes.classification).toBeUndefined();

    // 8) 打开确认页后中途「版本撤销」-> 拒绝确认且绝不重定向
    const chMidRevoke = await issueOutboundChallenge({
      ref: activeRef,
      browserHash,
      policyRevision: pageRenewed.policyRevision ?? 0,
      urlDigest: pageRenewed.urlDigest!,
      now: tAfterExpiry,
    });
    await reviewWorkVersion({
      versionId: draft.versionId,
      actor: adminActor,
      action: "revoke",
      reason: "核实后撤销该外部作品版本",
      requestId: `${tag}-revoke-ext`,
      appUrl: origin,
      now: tAfterExpiry,
    });

    const pageRevoked = await resolveOutboundRefForPage({
      ref: activeRef,
      origin,
      now: tAfterExpiry,
      recordStat: false,
    });
    expect(pageRevoked.status).toBe("unavailable");
    expect(pageRevoked.classification).toBeUndefined();

    const contMidRevoke = await confirmOutboundContinue({
      ref: activeRef,
      challenge: chMidRevoke,
      browserHash,
      origin,
      now: tAfterExpiry,
    });
    expect(contMidRevoke.ok).toBe(false);
    if (!contMidRevoke.ok) {
      expect([404, 409, 410]).toContain(contMidRevoke.status);
    }

    // 9) 普通帖外链原流程零退化（不含 workNotice，正常确认放行）
    const plainTopicId = await createPublishedTopic({
      categoryId: catAId,
      authorId: authorActor.id!,
      title: `普通外链回归测试_${tag}`,
    });
    const plainRef = crypto.randomBytes(24).toString("base64url");
    const plainTarget = "https://docs.example.net/guide";
    const plainSealed = encryptEnvelope(plainTarget, `outbound_link:${plainRef}`).envelope;
    createdOutboundRefs.push(plainRef);
    await migrationPool.query(
      `INSERT INTO "outbound_links"
         ("ref", "source_type", "source_id", "source_version", "sealed_url", "host_ascii", "expires_at", "state")
       VALUES ($1, 'topic', $2, 1, $3, 'docs.example.net', NULL, 'active')`,
      [plainRef, plainTopicId, plainSealed],
    );
    await migrationPool.query(
      `UPDATE "topics" SET "body_html" = $2 WHERE "id" = $1`,
      [plainTopicId, `<p><a href="/jump/${plainRef}">docs</a></p>`],
    );

    const plainResolved = await resolveOutboundRefForPage({
      ref: plainRef,
      origin,
      now: t0,
      recordStat: false,
    });
    expect(plainResolved.status).toBe("ready");
    expect(plainResolved.workNotice).toBeUndefined();
    expect(plainResolved.backHref).toBe(`/t/${plainTopicId}`);

    const plainCh = await issueOutboundChallenge({
      ref: plainRef,
      browserHash,
      policyRevision: plainResolved.policyRevision ?? 0,
      urlDigest: plainResolved.urlDigest!,
      now: t0,
    });
    const plainCont = await confirmOutboundContinue({
      ref: plainRef,
      challenge: plainCh,
      browserHash,
      origin,
      now: t0,
    });
    expect(plainCont.ok).toBe(true);
    if (plainCont.ok) {
      expect(plainCont.redirectUrl).toBe(plainTarget);
    }
  });
});
