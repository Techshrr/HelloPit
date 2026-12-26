/**
 * 本地弱口令与常见泄露词表（离线校验，绝不把密码发往外部 API）。
 * 覆盖高频弱密码、键盘序列、连续字符及常见社区默认词。
 */
const COMMON_WEAK_PASSWORDS = new Set<string>([
  "123456789012345",
  "1234567890123456",
  "12345678901234567890",
  "000000000000000",
  "111111111111111",
  "123123123123123",
  "qwertyuiopasdfg",
  "qwertyuiopasdfghjkl",
  "passwordpassword",
  "password1234567",
  "password12345678",
  "admin1234567890",
  "administrator123",
  "letmeinletmein1",
  "welcome12345678",
  "iloveyouiloveyou",
  "openforum123456",
  "openforumadmin1",
  "changemechangeme",
  "trustno1trustno1",
  "sunshine1234567",
  "football1234567",
  "monkey123456789",
  "dragon123456789",
  "master123456789",
  "shadow123456789",
  "princess1234567",
  "superman1234567",
  "p@ssw0rdp@ssw0rd",
  "abc123abc123abc",
  "qazwsxedcrfvtgb",
  "1qaz2wsx3edc4rfv",
  "zaq12wsxcde34rfv",
  "abcdefghijklmno",
  "abcdefghijklmnop",
  "zyxwvutsrqponml",
  "aaaaaa111111111",
  "thisisapassword",
  "mysecretpassword",
  "correcthorsebatterystaple",
  "nihao1234567890",
  "woaini123456789",
  "wodemima1234567",
  "mima12345678901",
  "shequ1234567890",
]);

const SEQUENTIAL_PATTERNS = [
  "01234567890123456789",
  "98765432109876543210",
  "abcdefghijklmnopqrstuvwxyz",
  "zyxwvutsrqponmlkjihgfedcba",
  "qwertyuiopasdfghjklzxcvbnm",
];

function isRepeatedSingleChar(input: string): boolean {
  const chars = [...input];
  if (chars.length === 0) return true;
  return chars.every((c) => c === chars[0]);
}

function isSimpleRepeatedBlock(input: string): boolean {
  for (let blockLen = 1; blockLen <= 4; blockLen++) {
    if (input.length % blockLen !== 0) continue;
    const block = input.slice(0, blockLen);
    if (block.repeat(input.length / blockLen) === input) {
      return true;
    }
  }
  return false;
}

export interface PasswordContext {
  username?: string;
  email?: string;
  siteName?: string;
}

export interface PasswordPolicyCheckResult {
  ok: boolean;
  reason?: string;
}

/**
 * 校验密码是否命中弱口令黑名单、简单重复/序列或与用户名/邮箱高度相似。
 * 注意：调用方应保留原始密码用于哈希，仅在比较时使用小写折叠副本。
 */
export function checkWeakPassword(
  rawPassword: string,
  context: PasswordContext = {},
): PasswordPolicyCheckResult {
  const normalized = rawPassword.normalize("NFC");
  const codePoints = [...normalized];
  if (codePoints.length < 15) {
    return { ok: false, reason: "密码长度至少需要 15 个字符（允许空格）" };
  }
  if (codePoints.length > 128) {
    return { ok: false, reason: "密码长度不能超过 128 个字符" };
  }

  const folded = normalized.toLowerCase();
  const compact = folded.replace(/[\s_-]+/g, "");

  if (COMMON_WEAK_PASSWORDS.has(folded) || COMMON_WEAK_PASSWORDS.has(compact)) {
    return { ok: false, reason: "此密码过于常见，请更换为更难猜测的短语" };
  }

  if (isRepeatedSingleChar(compact) || isSimpleRepeatedBlock(compact)) {
    return { ok: false, reason: "密码不能仅由重复字符或简单循环片段组成" };
  }

  for (const seq of SEQUENTIAL_PATTERNS) {
    if (compact.length >= 15 && seq.includes(compact)) {
      return { ok: false, reason: "密码不能是简单的连续键盘或数字序列" };
    }
  }

  // 与用户名相似拦截
  if (context.username) {
    const uname = context.username.trim().toLowerCase().replace(/[\s_-]+/g, "");
    if (uname.length >= 3 && compact.includes(uname) && compact.length - uname.length <= 6) {
      return { ok: false, reason: "密码不能与用户名过于相似" };
    }
  }

  // 与邮箱本地部分/完整邮箱相似拦截
  if (context.email) {
    const emailLower = context.email.trim().toLowerCase().replace(/[\s_-]+/g, "");
    const localPart = (context.email.trim().toLowerCase().split("@")[0] ?? "").replace(/[\s_-]+/g, "");
    if (emailLower.length >= 5 && compact.includes(emailLower)) {
      return { ok: false, reason: "密码不能包含邮箱地址" };
    }
    if (localPart.length >= 4 && compact.includes(localPart) && compact.length - localPart.length <= 6) {
      return { ok: false, reason: "密码不能与邮箱名称过于相似" };
    }
  }

  // 与站名相似拦截
  if (context.siteName) {
    const siteLower = context.siteName.trim().toLowerCase().replace(/[\s_-]+/g, "");
    if (siteLower.length >= 4 && compact.includes(siteLower) && compact.length - siteLower.length <= 6) {
      return { ok: false, reason: "密码不能仅基于站点名称派生" };
    }
  }

  return { ok: true };
}
