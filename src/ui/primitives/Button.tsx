"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/ui/utils/cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg" | "icon";

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  touch?: boolean;
  fullWidth?: boolean;
  className?: string;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-[var(--accent)] text-[var(--on)] border border-transparent font-medium of-hover-dim",
  secondary:
    "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)] font-medium of-hover-surface",
  ghost:
    "bg-transparent text-[var(--text)] border border-transparent font-normal of-hover-surface",
  danger:
    "bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)] font-medium of-hover-dim",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-[13px] gap-1.5 rounded-[var(--radius-control)]",
  md: "h-9 px-4 text-[14px] gap-2 rounded-[var(--radius-control)]",
  lg: "h-11 px-5 text-[15px] gap-2 rounded-[var(--radius-control)]",
  icon: "h-9 w-9 p-0 justify-center rounded-[var(--radius-control)]",
};

const TOUCH_CLASSES: Record<ButtonSize, string> = {
  sm: "min-h-[44px] min-w-[44px]",
  md: "min-h-[44px] min-w-[44px]",
  lg: "min-h-[44px] min-w-[44px]",
  icon: "min-h-[44px] min-w-[44px]",
};

export function buttonClasses({
  variant = "secondary",
  size = "md",
  touch = false,
  fullWidth = false,
  className,
}: ButtonStyleOptions = {}): string {
  return cn(
    "of-press inline-flex items-center justify-center whitespace-nowrap select-none cursor-pointer",
    "disabled:opacity-50 disabled:cursor-not-allowed disabled:pointer-events-none",
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    touch && TOUCH_CLASSES[size],
    fullWidth && "w-full",
    className,
  );
}

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  loadingLabel?: string;
  touch?: boolean;
  fullWidth?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = "secondary",
      size = "md",
      loading = false,
      loadingLabel,
      touch = false,
      fullWidth = false,
      disabled,
      type = "button",
      className,
      children,
      ...rest
    },
    ref,
  ) {
    const isDisabled = Boolean(disabled || loading);
    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        aria-busy={loading || undefined}
        className={buttonClasses({ variant, size, touch, fullWidth, className })}
        {...rest}
      >
        {loading ? (
          <>
            <Loader2
              className="h-4 w-4 shrink-0 animate-spin"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            {size === "icon" ? (
              <span className="sr-only">{loadingLabel ?? "处理中"}</span>
            ) : (
              <span>{loadingLabel ?? children}</span>
            )}
          </>
        ) : (
          children
        )}
      </button>
    );
  },
);
