"use client";

import * as React from "react";
import { Lock, Plus, X } from "lucide-react";
import { Button, Input } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export function SectionGroup({
  title,
  description,
  children,
  first = false,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  first?: boolean;
}) {
  return (
    <div className={cn("space-y-3", !first && "border-t border-[var(--border)] pt-5")}>
      <div>
        <h3 className="m-0 text-[15px] font-semibold text-[var(--text)]">{title}</h3>
        {description ? (
          <p className="mt-0.5 mb-0 text-[13px] leading-5 text-[var(--muted)]">{description}</p>
        ) : null}
      </div>
      {children}
    </div>
  );
}

export interface ToggleSwitchRowProps {
  id: string;
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

/**
 * 可键盘操作的开关行：触控高度 ≥ 44px，状态同时以文字与开关位置区分，不仅靠颜色。
 */
export function ToggleSwitchRow({
  id,
  label,
  description,
  checked,
  disabled = false,
  onChange,
}: ToggleSwitchRowProps) {
  return (
    <div
      className={cn(
        "flex min-h-[52px] items-center justify-between gap-4 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/45 px-3.5 py-2.5",
        disabled && "opacity-60",
      )}
    >
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <div className="text-[14px] font-medium leading-5 text-[var(--text)]">{label}</div>
        {description ? (
          <div className="mt-0.5 text-[12px] leading-4 text-[var(--muted)]">{description}</div>
        ) : null}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="of-press inline-flex min-h-[36px] shrink-0 items-center gap-2 rounded-[var(--radius-control)] px-1 cursor-pointer disabled:cursor-not-allowed"
      >
        <span className="text-[12px] font-medium text-[var(--muted)]">
          {checked ? "已开启" : "已关闭"}
        </span>
        <span
          aria-hidden="true"
          className={cn(
            "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150",
            checked
              ? "border-transparent bg-[var(--accent)]"
              : "border-[var(--border-strong)] bg-[var(--soft)]",
          )}
        >
          <span
            className={cn(
              "inline-block h-4 w-4 rounded-full bg-[var(--surface)] shadow-xs transition-transform duration-150",
              checked ? "translate-x-5" : "translate-x-1",
            )}
          />
        </span>
      </button>
    </div>
  );
}

export function ReadonlySecurityNotice({
  title,
  items,
}: {
  title: string;
  items: ReadonlyArray<string>;
}) {
  return (
    <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)]/65 px-4 py-3 text-[13px]">
      <div className="flex items-center gap-2 font-semibold text-[var(--text)]">
        <Lock className="h-4 w-4 shrink-0 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
        <span>{title}</span>
      </div>
      <ul className="mt-2 mb-0 list-disc space-y-1 pl-5 text-[var(--muted)]">
        {items.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </div>
  );
}

export function TagListEditor({
  id,
  label,
  hint,
  items,
  placeholder,
  addLabel = "添加",
  emptyText = "暂未添加任何条目",
  maxItems = 500,
  formatItem,
  validateAndNormalize,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  items: ReadonlyArray<string>;
  placeholder: string;
  addLabel?: string;
  emptyText?: string;
  maxItems?: number;
  formatItem?: (item: string) => string;
  validateAndNormalize: (raw: string) => { ok: true; value: string } | { ok: false; error: string };
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);

  const handleAdd = () => {
    setErr(null);
    if (items.length >= maxItems) {
      setErr(`最多只能添加 ${maxItems} 项`);
      return;
    }
    const res = validateAndNormalize(draft);
    if (!res.ok) {
      setErr(res.error);
      return;
    }
    if (items.includes(res.value)) {
      setErr("该条目已在列表中");
      return;
    }
    onChange([...items, res.value]);
    setDraft("");
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-[14px] font-medium text-[var(--text)]">
          {label}
        </label>
        <span className="of-num text-[12px] text-[var(--muted)]">
          {items.length} / {maxItems}
        </span>
      </div>
      {hint ? <p className="m-0 text-[13px] text-[var(--muted)]">{hint}</p> : null}

      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[220px] flex-1">
          <Input
            id={id}
            value={draft}
            placeholder={placeholder}
            aria-invalid={err ? true : undefined}
            onChange={(e) => {
              setDraft(e.target.value);
              if (err) setErr(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAdd();
              }
            }}
          />
        </div>
        <Button type="button" variant="secondary" onClick={handleAdd}>
          <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          <span>{addLabel}</span>
        </Button>
      </div>

      {err ? (
        <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
          {err}
        </p>
      ) : null}

      {items.length === 0 ? (
        <div className="rounded-[var(--radius-control)] border border-dashed border-[var(--border)] px-3 py-2.5 text-[13px] text-[var(--muted)]">
          {emptyText}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {items.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-2.5 py-1 text-[13px] text-[var(--text)]"
            >
              <span className="font-mono">{formatItem ? formatItem(item) : item}</span>
              <button
                type="button"
                aria-label={`移除 ${item}`}
                onClick={() => onChange(items.filter((x) => x !== item))}
                className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--danger)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function parseIntField(raw: string, fallback: number): number {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}
