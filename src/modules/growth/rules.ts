import type { GrowthEventsSchema, GrowthLevelsArraySchema } from "@/contracts/settings";
import type { z } from "zod";

export type LevelRuleItem = z.infer<typeof GrowthLevelsArraySchema>[number];
export type GrowthEventsConfig = z.infer<typeof GrowthEventsSchema>;

export interface ComputedLevelProgress {
  xp: number;
  effectiveXp: number;
  level: number;
  levelName: string;
  minXp: number;
  nextLevelXp: number | null;
  xpToNext: number;
  progressPercent: number;
  isMaxLevel: boolean;
  benefits: LevelRuleItem["benefits"];
  icon: string;
  color: string;
}

const DEFAULT_FALLBACK_BENEFITS: LevelRuleItem["benefits"] = {
  maxDrafts: 10,
  signatureMax: 0,
  pins: 0,
  frame: false,
  customColor: false,
  applyGiveaway: false,
};

/**
 * 纯函数：根据已发布等级规则计算有效 XP 对应的等级与进度。
 * - 内部允许负余额，展示与判级一律取 max(0, xp)
 * - 满级防除零，progressPercent 固定 100、nextLevelXp 为 null
 * - 恰逢门槛（例如 99+1=100 升 Lv.3）进度归零 (0%)
 */
export function computeLevelProgress(
  rawXp: number,
  rules: ReadonlyArray<LevelRuleItem>,
): ComputedLevelProgress {
  const sorted = [...rules].sort((a, b) => a.level - b.level);
  const safeXp = Number.isFinite(rawXp) ? Math.trunc(rawXp) : 0;
  const effectiveXp = Math.max(0, safeXp);

  if (sorted.length === 0) {
    return {
      xp: safeXp,
      effectiveXp,
      level: 1,
      levelName: "Lv.1",
      minXp: 0,
      nextLevelXp: null,
      xpToNext: 0,
      progressPercent: 100,
      isMaxLevel: true,
      benefits: DEFAULT_FALLBACK_BENEFITS,
      icon: "User",
      color: "#64748b",
    };
  }

  let currentIndex = 0;
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    if (item && effectiveXp >= item.minXp) {
      currentIndex = i;
    } else {
      break;
    }
  }

  const current = sorted[currentIndex]!;
  const next = sorted[currentIndex + 1] ?? null;

  if (!next) {
    return {
      xp: safeXp,
      effectiveXp,
      level: current.level,
      levelName: current.name,
      minXp: current.minXp,
      nextLevelXp: null,
      xpToNext: 0,
      progressPercent: 100,
      isMaxLevel: true,
      benefits: current.benefits,
      icon: current.icon ?? "Star",
      color: current.color ?? "#64748b",
    };
  }

  const span = next.minXp - current.minXp;
  const gained = Math.max(0, effectiveXp - current.minXp);
  const progressPercent =
    span > 0 ? Math.min(100, Math.max(0, Math.floor((gained / span) * 100))) : 100;

  return {
    xp: safeXp,
    effectiveXp,
    level: current.level,
    levelName: current.name,
    minXp: current.minXp,
    nextLevelXp: next.minXp,
    xpToNext: Math.max(0, next.minXp - effectiveXp),
    progressPercent,
    isMaxLevel: false,
    benefits: current.benefits,
    icon: current.icon ?? "User",
    color: current.color ?? "#64748b",
  };
}

/**
 * 将 Date 按指定 IANA 时区格式化为 YYYY-MM-DD（站点自然日）。
 * 严禁使用 UTC 截断或 24h 秒数推算。
 */
export function formatDayInTimeZone(date: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function isValidDateKey(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [yStr, mStr, dStr] = day.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * 在日历日期上加减整数天（天然正确处理跨月、跨年、闰年 2/28→2/29→3/1）。
 */
export function addCalendarDays(day: string, offsetDays: number): string {
  const [yStr, mStr, dStr] = day.split("-");
  const dt = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr)));
  dt.setUTCDate(dt.getUTCDate() + offsetDays);
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 返回 dayA - dayB 的自然日差（dayA 晚于 dayB 时为正）。 */
export function diffCalendarDays(dayA: string, dayB: string): number {
  const [ya, ma, da] = dayA.split("-").map(Number);
  const [yb, mb, db] = dayB.split("-").map(Number);
  const utcA = Date.UTC(ya!, ma! - 1, da!);
  const utcB = Date.UTC(yb!, mb! - 1, db!);
  return Math.round((utcA - utcB) / 86_400_000);
}

export function monthKeyOfDay(day: string): string {
  return day.slice(0, 7);
}

export function isValidMonthKey(month: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(month)) return false;
  const m = Number(month.slice(5, 7));
  return m >= 1 && m <= 12;
}

export function listDaysInMonth(month: string): string[] {
  const [yStr, mStr] = month.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const totalDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const days: string[] = [];
  for (let d = 1; d <= totalDays; d++) {
    days.push(`${yStr}-${mStr}-${String(d).padStart(2, "0")}`);
  }
  return days;
}

/** 返回周一为 0、周日为 6 的星期索引（严格对齐中国习惯周一至周日排列）。 */
export function isoWeekdayIndex(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  const utcDay = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return (utcDay + 6) % 7;
}

export function weekStartMonday(day: string): string {
  return addCalendarDays(day, -isoWeekdayIndex(day));
}

export function monthStartDay(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

/**
 * 计算站点时区中某个自然日 00:00:00 对应的 UTC Date。
 */
export function startOfDayInTimeZone(day: string, timeZone: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  // 初猜为 UTC 同日 00:00，再用 Intl 计算时区偏移修正（兼容 DST）
  const approxUtcMs = Date.UTC(y!, m! - 1, d!, 0, 0, 0);
  const readLocalMs = (utcMs: number): number => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(utcMs));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const hr = get("hour") === 24 ? 0 : get("hour");
    return Date.UTC(get("year"), get("month") - 1, get("day"), hr, get("minute"), get("second"));
  };

  const offset1 = readLocalMs(approxUtcMs) - approxUtcMs;
  const candidate1 = approxUtcMs - offset1;
  const offset2 = readLocalMs(candidate1) - candidate1;
  return new Date(approxUtcMs - offset2);
}

/**
 * 计算自然贡献类每日奖励截断值：
 * - 单项先核对当天次数上限（<= 0 则返回 0）
 * - 再受全局 dailyContributionCap（默认 40）剩余额度截断
 */
export function capContributionXp(params: {
  rawXp: number;
  dailyCap: number;
  alreadyContributedToday: number;
  itemCountToday: number;
  itemMaxCount: number;
}): { grantedXp: number; reasonSuffix: string | null } {
  const raw = Math.max(0, Math.trunc(params.rawXp));
  if (raw === 0) {
    return { grantedXp: 0, reasonSuffix: "零分值规则" };
  }
  if (params.itemCountToday >= params.itemMaxCount) {
    return { grantedXp: 0, reasonSuffix: "已达当日该类次数上限" };
  }
  const remaining = Math.max(0, Math.trunc(params.dailyCap) - Math.max(0, Math.trunc(params.alreadyContributedToday)));
  if (remaining <= 0) {
    return { grantedXp: 0, reasonSuffix: "已达当日贡献上限" };
  }
  if (raw > remaining) {
    return {
      grantedXp: remaining,
      reasonSuffix: `受当日贡献上限 ${params.dailyCap} XP 截断（实发 ${remaining}/${raw}）`,
    };
  }
  return { grantedXp: raw, reasonSuffix: null };
}

/** 贡献类经验来源（受 40 XP 自然贡献日上限约束）。 */
export const CONTRIBUTION_XP_KINDS = new Set<string>(["topic", "like", "accepted"]);

/** 校验某账本 kind 是否属于自然贡献类。 */
export function isContributionXpKind(kind: string): boolean {
  return CONTRIBUTION_XP_KINDS.has(kind);
}

/**
 * 纯函数：根据全部签到日历记录与当前站点日，精确重算实签/展示连签与最长连签。
 * - actualTotal：仅计 kind === 'actual'
 * - actualStreak：仅计连续 actual（未签今日但昨日已签则保持昨日连签）
 * - displayStreak：计连续 actual | repair
 * - longest：历史最长连续 actual | repair
 */
export function computeStreaks(
  records: ReadonlyArray<{ day: string; kind: "actual" | "repair" }>,
  todayDay: string,
): {
  actualTotal: number;
  actualStreak: number;
  displayStreak: number;
  longest: number;
  lastDay: string | null;
} {
  const actualDays = new Set<string>();
  const allDays = new Set<string>();
  let lastDay: string | null = null;

  for (const r of records) {
    if (r.day > todayDay) continue;
    allDays.add(r.day);
    if (r.kind === "actual") {
      actualDays.add(r.day);
    }
    if (!lastDay || r.day > lastDay) {
      lastDay = r.day;
    }
  }

  const yesterdayDay = addCalendarDays(todayDay, -1);

  let actualStreak = 0;
  let actualAnchor: string | null = actualDays.has(todayDay)
    ? todayDay
    : actualDays.has(yesterdayDay)
      ? yesterdayDay
      : null;
  while (actualAnchor && actualDays.has(actualAnchor)) {
    actualStreak += 1;
    actualAnchor = addCalendarDays(actualAnchor, -1);
  }

  let displayStreak = 0;
  let displayAnchor: string | null = allDays.has(todayDay)
    ? todayDay
    : allDays.has(yesterdayDay)
      ? yesterdayDay
      : null;
  while (displayAnchor && allDays.has(displayAnchor)) {
    displayStreak += 1;
    displayAnchor = addCalendarDays(displayAnchor, -1);
  }

  const sortedAll = [...allDays].sort();
  let longest = 0;
  let curRun = 0;
  let prev: string | null = null;
  for (const d of sortedAll) {
    if (prev && addCalendarDays(prev, 1) === d) {
      curRun += 1;
    } else {
      curRun = 1;
    }
    if (curRun > longest) longest = curRun;
    prev = d;
  }

  return {
    actualTotal: actualDays.size,
    actualStreak,
    displayStreak,
    longest,
    lastDay,
  };
}

/**
 * 纯函数：竞赛排名（1, 1, 3），同分同名次；排序依据 score DESC, reachedAt ASC, userId ASC。
 */
export function assignCompetitionRanks<
  T extends { score: number; reachedAt: Date; userId: string },
>(rows: ReadonlyArray<T>): Array<T & { rank: number }> {
  const sorted = [...rows].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const tDiff = a.reachedAt.getTime() - b.reachedAt.getTime();
    if (tDiff !== 0) return tDiff;
    return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
  });

  const out: Array<T & { rank: number }> = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]!;
    const prev = i > 0 ? out[i - 1]! : null;
    const rank = prev && prev.score === cur.score ? prev.rank : i + 1;
    out.push({ ...cur, rank });
  }
  return out;
}
