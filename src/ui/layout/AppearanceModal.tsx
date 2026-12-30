"use client";

import * as React from "react";
import { RotateCcw } from "lucide-react";
import {
  ACCENT_META,
  FONT_SIZE_META,
  THEME_META,
  WIDTH_META,
} from "@/ui/appearance/preferences";
import { Button, Dialog } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
import { useAppearance } from "./AppearanceProvider";

export interface AppearanceModalProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * 显示偏好设置对话框（访客免登录可用）：
 * 明/暗/系统 × slate/indigo/emerald/amber × 3 字号(15/16/18px) × 3 宽度(1060/1240/1460px)
 * 变更即时写入 localStorage.openforum_appearance 并同步应用 <html> data-* 属性。
 */
export function AppearanceModal({ open, onOpenChange }: AppearanceModalProps) {
  const ctx = useAppearance();
  const isOpen = open ?? ctx.modalOpen;
  const setOpen = onOpenChange ?? ctx.setModalOpen;
  const { prefs, effectiveTheme, storageAvailable, updatePrefs, resetPrefs } = ctx;

  return (
    <Dialog
      open={isOpen}
      onOpenChange={setOpen}
      title="显示偏好"
      description="设置仅保存在当前浏览器，无需登录，立即生效。"
      size="sm"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={resetPrefs}>
            <RotateCcw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>恢复默认</span>
          </Button>
          <Button variant="primary" size="sm" onClick={() => setOpen(false)}>
            完成
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        {!storageAvailable ? (
          <p
            role="status"
            className="m-0 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-[13px] text-[var(--warn-text)]"
          >
            当前浏览器禁用了本地存储，偏好仅在本次浏览期间生效。
          </p>
        ) : null}

        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="float-left w-full p-0 text-[14px] font-medium text-[var(--text)]">
            主题模式
          </legend>
          <div className="grid grid-cols-3 gap-2">
            {THEME_META.map((opt) => {
              const selected = prefs.theme === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => updatePrefs({ theme: opt.value })}
                  className={cn(
                    "of-press min-h-[40px] rounded-[var(--radius-control)] border px-3 text-[14px] cursor-pointer",
                    selected
                      ? "border-[var(--accent)] bg-[var(--soft)] font-medium text-[var(--text)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="float-left w-full p-0 text-[14px] font-medium text-[var(--text)]">
            强调色
          </legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {ACCENT_META.map((opt) => {
              const selected = prefs.accent === opt.value;
              const swatch =
                effectiveTheme === "dark" ? opt.swatchDark : opt.swatchLight;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => updatePrefs({ accent: opt.value })}
                  className={cn(
                    "of-press inline-flex min-h-[40px] items-center justify-center gap-2 rounded-[var(--radius-control)] border px-2.5 text-[14px] cursor-pointer",
                    selected
                      ? "border-[var(--accent)] bg-[var(--soft)] font-medium text-[var(--text)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 rounded-full border border-black/15"
                    style={{ backgroundColor: swatch }}
                  />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="float-left w-full p-0 text-[14px] font-medium text-[var(--text)]">
            正文字号
          </legend>
          <div className="grid grid-cols-3 gap-2">
            {FONT_SIZE_META.map((opt) => {
              const selected = prefs.fontSize === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => updatePrefs({ fontSize: opt.value })}
                  className={cn(
                    "of-press of-num min-h-[44px] rounded-[var(--radius-control)] border px-2 py-1.5 text-center cursor-pointer",
                    selected
                      ? "border-[var(--accent)] bg-[var(--soft)] font-medium text-[var(--text)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
                  )}
                >
                  <span className="block text-[14px] leading-5">{opt.label}</span>
                  <span className="block text-[12px] text-[var(--muted)]">{opt.px}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="float-left w-full p-0 text-[14px] font-medium text-[var(--text)]">
            页面宽度
          </legend>
          <div className="grid grid-cols-3 gap-2">
            {WIDTH_META.map((opt) => {
              const selected = prefs.width === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => updatePrefs({ width: opt.value })}
                  className={cn(
                    "of-press of-num min-h-[44px] rounded-[var(--radius-control)] border px-2 py-1.5 text-center cursor-pointer",
                    selected
                      ? "border-[var(--accent)] bg-[var(--soft)] font-medium text-[var(--text)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
                  )}
                >
                  <span className="block text-[14px] leading-5">{opt.label}</span>
                  <span className="block text-[12px] text-[var(--muted)]">{opt.px}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      </div>
    </Dialog>
  );
}
