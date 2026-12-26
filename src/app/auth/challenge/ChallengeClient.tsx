"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Field, Input } from "@/ui/primitives";

export function ChallengeClient({ hasMfaCookie = false }: { hasMfaCookie?: boolean }) {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [mode, setMode] = useState<"totp" | "recovery">("totp");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
        return;
      }
      sessionStorage.removeItem("of_mfa_challenge");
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
      <div className="flex gap-2">
        <Button
          type="button"
          variant={mode === "totp" ? "primary" : "secondary"}
          size="sm"
          onClick={() => {
            setMode("totp");
            setCode("");
            setError(null);
          }}
        >
          动态验证码
        </Button>
        <Button
          type="button"
          variant={mode === "recovery" ? "primary" : "secondary"}
          size="sm"
          onClick={() => {
            setMode("recovery");
            setCode("");
            setError(null);
          }}
        >
          使用恢复码
        </Button>
      </div>

      <Field
        id="challenge-code"
        label={mode === "totp" ? "6 位动态验证码" : "单次恢复码"}
        required
        hint={mode === "totp" ? "打开验证器应用输入当前 6 位数字" : "使用恢复码后旧设备会话会全部撤销"}
      >
        {(p) => (
          <Input
            {...p}
            name="code"
            type="text"
            inputMode={mode === "totp" ? "numeric" : "text"}
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={mode === "totp" ? "000000" : "XXXX-XXXX-XXXX-XXXX-XXXX"}
            className="tabular-nums"
          />
        )}
      </Field>

      {error && (
        <div
          role="alert"
          aria-live="polite"
          className="rounded-md border border-[var(--color-danger-line)] bg-[var(--color-danger-soft)] px-3 py-2 text-sm text-[var(--color-danger)]"
        >
          {error}
        </div>
      )}

      <Button type="submit" variant="primary" className="w-full" loading={loading}>
        完成验证并登录
      </Button>

      <div className="text-center text-sm text-[var(--color-text-muted)]">
        <Link href="/login" className="hover:text-[var(--color-text)] hover:underline">
          取消并返回登录
        </Link>
      </div>
    </form>
  );
}
