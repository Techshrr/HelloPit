"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { Button, buttonClasses } from "@/ui/primitives";

interface LinkPreviewData {
  challengeId: string;
  provider: "google" | "github";
  maskedEmail: string;
  expiresAt: string;
  csrf: string;
}

export function LinkIdentityClient({ currentUsername }: { currentUsername: string }) {
  const router = useRouter();
  const [preview, setPreview] = React.useState<LinkPreviewData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch("/api/auth/link", { cache: "no-store" });
        const json = (await res.json()) as {
          ok?: boolean;
          data?: LinkPreviewData;
          error?: { message?: string };
        };
        if (!active) return;
        if (!res.ok || !json.ok || !json.data) {
          setError(json.error?.message || "没有待确认的绑定请求或挑战已过期");
        } else {
          setPreview(json.data);
        }
      } catch {
        if (active) setError("读取绑定信息失败，请稍后重试");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  async function handleConfirm() {
    if (!preview || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": preview.csrf,
        },
        body: JSON.stringify({ challengeId: preview.challengeId }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message || "确认绑定失败，请重新发起");
      }
      router.push(`/settings/security?linked=${preview.provider}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "确认绑定失败");
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[400px] px-5 py-12">
      <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6">
        <div className="mb-4 flex items-center gap-2.5">
          <ShieldCheck className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
          <h1 className="m-0 text-[20px] font-semibold text-[var(--text)]">
            确认绑定第三方账号
          </h1>
        </div>

        {loading ? (
          <p className="m-0 text-[14px] text-[var(--muted)]">正在读取绑定信息…</p>
        ) : error ? (
          <div className="flex flex-col gap-4">
            <p role="alert" className="m-0 text-[14px] text-[var(--danger)]">
              {error}
            </p>
            <Link href="/settings/security" className={buttonClasses({ variant: "secondary", fullWidth: true })}>
              返回安全设置
            </Link>
          </div>
        ) : preview ? (
          <div className="flex flex-col gap-4">
            <dl className="m-0 flex flex-col gap-2.5 rounded-[var(--radius-control)] bg-[var(--canvas)] p-3.5 text-[14px]">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--muted)]">当前站内账号</dt>
                <dd className="m-0 font-medium text-[var(--text)]">@{currentUsername}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--muted)]">待绑定来源</dt>
                <dd className="m-0 font-medium text-[var(--text)]">
                  {preview.provider === "google" ? "Google" : "GitHub"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--muted)]">来源邮箱（掩码）</dt>
                <dd className="m-0 font-medium text-[var(--text)] tabular-nums">
                  {preview.maskedEmail}
                </dd>
              </div>
            </dl>

            <p className="m-0 text-[13px] leading-5 text-[var(--muted)]">
              确认后，你将可以使用该 {preview.provider === "google" ? "Google" : "GitHub"} 账号直接登录 @{currentUsername}。站内主邮箱不会被自动覆盖。
            </p>

            <div className="flex flex-col gap-2">
              <Button
                variant="primary"
                size="lg"
                fullWidth
                loading={submitting}
                loadingLabel="正在绑定…"
                onClick={() => void handleConfirm()}
              >
                确认绑定
              </Button>
              <Link
                href="/settings/security"
                className={buttonClasses({ variant: "ghost", size: "md", fullWidth: true })}
              >
                取消
              </Link>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
