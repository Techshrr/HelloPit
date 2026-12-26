import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { AppError } from "@/lib/http/errors";

export const LEGAL_SLUGS = [
  "terms",
  "privacy",
  "guidelines",
  "dmca",
  "cookies",
  "disclaimer",
  "about",
] as const;

export type LegalSlug = (typeof LEGAL_SLUGS)[number];

export const LEGAL_LOCALES = ["zh-CN", "en"] as const;
export type LegalLocale = (typeof LEGAL_LOCALES)[number];

export const MANDATORY_LEGAL_SLUGS: ReadonlySet<LegalSlug> = new Set([
  "terms",
  "privacy",
  "guidelines",
]);

/** legal/operator.json 全部 22 项运营主体变量键名。 */
export const OPERATOR_FIELD_KEYS = [
  "address",
  "ageRule",
  "contact",
  "copyrightContact",
  "copyrightProcess",
  "creditsUrl",
  "description",
  "disputes",
  "effectiveDate",
  "operator",
  "privacyContact",
  "processingBases",
  "processors",
  "regions",
  "registrations",
  "retention",
  "rights",
  "siteName",
  "siteUrl",
  "storageList",
  "transfers",
  "version",
] as const;

export type OperatorFieldKey = (typeof OPERATOR_FIELD_KEYS)[number];

/** 条件可选字段：无适用事实时允许留空（不冒填）。 */
export const CONDITIONAL_OPERATOR_FIELDS: ReadonlySet<OperatorFieldKey> = new Set([
  "registrations",
]);

const nullableFieldSchema = z.string().trim().min(1).nullable();

export const OperatorConfigSchema = z.strictObject({
  address: nullableFieldSchema,
  ageRule: nullableFieldSchema,
  contact: nullableFieldSchema,
  copyrightContact: nullableFieldSchema,
  copyrightProcess: nullableFieldSchema,
  creditsUrl: nullableFieldSchema,
  description: nullableFieldSchema,
  disputes: nullableFieldSchema,
  effectiveDate: nullableFieldSchema,
  operator: nullableFieldSchema,
  privacyContact: nullableFieldSchema,
  processingBases: nullableFieldSchema,
  processors: nullableFieldSchema,
  regions: nullableFieldSchema,
  registrations: nullableFieldSchema,
  retention: nullableFieldSchema,
  rights: nullableFieldSchema,
  siteName: nullableFieldSchema,
  siteUrl: nullableFieldSchema,
  storageList: nullableFieldSchema,
  transfers: nullableFieldSchema,
  version: nullableFieldSchema,
});

export type OperatorConfig = z.infer<typeof OperatorConfigSchema>;

export interface LoadedLegalTemplate {
  slug: LegalSlug;
  locale: LegalLocale;
  title: string;
  bodyMd: string;
  placeholders: OperatorFieldKey[];
  checksum: string;
}

const PLACEHOLDER_RE = /\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g;

export function isLegalSlug(value: string): value is LegalSlug {
  return (LEGAL_SLUGS as readonly string[]).includes(value);
}

export function isLegalLocale(value: string): value is LegalLocale {
  return (LEGAL_LOCALES as readonly string[]).includes(value);
}

export function computeLegalChecksum(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

function extractTitle(bodyMd: string, fallback: string): string {
  const heading = bodyMd
    .split(/\r?\n/)
    .find((line) => line.trim().startsWith("# "));
  return heading ? heading.trim().replace(/^#\s+/, "") : fallback;
}

export function extractTemplatePlaceholders(bodyMd: string): OperatorFieldKey[] {
  const found = new Set<OperatorFieldKey>();
  for (const match of bodyMd.matchAll(PLACEHOLDER_RE)) {
    const key = match[1];
    if (!key) continue;
    if (!(OPERATOR_FIELD_KEYS as readonly string[]).includes(key)) {
      throw new AppError("INTERNAL_ERROR", {
        message: `法律模板包含未知变量: {{${key}}}`,
        details: { variable: key },
      });
    }
    found.add(key as OperatorFieldKey);
  }
  return [...found].sort();
}

export function loadLegalTemplate(
  slug: LegalSlug,
  locale: LegalLocale,
  repoRoot: string = process.cwd(),
): LoadedLegalTemplate {
  const filePath = path.join(repoRoot, "legal", locale, `${slug}.md`);
  if (!fs.existsSync(filePath)) {
    throw new AppError("NOT_FOUND", {
      message: `缺少法律模板文件: legal/${locale}/${slug}.md`,
    });
  }
  const bodyMd = fs.readFileSync(filePath, "utf8");
  const placeholders = extractTemplatePlaceholders(bodyMd);
  return {
    slug,
    locale,
    title: extractTitle(bodyMd, slug),
    bodyMd,
    placeholders,
    checksum: computeLegalChecksum(bodyMd),
  };
}

export function loadAllLegalTemplates(
  repoRoot: string = process.cwd(),
): LoadedLegalTemplate[] {
  const list: LoadedLegalTemplate[] = [];
  for (const locale of LEGAL_LOCALES) {
    for (const slug of LEGAL_SLUGS) {
      list.push(loadLegalTemplate(slug, locale, repoRoot));
    }
  }
  return list;
}

/**
 * 读取 legal/operator.json。严格保持 null 空项绝不冒填。
 */
export function loadOperatorConfig(
  filePath: string = path.join(process.cwd(), "legal", "operator.json"),
): OperatorConfig {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  const parsed = OperatorConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", {
      message: "legal/operator.json 结构不符合 22 项运营主体契约",
    });
  }
  return parsed.data;
}
