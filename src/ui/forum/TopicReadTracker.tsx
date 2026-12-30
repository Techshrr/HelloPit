"use client";

import * as React from "react";
import { apiRequest } from "./api-client";

export interface TopicReadTrackerProps {
  topicId: string;
  isAuthenticated: boolean;
  /** 服务端已知的上次最大已读楼层 */
  initialLastReadFloor?: number;
  /** 当前页实际渲染出的可见楼层号列表 */
  visibleFloors: readonly number[];
}

/**
 * 跨设备阅读进度追踪器：
 * - 使用 IntersectionObserver 仅记录用户真正滚动到视口内的楼层
 * - 绝不在打开页面首屏时自动标记全帖或末楼已读
 * - 1.5s 节流并仅向上推进上报 POST /api/topics/[id]/read-state
 */
export function TopicReadTracker({
  topicId,
  isAuthenticated,
  initialLastReadFloor = 0,
  visibleFloors,
}: TopicReadTrackerProps) {
  const maxSeenRef = React.useRef<number>(initialLastReadFloor);
  const lastSentRef = React.useRef<number>(initialLastReadFloor);
  const timerRef = React.useRef<number | null>(null);
  const inflightRef = React.useRef(false);

  const floorKey = visibleFloors.join(",");

  React.useEffect(() => {
    if (!isAuthenticated || visibleFloors.length === 0) return;
    if (typeof IntersectionObserver === "undefined") return;

    const flush = async () => {
      if (inflightRef.current) return;
      const candidate = maxSeenRef.current;
      if (candidate <= lastSentRef.current) return;
      inflightRef.current = true;
      const res = await apiRequest<{ topicId: string; lastReadFloor: number }>(
        `/api/topics/${encodeURIComponent(topicId)}/read-state`,
        {
          method: "POST",
          body: { lastReadFloor: candidate },
        },
      );
      inflightRef.current = false;
      if (res.ok) {
        lastSentRef.current = Math.max(lastSentRef.current, res.data.lastReadFloor);
        maxSeenRef.current = Math.max(maxSeenRef.current, res.data.lastReadFloor);
      }
    };

    const scheduleFlush = () => {
      if (maxSeenRef.current <= lastSentRef.current) return;
      if (timerRef.current !== null) return;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void flush();
      }, 1500);
    };

    const validSet = new Set(visibleFloors);
    const seenTimers = new Map<number, number>();

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const match = /^floor-([1-9][0-9]*)$/.exec(el.id);
          if (!match || !match[1]) continue;
          const floorNum = Number.parseInt(match[1], 10);
          if (!validSet.has(floorNum)) continue;

          if (entry.isIntersecting && entry.intersectionRatio >= 0.25) {
            // 楼层在视口停留 500ms 才算实际看过，避免快速飞过误记
            if (!seenTimers.has(floorNum)) {
              const t = window.setTimeout(() => {
                seenTimers.delete(floorNum);
                if (floorNum > maxSeenRef.current) {
                  maxSeenRef.current = floorNum;
                  scheduleFlush();
                }
              }, 500);
              seenTimers.set(floorNum, t);
            }
          } else {
            const pending = seenTimers.get(floorNum);
            if (pending !== undefined) {
              window.clearTimeout(pending);
              seenTimers.delete(floorNum);
            }
          }
        }
      },
      {
        root: null,
        rootMargin: "0px 0px -10% 0px",
        threshold: [0.25, 0.6],
      },
    );

    const targets: Element[] = [];
    for (const floorNum of visibleFloors) {
      const el = document.getElementById(`floor-${floorNum}`);
      if (el) {
        observer.observe(el);
        targets.push(el);
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        void flush();
      }
    };

    const onPageHide = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      void flush();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      observer.disconnect();
      for (const t of seenTimers.values()) {
        window.clearTimeout(t);
      }
      seenTimers.clear();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicId, isAuthenticated, floorKey]);

  return null;
}
