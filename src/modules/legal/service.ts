import type { Pool, PoolClient } from "pg";
import { AppError } from "@/lib/http/errors";
import {
  computeLegalChecksum,
  CONDITIONAL_OPERATOR_FIELDS,
  LEGAL_LOCALES,
  LEGAL_SLUGS,
  loadLegalTemplate,
  MANDATORY_LEGAL_SLUGS,
  OPERATOR_FIELD_KEYS,
  type LegalLocale,
  type LegalSlug,
  type OperatorConfig,
  type OperatorFieldKey,
} from "./templates";

const PLACEHOLDER_RE = /\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g;

export interface RenderedLegalDocument {
  slug: LegalSlug;
  locale: LegalLocale;
  title: string;
  bodyMd: string;
  checksum: string;
  resolvedValues: Record<string, string | null>;
  missingVariables: OperatorFieldKey[];
  mandatory: boolean;
}

/**
 * 渲染单份法律模板（单遍替换，绝不冒填空值，明确列出缺失主体变量）。
 */
export function renderLegalDocument(params: {
  slug: LegalSlug;
  locale: LegalLocale;
  operator: OperatorConfig;
  overrides?: Partial<Record<OperatorFieldKey, string | null>>;
  repoRoot?: string;
}): RenderedLegalDocument {
  const template = loadLegalTemplate(params.slug, params.locale, params.repoRoot);
  const merged: OperatorConfig = {
    ...params.operator,
    ...(params.overrides ?? {}),
  };

  const missingSet = new Set<OperatorFieldKey>();
  const resolvedValues: Record<string, string | null> = {};

  for (const key of template.placeholders) {
    const val = merged[key];
    if (val === null || val === undefined || val.trim().length === 0) {
      resolvedValues[key] = null;
      if (!CONDITIONAL_OPERATOR_FIELDS.has(key)) {
        missingSet.add(key);
      }
    } else {
      resolvedValues[key] = val.trim();
    }
  }

  // 单遍替换：已提供值替换，缺失值保留占位符（绝不冒填虚构主体）
  const bodyMd = template.bodyMd.replace(PLACEHOLDER_RE, (match, key: string) => {
    const val = resolvedValues[key];
    if (val !== null && val !== undefined) {
      return val;
    }
    if (CONDITIONAL_OPERATOR_FIELDS.has(key as OperatorFieldKey)) {
      return "";
    }
    return match;
  });

  return {
    slug: params.slug,
    locale: params.locale,
    title: template.title,
    bodyMd,
    checksum: computeLegalChecksum(bodyMd),
    resolvedValues,
    missingVariables: [...missingSet].sort(),
    mandatory: MANDATORY_LEGAL_SLUGS.has(params.slug),
  };
}

export interface EnabledServiceDisclosures {
  google?: boolean;
  github?: boolean;
  oneTap?: boolean;
  turnstile?: boolean;
  analytics?: boolean;
  editorTelemetry?: boolean;
  s3Storage?: boolean;
  meilisearch?: boolean;
}

export interface PublicationReadinessIssue {
  code:
    | "MISSING_OPERATOR_FIELD"
    | "INVALID_CONTACT_EMAIL"
    | "INVALID_SITE_URL"
    | "SERVICE_DISCLOSURE_MISMATCH"
    | "TEMPLATE_VARIABLE_MISSING";
  field: string;
  message: string;
}

export interface PublicationReadinessResult {
  allowedToPublishPublic: boolean;
  keepPrivate: boolean;
  issues: PublicationReadinessIssue[];
}

const REQUIRED_SERVICE_HINTS: Array<{
  service: keyof EnabledServiceDisclosures;
  label: string;
  field: "processors" | "storageList";
  keywords: string[];
}> = [
  {
    service: "google",
    label: "Google 登录",
    field: "processors",
    keywords: ["google"],
  },
  {
    service: "github",
    label: "GitHub 登录",
    field: "processors",
    keywords: ["github"],
  },
  {
    service: "oneTap",
    label: "Google One Tap",
    field: "processors",
    keywords: ["google"],
  },
  {
    service: "turnstile",
    label: "Cloudflare Turnstile",
    field: "processors",
    keywords: ["cloudflare", "turnstile"],
  },
  {
    service: "analytics",
    label: "可选分析服务",
    field: "storageList",
    keywords: ["analytics", "分析", "统计"],
  },
  {
    service: "s3Storage",
    label: "S3 对象存储",
    field: "processors",
    keywords: ["s3", "r2", "oss", "cos", "对象存储", "storage"],
  },
];

/**
 * 校验启用公开预览/生产发布前的法律主体完整性与服务披露一致性（docs/11-privacy.md）。
 * 若缺必填主体、联系方式无效、或已启用服务未在政策中披露，则阻断公开并要求保持 site.public = false。
 */
export function validateLegalPublicationReadiness(params: {
  operator: OperatorConfig;
  enabledServices?: EnabledServiceDisclosures;
  locales?: readonly LegalLocale[];
  isProduction?: boolean;
  repoRoot?: string;
}): PublicationReadinessResult {
  const issues: PublicationReadinessIssue[] = [];
  const op = params.operator;
  const locales = params.locales ?? LEGAL_LOCALES;

  // 1. 校验 22 项运营主体必填项（registrations 为条件项，无适用事实不强求）
  for (const key of OPERATOR_FIELD_KEYS) {
    if (CONDITIONAL_OPERATOR_FIELDS.has(key)) continue;
    const val = op[key];
    if (!val || val.trim().length === 0) {
      issues.push({
        code: "MISSING_OPERATOR_FIELD",
        field: key,
        message: `缺少必填运营主体变量: ${key}`,
      });
    }
  }

  // 2. 联系方式格式与生产禁 example.invalid 检查
  for (const contactField of ["contact", "privacyContact", "copyrightContact"] as const) {
    const val = op[contactField];
    if (!val) continue;
    const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
    if (!looksLikeEmail) {
      issues.push({
        code: "INVALID_CONTACT_EMAIL",
        field: contactField,
        message: `${contactField} 必须是有效联系邮箱`,
      });
    } else if (params.isProduction && val.toLowerCase().endsWith(".invalid")) {
      issues.push({
        code: "INVALID_CONTACT_EMAIL",
        field: contactField,
        message: `生产环境 ${contactField} 不得使用 example.invalid 占位域名`,
      });
    }
  }

  if (op.siteUrl) {
    try {
      const parsed = new URL(op.siteUrl);
      if (params.isProduction && (parsed.protocol !== "https:" || parsed.hostname.endsWith(".invalid"))) {
        issues.push({
          code: "INVALID_SITE_URL",
          field: "siteUrl",
          message: "生产环境 siteUrl 必须为真实 HTTPS 地址",
        });
      }
    } catch {
      issues.push({
        code: "INVALID_SITE_URL",
        field: "siteUrl",
        message: "siteUrl 不是合法 URL",
      });
    }
  }

  // 3. 实际启用服务与政策披露一致性检查
  const services = params.enabledServices ?? {};
  for (const rule of REQUIRED_SERVICE_HINTS) {
    if (!services[rule.service]) continue;
    const disclosedText = (op[rule.field] ?? "").toLowerCase();
    const matched = rule.keywords.some((kw) => disclosedText.includes(kw));
    if (!matched) {
      issues.push({
        code: "SERVICE_DISCLOSURE_MISMATCH",
        field: rule.field,
        message: `已启用「${rule.label}」，但 ${rule.field} 未包含对应披露说明`,
      });
    }
  }

  // 4. 逐份校验所有语言模板无缺失占位符
  for (const locale of locales) {
    for (const slug of LEGAL_SLUGS) {
      const rendered = renderLegalDocument({
        slug,
        locale,
        operator: op,
        repoRoot: params.repoRoot,
      });
      for (const missing of rendered.missingVariables) {
        if (!issues.some((i) => i.code === "MISSING_OPERATOR_FIELD" && i.field === missing)) {
          issues.push({
            code: "TEMPLATE_VARIABLE_MISSING",
            field: `${locale}/${slug}:${missing}`,
            message: `法律模板 ${locale}/${slug} 缺少变量 ${missing}`,
          });
        }
      }
    }
  }

  const allowedToPublishPublic = issues.length === 0;
  return {
    allowedToPublishPublic,
    keepPrivate: !allowedToPublishPublic,
    issues,
  };
}

/**
 * 判定法律版本是否构成重大变更（需触发用户下次写入前重签）。
 */
export function isMajorLegalChange(params: {
  slug: LegalSlug;
  previousChecksum: string | null;
  nextChecksum: string;
  explicitMandatory?: boolean;
}): boolean {
  if (!MANDATORY_LEGAL_SLUGS.has(params.slug)) {
    return false;
  }
  // 首次发布必选条款必须强制标记为 mandatory，防止注册页取不到必选政策（RC2-F004）
  if (params.previousChecksum === null) {
    return true;
  }
  if (params.previousChecksum === params.nextChecksum) {
    return false;
  }
  return Boolean(params.explicitMandatory ?? true);
}

export interface LegalRevisionRecord {
  id: string;
  slug: LegalSlug;
  locale: LegalLocale;
  revision: number;
  checksum: string;
  status: "draft" | "published" | "archived";
  mandatory: boolean;
  effectiveAt: Date | null;
  publishedAt: Date | null;
}

/**
 * 不可变发布新法律版本（绝不覆盖历史已发布行；旧 published 行归档为 archived，写入新 revision）。
 */
export async function publishLegalRevision(
  client: PoolClient,
  params: {
    slug: LegalSlug;
    locale: LegalLocale;
    operator: OperatorConfig;
    enabledServices?: EnabledServiceDisclosures;
    isProduction?: boolean;
    effectiveAt: Date;
    mandatory?: boolean;
    actorId: string | null;
    requestId: string;
    repoRoot?: string;
  },
): Promise<LegalRevisionRecord> {
  const rendered = renderLegalDocument({
    slug: params.slug,
    locale: params.locale,
    operator: params.operator,
    repoRoot: params.repoRoot,
  });

  if (rendered.missingVariables.length > 0) {
    throw new AppError("VALIDATION_ERROR", {
      message: `法律文档 ${params.locale}/${params.slug} 缺少必填主体变量，拒绝发布`,
      details: { missingVariables: rendered.missingVariables },
    });
  }

  const readiness = validateLegalPublicationReadiness({
    operator: params.operator,
    enabledServices: params.enabledServices,
    locales: [params.locale],
    isProduction: params.isProduction,
    repoRoot: params.repoRoot,
  });
  if (!readiness.allowedToPublishPublic) {
    throw new AppError("VALIDATION_ERROR", {
      message: "政策披露校验未通过，保持私有预览状态，拒绝发布",
      details: { issues: readiness.issues.map((i) => i.message).slice(0, 20) },
    });
  }

  const prevPublished = await client.query<{ checksum: string }>(
    `SELECT checksum FROM legal_documents
     WHERE slug = $1 AND locale = $2 AND status = 'published'
     LIMIT 1 FOR UPDATE`,
    [params.slug, params.locale],
  );
  const previousChecksum = prevPublished.rows[0]?.checksum ?? null;

  const maxRevRes = await client.query<{ max_rev: string }>(
    `SELECT COALESCE(MAX(revision), 0)::text AS max_rev
     FROM legal_documents WHERE slug = $1 AND locale = $2`,
    [params.slug, params.locale],
  );
  const nextRevision = Number(maxRevRes.rows[0]?.max_rev ?? "0") + 1;

  // 归档旧的已发布版本（绝不覆盖正文或摘要）
  await client.query(
    `UPDATE legal_documents
     SET status = 'archived', updated_at = now()
     WHERE slug = $1 AND locale = $2 AND status = 'published'`,
    [params.slug, params.locale],
  );

  const mandatory = isMajorLegalChange({
    slug: params.slug,
    previousChecksum,
    nextChecksum: rendered.checksum,
    explicitMandatory: params.mandatory,
  });

  const snapshot = {
    slug: params.slug,
    locale: params.locale,
    title: rendered.title,
    bodyMd: rendered.bodyMd,
    resolvedValues: rendered.resolvedValues,
    publishedBy: params.actorId,
  };

  const inserted = await client.query<{
    id: string;
    slug: LegalSlug;
    locale: LegalLocale;
    revision: string;
    checksum: string;
    status: "draft" | "published" | "archived";
    mandatory: boolean;
    effective_at: Date | null;
    published_at: Date | null;
  }>(
    `INSERT INTO legal_documents
       (slug, locale, revision, snapshot, checksum, status, effective_at, published_at, mandatory)
     VALUES ($1, $2, $3, $4::jsonb, $5, 'published', $6, now(), $7)
     RETURNING id::text, slug, locale, revision::text, checksum, status, mandatory, effective_at, published_at`,
    [
      params.slug,
      params.locale,
      nextRevision,
      JSON.stringify(snapshot),
      rendered.checksum,
      params.effectiveAt,
      mandatory,
    ],
  );

  const row = inserted.rows[0]!;

  await client.query(
    `INSERT INTO audit (actor_id, action, target, reason, masked_diff, request_id, result)
     VALUES ($1, 'legal.publish', $2, $3, $4::jsonb, $5, 'ok')`,
    [
      params.actorId,
      `legal:${params.locale}:${params.slug}:r${nextRevision}`,
      `发布法律文档 ${params.locale}/${params.slug} r${nextRevision}`,
      JSON.stringify({ revision: nextRevision, checksum: rendered.checksum, mandatory }),
      params.requestId,
    ],
  );

  return {
    id: row.id,
    slug: row.slug,
    locale: row.locale,
    revision: Number(row.revision),
    checksum: row.checksum,
    status: row.status,
    mandatory: row.mandatory,
    effectiveAt: row.effective_at,
    publishedAt: row.published_at,
  };
}

/**
 * 不可变回退法律版本：读取历史 revision 快照，生成全新的 published revision（绝不覆写历史行）。
 */
export async function revertLegalRevision(
  pool: Pool,
  params: {
    slug: LegalSlug;
    locale: LegalLocale;
    targetRevision: number;
    effectiveAt: Date;
    actorId: string | null;
    requestId: string;
  },
): Promise<LegalRevisionRecord> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const targetRes = await client.query<{
      snapshot: Record<string, unknown>;
      checksum: string;
      mandatory: boolean;
    }>(
      `SELECT snapshot, checksum, mandatory FROM legal_documents
       WHERE slug = $1 AND locale = $2 AND revision = $3
       LIMIT 1`,
      [params.slug, params.locale, params.targetRevision],
    );
    const target = targetRes.rows[0];
    if (!target) {
      throw new AppError("NOT_FOUND", {
        message: `找不到要回退的法律文档版本: ${params.locale}/${params.slug} r${params.targetRevision}`,
      });
    }

    const maxRevRes = await client.query<{ max_rev: string }>(
      `SELECT COALESCE(MAX(revision), 0)::text AS max_rev
       FROM legal_documents WHERE slug = $1 AND locale = $2`,
      [params.slug, params.locale],
    );
    const nextRevision = Number(maxRevRes.rows[0]?.max_rev ?? "0") + 1;

    await client.query(
      `UPDATE legal_documents
       SET status = 'archived', updated_at = now()
       WHERE slug = $1 AND locale = $2 AND status = 'published'`,
      [params.slug, params.locale],
    );

    const snapshot = {
      ...target.snapshot,
      revertedFromRevision: params.targetRevision,
      revertedBy: params.actorId,
    };

    const inserted = await client.query<{
      id: string;
      slug: LegalSlug;
      locale: LegalLocale;
      revision: string;
      checksum: string;
      status: "draft" | "published" | "archived";
      mandatory: boolean;
      effective_at: Date | null;
      published_at: Date | null;
    }>(
      `INSERT INTO legal_documents
         (slug, locale, revision, snapshot, checksum, status, effective_at, published_at, mandatory)
       VALUES ($1, $2, $3, $4::jsonb, $5, 'published', $6, now(), $7)
       RETURNING id::text, slug, locale, revision::text, checksum, status, mandatory, effective_at, published_at`,
      [
        params.slug,
        params.locale,
        nextRevision,
        JSON.stringify(snapshot),
        target.checksum,
        params.effectiveAt,
        target.mandatory,
      ],
    );

    const row = inserted.rows[0]!;
    await client.query(
      `INSERT INTO audit (actor_id, action, target, reason, masked_diff, request_id, result)
       VALUES ($1, 'legal.revert', $2, $3, $4::jsonb, $5, 'ok')`,
      [
        params.actorId,
        `legal:${params.locale}:${params.slug}:r${nextRevision}`,
        `回退至 r${params.targetRevision} 并生成新版本 r${nextRevision}`,
        JSON.stringify({ revertedFrom: params.targetRevision, revision: nextRevision }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return {
      id: row.id,
      slug: row.slug,
      locale: row.locale,
      revision: Number(row.revision),
      checksum: row.checksum,
      status: row.status,
      mandatory: row.mandatory,
      effectiveAt: row.effective_at,
      publishedAt: row.published_at,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
