import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeAndReadAsset,
  LocalStorageAdapter,
  uploadImageAsset,
} from "@/modules/media";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";
import { getDefaultSection } from "@/modules/site/defaults";
import { AppError } from "@/lib/http/errors";

const VALID_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGOQ9btBEmIY1TCqYfhqAAD880MQ0o5BrQAAAABJRU5ErkJggg==",
  "base64",
);

function loadDotEnvIfPresent(): void {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (process.env[key] !== undefined) continue;
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

describe("RC.3 §2.1 品牌素材 asset_links 绑定、隔离与跨管理员回退集成测试", () => {
  const runId = crypto.randomBytes(4).toString("hex");
  let pool: Pool;
  let storageDir = "";
  let storage: LocalStorageAdapter;
  let service: SiteSettingsService;

  let admin1Id = "";
  let admin2Id = "";
  let memberId = "";
  let savedBrandRows: Array<{
    id: string;
    value: unknown;
    state: string;
    editor_id: string | null;
    revision: number;
    version: number;
  }> = [];

  const createdUserIds: string[] = [];
  const createdAssetIds: string[] = [];
  const createdSettingsIds: string[] = [];

  beforeAll(async () => {
    loadDotEnvIfPresent();
    const dbUrl = process.env.DATABASE_URL?.trim();
    const migUrl = process.env.MIGRATION_DATABASE_URL?.trim() ?? dbUrl;
    if (!dbUrl || !migUrl) {
      throw new Error("缺少 DATABASE_URL / MIGRATION_DATABASE_URL");
    }

    pool = new Pool({ connectionString: migUrl, max: 4 });
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), `rc3-brand-${runId}-`));
    storage = new LocalStorageAdapter(storageDir);
    service = new SiteSettingsService(new PgSiteRepository(pool));

    // 备份现有 brand 配置修订以便测试结束后无损还原
    const existing = await pool.query<{
      id: string;
      value: unknown;
      state: string;
      editor_id: string | null;
      revision: string;
      version: string;
    }>(
      `SELECT "id"::text, "value", "state", "editor_id"::text, "revision"::text, "version"::text
       FROM "settings"
       WHERE "config_key" = 'brand'
       ORDER BY "revision" ASC`,
    );
    savedBrandRows = existing.rows.map((r) => ({
      ...r,
      revision: Number(r.revision),
      version: Number(r.version),
    }));

    const insertUser = async (suffix: string, role: "admin" | "user") => {
      const u = `rc3b_${runId}_${suffix}`.slice(0, 24);
      const res = await pool.query<{ id: string }>(
        `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "auth_epoch", "verified_at", "sandbox_until")
         VALUES ($1, $2, $2, $1, $3, 'active', 1, now(), now() - interval '10 days')
         RETURNING "id"::text`,
        [u, `${u}@example.invalid`, role],
      );
      const id = res.rows[0]!.id;
      createdUserIds.push(id);
      return id;
    };

    admin1Id = await insertUser("a1", "admin");
    admin2Id = await insertUser("a2", "admin");
    memberId = await insertUser("m1", "user");
  });

  afterAll(async () => {
    try {
      if (createdSettingsIds.length > 0) {
        await pool.query(
          `DELETE FROM "asset_links" WHERE "kind" = 'brand' AND "resource_id" = ANY($1::bigint[])`,
          [createdSettingsIds],
        );
        await pool.query(`DELETE FROM "settings" WHERE "id" = ANY($1::bigint[])`, [createdSettingsIds]);
        await pool.query(
          `DELETE FROM "outbox" WHERE "kind" = 'settings.published' AND "aggregate_id" = ANY($1::bigint[])`,
          [createdSettingsIds],
        );
      }
      // 恢复原有 brand 行状态
      for (const row of savedBrandRows) {
        await pool.query(
          `UPDATE "settings" SET "state" = $2, "version" = $3 WHERE "id" = $1`,
          [row.id, row.state, row.version],
        );
      }
      if (createdUserIds.length > 0) {
        await pool.query(
          `DELETE FROM "asset_links" WHERE "asset_id" IN (SELECT "id" FROM "assets" WHERE "owner_id" = ANY($1::bigint[]))`,
          [createdUserIds],
        );
        await pool.query(`DELETE FROM "assets" WHERE "owner_id" = ANY($1::bigint[])`, [createdUserIds]);
        await pool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
        await pool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]);
      }
    } finally {
      await pool.end().catch(() => {});
      if (storageDir) fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  async function expectAssetStatus(
    assetId: string,
    viewer: { id: string | null; role: "guest" | "user" | "admin" | "owner" },
  ): Promise<{ ok: true; isPublic: boolean } | { ok: false; code: string }> {
    try {
      const res = await authorizeAndReadAsset({ assetId, viewer, storage, client: pool });
      return { ok: true, isPublic: res.isPublic };
    } catch (err) {
      if (err instanceof AppError) {
        return { ok: false, code: err.code };
      }
      throw err;
    }
  }

  it("完整闭环：上传 → 草稿隔离 → 跨管理员发布 → 单槽替换 → 共享引用 → 归档隔离 → 回退恢复 → 禁绑私图", async () => {
    const guest = { id: null, role: "guest" as const };
    const member = { id: memberId, role: "user" as const };
    const admin1 = { id: admin1Id, role: "admin" as const };
    const admin2 = { id: admin2Id, role: "admin" as const };

    const validPng2 = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 37, g: 99, b: 235, alpha: 1 } },
    }).png().toBuffer();

    const logo1 = await uploadImageAsset({ ownerId: admin1Id, purpose: "brand", alt: "Logo 1", rawBuffer: VALID_PNG, storage, client: pool });
    const logo2 = await uploadImageAsset({ ownerId: admin1Id, purpose: "brand", alt: "Logo 2", rawBuffer: validPng2, storage, client: pool });
    const sharedIcon = await uploadImageAsset({ ownerId: admin1Id, purpose: "brand", alt: "Shared Icon", rawBuffer: VALID_PNG, storage, client: pool });
    const privateImg = await uploadImageAsset({ ownerId: memberId, purpose: "topic", alt: "Private", rawBuffer: VALID_PNG, storage, client: pool });
    createdAssetIds.push(logo1.id, logo2.id, sharedIcon.id, privateImg.id);

    const baseBrand = { ...getDefaultSection("brand") };
    const initAdmin = await service.getSectionForAdmin("brand");
    const initEffective = await service.getEffectiveSection("brand");

    // 1. 刚上传（quarantined 无引用）：仅上传者本人可读
    expect(await expectAssetStatus(logo1.id, admin1)).toMatchObject({ ok: true, isPublic: false });
    expect(await expectAssetStatus(logo1.id, guest)).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await expectAssetStatus(logo1.id, member)).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await expectAssetStatus(logo1.id, admin2)).toEqual({ ok: false, code: "NOT_FOUND" });

    // 2. admin1 保存草稿绑定 logo1 + sharedIcon：仅 admin1/admin2 可读，访客与普通成员仍 404
    const draftRes = await service.updateSection({
      section: "brand",
      mode: "draft",
      fields: { ...baseBrand, logoId: logo1.id, iconId: sharedIcon.id },
      reason: "RC3 测试保存品牌草稿",
      ifMatchHeader: `"${initAdmin.version}"`,
      actorId: admin1Id,
      requestId: `req-draft-${runId}`,
    });
    createdSettingsIds.push(draftRes.id);

    expect(await expectAssetStatus(logo1.id, admin1)).toMatchObject({ ok: true, isPublic: false });
    expect(await expectAssetStatus(logo1.id, admin2)).toMatchObject({ ok: true, isPublic: false });
    expect(await expectAssetStatus(logo1.id, guest)).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await expectAssetStatus(logo1.id, member)).toEqual({ ok: false, code: "NOT_FOUND" });

    // 3. 安全反例：admin1 试图将普通成员私有帖子图绑定到 brand → 必须 403 FORBIDDEN
    await expect(
      service.updateSection({
        section: "brand",
        mode: "publish",
        fields: { ...baseBrand, logoId: privateImg.id },
        reason: "RC3 负向安全测试",
        ifMatchHeader: `"${initEffective.version}"`,
        actorId: admin1Id,
        requestId: `req-sec-${runId}`,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 4. 跨管理员发布：admin2 发布 admin1 上传的品牌素材 → 访客/成员/两位管理员全部可读（isPublic=true）
    const pub1 = await service.updateSection({
      section: "brand",
      mode: "publish",
      fields: { ...baseBrand, logoId: logo1.id, iconId: sharedIcon.id },
      reason: "RC3 测试发布品牌修订1",
      ifMatchHeader: `"${initEffective.version}"`,
      actorId: admin2Id,
      requestId: `req-pub1-${runId}`,
    });
    createdSettingsIds.push(pub1.id);

    expect(await expectAssetStatus(logo1.id, guest)).toEqual({ ok: true, isPublic: true });
    expect(await expectAssetStatus(logo1.id, member)).toEqual({ ok: true, isPublic: true });
    expect(await expectAssetStatus(logo1.id, admin1)).toEqual({ ok: true, isPublic: true });
    expect(await expectAssetStatus(logo1.id, admin2)).toEqual({ ok: true, isPublic: true });
    expect(await expectAssetStatus(sharedIcon.id, guest)).toEqual({ ok: true, isPublic: true });

    // 5. 单槽替换：logo1 -> logo2，同时让 sharedIcon 同时绑定 logoId 与 iconId 检验共享引用
    const pub2 = await service.updateSection({
      section: "brand",
      mode: "publish",
      fields: { ...baseBrand, logoId: sharedIcon.id, darkLogoId: logo2.id, iconId: sharedIcon.id },
      reason: "RC3 测试单槽替换与共享引用",
      ifMatchHeader: `"${pub1.version}"`,
      actorId: admin1Id,
      requestId: `req-pub2-${runId}`,
    });
    createdSettingsIds.push(pub2.id);

    // 旧 logo1 归档 → 访客/成员 404，管理员预览仍 200
    expect(await expectAssetStatus(logo1.id, guest)).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await expectAssetStatus(logo1.id, member)).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await expectAssetStatus(logo1.id, admin2)).toMatchObject({ ok: true, isPublic: false });
    expect(await expectAssetStatus(logo2.id, guest)).toEqual({ ok: true, isPublic: true });
    expect(await expectAssetStatus(sharedIcon.id, guest)).toEqual({ ok: true, isPublic: true });

    // 6. 移除 sharedIcon 的 logoId 槽位但保留 iconId 槽位 → 访客仍可读
    const pub3 = await service.updateSection({
      section: "brand",
      mode: "publish",
      fields: { ...baseBrand, logoId: null, darkLogoId: logo2.id, iconId: sharedIcon.id },
      reason: "RC3 测试移除单个共享槽位",
      ifMatchHeader: `"${pub2.version}"`,
      actorId: admin2Id,
      requestId: `req-pub3-${runId}`,
    });
    createdSettingsIds.push(pub3.id);
    expect(await expectAssetStatus(sharedIcon.id, guest)).toEqual({ ok: true, isPublic: true });

    // 7. 清空所有品牌槽位 → 访客无法读取 logo2 和 sharedIcon
    const pub4 = await service.updateSection({
      section: "brand",
      mode: "publish",
      fields: { ...baseBrand, logoId: null, darkLogoId: null, iconId: null, ogId: null },
      reason: "RC3 测试清空所有槽位",
      ifMatchHeader: `"${pub3.version}"`,
      actorId: admin1Id,
      requestId: `req-pub4-${runId}`,
    });
    createdSettingsIds.push(pub4.id);
    expect(await expectAssetStatus(logo2.id, guest)).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await expectAssetStatus(sharedIcon.id, guest)).toEqual({ ok: false, code: "NOT_FOUND" });

    // 8. admin2 回退至 pub1 修订 → logo1 与 sharedIcon 重新对访客公开可读
    const revRes = await service.updateSection({
      section: "brand",
      mode: "revert",
      fields: { revision: pub1.revision },
      reason: "RC3 测试跨管理员回退品牌修订",
      ifMatchHeader: `"${pub4.version}"`,
      actorId: admin2Id,
      requestId: `req-rev-${runId}`,
    });
    createdSettingsIds.push(revRes.id);
    expect(await expectAssetStatus(logo1.id, guest)).toEqual({ ok: true, isPublic: true });
    expect(await expectAssetStatus(sharedIcon.id, guest)).toEqual({ ok: true, isPublic: true });
  });
});
