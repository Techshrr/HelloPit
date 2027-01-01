"use client";

import * as React from "react";
import { CheckCircle2, Info, AlertTriangle, X } from "lucide-react";
import { cn } from "@/ui/utils/cn";

export type ToastTone = "info" | "success" | "warn" | "danger";

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone?: ToastTone;
  durationMs?: number;
}

interface ToastContextValue {
  push: (toast: Omit<ToastItem, "id">) => string;
  dismiss: (id: string) => void;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

const TONE_ICON: Record<ToastTone, React.ReactNode> = {
  info: <Info className="h-4 w-4 shrink-0 text-[var(--link)]" strokeWidth={1.8} aria-hidden="true" />,
  success: <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--good)]" strokeWidth={1.8} aria-hidden="true" />,
  warn: <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--warn-text)]" strokeWidth={1.8} aria-hidden="true" />,
  danger: <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--danger)]" strokeWidth={1.8} aria-hidden="true" />,
};

/**
 * 轻量提示条容器（aria-live="polite"）。
 * 注意：依规范 Toast 不承担表单/接口的唯一错误反馈；关键错误必须同时在页面内联展示。
 * 标签页隐藏时暂停自动消失计时。
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const counterRef = React.useRef(0);
  const timersRef = React.useRef<Map<string, number>>(new Map());
  const remainingRef = React.useRef<Map<string, { left: number; startedAt: number }>>(new Map());

  const dismiss = React.useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    remainingRef.current.delete(id);
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const scheduleDismiss = React.useCallback(
    (id: string, durationMs: number) => {
      if (durationMs <= 0) return;
      remainingRef.current.set(id, { left: durationMs, startedAt: Date.now() });
      if (typeof document !== "undefined" && document.hidden) return;
      const timer = window.setTimeout(() => {
        dismiss(id);
      }, durationMs);
      timersRef.current.set(id, timer);
    },
    [dismiss],
  );

  const push = React.useCallback(
    (toast: Omit<ToastItem, "id">) => {
      counterRef.current += 1;
      const id = `toast-${counterRef.current}`;
      const durationMs = toast.durationMs ?? 4000;
      setItems((prev) => [...prev.slice(-4), { ...toast, id, durationMs }]);
      scheduleDismiss(id, durationMs);
      return id;
    },
    [scheduleDismiss],
  );

  React.useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) {
        const now = Date.now();
        for (const [id, timer] of timersRef.current.entries()) {
          window.clearTimeout(timer);
          const meta = remainingRef.current.get(id);
          if (meta) {
            meta.left = Math.max(800, meta.left - (now - meta.startedAt));
          }
        }
        timersRef.current.clear();
      } else {
        for (const [id, meta] of remainingRef.current.entries()) {
          if (timersRef.current.has(id)) continue;
          meta.startedAt = Date.now();
          const timer = window.setTimeout(() => dismiss(id), meta.left);
          timersRef.current.set(id, timer);
        }
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    const activeTimers = timersRef.current;
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      for (const timer of activeTimers.values()) {
        window.clearTimeout(timer);
      }
      activeTimers.clear();
    };
  }, [dismiss]);

  const value = React.useMemo(() => ({ push, dismiss }), [push, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        aria-relevant="additions"
        style={{ bottom: "calc(16px + var(--of-cookie-banner-offset, 0px))" }}
        className="pointer-events-none fixed right-4 z-50 flex w-[min(360px,calc(100vw-32px))] flex-col gap-2"
      >
        {items.map((item) => {
          const tone = item.tone ?? "info";
          return (
            <div
              key={item.id}
              role="status"
              className={cn(
                "of-toast pointer-events-auto flex items-start gap-2.5 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3 text-[14px] text-[var(--text)] shadow-md",
                tone === "danger" && "border-[var(--danger-border)]",
              )}
            >
              <span className="mt-0.5">{TONE_ICON[tone]}</span>
              <div className="min-w-0 flex-1">
                <p className="m-0 font-medium leading-5">{item.title}</p>
                {item.description ? (
                  <p className="mt-0.5 mb-0 text-[13px] leading-5 text-[var(--muted)]">
                    {item.description}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                aria-label="关闭提示"
                title="关闭"
                className="of-press -mr-1.5 -mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[5px] text-[var(--muted)] of-hover-surface cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = React.useContext(ToastContext);
  if (!ctx) {
    return {
      push: () => "",
      dismiss: () => {},
    };
  }
  return ctx;
}
