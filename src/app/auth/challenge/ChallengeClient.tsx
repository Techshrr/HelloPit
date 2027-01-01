"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { KeyRound, ShieldCheck } from "lucide-react";
import { clearCsrfCache } from "@/ui/forum/api-client";
import { Button, Field, Input } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export function ChallengeClient({ hasMfaCookie = false }: { hasMfaCookie?: boolean }) {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [mode, setMode] = useState<"totp" | "recovery">("totp");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const stored = sessionStorage.getItem("of_mfa_challenge") ?? "";
    if (stored) {
      queueMicrotask(() => setChallengeId(stored));
    }

    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then((json: { ok: boolean; data?: { csrf: string } }) => {
        if (json.ok && json.data?.csrf) setCsrf(json.data.csrf);
      })
      .catch(() => {});
  }, []);

  function switchMode(nextMode: "totp" | "recovery") {
    if (nextMode === mode) return;
    setMode(nextMode);
    setCode("");
    setError(null);
    requestAnimationFrame(() => codeInputRef.current?.focus());
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    if (!challengeId.trim() && !hasMfaCookie) {
      setError("验证挑战不存在或已过期，请返回重新登录");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/challenge", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          ...(challengeId.trim() ? { challengeId: challengeId.trim() } : {}),
          ...(mode === "totp" ? { totp: code.trim() } : { recoveryCode: code.trim() }),
        }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { redirect?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        setError(json.error?.message ?? "验证码不正确或已失效");
        codeInputRef.current?.focus();
        return;
      }
      sessionStorage.removeItem("of_mfa_challenge");
      clearCsrfCache();
      router.push(json.data?.redirect ?? "/");
      router.refresh();
    } catch {
      setError("网络请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div
        role="tablist"
        aria-label="选择二步验证方式"
        className="grid grid-cols-2 gap-1 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === "totp"}
          onClick={() => switchMode("totp")}
          className={cn(
            "inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[5px] px-2 text-[13px] font-medium transition-colors",
            mode === "totp"
              ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
              : "text-[var(--muted)] hover:text-[var(--text)]",
          )}
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
          <span>动态验证码</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "recovery"}
          onClick={() => switchMode("recovery")}
          className={cn(
            "inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[5px] px-2 text-[13px] font-medium transition-colors",
            mode === "recovery"
              ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
              : "text-[var(--muted)] hover:text-[var(--text)]",
          )}
        >
          <KeyRound className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
          <span>使用恢复码</span>
        </button>
      </div>

      <Field
        id="challenge-code"
        label={mode === "totp" ? "6 位动态验证码" : "10 位单次恢复码"}
        required
        hint={
          mode === "totp"
            ? "打开验证器应用输入当前 6 位数字"
            : "输入任意未使用的恢复码；验证后所有旧设备会话会全部撤销"
        }
      >
        {(p) => (
          <Input
            {...p}
            ref={codeInputRef}
            name="code"
            type="text"
            inputMode={mode === "totp" ? "numeric" : "text"}
            autoComplete="one-time-code"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={mode === "totp" ? "000000" : "XXXXX-XXXXX"}
            className="font-mono tracking-wider tabular-nums"
          />
        )}
      </Field>

      {mode === "recovery" && (
        <p className="m-0 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-[12px] leading-5 text-[var(--warn-text)]">
          每组恢复码仅可使用一次。登录后建议尽快在「安全设置」重新绑定验证器或重新生成恢复码。
        </p>
      )}

      {error && (
        <div
          role="alert"
          aria-live="polite"
          className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] leading-5 text-[var(--danger)]"
        >
          {error}
        </div>
      )}

      <Button type="submit" variant="primary" size="lg" fullWidth loading={loading}>
        完成验证并登录
      </Button>

      <div className="border-t border-[var(--border)] pt-4 text-center text-[13px] text-[var(--muted)]">
        <Link href="/login" className="no-underline hover:text-[var(--text)] hover:underline">
          取消并返回登录
        </Link>
      </div>
    </form>
  );
}
