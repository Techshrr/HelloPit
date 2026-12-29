"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Field, Input } from "@/ui/primitives";

export function InviteClient({
  initialCode,
  initialValid,
  expiresAt,
  remainingUses,
}: {
  initialCode: string;
  initialValid: boolean;
  expiresAt?: string;
  remainingUses?: number;
}) {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [code, setCode] = useState(initialCode);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(
    initialValid ? null : "该邀请码无效、已过期或已达使用上限，你可以更换其他邀请码。",
  );

  useEffect(() => {
    // 清理地址栏中的邀请码路径显示，防止截图/复制或浏览器历史泄露
    if (window.location.pathname.startsWith("/invite/")) {
      window.history.replaceState(null, "", "/invite/redeem");
    }
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then((json: { ok: boolean; data?: { csrf: string } }) => {
        if (json.ok && json.data?.csrf) setCsrf(json.data.csrf);
      })
      .catch(() => {});
  }, []);

  async function handleValidate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/invites/validate", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ code: code.trim() }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { redirect?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        setError(json.error?.message ?? "邀请码无效或已过期");
        return;
      }
      router.push(json.data?.redirect ?? "/register");
    } catch {
      setError("网络请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleValidate} className="space-y-4">
      {initialValid && expiresAt && (
        <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-sm text-[var(--color-text)]">
          邀请码当前可用，剩余可用次数：{remainingUses ?? 1}
          <br />
          有效期至：{new Date(expiresAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
          <p className="mt-1 text-xs text-[var(--color-text-muted)]">
            打开本页不会消耗邀请码，仅在你完成注册时才会正式核销。
          </p>
        </div>
      )}

      <Field id="invite-code" label="邀请码" required>
        {(p) => (
          <Input
            {...p}
            name="code"
            type="text"
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(e.target.value)}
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
        保留邀请资格并继续注册
      </Button>

      <div className="flex justify-between text-sm text-[var(--color-text-muted)]">
        <Link href="/waitlist" className="hover:text-[var(--color-text)] hover:underline">
          没有邀请码，申请候补
        </Link>
        <Link href="/login" className="hover:text-[var(--color-text)] hover:underline">
          已有账号登录
        </Link>
      </div>
    </form>
  );
}
