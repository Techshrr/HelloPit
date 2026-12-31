"use client";

import * as React from "react";
import { apiRequest, getCsrfToken } from "./api-client";

export interface TopicReadTrackerProps {
  topicId: string;
  isAuthenticated: boolean;
  /** 服务端已知的上次最大已读楼层 */
  initialLastReadFloor?: number;
  /** 当前页实际渲染出的可见楼层号列表 */
  visibleFloors: readonly number[];
}

const INTERSECTION_THRESHOLDS = [0, 0.02, 0.05, 0.1, 0.15, 0.2, 0.25, 0.5, 0.75];
const DWELL_MS = 500;
const SCROLL_RECHECK_MS = 150;
const FLUSH_THROTTLE_MS = 1500;

/**
 * 视口自适应楼层可见判定（R5.1 / D03）：
 * - 常规楼层：intersectionRatio >= 0.25 视为可见
 * - 超长回复（高度 > viewportHeight * 0.7）：视口内可见高度 >= min(200, round(viewportHeight * 0.35)) 即视为可见
 */
export function isFloorRectVisible(params: {
  elementHeight: number;
  visibleHeight: number;
  viewportHeight: number;
  intersectionRatio?: number;
}): boolean {
  const { elementHeight, visibleHeight, viewportHeight } = params;
  if (elementHeight <= 0 || visibleHeight <= 0 || viewportHeight <= 0) return false;
  const ratio =
    typeof params.intersectionRatio === "number"
      ? params.intersectionRatio
      : visibleHeight / elementHeight;
  if (ratio >= 0.25) return true;
  if (elementHeight > viewportHeight * 0.7) {
    const minVisibleHeight = Math.min(200, Math.round(viewportHeight * 0.35));
    return visibleHeight >= minVisibleHeight;
  }
  return false;
}

/**
 * 跨设备阅读进度追踪器：
 * - 使用 IntersectionObserver + 150ms 被动 scroll 复核兜底，确保 4000px+ 超长回复在中段停留满 500ms 一定计读
 * - 绝不在打开页面首屏时自动标记全帖或末楼已读，且隐藏标签页时立即清除未满 500ms 的计时器
 * - 1.5s 节流仅向上单调推进上报 POST /api/topics/[id]/read-state，离页（pagehide / visibilitychange->hidden）用 keepalive: true 补发
 */
export function TopicReadTracker({
  topicId,
  isAuthenticated,
  initialLastReadFloor = 0,
  visibleFloors,
}: TopicReadTrackerProps) {
  const maxSeenRef = React.useRef<number>(initialLastReadFloor);
  const lastSentRef = React.useRef<number>(initialLastReadFloor);
  const prevTopicIdRef = React.useRef<string>(topicId);
  const timerRef = React.useRef<number | null>(null);
  const inflightRef = React.useRef(false);
  const csrfTokenRef = React.useRef<string | null>(null);

  const floorKey = visibleFloors.join(",");

  // SPA 软导航切换主题时重置阅读进度水位，防止旧帖进度串扰新帖
  React.useEffect(() => {
    if (prevTopicIdRef.current !== topicId) {
      prevTopicIdRef.current = topicId;
      maxSeenRef.current = initialLastReadFloor;
      lastSentRef.current = initialLastReadFloor;
    }
    if (!isAuthenticated || visibleFloors.length === 0) return;
    if (typeof IntersectionObserver === "undefined") return;

    let disposed = false;

    // 预取 CSRF 令牌，确保 pagehide / visibilitychange -> hidden 同步窗口内可用 keepalive 发出
    void getCsrfToken()
      .then((token) => {
        if (!disposed) csrfTokenRef.current = token;
      })
      .catch(() => {});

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

    const flushKeepalive = () => {
      const candidate = maxSeenRef.current;
      if (candidate <= lastSentRef.current) return;
      const csrf = csrfTokenRef.current;
      if (!csrf) {
        void flush();
        return;
      }
      // 单调推进标记，防止 visibilitychange 与 pagehide 连发重复相同楼层
      lastSentRef.current = candidate;
      void fetch(`/api/topics/${encodeURIComponent(topicId)}/read-state`, {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({ lastReadFloor: candidate }),
      }).catch(() => {});
    };

    const scheduleFlush = () => {
      if (maxSeenRef.current <= lastSentRef.current) return;
      if (timerRef.current !== null) return;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void flush();
      }, FLUSH_THROTTLE_MS);
    };

    const validSet = new Set(visibleFloors);
    const seenTimers = new Map<number, number>();
    let scrollTimer: number | null = null;

    const clearAllSeenTimers = () => {
      for (const t of seenTimers.values()) {
        window.clearTimeout(t);
      }
      seenTimers.clear();
    };

    const updateFloorVisibility = (floorNum: number, visible: boolean) => {
      if (document.visibilityState === "hidden") {
        clearAllSeenTimers();
        return;
      }
      if (visible) {
        // 楼层在视口停留满 500ms 才算实际看过，避免快速飞过误记
        if (!seenTimers.has(floorNum)) {
          const t = window.setTimeout(() => {
            seenTimers.delete(floorNum);
            if (document.visibilityState === "hidden") return;
            if (floorNum > maxSeenRef.current) {
              maxSeenRef.current = floorNum;
              scheduleFlush();
            }
          }, DWELL_MS);
          seenTimers.set(floorNum, t);
        }
      } else {
        const pending = seenTimers.get(floorNum);
        if (pending !== undefined) {
          window.clearTimeout(pending);
          seenTimers.delete(floorNum);
        }
      }
    };

    const getViewportHeight = () =>
      window.innerHeight || document.documentElement.clientHeight || 0;

    const observer = new IntersectionObserver(
      (entries) => {
        if (document.visibilityState === "hidden") {
          clearAllSeenTimers();
          return;
        }
        const viewportH = getViewportHeight();
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const match = /^floor-([1-9][0-9]*)$/.exec(el.id);
          if (!match || !match[1]) continue;
          const floorNum = Number.parseInt(match[1], 10);
          if (!validSet.has(floorNum)) continue;

          const visible =
            entry.isIntersecting &&
            isFloorRectVisible({
              elementHeight: entry.boundingClientRect.height,
              visibleHeight: entry.intersectionRect.height,
              viewportHeight: viewportH,
              intersectionRatio: entry.intersectionRatio,
            });
          updateFloorVisibility(floorNum, visible);
        }
      },
      {
        root: null,
        rootMargin: "0px 0px -10% 0px",
        threshold: INTERSECTION_THRESHOLDS,
      },
    );

    const targets: Array<{ floorNum: number; el: HTMLElement }> = [];
    for (const floorNum of visibleFloors) {
      const el = document.getElementById(`floor-${floorNum}`);
      if (el) {
        observer.observe(el);
        targets.push({ floorNum, el });
      }
    }

    // 150ms 被动 scroll 复核兜底：超长回复在中段滚动未跨越 IO 阈值时仍准确判定可见
    const recheckAllTargets = () => {
      if (document.visibilityState === "hidden") {
        clearAllSeenTimers();
        return;
      }
      const viewportH = getViewportHeight();
      if (viewportH <= 0) return;
      const effectiveBottom = viewportH * 0.9;
      for (const { floorNum, el } of targets) {
        const rect = el.getBoundingClientRect();
        const visibleTop = Math.max(0, rect.top);
        const visibleBottom = Math.min(effectiveBottom, rect.bottom);
        const visibleHeight = Math.max(0, visibleBottom - visibleTop);
        const visible = isFloorRectVisible({
          elementHeight: rect.height,
          visibleHeight,
          viewportHeight: viewportH,
        });
        updateFloorVisibility(floorNum, visible);
      }
    };

    const onScroll = () => {
      if (scrollTimer !== null) return;
      scrollTimer = window.setTimeout(() => {
        scrollTimer = null;
        recheckAllTargets();
      }, SCROLL_RECHECK_MS);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        // 隐藏标签页时立即清除所有未满 500ms 的计时器，绝不在隐藏标签计读
        clearAllSeenTimers();
        if (scrollTimer !== null) {
          window.clearTimeout(scrollTimer);
          scrollTimer = null;
        }
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        flushKeepalive();
      } else {
        recheckAllTargets();
      }
    };

    const onPageHide = () => {
      clearAllSeenTimers();
      if (scrollTimer !== null) {
        window.clearTimeout(scrollTimer);
        scrollTimer = null;
      }
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      flushKeepalive();
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      disposed = true;
      observer.disconnect();
      clearAllSeenTimers();
      if (scrollTimer !== null) {
        window.clearTimeout(scrollTimer);
        scrollTimer = null;
      }
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
        // SPA 软导航卸载离开前，将已满 500ms 仍在 1.5s 节流窗内的合法进度立即保活发出
        flushKeepalive();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicId, isAuthenticated, floorKey]);

  return null;
}
