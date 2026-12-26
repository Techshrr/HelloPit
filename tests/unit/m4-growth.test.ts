import { describe, expect, it } from "vitest";
import { getDefaultSection } from "@/modules/site/defaults";
import {
  addCalendarDays,
  assignCompetitionRanks,
  capContributionXp,
  computeLevelProgress,
  computeStreaks,
  diffCalendarDays,
  formatDayInTimeZone,
  isoWeekdayIndex,
  listDaysInMonth,
  monthStartDay,
  startOfDayInTimeZone,
  weekStartMonday,
} from "@/modules/growth";
import { expiresAtForDailyTask, periodKeyForTask } from "@/modules/tasks";
import { startDayForPeriod } from "@/modules/rankings";

describe("M4 growth/checkins/tasks/rankings 单元测试", () => {
  const defaultLevels = getDefaultSection("growth").levels;

  it("X001: 等级阈值判定（99+1 -> Lv.3 进度归零、满级防除零、负值显示截断 0）", () => {
    const at99 = computeLevelProgress(99, defaultLevels);
    expect(at99.level).toBe(2);
    expect(at99.nextLevelXp).toBe(100);
    expect(at99.xpToNext).toBe(1);

    const at100 = computeLevelProgress(100, defaultLevels);
    expect(at100.level).toBe(3);
    expect(at100.progressPercent).toBe(0);
    expect(at100.xpToNext).toBe(150);

    const at160 = computeLevelProgress(160, defaultLevels);
    expect(at160.level).toBe(3);
    expect(at160.progressPercent).toBe(40);
    expect(at160.xpToNext).toBe(90);

    const maxLv = computeLevelProgress(25000, defaultLevels);
    expect(maxLv.level).toBe(10);
    expect(maxLv.isMaxLevel).toBe(true);
    expect(maxLv.nextLevelXp).toBeNull();
    expect(maxLv.progressPercent).toBe(100);
    expect(Number.isFinite(maxLv.progressPercent)).toBe(true);

    const neg = computeLevelProgress(-15, defaultLevels);
    expect(neg.effectiveXp).toBe(0);
    expect(neg.level).toBe(1);
    expect(neg.xp).toBe(-15);
  });

  it("X003: 自然贡献日上限 40 XP 截断规则（38 + 15 只入 2 XP）", () => {
    const res = capContributionXp({
      rawXp: 15,
      dailyCap: 40,
      alreadyContributedToday: 38,
      itemCountToday: 0,
      itemMaxCount: 2,
    });
    expect(res.grantedXp).toBe(2);
    expect(res.reasonSuffix).toContain("40");

    const full = capContributionXp({
      rawXp: 5,
      dailyCap: 40,
      alreadyContributedToday: 40,
      itemCountToday: 0,
      itemMaxCount: 2,
    });
    expect(full.grantedXp).toBe(0);

    const countCapped = capContributionXp({
      rawXp: 5,
      dailyCap: 40,
      alreadyContributedToday: 10,
      itemCountToday: 2,
      itemMaxCount: 2,
    });
    expect(countCapped.grantedXp).toBe(0);
  });

  it("X006: 跨月及闰日（2028-02-28 -> 2028-02-29 -> 2028-03-01）日历相邻", () => {
    expect(addCalendarDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addCalendarDays("2028-02-29", 1)).toBe("2028-03-01");
    expect(diffCalendarDays("2028-03-01", "2028-02-28")).toBe(2);
    expect(listDaysInMonth("2028-02")).toHaveLength(29);
    expect(listDaysInMonth("2026-02")).toHaveLength(28);

    const leapStats = computeStreaks(
      [
        { day: "2028-02-28", kind: "actual" },
        { day: "2028-02-29", kind: "actual" },
        { day: "2028-03-01", kind: "actual" },
      ],
      "2028-03-01",
    );
    expect(leapStats.actualStreak).toBe(3);
    expect(leapStats.displayStreak).toBe(3);
    expect(leapStats.longest).toBe(3);
    expect(leapStats.actualTotal).toBe(3);
  });

  it("X009: 1–3 实签、4 漏、5–7 实签再补 4 -> 展示连签 7、累计实签 6、实际连签 3", () => {
    const beforeRepair = computeStreaks(
      [
        { day: "2026-12-01", kind: "actual" },
        { day: "2026-12-02", kind: "actual" },
        { day: "2026-12-03", kind: "actual" },
        { day: "2026-12-05", kind: "actual" },
        { day: "2026-12-06", kind: "actual" },
        { day: "2026-12-07", kind: "actual" },
      ],
      "2026-12-07",
    );
    expect(beforeRepair.displayStreak).toBe(3);
    expect(beforeRepair.actualStreak).toBe(3);
    expect(beforeRepair.actualTotal).toBe(6);

    const afterRepair = computeStreaks(
      [
        { day: "2026-12-01", kind: "actual" },
        { day: "2026-12-02", kind: "actual" },
        { day: "2026-12-03", kind: "actual" },
        { day: "2026-12-04", kind: "repair" },
        { day: "2026-12-05", kind: "actual" },
        { day: "2026-12-06", kind: "actual" },
        { day: "2026-12-07", kind: "actual" },
      ],
      "2026-12-07",
    );
    expect(afterRepair.displayStreak).toBe(7);
    expect(afterRepair.longest).toBe(7);
    expect(afterRepair.actualTotal).toBe(6);
    expect(afterRepair.actualStreak).toBe(3);
  });

  it("X005/时区边界: Asia/Shanghai 自然日与次日零点截止计算", () => {
    // 2026-12-26T16:30:00Z = 2026-12-27 00:30:00+08:00
    const d = new Date("2026-12-26T16:30:00Z");
    expect(formatDayInTimeZone(d, "Asia/Shanghai")).toBe("2026-12-27");
    expect(formatDayInTimeZone(d, "UTC")).toBe("2026-12-26");

    const nextMidnightUtc = expiresAtForDailyTask("2026-12-27", "Asia/Shanghai");
    expect(nextMidnightUtc.toISOString()).toBe("2026-12-27T16:00:00.000Z");

    const startUtc = startOfDayInTimeZone("2026-12-27", "Asia/Shanghai");
    expect(startUtc.toISOString()).toBe("2026-12-26T16:00:00.000Z");

    expect(periodKeyForTask("once", "2026-12-27")).toBe("once");
    expect(periodKeyForTask("day", "2026-12-27")).toBe("2026-12-27");
    expect(periodKeyForTask("lifetime", "2026-12-27")).toBe("lifetime");
  });

  it("X012: 榜单周期起点与竞赛排名（1, 1, 3）稳定顺序", () => {
    // 2026-12-27 为周日，周一起点为 2026-12-21
    expect(isoWeekdayIndex("2026-12-21")).toBe(0);
    expect(isoWeekdayIndex("2026-12-27")).toBe(6);
    expect(weekStartMonday("2026-12-27")).toBe("2026-12-21");
    expect(monthStartDay("2026-12-27")).toBe("2026-12-01");
    expect(startDayForPeriod("week", "2026-12-27")).toBe("2026-12-21");
    expect(startDayForPeriod("month", "2026-12-27")).toBe("2026-12-01");
    expect(startDayForPeriod("all", "2026-12-27")).toBe("1970-01-01");

    const ranked = assignCompetitionRanks([
      { userId: "2", score: 100, reachedAt: new Date("2026-12-02T00:00:00Z") },
      { userId: "1", score: 100, reachedAt: new Date("2026-12-01T00:00:00Z") },
      { userId: "3", score: 80, reachedAt: new Date("2026-12-01T00:00:00Z") },
    ]);
    expect(ranked.map((r) => ({ id: r.userId, rank: r.rank }))).toEqual([
      { id: "1", rank: 1 },
      { id: "2", rank: 1 },
      { id: "3", rank: 3 },
    ]);
  });
});
