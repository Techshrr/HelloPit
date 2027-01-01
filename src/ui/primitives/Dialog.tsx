"use client";

import * as React from "react";
import { X } from "lucide-react";
import { cn } from "@/ui/utils/cn";
import { Button } from "./Button";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** 破坏性操作对话框：默认将初始焦点置于取消按钮 */
  destructive?: boolean;
  cancelLabel?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const SIZE_MAX: Record<"sm" | "md" | "lg", string> = {
  sm: "max-w-[420px]",
  md: "max-w-[540px]",
  lg: "max-w-[680px]",
};

/**
 * 可控模态框：
 * - role="dialog" + aria-modal="true" + aria-labelledby / aria-describedby
 * - 焦点锁定（Tab / Shift+Tab 循环）
 * - Esc 关闭、关闭后焦点回到触发元素
 * - destructive=true 时默认聚焦取消按钮
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  destructive = false,
  cancelLabel = "取消",
  size = "md",
  className,
}: DialogProps) {
  const titleId = React.useId();
  const descId = React.useId();
  const panelRef = React.useRef<HTMLDivElement>(null);
  const cancelRef = React.useRef<HTMLButtonElement>(null);
  const lastFocusedRef = React.useRef<HTMLElement | null>(null);

  React.useEffect(() => {
    if (!open) return;

    lastFocusedRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusTimer = window.setTimeout(() => {
      if (destructive && cancelRef.current) {
        cancelRef.current.focus();
        return;
      }
      const panel = panelRef.current;
      if (!panel) return;
      const initial =
        panel.querySelector<HTMLElement>("[data-autofocus]") ??
        panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ??
        panel;
      initial.focus();
    }, 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenChange(false);
        return;
      }
      if (event.key !== "Tab") return;

      const panel = panelRef.current;
      if (!panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null);

      if (focusables.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !panel.contains(active)) {
          event.preventDefault();
          last?.focus();
        }
      } else if (active === last || !panel.contains(active)) {
        event.preventDefault();
        first?.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
      if (lastFocusedRef.current && document.contains(lastFocusedRef.current)) {
        lastFocusedRef.current.focus();
      }
    };
  }, [open, destructive, onOpenChange]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4"
      role="presentation"
    >
      <div
        className="of-dialog-backdrop fixed inset-0 bg-slate-950/45"
        aria-hidden="true"
        onClick={() => onOpenChange(false)}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cn(
          "of-dialog-panel relative z-10 flex w-full max-h-[calc(100vh-32px)] flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-lg",
          SIZE_MAX[size],
          className,
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-4 py-3.5 sm:gap-4 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="m-0 text-[17px] font-semibold leading-6 text-[var(--text)] sm:text-[18px]"
            >
              {title}
            </h2>
            {description ? (
              <p
                id={descId}
                className="mt-1 mb-0 text-[13px] leading-5 text-[var(--muted)]"
              >
                {description}
              </p>
            ) : null}
          </div>
          <Button
            variant="ghost"
            size="icon"
            touch
            onClick={() => onOpenChange(false)}
            aria-label="关闭对话框"
            title="关闭"
            className="-mr-2 -mt-2 shrink-0 text-[var(--muted)]"
          >
            <X className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3.5 sm:px-5 sm:py-4">{children}</div>
        {footer !== undefined || destructive ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg)]/50 px-4 py-3 sm:gap-2.5 sm:px-5">
            {destructive ? (
              <Button
                ref={cancelRef}
                variant="secondary"
                onClick={() => onOpenChange(false)}
              >
                {cancelLabel}
              </Button>
            ) : null}
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
