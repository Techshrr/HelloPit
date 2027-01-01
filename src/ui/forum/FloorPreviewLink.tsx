"use client";

import * as React from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { stripCodeCiteDirectives } from "@/lib/code-cite";

interface PreviewPayload {
  available: boolean;
  floor: number;
  authorName?: string;
  excerpt: string;
}

const previewCache = new Map<string, PreviewPayload>();

function stripHtmlPreview(htmlOrMd: string): string {
  const plain = htmlOrMd
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...plain];
  return chars.length > 180 ? `${chars.slice(0, 180).join("")}…` : plain;
}

export interface FloorPreviewLinkProps {
  topicId: string;
  commentId: string;
  floor: number;
  className?: string;
}

/**
 * #楼号 引用悬浮/聚焦预览卡：
 * - 桌面 hover 延迟 180ms 或 focus 立即打开，Esc 关闭并回焦
 * - 触屏设备点击打开底部面板，显式提供「查看原楼」链接
 * - 按相同权限请求 /api/comments/[id]，若已移除/隐藏显示「此回复已移除」
 */
export function FloorPreviewLink({
  topicId,
  commentId,
  floor,
  className,
}: FloorPreviewLinkProps) {
  const [open, setOpen] = React.useState(false);
  const [mobileSheet, setMobileSheet] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [preview, setPreview] = React.useState<PreviewPayload | null>(
    () => previewCache.get(commentId) ?? null,
  );
  const openTimerRef = React.useRef<number | null>(null);
  const closeTimerRef = React.useRef<number | null>(null);
  const linkRef = React.useRef<HTMLAnchorElement>(null);
  const cardId = React.useId();

  const targetPage = Math.max(1, Math.floor((floor - 1) / 30) + 1);
  const href = `/t/${encodeURIComponent(topicId)}${targetPage > 1 ? `?page=${targetPage}` : ""}#floor-${floor}`;

  const clearTimers = React.useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const loadPreview = React.useCallback(async () => {
    const cached = previewCache.get(commentId);
    if (cached) {
      setPreview(cached);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/comments/${encodeURIComponent(commentId)}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) {
        const fallback: PreviewPayload = {
          available: false,
          floor,
          excerpt: "此回复已移除或不可见",
        };
        previewCache.set(commentId, fallback);
        setPreview(fallback);
        return;
      }
      const json = (await res.json()) as {
        ok?: boolean;
        data?: {
          status?: string;
          bodyMd?: string;
          bodyHtml?: string;
          author?: { displayName?: string };
        };
      };
      const d = json?.data;
      if (!d || d.status !== "published") {
        const fallback: PreviewPayload = {
          available: false,
          floor,
          excerpt: "此回复已移除",
        };
        previewCache.set(commentId, fallback);
        setPreview(fallback);
        return;
      }
      const next: PreviewPayload = {
        available: true,
        floor,
        authorName: d.author?.displayName,
        excerpt: stripHtmlPreview(
          d.bodyMd ? stripCodeCiteDirectives(d.bodyMd) : (d.bodyHtml ?? ""),
        ),
      };
      previewCache.set(commentId, next);
      setPreview(next);
    } catch {
      setPreview({ available: false, floor, excerpt: "加载预览失败，点击可直接跳转原楼" });
    } finally {
      setLoading(false);
    }
  }, [commentId, floor]);

  React.useEffect(() => {
    if (!open && !mobileSheet) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        clearTimers();
        setOpen(false);
        setMobileSheet(false);
        linkRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, mobileSheet, clearTimers]);

  React.useEffect(() => clearTimers, [clearTimers]);

  const isCoarsePointer = () => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia("(hover: none), (pointer: coarse)").matches;
  };

  const renderContent = (onClose?: () => void) => (
    <div className="space-y-2 text-[13px] leading-5">
      <div className="flex items-center justify-between gap-2">
        <span className="of-num font-semibold text-[var(--text)]">
          回复 #{floor}
          {preview?.available && preview.authorName ? ` · ${preview.authorName}` : ""}
        </span>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭预览"
            className="of-press inline-flex h-8 w-8 items-center justify-center rounded-[6px] text-[var(--muted)] of-hover-surface cursor-pointer"
          >
            <X className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {loading ? (
        <p className="m-0 text-[var(--muted)]">加载原楼预览中…</p>
      ) : (
        <p className="m-0 text-[var(--text)] [overflow-wrap:anywhere]">
          {preview?.excerpt || "暂无摘要"}
        </p>
      )}
      <div className="border-t border-[var(--border)] pt-2">
        <Link
          href={href}
          onClick={onClose}
          className="font-medium text-[var(--link)] hover:underline"
        >
          查看原楼 #{floor} →
        </Link>
      </div>
    </div>
  );

  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => {
        if (isCoarsePointer()) return;
        clearTimers();
        openTimerRef.current = window.setTimeout(() => {
          setOpen(true);
          void loadPreview();
        }, 180);
      }}
      onMouseLeave={() => {
        if (isCoarsePointer()) return;
        clearTimers();
        closeTimerRef.current = window.setTimeout(() => setOpen(false), 160);
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setOpen(false);
      }}
    >
      <Link
        ref={linkRef}
        href={href}
        aria-describedby={open ? cardId : undefined}
        onFocus={() => {
          if (isCoarsePointer()) return;
          clearTimers();
          setOpen(true);
          void loadPreview();
        }}
        onClick={(e) => {
          if (isCoarsePointer()) {
            e.preventDefault();
            setMobileSheet(true);
            void loadPreview();
          }
        }}
        className={
          className ??
          "of-num rounded-[4px] bg-[var(--soft)] px-1.5 py-0.5 text-[12px] font-medium text-[var(--link)] hover:underline"
        }
      >
        #{floor}
      </Link>

      {open ? (
        <div
          id={cardId}
          role="dialog"
          aria-label={`楼层 #${floor} 预览`}
          style={{ ["--transform-origin" as string]: "top left" }}
          className="of-popover absolute top-[calc(100%+6px)] left-0 z-40 w-[290px] rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] p-3 shadow-md"
        >
          {renderContent()}
        </div>
      ) : null}

      {mobileSheet ? (
        <div className="fixed inset-0 z-50 flex items-end" role="presentation">
          <div
            className="of-dialog-backdrop fixed inset-0 bg-slate-950/45"
            aria-hidden="true"
            onClick={() => setMobileSheet(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`楼层 #${floor} 预览`}
            className="of-sheet-bottom relative z-10 w-full rounded-t-[14px] border-t border-[var(--border)] bg-[var(--surface)] p-5 pb-[max(20px,env(safe-area-inset-bottom))] shadow-lg"
          >
            {renderContent(() => setMobileSheet(false))}
          </div>
        </div>
      ) : null}
    </span>
  );
}
