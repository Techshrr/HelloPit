import { z } from "zod";

const AppEnvSchema = z.enum(["development", "test", "staging", "production"]);
const StorageDriverSchema = z.enum(["local", "s3"]);
const MaintenanceFlagSchema = z.enum(["0", "1", "true", "false"]).optional();

const nonEmptyUrl = (label: string) =>
  z
    .string()
    .trim()
    .url(`${label} 必须是合法 URL`)
    .refine(
      (value) => !value.includes("\n") && !value.includes("\r"),
      `${label} 不能包含换行符`,
    );

const optionalUrl = z.union([z.literal(""), z.string().trim().url()]).optional();
const optionalHexSecret = z
  .union([
    z.literal(""),
    z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]{64,}$/, "密钥需至少 32 字节（64 位十六进制字符）"),
  ])
  .optional();

const requiredHexSecret = (label: string) =>
  z
    .string()
    .trim()
    .regex(/^[0-9a-fA-F]{64,}$/, `${label} 需至少 32 字节（64 位十六进制字符）`);

const baseEnvShape = {
  APP_ENV: AppEnvSchema.default("development"),
  APP_URL: nonEmptyUrl("APP_URL").default("http://127.0.0.1:3000"),
  APP_VERSION: z.string().trim().default("1.2.0-rc4.2"),
  TRUSTED_PROXIES: z.string().trim().default(""),
  MAINTENANCE_MODE: MaintenanceFlagSchema,
  STORAGE_DRIVER: StorageDriverSchema.default("local"),
  UPLOAD_DIR: z.string().trim().default("/data/uploads"),
  S3_ENDPOINT: optionalUrl,
  S3_REGION: z.string().trim().optional(),
  S3_BUCKET: z.string().trim().optional(),
  S3_ACCESS_KEY_ID: z.string().trim().optional(),
  S3_SECRET_ACCESS_KEY: z.string().trim().optional(),
  MEILISEARCH_URL: optionalUrl,
  MEILISEARCH_SEARCH_KEY: z.string().trim().optional(),
  MEILISEARCH_INDEX_KEY: z.string().trim().optional(),
  MEILISEARCH_MASTER_KEY: z.string().trim().optional(),
  BOOTSTRAP_SMTP_URL: optionalUrl,
  BOOTSTRAP_FROM: z.string().trim().optional(),
  SMTP_ALLOWED_HOSTS: z.string().trim().optional(),
  GOOGLE_CLIENT_ID: z.string().trim().optional(),
  GOOGLE_CLIENT_SECRET: z.string().trim().optional(),
  GITHUB_CLIENT_ID: z.string().trim().optional(),
  GITHUB_CLIENT_SECRET: z.string().trim().optional(),
  TURNSTILE_SITE_KEY: z.string().trim().optional(),
  TURNSTILE_SECRET_KEY: z.string().trim().optional(),
  UPDATER_URL: optionalUrl,
  UPDATER_INTERNAL_SECRET: optionalHexSecret,
  RELEASE_MANIFEST_URL: optionalUrl,
  RELEASE_PUBLIC_KEY: z.string().trim().optional(),
  ALLOWED_IMAGE_REPO: z.string().trim().optional(),
  BACKUP_DESTINATION: z.string().trim().optional(),
  APP_KEY_ID: z.string().trim().default("k1"),
};

export const WebEnvSchema = z
  .object({
    ...baseEnvShape,
    DATABASE_URL: nonEmptyUrl("DATABASE_URL"),
    REDIS_URL: optionalUrl,
    APP_ENCRYPTION_KEY: requiredHexSecret("APP_ENCRYPTION_KEY"),
    SESSION_PEPPER: requiredHexSecret("SESSION_PEPPER"),
    CSRF_SECRET: requiredHexSecret("CSRF_SECRET"),
  })
  .superRefine((val, ctx) => {
    if (val.STORAGE_DRIVER === "s3") {
      for (const key of [
        "S3_ENDPOINT",
        "S3_REGION",
        "S3_BUCKET",
        "S3_ACCESS_KEY_ID",
        "S3_SECRET_ACCESS_KEY",
      ] as const) {
        if (!val[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `STORAGE_DRIVER=s3 时必须提供 ${key}`,
          });
        }
      }
    }
    if (val.APP_ENV === "production" && val.APP_URL.startsWith("http://")) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_URL"],
        message: "生产环境 APP_URL 必须使用 HTTPS",
      });
    }
  });

export const WorkerEnvSchema = z.object({
  ...baseEnvShape,
  DATABASE_URL: nonEmptyUrl("DATABASE_URL"),
  REDIS_URL: optionalUrl,
  APP_ENCRYPTION_KEY: requiredHexSecret("APP_ENCRYPTION_KEY"),
});

export const CliEnvSchema = z.object({
  ...baseEnvShape,
  DATABASE_URL: nonEmptyUrl("DATABASE_URL"),
  REDIS_URL: optionalUrl,
  APP_ENCRYPTION_KEY: optionalHexSecret,
  SESSION_PEPPER: optionalHexSecret,
  CSRF_SECRET: optionalHexSecret,
});

export const MigrationEnvSchema = z.object({
  APP_ENV: AppEnvSchema.default("development"),
  APP_VERSION: z.string().trim().default("1.2.0-rc4.2"),
  MIGRATION_DATABASE_URL: nonEmptyUrl("MIGRATION_DATABASE_URL"),
});

export type EnvProfile = "web" | "worker" | "cli" | "migration";
export type WebEnv = z.infer<typeof WebEnvSchema>;
export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;
export type CliEnv = z.infer<typeof CliEnvSchema>;
export type MigrationEnv = z.infer<typeof MigrationEnvSchema>;

function formatEnvIssues(profile: EnvProfile, issues: z.ZodIssue[]): string {
  // 仅输出变量名和校验说明，绝不回显变量值。
  const lines = issues.map(
    (issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`,
  );
  return `[env:${profile}] 环境变量校验失败:\n${lines.join("\n")}`;
}

export function parseEnv(
  profile: "web",
  source?: Record<string, string | undefined>,
): WebEnv;
export function parseEnv(
  profile: "worker",
  source?: Record<string, string | undefined>,
): WorkerEnv;
export function parseEnv(
  profile: "cli",
  source?: Record<string, string | undefined>,
): CliEnv;
export function parseEnv(
  profile: "migration",
  source?: Record<string, string | undefined>,
): MigrationEnv;
export function parseEnv(
  profile: EnvProfile,
  source: Record<string, string | undefined> = process.env,
): WebEnv | WorkerEnv | CliEnv | MigrationEnv {
  const schema =
    profile === "web"
      ? WebEnvSchema
      : profile === "worker"
        ? WorkerEnvSchema
        : profile === "cli"
          ? CliEnvSchema
          : MigrationEnvSchema;

  const result = schema.safeParse(source);
  if (!result.success) {
    throw new Error(formatEnvIssues(profile, result.error.issues));
  }
  return result.data;
}

export function isMaintenanceMode(
  source: Record<string, string | undefined> = process.env,
): boolean {
  const raw = source.MAINTENANCE_MODE?.trim().toLowerCase();
  return raw === "1" || raw === "true";
}

export function parseTrustedProxies(
  raw: string | undefined = process.env.TRUSTED_PROXIES,
): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}
