import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools } from "@/db/client";
import { encryptEnvelope } from "@/lib/crypto";
import { clearRuntimeSettingsCache } from "@/modules/community/runtime-settings";
import type { AuthActor } from "@/modules/identity/authorize";
import {
  LocalWorkMediaStorage,
  generateWorkMediaKey,
} from "@/modules/works/media-security";
import { readDerivedWorkMediaAsset } from "@/modules/works/service";
import { createWorkVersion, submitWorkVersion } from "@/modules/works/versions";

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

// 1x1 静态 PNG 最小合法字节，用于派生图读取测试
const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

describe("R5.2.1 PR #1 审查修复集成测试（派生图父级可见性 + topics.locked + authorizeSync）", () => {
  const repoRoot = process.cwd();
  const tag = `r521fix_${crypto.randomBytes(4).toString("hex")}`;
  const guestActor: AuthActor = { id: null, role: "guest" };

  let migrationPool: Pool;
  let tmpMediaRoot = "";
  let storage: LocalWorkMediaStorage;
  let prevFeaturesRow: { id: string; state: string } | null = null;
  let insertedFeaturesSettingsId: string | null = null;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdWorkIds: string[] = [];
  const createdWorkVersionIds: string[] = [];
  const createdMediaAssetIds: string[] = [];

  let categoryId = "";
  let authorActor!: AuthActor;
  let otherUserActor!: AuthActor;
  let modActor!: AuthActor;
  let adminActor!: AuthActor;

  async function createUser(
    suffix: string,
    role: "user" | "moderator" | "admin",
    options: { mfaEnabled?: boolean } = {},
  ): Promise<AuthActor> {
    const username = `${tag}_${suffix}`.slice(0, 24);
    const email = `${tag}_${suffix}@example.invalid`;
    const mfaEnabled = options.mfaEnabled ?? role !== "user";
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status",
          "reputation", "sandbox_until", "password_hash")
       VALUES ($1, $2, $3, $4, $5, 'active', 200, now() - interval '30 days', 'test_hash')
       RETURNING "id"::text`,
      [username, email, email, `R521_${suffix}`, role],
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

  async function createApprovedMediaAsset(params: {
    ownerId: string;
    workId: string | null;
    purpose: "cover" | "step";
  }): Promise<string> {
    const quarantineKey = generateWorkMediaKey("quarantine", "png");
    const derivedKey = generateWorkMediaKey("derived", "png");
    const digest = crypto.createHash("sha256").update(MINIMAL_PNG).digest("hex");

    await storage.putDerived(derivedKey, MINIMAL_PNG);

    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "work_media_assets"
         ("owner_id", "work_id", "purpose", "original_filename", "declared_mime",
          "detected_mime", "quarantine_key", "derived_key", "bytes", "derived_bytes",
          "width", "height", "digest", "derived_digest", "alt",
          "status", "review_state", "blocked_digest")
       VALUES ($1, $2, $3, 'test.png', 'image/png', 'image/png', $4, $5, $6, $6,
               1, 1, $7, $7, '测试图片', 'ready', 'approved', false)
       RETURNING "id"::text`,
      [
        params.ownerId,
        params.workId,
        params.purpose,
        quarantineKey,
        derivedKey,
        String(MINIMAL_PNG.byteLength),
        digest,
      ],
    );
    const id = res.rows[0]!.id;
    createdMediaAssetIds.push(id);
    return id;
  }

  async function createPublishedTopic(title: string): Promise<string> {
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "locked", "published_at")
       VALUES ($1, $2, $3, '测试正文', '<p>测试正文</p>', 'discussion', 'published', false, now())
       RETURNING "id"::text`,
      [categoryId, authorActor.id, title],
    );
    const id = res.rows[0]!.id;
    createdTopicIds.push(id);
    return id;
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(repoRoot);
    if (!process.env.APP_ENCRYPTION_KEY) {
      process.env.APP_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    }
    const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!migrationUrl) throw new Error("缺少数据库环境变量");
    migrationPool = new Pool({ connectionString: migrationUrl, max: 4 });
    migrationPool.on("error", () => {});

    tmpMediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), `openforum-${tag}-`));
    storage = new LocalWorkMediaStorage({
      quarantineDir: path.join(tmpMediaRoot, "quarantine"),
      derivedDir: path.join(tmpMediaRoot, "derived"),
    });

    // 备份并开启作品功能开关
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
    const insFeat = await migrationPool.query<{ id: string }>(
      `INSERT INTO "settings" ("config_key", "revision", "state", "value")
       VALUES ('features', $1, 'published', $2::jsonb)
       RETURNING "id"::text`,
      [
        nextRevision,
        JSON.stringify({
          ...baseFeatures,
          works: true,
          workSubmissions: true,
          workRuntime: true,
          workFeatured: false,
          workSampleGallery: false,
          workImageUpload: false,
        }),
      ],
    );
    insertedFeaturesSettingsId = insFeat.rows[0]!.id;
    clearRuntimeSettingsCache();

    const catRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, 'R5.2.1 PR fix test', 'Code2', '#2563eb', 97, false, 'active')
       RETURNING "id"::text`,
      [`${tag}-cat`.replaceAll("_", "-").slice(0, 40), `R521分类_${tag}`],
    );
    categoryId = catRes.rows[0]!.id;
    createdCategoryIds.push(categoryId);

    authorActor = await createUser("author", "user");
    otherUserActor = await createUser("other", "user");
    modActor = await createUser("mod", "moderator", { mfaEnabled: true });
    adminActor = await createUser("admin", "admin", { mfaEnabled: true });

    await migrationPool.query(
      `INSERT INTO "moderator_scopes"
         ("user_id", "category_id", "permissions", "state", "starts_at", "ends_at",
          "accept_until", "assigned_by", "accepted_at", "reason")
       VALUES
         ($1, $2, '["review","report","lock"]'::jsonb, 'active',
          now() - interval '1 day', now() + interval '30 days', now() + interval '7 days',
          $3, now() - interval '1 day', 'R5.2.1 test scope')`,
      [modActor.id, categoryId, adminActor.id],
    );
  });

  afterAll(async () => {
    try {
      if (createdWorkIds.length > 0) {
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
      }
      if (createdMediaAssetIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "work_media_assets" WHERE "id" = ANY($1::bigint[])`, [
            createdMediaAssetIds,
          ])
          .catch(() => {});
      }
      if (createdWorkIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "works" WHERE "id" = ANY($1::bigint[])`, [createdWorkIds])
          .catch(() => {});
      }
      if (createdTopicIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
      }
      if (createdUserIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "moderator_scopes" WHERE "user_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
      }
      if (createdCategoryIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds])
          .catch(() => {});
      }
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
    } finally {
      clearRuntimeSettingsCache();
      if (tmpMediaRoot) {
        fs.rmSync(tmpMediaRoot, { recursive: true, force: true });
      }
      await closeAllPools().catch(() => {});
      await migrationPool.end().catch(() => {});
    }
  });

  it("P1 · readDerivedWorkMediaAsset 严格校验父级作品/主题/版本公开可见性，并保留作者/管理员私有预览", async () => {
    const topicId = await createPublishedTopic(`派生图可见性测试_${tag}`);
    const wRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "works" ("topic_id", "kind", "display_status", "featured", "revision")
       VALUES ($1, 'tool', 'published', false, 1)
       RETURNING "id"::text`,
      [topicId],
    );
    const workId = wRes.rows[0]!.id;
    createdWorkIds.push(workId);

    const coverAssetId = await createApprovedMediaAsset({
      ownerId: authorActor.id!,
      workId,
      purpose: "cover",
    });
    const stepAssetId = await createApprovedMediaAsset({
      ownerId: authorActor.id!,
      workId,
      purpose: "step",
    });
    const orphanAssetId = await createApprovedMediaAsset({
      ownerId: authorActor.id!,
      workId: null,
      purpose: "cover",
    });

    const vRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "work_versions"
         ("work_id", "label", "tagline", "delivery", "cover_asset_id", "media_asset_ids",
          "review_state", "created_by", "rights_confirmed", "published_at")
       VALUES ($1, 'v1.0', '测试版本', 'intro_only', $2, $3::jsonb,
               'approved', $4, true, now())
       RETURNING "id"::text`,
      [workId, coverAssetId, JSON.stringify([stepAssetId]), authorActor.id],
    );
    const versionId = vRes.rows[0]!.id;
    createdWorkVersionIds.push(versionId);

    await migrationPool.query(
      `UPDATE "works" SET "current_version_id" = $2 WHERE "id" = $1`,
      [workId, versionId],
    );

    // 1) 公开已审版本（cover_asset_id 与 media_asset_ids）匿名可读且 isPublic: true
    const pubCover = await readDerivedWorkMediaAsset({
      assetId: coverAssetId,
      actor: guestActor,
      storage,
    });
    expect(pubCover.isPublic).toBe(true);
    expect(pubCover.mime).toBe("image/png");
    expect(pubCover.buffer.equals(MINIMAL_PNG)).toBe(true);

    const pubStep = await readDerivedWorkMediaAsset({
      assetId: stepAssetId,
      actor: guestActor,
      storage,
    });
    expect(pubStep.isPublic).toBe(true);

    // 2) 隐藏主题（topics.status='hidden'）：匿名与无关普通用户 FORBIDDEN；作者/MFA管理员/辖区版主私有预览 isPublic: false
    await migrationPool.query(`UPDATE "topics" SET "status" = 'hidden' WHERE "id" = $1`, [topicId]);

    await expect(
      readDerivedWorkMediaAsset({ assetId: coverAssetId, actor: guestActor, storage }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      readDerivedWorkMediaAsset({ assetId: stepAssetId, actor: guestActor, storage }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      readDerivedWorkMediaAsset({ assetId: coverAssetId, actor: otherUserActor, storage }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const ownerHiddenPreview = await readDerivedWorkMediaAsset({
      assetId: coverAssetId,
      actor: authorActor,
      storage,
    });
    expect(ownerHiddenPreview.isPublic).toBe(false);

    const adminHiddenPreview = await readDerivedWorkMediaAsset({
      assetId: stepAssetId,
      actor: adminActor,
      storage,
    });
    expect(adminHiddenPreview.isPublic).toBe(false);

    const modHiddenPreview = await readDerivedWorkMediaAsset({
      assetId: coverAssetId,
      actor: modActor,
      storage,
    });
    expect(modHiddenPreview.isPublic).toBe(false);

    // 3) 恢复主题并暂停作品（works.display_status='paused'）：匿名 FORBIDDEN，作者可私有预览
    await migrationPool.query(`UPDATE "topics" SET "status" = 'published' WHERE "id" = $1`, [
      topicId,
    ]);
    await migrationPool.query(`UPDATE "works" SET "display_status" = 'paused' WHERE "id" = $1`, [
      workId,
    ]);

    await expect(
      readDerivedWorkMediaAsset({ assetId: coverAssetId, actor: guestActor, storage }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      readDerivedWorkMediaAsset({ assetId: stepAssetId, actor: guestActor, storage }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const ownerPausedPreview = await readDerivedWorkMediaAsset({
      assetId: coverAssetId,
      actor: authorActor,
      storage,
    });
    expect(ownerPausedPreview.isPublic).toBe(false);

    // 4) 恢复作品并撤销版本（revoked_at=now(), review_state='revoked'）：匿名 FORBIDDEN，作者可私有预览
    await migrationPool.query(`UPDATE "works" SET "display_status" = 'published' WHERE "id" = $1`, [
      workId,
    ]);
    await migrationPool.query(
      `UPDATE "work_versions" SET "review_state" = 'revoked', "revoked_at" = now() WHERE "id" = $1`,
      [versionId],
    );

    await expect(
      readDerivedWorkMediaAsset({ assetId: coverAssetId, actor: guestActor, storage }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      readDerivedWorkMediaAsset({ assetId: stepAssetId, actor: guestActor, storage }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const ownerRevokedPreview = await readDerivedWorkMediaAsset({
      assetId: stepAssetId,
      actor: authorActor,
      storage,
    });
    expect(ownerRevokedPreview.isPublic).toBe(false);

    // 5) 未挂载 work_id IS NULL 的 ready/approved 资产：匿名 FORBIDDEN，作者可私有预览
    await expect(
      readDerivedWorkMediaAsset({ assetId: orphanAssetId, actor: guestActor, storage }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const ownerOrphanPreview = await readDerivedWorkMediaAsset({
      assetId: orphanAssetId,
      actor: authorActor,
      storage,
    });
    expect(ownerOrphanPreview.isPublic).toBe(false);
  });

  it("P2 · topics.locked = true（status='published'）禁止 createWorkVersion 与 submitWorkVersion", async () => {
    const topicId = await createPublishedTopic(`主题锁定测试_${tag}`);
    const wRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "works" ("topic_id", "kind", "display_status", "featured", "revision")
       VALUES ($1, 'tool', 'published', false, 1)
       RETURNING "id"::text`,
      [topicId],
    );
    const workId = wRes.rows[0]!.id;
    createdWorkIds.push(workId);

    const draft = await createWorkVersion({
      workId,
      actor: authorActor,
      input: {
        label: "v1.0",
        tagline: "锁定前草稿",
        changeNote: "初始草稿",
        ask: "欢迎反馈",
        privacyNote: "纯文字展示",
        runtimeNote: "无运行时",
        delivery: "intro_only",
        coverAssetId: null,
        coverAlt: "",
        mediaAssetIds: [],
        feedbackIds: [],
        rightsConfirmed: false,
      },
    });
    createdWorkVersionIds.push(draft.id);

    // 仅置 topics.locked = true，保持 status = 'published'
    await migrationPool.query(
      `UPDATE "topics" SET "locked" = true, "status" = 'published' WHERE "id" = $1`,
      [topicId],
    );

    await expect(
      createWorkVersion({
        workId,
        actor: authorActor,
        input: {
          label: "v1.1",
          tagline: "锁定后创建应失败",
          changeNote: "",
          ask: "",
          privacyNote: "",
          runtimeNote: "",
          delivery: "intro_only",
          coverAssetId: null,
          coverAlt: "",
          mediaAssetIds: [],
          feedbackIds: [],
          rightsConfirmed: false,
        },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      submitWorkVersion({
        versionId: draft.id,
        actor: authorActor,
        rightsConfirmed: true,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("P2 · restricted 与 banned 账号在公开未锁主题上调用 createWorkVersion 与 submitWorkVersion 均被拦截", async () => {
    const topicId = await createPublishedTopic(`受限账号测试_${tag}`);
    const wRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "works" ("topic_id", "kind", "display_status", "featured", "revision")
       VALUES ($1, 'tool', 'published', false, 1)
       RETURNING "id"::text`,
      [topicId],
    );
    const workId = wRes.rows[0]!.id;
    createdWorkIds.push(workId);

    const draft = await createWorkVersion({
      workId,
      actor: authorActor,
      input: {
        label: "v1.0",
        tagline: "正常作者创建草稿",
        changeNote: "初始草稿",
        ask: "欢迎反馈",
        privacyNote: "纯文字展示",
        runtimeNote: "无运行时",
        delivery: "intro_only",
        coverAssetId: null,
        coverAlt: "",
        mediaAssetIds: [],
        feedbackIds: [],
        rightsConfirmed: false,
      },
    });
    createdWorkVersionIds.push(draft.id);

    const restrictedActor: AuthActor = { ...authorActor, status: "restricted" };
    const bannedActor: AuthActor = { ...authorActor, status: "banned" };

    for (const badActor of [restrictedActor, bannedActor]) {
      await expect(
        createWorkVersion({
          workId,
          actor: badActor,
          input: {
            label: `v1.1-${badActor.status}`,
            tagline: "受限状态应被拒绝",
            changeNote: "",
            ask: "",
            privacyNote: "",
            runtimeNote: "",
            delivery: "intro_only",
            coverAssetId: null,
            coverAlt: "",
            mediaAssetIds: [],
            feedbackIds: [],
            rightsConfirmed: false,
          },
        }),
      ).rejects.toMatchObject({ code: "ACCOUNT_RESTRICTED" });

      await expect(
        submitWorkVersion({
          versionId: draft.id,
          actor: badActor,
          rightsConfirmed: true,
        }),
      ).rejects.toMatchObject({ code: "ACCOUNT_RESTRICTED" });
    }
  });
});
