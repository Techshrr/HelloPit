"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/ui/utils/cn";

export type PopoverAlign = "start" | "end" | "center";

export interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: (props: {
    ref: React.RefObject<HTMLButtonElement | null>;
    "aria-expanded": boolean;
    "aria-haspopup": "menu" | "dialog";
    onClick: () => void;
  }) => React.ReactNode;
  children: React.ReactNode;
  align?: PopoverAlign;
  role?: "dialog" | "menu";
  ariaLabel?: string;
  className?: string;
}

const ORIGIN_BY_ALIGN: Record<PopoverAlign, string> = {
  start: "top left",
  center: "top center",
  end: "top right",
};

const POSITION_BY_ALIGN: Record<PopoverAlign, string> = {
  start: "left-0",
  center: "left-1/2 -translate-x-1/2",
  end: "right-0",
};

/**
 * Trigger-aware 气泡层：使用 trigger 方位设置 --transform-origin，scale(0.95) 淡入 160ms ease-out。
 */
export function Popover({
  open,
  onOpenChange,
  trigger,
  children,
  align = "end",
  role = "dialog",
  ariaLabel,
  className,
}: PopoverProps) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (containerRef.current && target && !containerRef.current.contains(target)) {
        onOpenChange(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenChange(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown, { passive: true });
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onOpenChange]);

  return (
    <div ref={containerRef} className="relative inline-flex">
      {trigger({
        ref: triggerRef,
        "aria-expanded": open,
        "aria-haspopup": role === "menu" ? "menu" : "dialog",
        onClick: () => onOpenChange(!open),
      })}
      {open ? (
        <div
          ref={panelRef}
          role={role}
          aria-label={ariaLabel}
          style={{
            ["--transform-origin" as string]: ORIGIN_BY_ALIGN[align],
          }}
          className={cn(
            "of-popover absolute top-[calc(100%+6px)] z-40 min-w-[200px] max-w-[calc(100vw-24px)] rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-md",
            POSITION_BY_ALIGN[align],
            className,
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

export interface DropdownItem {
  id: string;
  label: string;
  href?: string;
  onSelect?: () => void;
  icon?: React.ReactNode;
  danger?: boolean;
  dividerBefore?: boolean;
  description?: string;
}

export interface DropdownProps {
  items: DropdownItem[];
  trigger: PopoverProps["trigger"];
  align?: PopoverAlign;
  ariaLabel: string;
  header?: React.ReactNode;
  className?: string;
}

/**
 * 可键盘导航的下拉菜单：支持上下方向键、Home/End、Escape 回收焦点。
 */
export function Dropdown({
  items,
  trigger,
  align = "end",
  ariaLabel,
  header,
  className,
}: DropdownProps) {
  const [open, setOpen] = React.useState(false);
  const listRef = React.useRef<HTMLDivElement>(null);

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const container = listRef.current;
    if (!container) return;
    const focusables = Array.from(
      container.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    );
    if (focusables.length === 0) return;

    const currentIndex = focusables.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = focusables[(currentIndex + 1) % focusables.length];
      next?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const prev =
        focusables[(currentIndex - 1 + focusables.length) % focusables.length];
      prev?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      focusables[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      focusables[focusables.length - 1]?.focus();
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
      align={align}
      role="menu"
      ariaLabel={ariaLabel}
      className={cn("min-w-[220px] py-1.5", className)}
    >
      <div ref={listRef} onKeyDown={handleMenuKeyDown}>
        {header ? (
          <div className="border-b border-[var(--border)] px-3 py-2 mb-1">
            {header}
          </div>
        ) : null}
        {items.map((item) => {
          const itemClasses = cn(
            "of-hover-surface flex min-h-[40px] w-full items-center gap-2.5 px-3 py-2 text-left text-[14px] leading-5 cursor-pointer focus-visible:bg-[var(--soft)] sm:min-h-[36px]",
            item.danger ? "text-[var(--danger)]" : "text-[var(--text)]",
          );
          return (
            <React.Fragment key={item.id}>
              {item.dividerBefore ? (
                <div
                  role="separator"
                  className="my-1 border-t border-[var(--border)]"
                />
              ) : null}
              {item.href ? (
                <Link
                  href={item.href}
                  role="menuitem"
                  onClick={() => setOpen(false)}
                  className={itemClasses}
                >
                  {item.icon ? (
                    <span className="shrink-0 text-[var(--muted)]" aria-hidden="true">
                      {item.icon}
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{item.label}</span>
                    {item.description ? (
                      <span className="block text-[12px] text-[var(--muted)]">
                        {item.description}
                      </span>
                    ) : null}
                  </span>
                </Link>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    item.onSelect?.();
                  }}
                  className={itemClasses}
                >
                  {item.icon ? (
                    <span
                      className={cn(
                        "shrink-0",
                        item.danger ? "text-[var(--danger)]" : "text-[var(--muted)]",
                      )}
                      aria-hidden="true"
                    >
                      {item.icon}
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{item.label}</span>
                    {item.description ? (
                      <span className="block text-[12px] text-[var(--muted)]">
                        {item.description}
                      </span>
                    ) : null}
                  </span>
                </button>
              )}
            </React.Fragment>
          );
        })}
      </div>
    </Popover>
  );
}
