import { describe, expect, it } from "vitest";
import {
  COMMENT_PAGE_SIZE,
  TOPIC_PAGE_SIZE,
  floorToPage,
  mergePinnedIds,
  normalizeTopicSort,
  pageFloorRange,
  parseStrictPageParam,
} from "@/modules/community-read";
import { computeCommentHotScore, getLocalDayBoundsUtc } from "@/modules/wallet";
import { getNotificationPriority } from "@/modules/notifications";

describe("M4 engage 单元测试", () => {
  it("严格校验列表/详情页码参数", () => {
    expect(parseStrictPageParam(undefined)).toEqual({ ok: true, page: 1 });
    expect(parseStrictPageParam("")).toEqual({ ok: true, page: 1 });
    expect(parseStrictPageParam("1")).toEqual({ ok: true, page: 1 });
    expect(parseStrictPageParam("3")).toEqual({ ok: true, page: 3 });

    expect(parseStrictPageParam("0")).toEqual({ ok: false, reason: "invalid" });
    expect(parseStrictPageParam("-1")).toEqual({ ok: false, reason: "invalid" });
    expect(parseStrictPageParam("abc")).toEqual({ ok: false, reason: "invalid" });
    expect(parseStrictPageParam("1.5")).toEqual({ ok: false, reason: "invalid" });
    expect(parseStrictPageParam("01")).toEqual({ ok: false, reason: "invalid" });
    expect(parseStrictPageParam("99999")).toEqual({ ok: false, reason: "invalid" });
  });

  it("归一化榜单排序参数", () => {
    expect(normalizeTopicSort(undefined)).toBe("active");
    expect(normalizeTopicSort("latest")).toBe("latest");
    expect(normalizeTopicSort("hot")).toBe("hot");
    expect(normalizeTopicSort("featured")).toBe("featured");
    expect(normalizeTopicSort("unknown")).toBe("active");
  });

  it("固定楼号与页区间计算（30 楼/页）", () => {
    expect(COMMENT_PAGE_SIZE).toBe(30);
    expect(TOPIC_PAGE_SIZE).toBe(35);
    expect(floorToPage(1)).toBe(1);
    expect(floorToPage(30)).toBe(1);
    expect(floorToPage(31)).toBe(2);
    expect(floorToPage(60)).toBe(2);
    expect(floorToPage(61)).toBe(3);
    expect(pageFloorRange(1)).toEqual({ start: 1, end: 30 });
    expect(pageFloorRange(2)).toEqual({ start: 31, end: 60 });
  });

  it("全站置顶(<=3)与分区置顶(<=3)合并去重", () => {
    const merged = mergePinnedIds(
      ["1", "2", "3", "4"],
      ["2", "5", "6", "7"],
    );
    expect(merged).toEqual(["1", "2", "3", "5", "6"]);
  });

  it("回复热分公式：赞 + 3×打赏人数 - 1.5×反对", () => {
    expect(computeCommentHotScore(5, 0, 0)).toBe("5.00");
    expect(computeCommentHotScore(2, 1, 0)).toBe("5.00");
    expect(computeCommentHotScore(4, 1, 2)).toBe("4.00");
    expect(computeCommentHotScore(0, 0, 3)).toBe("-4.50");
  });

  it("通知优先级：直接提及 > 被回复 > 订阅", () => {
    expect(getNotificationPriority("mention")).toBeGreaterThan(
      getNotificationPriority("reply"),
    );
    expect(getNotificationPriority("reply")).toBeGreaterThan(
      getNotificationPriority("subscribed"),
    );
    expect(getNotificationPriority("accepted")).toBeGreaterThan(
      getNotificationPriority("subscribed"),
    );
  });

  it("当地日历日 UTC 边界计算准确（24 小时）", () => {
    const bounds = getLocalDayBoundsUtc(new Date("2026-12-26T15:30:00Z"), "Asia/Shanghai");
    expect(bounds.dateKey).toBe("2026-12-26");
    expect(bounds.endUtc.getTime() - bounds.startUtc.getTime()).toBe(24 * 60 * 60_000);
    expect(bounds.startUtc.toISOString()).toBe("2026-12-25T16:00:00.000Z");
  });
});
