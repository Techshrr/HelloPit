"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CheckCircle2, Eye, EyeOff, LockKeyhole } from "lucide-react";
import { Button, Field, Input } from "@/ui/primitives";

export function VerifyEmailClient() {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [token, setToken] = useState("");
  const [autoCapturedToken, setAutoCapturedToken] = useState(false);
  const [manualTokenMode, setManualTokenMode] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [maskedEmail, setMaskedEmail] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const [previewChecked, setPreviewChecked] = useState(false);
  const [previewValid, setPreviewValid] = useState<boolean | null>(null);
  const [needsPendingEmail, setNeedsPendingEmail] = useState(false);
  const [pendingEmail, setPendingEmail] = useState("");
  const [pendingEmailSent, setPendingEmailSent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;

    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then((json: { ok: boolean; data?: { csrf: string } }) => {
        if (alive && json.ok && json.data?.csrf) {
          setCsrf(json.data.csrf);
        }
      })
      .catch(() => {});

    // 从 fragment 读取令牌并立即清理 URL（防 Referer/日志/历史/截图泄露）
    const hash = window.location.hash;
    if (hash && hash.includes("token=")) {
      const params = new URLSearchParams(hash.slice(1));
      const extracted = params.get("token")?.trim() ?? "";
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (extracted) {
        queueMicrotask(() => {
          setToken(extracted);
          setAutoCapturedToken(true);
          setManualTokenMode(false);
          setShowToken(false);
        });
        fetch(`/api/auth/verify-email?token=${encodeURIComponent(extracted)}`, {
          credentials: "same-origin",
          cache: "no-store",
        })
          .then((res) => res.json())
          .then(
            (json: {
              ok: boolean;
              data?: { valid: boolean; maskedEmail?: string; kind?: string };
            }) => {
              if (!alive) return;
              setPreviewChecked(true);
              if (json.ok && json.data?.valid) {
                setPreviewValid(true);
                setMaskedEmail(json.data.maskedEmail ?? null);
                setKind(json.data.kind ?? null);
              } else {
                setPreviewValid(false);
                setError("验证链接已失效或已被使用，请从最新邮件打开或重新申请。");
              }
            },
          )
          .catch(() => {
            if (alive) setPreviewChecked(true);
          });
        return () => {
          alive = false;
        };
      }
    }

    // 无 #token= 时检查是否存在未验证邮箱的 pending_signups（如 GitHub 隐藏邮箱 / 非 Gmail 无受信 hd）
    fetch("/api/auth/complete-signup", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then(
        (json: {
          ok: boolean;
          data?: { active?: boolean; emailVerified?: boolean; maskedEmail?: string };
        }) => {
          if (!alive) return;
          if (json.ok && json.data?.active && !json.data.emailVerified) {
            setNeedsPendingEmail(true);
            if (json.data.maskedEmail) setMaskedEmail(json.data.maskedEmail);
          }
          setPreviewChecked(true);
        },
      )
      .catch(() => {
        if (alive) setPreviewChecked(true);
      });

    return () => {
      alive = false;
    };
  }, []);

  async function handleConfirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    if (!token.trim()) {
      setError("请从最新邮件打开或粘贴验证码");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/verify-email", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ token: token.trim() }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { next: "complete_signup" | "waitlist"; redirect?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        setError(json.error?.message ?? "验证链接无效或已过期");
        return;
      }
      if (json.data.next === "waitlist") {
        setDone("候补邮箱已确认，你的申请已进入审核队列。");
        return;
      }
      router.push(json.data.redirect ?? "/complete-signup");
    } catch {
      setError("网络请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  async function handleSendPendingEmail(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/pending/email", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ email: pendingEmail.trim() }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { message?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        setError(json.error?.message ?? "发送验证邮件失败，请检查邮箱格式");
        return;
      }
      setPendingEmailSent(
        json.data?.message ?? "若该地址可用，我们会发送验证邮件，请查收收件箱。",
      );
    } catch {
      setError("网络请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <div className="space-y-4">
        <div
          role="status"
          aria-live="polite"
          className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3.5 py-3 text-[13px] leading-5 text-[var(--text)]"
        >
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--good)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span>{done}</span>
        </div>
        <div className="border-t border-[var(--border)] pt-4 text-center text-[13px]">
          <Link href="/" className="font-medium text-[var(--link)] no-underline hover:underline">
            返回首页
          </Link>
        </div>
      </div>
    );
  }

  if (needsPendingEmail && !token) {
    return (
      <div className="space-y-4">
        <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3.5 py-2.5 text-[13px] leading-5 text-[var(--text)]">
          你的第三方账号尚未完成站内邮箱确认，请填写并验证一个可用邮箱以继续注册。
          {maskedEmail && !maskedEmail.includes("pending") && (
            <p className="mt-1 mb-0 text-[12px] text-[var(--muted)]">
              当前提示：{maskedEmail}
            </p>
          )}
        </div>

        {pendingEmailSent ? (
          <div
            role="status"
            aria-live="polite"
            className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3.5 py-3 text-[13px] leading-5 text-[var(--text)]"
          >
            <CheckCircle2
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--good)]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span>{pendingEmailSent}</span>
          </div>
        ) : (
          <form onSubmit={handleSendPendingEmail} className="space-y-4">
            <Field id="pending-email-input" label="补充邮箱" required hint="仅用于验证身份与接收安全通知">
              {(p) => (
                <Input
                  {...p}
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={pendingEmail}
                  onChange={(e) => setPendingEmail(e.target.value)}
                  placeholder="you@example.com"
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
            <Button type="submit" variant="primary" size="lg" fullWidth loading={loading}>
              补充邮箱并发送验证邮件
            </Button>
          </form>
        )}

        <div className="border-t border-[var(--border)] pt-3">
          <button
            type="button"
            onClick={() => setNeedsPendingEmail(false)}
            className="cursor-pointer text-[13px] text-[var(--muted)] hover:text-[var(--text)] hover:underline"
          >
            已收到验证码？点击手动粘贴
          </button>
        </div>
      </div>
    );
  }

  const showProtectedBanner = autoCapturedToken && !manualTokenMode && Boolean(token);

  return (
    <form onSubmit={handleConfirm} className="space-y-4">
      {previewChecked && previewValid && maskedEmail && (
        <dl className="m-0 space-y-1.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3.5 py-2.5 text-[13px]">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[var(--muted)]">验证用途</dt>
            <dd className="m-0 font-medium text-[var(--text)]">
              {kind === "waitlist_verify" ? "确认候补邮箱" : "确认注册邮箱"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[var(--muted)]">目标邮箱</dt>
            <dd className="m-0 font-medium text-[var(--text)] tabular-nums">{maskedEmail}</dd>
          </div>
        </dl>
      )}

      {showProtectedBanner ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-start justify-between gap-3 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3.5 py-2.5 text-[13px] leading-5 text-[var(--text)]"
        >
          <div className="flex min-w-0 items-start gap-2">
            <LockKeyhole
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--good)]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="m-0 font-medium text-[var(--text)]">
                已从安全链接自动读取验证令牌，已隐藏保护
              </p>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                打开页面不会自动消耗令牌，点击下方按钮才会完成确认。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setManualTokenMode(true);
              setShowToken(false);
            }}
            className="shrink-0 cursor-pointer whitespace-nowrap rounded-[var(--radius-control)] px-2 py-1 text-[12px] font-medium text-[var(--link)] hover:bg-[var(--surface)] hover:underline"
          >
            改用手动输入
          </button>
        </div>
      ) : (
        <Field
          id="verify-token"
          label="验证令牌"
          required
          hint="令牌默认掩码隐藏，请粘贴邮件链接 #token= 后的内容"
        >
          {(p) => (
            <div className="relative">
              <Input
                {...p}
                name="token"
                type={showToken ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="粘贴验证令牌"
                className="pr-16 font-mono text-[14px]"
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className="absolute inset-y-0 right-1.5 my-1 inline-flex items-center gap-1 rounded-[var(--radius-control)] px-2 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--soft)] hover:text-[var(--text)]"
                aria-label={showToken ? "隐藏验证令牌" : "显示验证令牌"}
                aria-pressed={showToken}
              >
                {showToken ? (
                  <EyeOff className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                ) : (
                  <Eye className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                )}
                <span>{showToken ? "隐藏" : "显示"}</span>
              </button>
            </div>
          )}
        </Field>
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
        确认验证
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-4 text-[13px] text-[var(--muted)]">
        <Link href="/register" className="no-underline hover:text-[var(--text)] hover:underline">
          重新发送验证邮件
        </Link>
        <Link href="/login" className="no-underline hover:text-[var(--text)] hover:underline">
          返回登录
        </Link>
      </div>

      <noscript>
        <p className="m-0 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] leading-5 text-[var(--muted)]">
          请将邮件链接中 #token= 之后的验证码手动粘贴到上方输入框，并启用脚本完成确认。
        </p>
      </noscript>
    </form>
  );
}
