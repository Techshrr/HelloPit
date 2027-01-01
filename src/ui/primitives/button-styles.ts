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
    "bg-[var(--accent)] text-[var(--on)] border border-transparent font-medium shadow-[var(--shadow-sm)] of-hover-dim",
  secondary:
    "bg-[var(--surface)] text-[var(--text)] border border-[var(--border-strong)] font-medium of-hover-surface",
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

/**
 * 纯样式辅助函数（可在 Server Components 与 Client Components 中安全调用）。
 */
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
