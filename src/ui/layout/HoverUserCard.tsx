"use client";

import * as React from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { LevelBadge, RoleTag } from "@/ui/primitives/Badge";
import { cn } from "@/ui/utils/cn";

export interface HoverUserCardData {
  username: string;
  displayName: string;
  avatarText?: string;
  bio?: string | null;
  level?: number;
  levelLabel?: string;
  isOp?: boolean;
  isMod?: boolean;
  modScopeLabel?: string;
  joinedLabel?: string;
  anchorFloorHref?: string;
  anchorFloorLabel?: string;
}

export interface HoverUserCardProps {
  user: HoverUserCardData;
  children: React.ReactNode;
  openDelayMs?: number;
  closeDelayMs?: number;
  className?: string;
}

/**
 * 悬浮名片组件（对齐 DESIGN.md）：
 * - 桌面 hover 延迟 180ms 或 focus 立即打开，可移入卡片交互，Esc 关闭
 * - 触屏设备点击打开底部面板（bottom sheet）
 * - 显式提供用户主页与可选原楼锚点链接
 */
export function HoverUserCard({
  user,
  children,
  openDelayMs = 180,
  closeDelayMs = 160,
  className,
}: HoverUserCardProps) {
  const [open, setOpen] = React.useState(false);
  const [mobileSheet, setMobileSheet] = React.useState(false);
  const openTimerRef = React.useRef<number | null>(null);
  const closeTimerRef = React.useRef<number | null>(null);
  const triggerRef = React.useRef<HTMLSpanElement>(null);
  const cardId = React.useId();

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

  React.useEffect(() => {
    if (!open && !mobileSheet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        clearTimers();
        setOpen(false);
        setMobileSheet(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, mobileSheet, clearTimers]);

  React.useEffect(() => clearTimers, [clearTimers]);

  const isCoarsePointer = () => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia("(hover: none), (pointer: coarse)").matches;
  };

  const handleMouseEnter = () => {
    if (isCoarsePointer()) return;
    clearTimers();
    openTimerRef.current = window.setTimeout(() => {
      setOpen(true);
    }, openDelayMs);
  };

  const handleMouseLeave = () => {
    if (isCoarsePointer()) return;
    clearTimers();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, closeDelayMs);
  };

  const handleFocus = () => {
    if (isCoarsePointer()) return;
    clearTimers();
    setOpen(true);
  };

  const handleBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget as Node | null;
    if (event.currentTarget.contains(nextTarget)) return;
    setOpen(false);
  };

  const handleClick = (event: React.MouseEvent<HTMLSpanElement>) => {
    if (!isCoarsePointer()) return;
    event.preventDefault();
    setMobileSheet(true);
  };

  const avatarInitial =
    user.avatarText?.trim() || user.displayName.trim().slice(0, 1) || "?";

  const renderCardBody = (onClose?: () => void) => (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--soft)] text-[15px] font-semibold text-[var(--text)]"
        >
          {avatarInitial}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[15px] font-semibold text-[var(--text)]">
              {user.displayName}
            </span>
            {user.level ? (
              <LevelBadge level={user.level} label={user.levelLabel} />
            ) : null}
          </div>
          <p className="m-0 text-[13px] text-[var(--muted)]">@{user.username}</p>
        </div>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭名片"
            title="关闭"
            className="of-press -mr-1 -mt-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[6px] text-[var(--muted)] of-hover-surface cursor-pointer"
          >
            <X className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {user.isOp || user.isMod ? (
        <RoleTag
          isOp={user.isOp}
          isMod={user.isMod}
          modScopeLabel={user.modScopeLabel}
        />
      ) : null}

      {user.bio ? (
        <p className="m-0 text-[13px] leading-5 text-[var(--text)] [overflow-wrap:anywhere]">
          {user.bio}
        </p>
      ) : (
        <p className="m-0 text-[13px] leading-5 text-[var(--muted)]">
          该成员暂未填写简介。
        </p>
      )}

      {user.joinedLabel ? (
        <p className="m-0 text-[12px] text-[var(--muted)]">{user.joinedLabel}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-2.5 text-[13px]">
        <Link
          href={`/u/${encodeURIComponent(user.username)}`}
          className="font-medium text-[var(--link)] hover:underline"
          onClick={onClose}
        >
          查看主页 →
        </Link>
        {user.anchorFloorHref ? (
          <Link
            href={user.anchorFloorHref}
            className="text-[var(--muted)] of-hover-link"
            onClick={onClose}
          >
            {user.anchorFloorLabel ?? "查看原楼"}
          </Link>
        ) : null}
      </div>
    </div>
  );

  return (
    <div
      className={cn("relative inline-flex", className)}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onBlur={handleBlur}
    >
      <span
        ref={triggerRef}
        tabIndex={0}
        aria-describedby={open ? cardId : undefined}
        onFocus={handleFocus}
        onClick={handleClick}
        className="inline-flex cursor-pointer items-center rounded-[4px]"
      >
        {children}
      </span>

      {open ? (
        <div
          id={cardId}
          role="dialog"
          aria-label={`${user.displayName} 的名片`}
          style={{ ["--transform-origin" as string]: "top left" }}
          className="of-popover absolute top-[calc(100%+6px)] left-0 z-40 w-[280px] rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] p-3.5 shadow-md"
        >
          {renderCardBody()}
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
            aria-label={`${user.displayName} 的名片`}
            className="of-sheet-bottom relative z-10 w-full rounded-t-[14px] border-t border-[var(--border)] bg-[var(--surface)] p-5 pb-[max(20px,env(safe-area-inset-bottom))] shadow-lg"
          >
            {renderCardBody(() => setMobileSheet(false))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
