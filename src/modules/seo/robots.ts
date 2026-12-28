/**
 * robots.txt 生成器（docs/09）：
 * - 区分搜索抓取偏好（searchBots）与 AI 训练爬虫偏好（trainingBots）
 * - 所有具体 UA 段均完整继承敏感路径排除
 * - 切勿禁抓需要读取 noindex 的公开页面（如 /search 或 ?sort=/?only_op=）
 */

export const SENSITIVE_ROBOTS_DISALLOW_PATHS = [
  "/admin",
  "/admin/",
  "/api",
  "/api/",
  "/settings",
  "/settings/",
  "/jump",
  "/jump/",
  "/install",
  "/install/",
  "/mod",
  "/mod/",
  "/drafts",
  "/drafts/",
  "/notifications",
  "/notifications/",
  "/me",
  "/me/",
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/complete-signup",
  "/waitlist",
  "/invite",
  "/invite/",
  "/maintenance",
] as const;

export const AI_TRAINING_BOT_USER_AGENTS = [
  "GPTBot",
  "ChatGPT-User",
  "CCBot",
  "anthropic-ai",
  "ClaudeBot",
  "Google-Extended",
  "Bytespider",
  "PerplexityBot",
] as const;

export interface RobotsTxtOptions {
  origin: string;
  sitePublic: boolean;
  searchBots: "allow" | "disallow";
  trainingBots: "allow" | "disallow";
}

function appendSensitiveDisallows(lines: string[]): void {
  for (const p of SENSITIVE_ROBOTS_DISALLOW_PATHS) {
    lines.push(`Disallow: ${p}`);
  }
}

export function buildRobotsTxt(options: RobotsTxtOptions): string {
  const origin = options.origin.replace(/\/+$/, "");
  const lines: string[] = [];

  if (!options.sitePublic) {
    lines.push("User-agent: *");
    lines.push("Disallow: /");
    lines.push("");
    for (const bot of AI_TRAINING_BOT_USER_AGENTS) {
      lines.push(`User-agent: ${bot}`);
      lines.push("Disallow: /");
      lines.push("");
    }
    return lines.join("\n").trimEnd() + "\n";
  }

  // 通用搜索引擎抓取规则
  lines.push("User-agent: *");
  if (options.searchBots === "disallow") {
    lines.push("Disallow: /");
  } else {
    lines.push("Allow: /");
    appendSensitiveDisallows(lines);
  }
  lines.push("");

  // AI 训练偏好（无论允许或禁止，均完整继承敏感路径排除）
  for (const bot of AI_TRAINING_BOT_USER_AGENTS) {
    lines.push(`User-agent: ${bot}`);
    if (options.trainingBots === "disallow" || options.searchBots === "disallow") {
      lines.push("Disallow: /");
    } else {
      lines.push("Allow: /");
      appendSensitiveDisallows(lines);
    }
    lines.push("");
  }

  if (options.searchBots === "allow") {
    lines.push(`Sitemap: ${origin}/sitemap.xml`);
  }

  return lines.join("\n").trimEnd() + "\n";
}
