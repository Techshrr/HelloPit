import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { normalizePage, withPgTransaction, writeAdminAudit } from "@/modules/admin/guard";
import { enqueueMailJob } from "@/modules/mail";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";
import {
  computeLegalChecksum,
  isLegalLocale,
  isLegalSlug,
  loadLegalTemplate,
  MANDATORY_LEGAL_SLUGS,
  type LegalLocale,
  type LegalSlug,
} from "@/modules/legal/templates";

export interface PublicLegalDocumentView {
  id: string;
  slug: LegalSlug;
  locale: LegalLocale;
  revision: number;
  title: string;
  bodyMd: string;
  checksum: string;
  status: "published" | "archived" | "unpublished";
  published: boolean;
  mandatory: boolean;
  effectiveAt: string | null;
  publishedAt: string | null;
  source: "db" | "none";
}

export interface LegalPublishValidationIssue {
  code:
    | "UNRESOLVED_PLACEHOLDER"
    | "BODY_TOO_SHORT"
    | "MISSING_HEADING"
    | "INVALID_EFFECTIVE_AT"
    | "INVALID_VERSION";
  message: string;
  placeholders?: string[];
}

export interface LegalPublishValidationResult {
  valid: boolean;
  unresolvedPlaceholders: string[];
  issues: LegalPublishValidationIssue[];
}

export interface AdminLegalTemplatePreview {
  slug: LegalSlug;
  locale: LegalLocale;
  title: string;
  templateBodyMd: string;
  filledBodyMd: string;
  autoFilledKeys: string[];
  remainingPlaceholders: string[];
  validation: LegalPublishValidationResult;
}

const LEGAL_DEFAULT_TITLES: Record<LegalSlug, string> = {
  terms: "服务条款",
  privacy: "隐私政策",
  guidelines: "社区准则",
  cookies: "Cookie 与存储说明",
  dmca: "版权申诉",
  disclaimer: "免责声明",
  about: "关于本站",
};

const ANY_PLACEHOLDER_RE = /\{\{\s*([^{}\r\n]+?)\s*\}\}/g;

/**
 * 提取正文中全部未解析的 {{...}} 模板占位符（含已知与未知键）。
 */
export function findUnresolvedLegalPlaceholders(bodyMd: string): string[] {
  const found = new Set<string>();
  for (const match of bodyMd.matchAll(ANY_PLACEHOLDER_RE)) {
    const key = match[1]?.trim();
    if (key) {
      found.add(key);
    }
  }
  return [...found].sort();
}

/**
 * 发布前校验法律文档正文与元信息：
 * - 严禁含任何未解析 {{...}} 占位符
 * - 必须包含有效的一级标题（# ...）
 * - 拒绝内容过短或仅有标题无正文的草稿
 * - 校验生效时间与版本号/修订号合法性
 */
export function validateLegalDocumentForPublish(
  bodyMd: string,
  slug: LegalSlug,
  opts: {
    effectiveAt?: string;
    revision?: number;
    version?: string;
  } = {},
): LegalPublishValidationResult {
  const issues: LegalPublishValidationIssue[] = [];
  const trimmed = bodyMd.trim();
  const unresolvedPlaceholders = findUnresolvedLegalPlaceholders(bodyMd);

  if (unresolvedPlaceholders.length > 0) {
    const formatted = unresolvedPlaceholders.map((k) => `{{${k}}}`).join("、");
    issues.push({
      code: "UNRESOLVED_PLACEHOLDER",
      message: `文档包含未替换的模板占位符，无法发布：${formatted}`,
      placeholders: unresolvedPlaceholders,
    });
  }

  const lines = bodyMd.split(/\r?\n/);
  const headingLine = lines.find((l) => /^#\s+\S/.test(l.trim()));
  const headingText = headingLine ? headingLine.trim().replace(/^#\s+/, "").trim() : "";
  if (!headingLine || headingText.length < 2) {
    issues.push({
      code: "MISSING_HEADING",
      message: "文档必须包含有效的一级标题（以 `# ` 开头且不少于 2 个字符）",
    });
  }

  const bodyWithoutHeading = lines
    .filter((l) => l !== headingLine)
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();
  if (trimmed.length < 20 || bodyWithoutHeading.length < 6) {
    issues.push({
      code: "BODY_TOO_SHORT",
      message: `${LEGAL_DEFAULT_TITLES[slug] ?? slug}正文内容过短，请补充完整条款后再发布`,
    });
  }

  if (opts.effectiveAt !== undefined) {
    const effectiveDate = new Date(opts.effectiveAt);
    const year = effectiveDate.getUTCFullYear();
    if (Number.isNaN(effectiveDate.getTime()) || year < 2000 || year > 2100) {
      issues.push({
        code: "INVALID_EFFECTIVE_AT",
        message: "生效时间格式无效或超出合理年份范围（2000–2100）",
      });
    }
  }

  if (opts.revision !== undefined) {
    if (!Number.isInteger(opts.revision) || opts.revision < 1) {
      issues.push({
        code: "INVALID_VERSION",
        message: "文档修订版本号无效",
      });
    }
  }

  if (opts.version !== undefined) {
    const ver = opts.version.trim();
    if (!ver || ver.length > 64 || ver.includes("{{") || ver.includes("}}")) {
      issues.push({
        code: "INVALID_VERSION",
        message: "文档版本标识无效",
      });
    }
  }

  return {
    valid: issues.length === 0,
    unresolvedPlaceholders,
    issues,
  };
}

function isUsableContactEmail(email: string | null | undefined): email is string {
  if (!email) return false;
  const trimmed = email.trim();
  if (!trimmed || !trimmed.includes("@")) return false;
  const lower = trimmed.toLowerCase();
  if (lower.endsWith(".invalid") || lower.endsWith("@example.com") || lower.endsWith("@example.org")) {
    return false;
  }
  return true;
}

function parseSnapshot(raw: unknown, fallbackTitle: string): { title: string; bodyMd: string } {
  if (raw && typeof raw === "object") {
    const obj = raw as { title?: unknown; bodyMd?: unknown };
    return {
      title: typeof obj.title === "string" && obj.title.trim() ? obj.title : fallbackTitle,
      bodyMd: typeof obj.bodyMd === "string" ? obj.bodyMd : "",
    };
  }
  return { title: fallbackTitle, bodyMd: "" };
}

/**
 * 读取公开法律文档（严禁回退到 loadLegalTemplate() 原始模板）。
 * 数据库无已发布版本（或检测到异常未替换占位符）时返回 published: false / status: "unpublished"。
 */
export async function getPublicLegalDocument(params: {
  slug: LegalSlug;
  locale: LegalLocale;
  revision?: number;
}): Promise<{
  document: PublicLegalDocumentView;
  revisions: Array<{ revision: number; status: string; effectiveAt: string | null; publishedAt: string | null }>;
}> {
  const db = getAppPool();
  const revListRes = await db.query<{
    revision: string;
    status: string;
    effective_at: Date | null;
    published_at: Date | null;
  }>(
    `SELECT "revision"::text, "status", "effective_at", "published_at"
     FROM "legal_documents"
     WHERE "slug" = $1 AND "locale" = $2 AND "status" IN ('published', 'archived')
     ORDER BY "revision" DESC`,
    [params.slug, params.locale],
  );

  const revisions = revListRes.rows.map((r) => ({
    revision: Number(r.revision),
    status: r.status,
    effectiveAt: r.effective_at?.toISOString() ?? null,
    publishedAt: r.published_at?.toISOString() ?? null,
  }));

  if (revisions.length > 0) {
    const targetQuery = params.revision
      ? db.query<{
          id: string;
          revision: string;
          snapshot: unknown;
          checksum: string;
          status: "published" | "archived";
          mandatory: boolean;
          effective_at: Date | null;
          published_at: Date | null;
        }>(
          `SELECT "id"::text, "revision"::text, "snapshot", "checksum", "status", "mandatory", "effective_at", "published_at"
           FROM "legal_documents"
           WHERE "slug" = $1 AND "locale" = $2 AND "revision" = $3 AND "status" IN ('published', 'archived')
           LIMIT 1`,
          [params.slug, params.locale, String(params.revision)],
        )
      : db.query<{
          id: string;
          revision: string;
          snapshot: unknown;
          checksum: string;
          status: "published" | "archived";
          mandatory: boolean;
          effective_at: Date | null;
          published_at: Date | null;
        }>(
          `SELECT "id"::text, "revision"::text, "snapshot", "checksum", "status", "mandatory", "effective_at", "published_at"
           FROM "legal_documents"
           WHERE "slug" = $1 AND "locale" = $2 AND "status" = 'published'
           LIMIT 1`,
          [params.slug, params.locale],
        );

    const row = (await targetQuery).rows[0];
    if (row) {
      const snap = parseSnapshot(row.snapshot, LEGAL_DEFAULT_TITLES[params.slug] ?? params.slug);
      // 公开兜底防泄漏：若历史脏数据含未解析 {{...}}，视为未发布，绝不向公众暴露模板变量
      if (findUnresolvedLegalPlaceholders(snap.bodyMd).length === 0) {
        return {
          document: {
            id: row.id,
            slug: params.slug,
            locale: params.locale,
            revision: Number(row.revision),
            title: snap.title,
            bodyMd: snap.bodyMd,
            checksum: row.checksum,
            status: row.status,
            published: true,
            mandatory: row.mandatory,
            effectiveAt: row.effective_at?.toISOString() ?? null,
            publishedAt: row.published_at?.toISOString() ?? null,
            source: "db",
          },
          revisions,
        };
      }
    }
  }

  return {
    document: {
      id: "0",
      slug: params.slug,
      locale: params.locale,
      revision: 0,
      title: LEGAL_DEFAULT_TITLES[params.slug] ?? params.slug,
      bodyMd: "",
      checksum: "",
      status: "unpublished",
      published: false,
      mandatory: MANDATORY_LEGAL_SLUGS.has(params.slug),
      effectiveAt: null,
      publishedAt: null,
      source: "none",
    },
    revisions: [],
  };
}

/**
 * 仅供后台已鉴权管理员使用的法律模板与草稿预览。
 * 自动从站点设置读取 site.name、site.description、site.contactEmail 与 APP_URL 域名填充，
 * 绝不虚构运营主体、注册地址或法律争议管辖等信息。
 */
export async function getLegalDocumentPreviewForAdmin(params: {
  slug: LegalSlug;
  locale?: LegalLocale;
  appUrl?: string;
}): Promise<AdminLegalTemplatePreview> {
  const locale: LegalLocale = params.locale && isLegalLocale(params.locale) ? params.locale : "zh-CN";
  if (!isLegalSlug(params.slug)) {
    throw new AppError("VALIDATION_ERROR", { message: "无效的法律文档标识" });
  }

  const tpl = loadLegalTemplate(params.slug, locale);
  const db = getAppPool();

  const [siteCfg, maxRevRes] = await Promise.all([
    new SiteSettingsService(new PgSiteRepository(db))
      .getEffectiveSection("site")
      .catch(() => null),
    db
      .query<{ max_rev: string }>(
        `SELECT COALESCE(MAX("revision"), 0)::text AS max_rev
         FROM "legal_documents" WHERE "slug" = $1 AND "locale" = $2`,
        [params.slug, locale],
      )
      .catch(() => ({ rows: [{ max_rev: "0" }] })),
  ]);

  const nextRevision = Number(maxRevRes.rows[0]?.max_rev ?? "0") + 1;
  const rawAppUrl = (params.appUrl ?? process.env.APP_URL ?? "").trim().replace(/\/+$/, "");
  const siteName = siteCfg?.values.name?.trim() || "";
  const siteDescription = siteCfg?.values.description?.trim() || "";
  const contactEmail = siteCfg?.values.contactEmail?.trim() || "";
  const today = new Date().toISOString().slice(0, 10);

  // 仅注入真实站点配置字段，严禁虚构 operator/address/disputes 等法律主体信息
  const replacements: Record<string, string> = {
    version: `v${nextRevision}.0`,
    effectiveDate: today,
  };
  if (siteName) {
    replacements.siteName = siteName;
  }
  if (siteDescription) {
    replacements.description = siteDescription;
  }
  if (rawAppUrl) {
    replacements.siteUrl = rawAppUrl;
    replacements.creditsUrl = `${rawAppUrl}/credits`;
  }
  if (isUsableContactEmail(contactEmail)) {
    replacements.contact = contactEmail;
  }

  const autoFilledKeys = new Set<string>();
  const filledBodyMd = tpl.bodyMd.replace(ANY_PLACEHOLDER_RE, (full, rawKey: string) => {
    const key = rawKey.trim();
    const val = replacements[key];
    if (typeof val === "string" && val.length > 0) {
      autoFilledKeys.add(key);
      return val;
    }
    return full;
  });

  const validation = validateLegalDocumentForPublish(filledBodyMd, params.slug, {
    effectiveAt: new Date().toISOString(),
    revision: nextRevision,
  });

  return {
    slug: params.slug,
    locale,
    title: tpl.title,
    templateBodyMd: tpl.bodyMd,
    filledBodyMd,
    autoFilledKeys: [...autoFilledKeys].sort(),
    remainingPlaceholders: validation.unresolvedPlaceholders,
    validation,
  };
}

/**
 * 列出后台法律文档草稿与已发布/归档历史。
 */
export async function listLegalDocumentsForAdmin(params: {
  slug?: LegalSlug;
  locale?: LegalLocale;
}) {
  const db = getAppPool();
  const conds: string[] = [];
  const values: unknown[] = [];
  if (params.slug) {
    values.push(params.slug);
    conds.push(`"slug" = $${values.length}`);
  }
  if (params.locale) {
    values.push(params.locale);
    conds.push(`"locale" = $${values.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
  const res = await db.query<{
    id: string;
    slug: LegalSlug;
    locale: LegalLocale;
    revision: string;
    snapshot: unknown;
    checksum: string;
    status: "draft" | "published" | "archived";
    mandatory: boolean;
    effective_at: Date | null;
    published_at: Date | null;
    created_at: Date;
  }>(
    `SELECT "id"::text, "slug", "locale", "revision"::text, "snapshot", "checksum",
            "status", "mandatory", "effective_at", "published_at", "created_at"
     FROM "legal_documents"
     ${where}
     ORDER BY "slug" ASC, "locale" ASC, "revision" DESC`,
    values,
  );
  return res.rows.map((r) => {
    const snap = parseSnapshot(r.snapshot, r.slug);
    return {
      id: r.id,
      slug: r.slug,
      locale: r.locale,
      revision: Number(r.revision),
      title: snap.title,
      bodyMd: snap.bodyMd,
      checksum: r.checksum,
      status: r.status,
      mandatory: r.mandatory,
      effectiveAt: r.effective_at?.toISOString() ?? null,
      publishedAt: r.published_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
    };
  });
}

/**
 * 创建法律文档新草稿（不影响当前线上已发布版本）。
 */
export async function createLegalDraft(params: {
  slug: LegalSlug;
  locale: LegalLocale;
  body: string;
  actorId: string;
  requestId: string;
}) {
  if (!isLegalSlug(params.slug) || !isLegalLocale(params.locale)) {
    throw new AppError("VALIDATION_ERROR", { message: "无效的法律文档标识或语言" });
  }
  const heading = params.body.split(/\r?\n/).find((l) => l.trim().startsWith("# "));
  const title = heading ? heading.trim().replace(/^#\s+/, "") : params.slug;
  const checksum = computeLegalChecksum(params.body);

  return withPgTransaction(async (client) => {
    const maxRevRes = await client.query<{ max_rev: string }>(
      `SELECT COALESCE(MAX("revision"), 0)::text AS max_rev
       FROM "legal_documents" WHERE "slug" = $1 AND "locale" = $2`,
      [params.slug, params.locale],
    );
    const nextRevision = Number(maxRevRes.rows[0]?.max_rev ?? "0") + 1;
    const snapshot = {
      slug: params.slug,
      locale: params.locale,
      title,
      bodyMd: params.body,
      draftedBy: params.actorId,
    };

    const ins = await client.query<{
      id: string;
      slug: LegalSlug;
      locale: LegalLocale;
      revision: string;
      checksum: string;
      status: string;
      created_at: Date;
    }>(
      `INSERT INTO "legal_documents"
         ("slug", "locale", "revision", "snapshot", "checksum", "status", "mandatory")
       VALUES ($1, $2, $3, $4::jsonb, $5, 'draft', $6)
       RETURNING "id"::text, "slug", "locale", "revision"::text, "checksum", "status", "created_at"`,
      [
        params.slug,
        params.locale,
        String(nextRevision),
        JSON.stringify(snapshot),
        checksum,
        MANDATORY_LEGAL_SLUGS.has(params.slug),
      ],
    );
    const row = ins.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actorId,
      action: "legal.draft.create",
      target: `legal:${params.locale}:${params.slug}:r${nextRevision}`,
      reason: "创建法律文档草稿",
      maskedDiff: { revision: nextRevision, checksum },
      requestId: params.requestId,
      result: "ok",
    });

    return {
      id: row.id,
      slug: row.slug,
      locale: row.locale,
      revision: Number(row.revision),
      title,
      checksum: row.checksum,
      status: row.status,
      createdAt: row.created_at.toISOString(),
    };
  });
}

/**
 * 不可变发布指定草稿（旧 published 归档为 archived，mandatory=true 触发用户写入前重签）。
 */
export async function publishLegalDraftById(params: {
  id: string;
  effectiveAt: string;
  mandatory: boolean;
  reason: string;
  actorId: string;
  requestId: string;
}) {
  const effectiveDate = new Date(params.effectiveAt);
  if (Number.isNaN(effectiveDate.getTime())) {
    throw new AppError("VALIDATION_ERROR", { message: "生效时间格式无效" });
  }

  return withPgTransaction(async (client) => {
    const draftRes = await client.query<{
      id: string;
      slug: LegalSlug;
      locale: LegalLocale;
      revision: string;
      snapshot: unknown;
      checksum: string;
      status: string;
    }>(
      `SELECT "id"::text, "slug", "locale", "revision"::text, "snapshot", "checksum", "status"
       FROM "legal_documents"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.id],
    );
    const draft = draftRes.rows[0];
    if (!draft) {
      throw new AppError("NOT_FOUND", { message: "法律文档草稿不存在" });
    }
    if (draft.status !== "draft") {
      throw new AppError("VERSION_CONFLICT", {
        message: "仅草稿状态可发布；已发布版本不可覆盖",
      });
    }

    const snap = parseSnapshot(draft.snapshot, LEGAL_DEFAULT_TITLES[draft.slug] ?? draft.slug);
    const validation = validateLegalDocumentForPublish(snap.bodyMd, draft.slug, {
      effectiveAt: params.effectiveAt,
      revision: Number(draft.revision),
    });
    if (!validation.valid) {
      throw new AppError("VALIDATION_ERROR", {
        message: validation.issues[0]?.message ?? "法律文档未通过发布前校验",
        details: {
          unresolvedPlaceholders: validation.unresolvedPlaceholders,
          issues: validation.issues,
        },
      });
    }

    await client.query(
      `UPDATE "legal_documents"
       SET "status" = 'archived', "updated_at" = now()
       WHERE "slug" = $1 AND "locale" = $2 AND "status" = 'published'`,
      [draft.slug, draft.locale],
    );

    const upd = await client.query<{
      id: string;
      revision: string;
      mandatory: boolean;
      effective_at: Date;
      published_at: Date;
    }>(
      `UPDATE "legal_documents"
       SET "status" = 'published',
           "effective_at" = $2,
           "published_at" = now(),
           "mandatory" = $3,
           "version" = "version" + 1,
           "updated_at" = now()
       WHERE "id" = $1
       RETURNING "id"::text, "revision"::text, "mandatory", "effective_at", "published_at"`,
      [draft.id, effectiveDate, params.mandatory],
    );
    const row = upd.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actorId,
      action: "legal.draft.publish",
      target: `legal:${draft.locale}:${draft.slug}:r${draft.revision}`,
      reason: params.reason,
      maskedDiff: {
        revision: Number(row.revision),
        checksum: draft.checksum,
        mandatory: row.mandatory,
        effectiveAt: row.effective_at.toISOString(),
      },
      requestId: params.requestId,
      result: "ok",
    });

    // 重大必签条款发布时，向活跃成员入队强制通知邮件 legal_update（optional: false）
    if (row.mandatory) {
      const siteCfg = await new SiteSettingsService(new PgSiteRepository(getAppPool()))
        .getEffectiveSection("site")
        .catch(() => null);
      const usersRes = await client.query<{ id: string; email: string }>(
        `SELECT "id"::text, "email"
         FROM "users"
         WHERE "status" = 'active' AND "email" NOT LIKE '%@erased.invalid'
         ORDER BY "id" ASC`,
      );
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      const appUrl = process.env.APP_URL?.trim() || "http://127.0.0.1:3000";
      const siteName = siteCfg?.values.name ?? "OpenForum";
      const contactEmail = siteCfg?.values.contactEmail ?? "support@example.invalid";
      const timezone = siteCfg?.values.timezone ?? "Asia/Shanghai";
      const effectiveDate = row.effective_at.toISOString().slice(0, 10);
      for (const u of usersRes.rows) {
        if (!u.email) continue;
        await enqueueMailJob(client, {
          eventKey: `legal_update:${draft.id}:${u.id}`,
          template: "legal_update",
          expiresAt,
          payload: {
            userId: u.id,
            to: u.email,
            template: "legal_update",
            siteName,
            contactEmail,
            appUrl,
            timezone,
            variables: {
              effectiveDate,
              slug: draft.slug,
            },
          },
        });
      }
    }

    return {
      id: row.id,
      slug: draft.slug,
      locale: draft.locale,
      revision: Number(row.revision),
      status: "published" as const,
      mandatory: row.mandatory,
      effectiveAt: row.effective_at.toISOString(),
      publishedAt: row.published_at.toISOString(),
    };
  });
}

/**
 * 检查当前用户尚有哪些强制重签的重大条款未确认。
 * 注：重大变更仅挡写入，绝不挡阅读、导出、申诉、退出与注销（docs/11）。
 */
export async function getPendingMandatoryConsents(userId: string) {
  const db = getAppPool();
  const res = await db.query<{
    id: string;
    slug: LegalSlug;
    locale: LegalLocale;
    revision: string;
    effective_at: Date | null;
  }>(
    `SELECT d."id"::text, d."slug", d."locale", d."revision"::text, d."effective_at"
     FROM "legal_documents" d
     WHERE d."status" = 'published'
       AND d."mandatory" = true
       AND NOT EXISTS (
         SELECT 1 FROM "consents" c
         WHERE c."user_id" = $1 AND c."document_id" = d."id"
       )
     ORDER BY d."slug" ASC`,
    [userId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    locale: r.locale,
    revision: Number(r.revision),
    effectiveAt: r.effective_at?.toISOString() ?? null,
  }));
}

/**
 * 写入拦截辅助函数：若用户存在未签署的强制条款更新，抛 409 POLICY_CHANGED。
 * （绝不拦截阅读、导出、申诉、退出与注销。）
 */
export async function assertNoPendingMandatoryConsents(userId: string): Promise<void> {
  const pending = await getPendingMandatoryConsents(userId);
  if (pending.length > 0) {
    throw new AppError("POLICY_CHANGED", {
      message: "社区强制条款已更新，请先阅读并确认后再执行此操作",
      details: {
        reason: "LEGAL_CONSENT_REQUIRED",
        pending,
      },
    });
  }
}

/**
 * 记录用户对指定法律版本集合的同意/已阅读回执（terms/guidelines=accept，privacy=read）。
 */
export async function recordUserLegalConsents(params: {
  userId: string;
  policyIds: readonly string[];
  policyRevision: number;
  now?: Date;
}): Promise<{ recordedCount: number }> {
  const now = params.now ?? new Date();
  return withPgTransaction(async (client) => {
    const docsRes = await client.query<{
      id: string;
      slug: LegalSlug;
      revision: string;
      status: string;
    }>(
      `SELECT "id"::text, "slug", "revision"::text, "status"
       FROM "legal_documents"
       WHERE "id" = ANY($1::bigint[]) AND "status" = 'published'`,
      [[...params.policyIds]],
    );
    if (docsRes.rows.length === 0) {
      throw new AppError("POLICY_CHANGED", {
        message: "法律文档版本已更新，请刷新后重新阅读确认",
      });
    }

    let recordedCount = 0;
    for (const doc of docsRes.rows) {
      if (Number(doc.revision) > params.policyRevision) {
        throw new AppError("POLICY_CHANGED", {
          message: "检测到更新的法律条款版本，请刷新后重新确认",
        });
      }
      const action = doc.slug === "privacy" ? "read" : "accept";
      await client.query(
        `INSERT INTO "consents" ("user_id", "document_id", "action", "occurred_at")
         VALUES ($1, $2, $3, $4)
         ON CONFLICT ("user_id", "document_id", "action") DO NOTHING`,
        [params.userId, doc.id, action, now],
      );
      recordedCount += 1;
    }

    return { recordedCount };
  });
}

/**
 * 后台分页列表：隐私权利工单（export / delete）。
 */
export async function listPrivacyJobsForAdmin(params: {
  status?: string;
  page?: number;
  pageSize?: number;
}) {
  const db = getAppPool();
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize ?? 25);
  const conds: string[] = [];
  const values: unknown[] = [];

  if (params.status) {
    values.push(params.status);
    conds.push(`pj."status" = $${values.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";

  const [countRes, rowsRes] = await Promise.all([
    db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "privacy_jobs" pj ${where}`,
      values,
    ),
    db.query<{
      id: string;
      user_id: string;
      username: string;
      kind: string;
      status: string;
      due_at: Date | null;
      expires_at: Date | null;
      completed_at: Date | null;
      created_at: Date;
    }>(
      `SELECT pj."id"::text, pj."user_id"::text, u."username", pj."kind", pj."status",
              pj."due_at", pj."expires_at", pj."completed_at", pj."created_at"
       FROM "privacy_jobs" pj
       INNER JOIN "users" u ON u."id" = pj."user_id"
       ${where}
       ORDER BY pj."created_at" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize, offset],
    ),
  ]);

  return {
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      kind: r.kind,
      status: r.status,
      dueAt: r.due_at?.toISOString() ?? null,
      expiresAt: r.expires_at?.toISOString() ?? null,
      completedAt: r.completed_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
    })),
    total: Number(countRes.rows[0]?.cnt ?? "0"),
    page,
    pageSize,
  };
}

/**
 * 后台处理隐私工单状态流转（assign / start / complete / reject / cancel）。
 */
export async function applyAdminPrivacyJobAction(params: {
  id: string;
  action: "assign" | "start" | "complete" | "reject" | "cancel";
  reason: string;
  actorId: string;
  requestId: string;
}) {
  return withPgTransaction(async (client) => {
    const res = await client.query<{ id: string; status: string; kind: string }>(
      `SELECT "id"::text, "status", "kind" FROM "privacy_jobs" WHERE "id" = $1 FOR UPDATE`,
      [params.id],
    );
    const job = res.rows[0];
    if (!job) {
      throw new AppError("NOT_FOUND", { message: "隐私工单不存在" });
    }

    const nextStatusMap: Record<typeof params.action, string> = {
      assign: job.status,
      start: "processing",
      complete: "completed",
      reject: "failed",
      cancel: "cancelled",
    };
    const nextStatus = nextStatusMap[params.action];

    await client.query(
      `UPDATE "privacy_jobs"
       SET "status" = $2,
           "completed_at" = CASE WHEN $2 = 'completed' THEN now() ELSE "completed_at" END,
           "updated_at" = now()
       WHERE "id" = $1`,
      [job.id, nextStatus],
    );

    await writeAdminAudit(client, {
      actorId: params.actorId,
      action: `privacy.job.${params.action}`,
      target: `privacy_job:${job.id}`,
      reason: params.reason,
      maskedDiff: { before: job.status, after: nextStatus },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: job.id, status: nextStatus };
  });
}
