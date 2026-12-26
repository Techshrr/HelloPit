import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/http/errors";
import {
  SiteSettingsService,
  applyStricterModerationThresholds,
  getDefaultSection,
  loadDefaultSettings,
  stripSecretKeys,
  type SettingRow,
  type SettingRowState,
  type SiteAuditWriteInput,
  type SiteOutboxWriteInput,
  type SiteRepository,
  type SiteRepositoryTx,
} from "@/modules/site";
import type { SettingsSection } from "@/contracts/settings";

function createInMemorySiteRepo() {
  const rows: SettingRow[] = [];
  const audits: SiteAuditWriteInput[] = [];
  const outbox: SiteOutboxWriteInput[] = [];
  let seq = 1;

  const makeTx = (): SiteRepositoryTx => ({
    async findLatestByState(section: SettingsSection, state: SettingRowState) {
      const filtered = rows
        .filter((r) => r.configKey === section && r.state === state)
        .sort((a, b) => b.revision - a.revision);
      return filtered[0] ? structuredClone(filtered[0]) : null;
    },
    async listPublishedHistory(section: SettingsSection, limit = 20) {
      return rows
        .filter(
          (r) =>
            r.configKey === section &&
            (r.state === "published" || r.state === "archived"),
        )
        .sort((a, b) => b.revision - a.revision)
        .slice(0, limit)
        .map((r) => structuredClone(r));
    },
    async findByRevision(section: SettingsSection, revision: number) {
      const hit = rows.find((r) => r.configKey === section && r.revision === revision);
      return hit ? structuredClone(hit) : null;
    },
    async getNextRevision(section: SettingsSection) {
      const max = rows
        .filter((r) => r.configKey === section)
        .reduce((acc, r) => Math.max(acc, r.revision), 0);
      return max + 1;
    },
    async archivePublished(section: SettingsSection) {
      for (const r of rows) {
        if (r.configKey === section && r.state === "published") {
          r.state = "archived";
          r.version += 1;
        }
      }
    },
    async archiveDrafts(section: SettingsSection) {
      for (const r of rows) {
        if (r.configKey === section && r.state === "draft") {
          r.state = "archived";
          r.version += 1;
        }
      }
    },
    async insertRevision(input) {
      const row: SettingRow = {
        id: String(seq++),
        configKey: input.configKey,
        value: structuredClone(input.value),
        state: input.state,
        editorId: input.editorId,
        revision: input.revision,
        version: input.version ?? 1,
        updatedAt: new Date().toISOString(),
      };
      rows.push(row);
      return structuredClone(row);
    },
    async updateDraft(input) {
      const target = rows.find(
        (r) =>
          r.id === input.id &&
          r.state === "draft" &&
          r.version === input.expectedVersion,
      );
      if (!target) return null;
      target.value = structuredClone(input.value);
      target.editorId = input.editorId;
      target.version += 1;
      target.updatedAt = new Date().toISOString();
      return structuredClone(target);
    },
    async insertAudit(entry) {
      audits.push(structuredClone(entry));
    },
    async insertOutbox(entry) {
      outbox.push(structuredClone(entry));
    },
  });

  const repo: SiteRepository = {
    async withTransaction(fn) {
      return fn(makeTx());
    },
    async findLatestByState(section, state) {
      return makeTx().findLatestByState(section, state);
    },
    async listPublishedHistory(section, limit) {
      return makeTx().listPublishedHistory(section, limit);
    },
  };

  return { repo, rows, audits, outbox };
}

describe("M1-05 站点配置修订与功能开关 (Q009)", () => {
  it("读取并冻结 contracts/settings.json 默认配置", () => {
    const defaults = loadDefaultSettings();
    expect(Object.isFrozen(defaults)).toBe(true);
    expect(Object.isFrozen(defaults.site)).toBe(true);
    expect(defaults.site.name).toBe("OpenForum");
    expect(defaults.outbound.allowAutomaticRedirect).toBe(false);
    expect(defaults.giveaways.entryCost).toBe(0);
  });

  it("严格校验站名 2–40、简称 1–12、简介 10–160 并拒绝缺失 If-Match", async () => {
    const { repo } = createInMemorySiteRepo();
    const service = new SiteSettingsService(repo);
    const defaultSite = getDefaultSection("site");

    // 缺失 If-Match -> 428
    await expect(
      service.updateSection({
        section: "site",
        mode: "publish",
        fields: defaultSite,
        reason: "尝试不带版本头发布站点配置",
        ifMatchHeader: null,
        actorId: "1",
        requestId: "req_test_428",
      }),
    ).rejects.toMatchObject({ code: "PRECONDITION_REQUIRED", status: 428 });

    // 站名太短 -> 400
    await expect(
      service.updateSection({
        section: "site",
        mode: "publish",
        fields: { ...defaultSite, name: "A" },
        reason: "测试站名长度下限校验",
        ifMatchHeader: '"0"',
        actorId: "1",
        requestId: "req_test_short_name",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    // 简称太长 -> 400
    await expect(
      service.updateSection({
        section: "site",
        mode: "publish",
        fields: { ...defaultSite, shortName: "1234567890123" },
        reason: "测试简称长度上限校验",
        ifMatchHeader: '"0"',
        actorId: "1",
        requestId: "req_test_long_short",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    // 简介太短 -> 400
    await expect(
      service.updateSection({
        section: "site",
        mode: "publish",
        fields: { ...defaultSite, description: "太短简介" },
        reason: "测试简介长度下限校验",
        ifMatchHeader: '"0"',
        actorId: "1",
        requestId: "req_test_short_desc",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });
  });

  it("支持草稿、发布（品牌改名差异摘要）、回退及同事务写 audit/outbox", async () => {
    const { repo, audits, outbox } = createInMemorySiteRepo();
    const service = new SiteSettingsService(repo);
    const defaultSite = getDefaultSection("site");

    // 1. 保存草稿
    const draft = await service.updateSection({
      section: "site",
      mode: "draft",
      fields: { ...defaultSite, name: "HelloPit 社区", shortName: "HelloPit" },
      reason: "准备品牌更名草稿供审阅",
      ifMatchHeader: '"0"',
      actorId: "1",
      requestId: "req_draft_1",
    });
    expect(draft.status).toBe("draft");
    expect(draft.diffPreview.some((d) => d.field === "site.name")).toBe(true);
    expect(outbox).toHaveLength(0); // 草稿不触发 settings.published

    // 2. 发布第一版（基线版本仍为 0）
    const pub1 = await service.updateSection({
      section: "site",
      mode: "publish",
      fields: { ...defaultSite, name: "HelloPit 社区", shortName: "HelloPit" },
      reason: "正式发布品牌名称变更",
      ifMatchHeader: '"0"',
      actorId: "1",
      requestId: "req_pub_1",
    });
    expect(pub1.status).toBe("published");
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.kind).toBe("settings.published");
    expect(audits).toHaveLength(2);

    // 回归校验：发布后旧草稿须被归档，getSectionForAdmin 必须返回新发布版而非旧草稿
    const adminAfterPub1 = await service.getSectionForAdmin("site");
    expect(adminAfterPub1.state).toBe("published");
    expect(adminAfterPub1.revision).toBe(pub1.revision);
    expect(adminAfterPub1.version).toBe(pub1.version);

    // 3. 两人并发发布同一修订 -> 后者 409 VERSION_CONFLICT
    const pub2 = await service.updateSection({
      section: "site",
      mode: "publish",
      fields: { ...defaultSite, name: "HelloPit 第二版", shortName: "HP2" },
      reason: "更新站点名称为第二版",
      ifMatchHeader: `"${pub1.version}"`,
      actorId: "1",
      requestId: "req_pub_2",
    });
    expect(pub2.revision).toBeGreaterThan(pub1.revision);

    try {
      await service.updateSection({
        section: "site",
        mode: "publish",
        fields: { ...defaultSite, name: "并发冲突版本", shortName: "CF" },
        reason: "模拟另一管理员同时提交",
        ifMatchHeader: '"999"',
        actorId: "2",
        requestId: "req_conflict",
      });
      expect.unreachable("应抛出 VERSION_CONFLICT");
    } catch (err) {
      expect((err as AppError).code).toBe("VERSION_CONFLICT");
      expect((err as AppError).status).toBe(409);
    }

    // 4. 回退至 pub1 修订
    const reverted = await service.updateSection({
      section: "site",
      mode: "revert",
      fields: { revision: pub1.revision },
      reason: "回退至上一品牌名称修订",
      ifMatchHeader: `"${pub2.version}"`,
      actorId: "1",
      requestId: "req_revert",
    });
    expect(reverted.status).toBe("published");
    expect(reverted.revision).toBe(pub2.revision + 1);
    const effective = await service.getEffectiveSection("site");
    expect(effective.values.name).toBe("HelloPit 社区");
  });

  it("无效已发布配置自动回退上一有效版本，moderation 安全阈值取较严值，秘钥字段零泄漏", async () => {
    const { repo, rows } = createInMemorySiteRepo();
    const service = new SiteSettingsService(repo);
    const defaultSite = getDefaultSection("site");
    const defaultMod = getDefaultSection("moderation");

    // 写入有效 v1 与脏数据 v2（含隐藏秘钥与非法站名）
    rows.push({
      id: "101",
      configKey: "site",
      value: { ...defaultSite, name: "稳定版本站名", secret: "must-never-leak" },
      state: "archived",
      editorId: "1",
      revision: 1,
      version: 1,
      updatedAt: new Date().toISOString(),
    });
    rows.push({
      id: "102",
      configKey: "site",
      value: { name: "X", apiKey: "top-secret-key", password: "pw" },
      state: "published",
      editorId: "1",
      revision: 2,
      version: 1,
      updatedAt: new Date().toISOString(),
    });

    const effectiveSite = await service.getEffectiveSection("site");
    expect(effectiveSite.values.name).toBe("稳定版本站名");
    expect(effectiveSite.revision).toBe(1);
    expect(effectiveSite.fallbackFromRevision).toBe(2);

    const publicConfig = await service.getPublicConfig();
    const serialized = JSON.stringify(publicConfig);
    expect(serialized).not.toContain("must-never-leak");
    expect(serialized).not.toContain("top-secret-key");
    expect(serialized).not.toContain("apiKey");
    expect(serialized).not.toContain("password");
    expect(serialized).not.toContain("contactEmail");

    // stripSecretKeys 深度清洗验证
    expect(
      stripSecretKeys({
        ok: true,
        nested: { envelope: "k1:a:b:c", smtpPassword: "123", safe: "yes" },
      }),
    ).toEqual({
      ok: true,
      nested: { safe: "yes" },
    });

    // moderation 阈值取较严值
    const stricter = applyStricterModerationThresholds(
      { ...defaultMod, sandboxDays: 2, dailyReplies: 50, reviewAbove: 90, inspectFrom: 60 },
      defaultMod,
    );
    expect(stricter.sandboxDays).toBe(defaultMod.sandboxDays); // max(2, 7)
    expect(stricter.dailyReplies).toBe(defaultMod.dailyReplies); // min(50, 10)
    expect(stricter.reviewAbove).toBe(defaultMod.reviewAbove); // min(90, 75)
    expect(stricter.inspectFrom).toBe(defaultMod.inspectFrom); // min(60, 40)
  });
});
