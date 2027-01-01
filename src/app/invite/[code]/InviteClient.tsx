"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Button, Field, Input } from "@/ui/primitives";

export function InviteClient({
  initialCode,
  initialValid,
  expiresAt,
  remainingUses,
  initialRegistrationAvailable = false,
  initialUnavailableMessage = null,
}: {
  initialCode: string;
  initialValid: boolean;
  expiresAt?: string;
  remainingUses?: number;
  initialRegistrationAvailable?: boolean;
  initialUnavailableMessage?: string | null;
}) {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [registrationAvailable, setRegistrationAvailable] = useState(initialRegistrationAvailable);
  const [unavailableMessage, setUnavailableMessage] = useState<string | null>(
    initialUnavailableMessage,
  );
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
      .then(
        (json: {
          ok: boolean;
          data?: {
            csrf: string;
            registrationAvailable?: boolean;
            registrationUnavailableMessage?: string | null;
          };
        }) => {
          if (!json.ok || !json.data) return;
          if (json.data.csrf) setCsrf(json.data.csrf);
          if (typeof json.data.registrationAvailable === "boolean") {
            setRegistrationAvailable(json.data.registrationAvailable);
            setUnavailableMessage(
              json.data.registrationAvailable
                ? null
                : (json.data.registrationUnavailableMessage ??
                  "当前站点暂未开放新用户注册，已有账号仍可正常登录。"),
            );
          }
        },
      )
      .catch(() => {});
  }, []);

  async function handleValidate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading || !registrationAvailable) return;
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
      {!registrationAvailable ? (
        <div
          role="status"
          className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-3 text-[13px] leading-5 text-[var(--warn-text)]"
        >
          {unavailableMessage ?? "当前站点暂未开放新用户注册，已有账号仍可正常登录。"}
        </div>
      ) : null}

      {initialValid && expiresAt && (
        <div className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3.5 py-2.5 text-[13px] leading-5 text-[var(--text)]">
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--good)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <div className="min-w-0 space-y-0.5">
            <p className="m-0 font-medium text-[var(--text)]">
              邀请码当前可用（剩余 {remainingUses ?? 1} 次）
            </p>
            <p className="m-0 text-[12px] text-[var(--muted)] tabular-nums">
              有效期至：{new Date(expiresAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
            </p>
            <p className="m-0 text-[12px] text-[var(--muted)]">
              打开本页不会消耗邀请码，仅在你完成注册时才会正式核销。
            </p>
          </div>
        </div>
      )}

      <Field id="invite-code" label="邀请码" required>
        {(p) => (
          <Input
            {...p}
            name="code"
            type="text"
            autoComplete="off"
            spellCheck={false}
            disabled={!registrationAvailable}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="输入专属邀请码"
            className="font-mono tracking-wider"
          />
        )}
      </Field>

      {error && (
        <div
          role="alert"
          aria-live="polite"
          className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] leading-5 text-[var(--danger)]"
        >
          {error}
        </div>
      )}

      <Button
        type="submit"
        variant="primary"
        size="lg"
        fullWidth
        loading={loading}
        disabled={!registrationAvailable}
      >
        {registrationAvailable ? "保留邀请资格并继续注册" : "当前暂未开放注册"}
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-4 text-[13px] text-[var(--muted)]">
        {registrationAvailable ? (
          <Link href="/waitlist" className="no-underline hover:text-[var(--text)] hover:underline">
            没有邀请码，申请候补
          </Link>
        ) : (
          <Link href="/" className="no-underline hover:text-[var(--text)] hover:underline">
            返回首页
          </Link>
        )}
        <Link href="/login" className="no-underline hover:text-[var(--text)] hover:underline">
          已有账号登录
        </Link>
      </div>
    </form>
  );
}
