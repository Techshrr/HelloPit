import fs from "node:fs";
import path from "node:path";
import { closeAllPools, getAppPool } from "@/db/client";
import { parseEnv } from "@/lib/env";
import { issueSiteClaimToken } from "@/modules/install";
import { NodemailerSmtpAdapter, parseBootstrapSmtpConfig } from "@/modules/mail";

function loadDotEnvIfPresent(): void {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (process.env[key] !== undefined) continue;
    process.env[key] = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
}

function parseArgs(argv: string[]): {
  email?: string;
  siteName?: string;
  contactEmail?: string;
  reissue: boolean;
} {
  let email: string | undefined;
  let siteName: string | undefined;
  let contactEmail: string | undefined;
  let reissue = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--reissue") {
      reissue = true;
    } else if (arg === "--email" && argv[i + 1]) {
      email = argv[++i];
    } else if (arg === "--site-name" && argv[i + 1]) {
      siteName = argv[++i];
    } else if (arg === "--contact-email" && argv[i + 1]) {
      contactEmail = argv[++i];
    }
  }

  return { email, siteName, contactEmail, reissue };
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const env = parseEnv("cli");
  const args = parseArgs(process.argv.slice(2));
  const email = args.email ?? process.env.ADMIN_EMAIL;

  if (!email) {
    process.stderr.write(
      "用法: pnpm site:claim --email admin@example.invalid [--site-name 站点名] [--reissue]\n",
    );
    process.exitCode = 1;
    return;
  }

  if (!env.APP_ENCRYPTION_KEY) {
    process.stderr.write("[site:claim] 缺少 APP_ENCRYPTION_KEY，无法加密认领载荷。\n");
    process.exitCode = 1;
    return;
  }

  const pool = getAppPool();
  const siteName = args.siteName ?? "OpenForum";
  const smtpConfig = parseBootstrapSmtpConfig({
    smtpUrl: env.BOOTSTRAP_SMTP_URL,
    fromEmail: env.BOOTSTRAP_FROM,
    fromName: siteName,
    appEnv: env.APP_ENV,
  });
  const adapter = new NodemailerSmtpAdapter(smtpConfig, {
    appEnv: env.APP_ENV,
    allowedHostsRaw: env.SMTP_ALLOWED_HOSTS,
  });

  try {
    // 预检数据库连接与关键表迁移状态
    const tableCheck = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS(
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name = 'auth_challenges'
       ) AS exists`,
    );
    if (!tableCheck.rows[0]?.exists) {
      throw new Error("数据库尚未完成迁移（缺少 auth_challenges 表），请先执行 pnpm db:migrate");
    }

    // 预检 SMTP 连接可达性
    await adapter.verifyConnection();

    const result = await issueSiteClaimToken(pool, {
      email,
      siteName,
      appUrl: env.APP_URL,
      contactEmail: args.contactEmail,
      reissue: args.reissue,
      adapter,
    });

    // 铁律：终端仅输出路径提示与有效期，绝不打印明文认领令牌或完整带 token URL
    process.stdout.write(
      [
        `[site:claim] 认领邮件已发送至管理员邮箱${result.reissued ? "（已作废旧令牌）" : ""}。`,
        `[site:claim] 请在邮件中打开认领链接，或前往路径：${result.installPath}`,
        `[site:claim] 有效期至：${result.expiresAt}`,
      ].join("\n") + "\n",
    );
  } finally {
    adapter.close();
    await closeAllPools();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "初始化认领失败";
  process.stderr.write(`[site:claim] 错误: ${message}\n`);
  process.exitCode = 1;
});
