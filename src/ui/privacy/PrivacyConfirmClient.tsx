"use client";

import * as React from "react";
import Link from "next/link";
import { Badge, Button, buttonClasses } from "@/ui/primitives";

export interface PrivacyJobSummary {
  id: string;
  kind: string;
  status: string;
  dueAt: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

const JOB_STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  processing: "处理中",
  ready: "已就绪（可下载一次）",
  completed: "已完成/已销毁",
  cancelled: "已取消",
  failed: "失败",
};

export function PrivacyConfirmClient({
  isAuthenticated = true,
  username,
  csrfToken = "",
  recentlyElevated,
  initialJobs,
}: {
  isAuthenticated?: boolean;
  username: string | null;
  csrfToken?: string;
  recentlyElevated: boolean;
  initialJobs: PrivacyJobSummary[];
}) {
  const [jobs, setJobs] = React.useState<PrivacyJobSummary[]>(initialJobs);
  const [csrf, setCsrf] = React.useState(csrfToken);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);

  const [usernameInput, setUsernameInput] = React.useState("");
  const [confirmChecked, setConfirmChecked] = React.useState(false);

  const [cancelToken, setCancelToken] = React.useState("");
  const [cancelProof, setCancelProof] = React.useState("");

  React.useEffect(() => {
    let active = true;
    // 自动解析邮件跳转链接中的 #token=... 并回填撤销注销表单（异步微任务避免 hydration 与级联渲染）
    if (typeof window !== "undefined" && window.location.hash) {
      const rawHash = window.location.hash.replace(/^#/, "");
      const params = new URLSearchParams(rawHash);
      const tokenFromHash = params.get("token")?.trim();
      if (tokenFromHash) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
        queueMicrotask(() => {
          if (active) setCancelToken(tokenFromHash);
        });
      }
    }
    if (isAuthenticated) {
      fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
        .then((r) => r.json() as Promise<{ ok?: boolean; data?: { csrf?: string } }>)
        .then((json) => {
          if (active && json.ok && json.data?.csrf) {
            setCsrf(json.data.csrf);
          }
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [isAuthenticated]);

  async function refreshJob(jobId: string) {
    const res = await fetch(`/api/account/jobs/${encodeURIComponent(jobId)}`, {
      cache: "no-store",
    });
    const json = (await res.json()) as { ok?: boolean; data?: PrivacyJobSummary };
    if (res.ok && json.ok && json.data) {
      setJobs((prev) => prev.map((j) => (j.id === jobId ? json.data! : j)));
    }
  }

  async function handleExport() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/account/export", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: "{}",
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: PrivacyJobSummary;
        error?: { message?: string };
      };
      if (res.ok && json.ok && json.data) {
        setJobs((prev) => [json.data!, ...prev]);
        setMessage({ ok: true, text: `导出任务已提交（#${json.data.id}），完成后可下载一次。` });
      } else {
        setMessage({ ok: false, text: json.error?.message ?? "无法发起导出，请先完成近期再认证。" });
      }
    } catch {
      setMessage({ ok: false, text: "网络异常，请重试" });
    } finally {
      setBusy(false);
    }
  }

  async function handleDownload(jobId: string) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/account/jobs/${encodeURIComponent(jobId)}/download`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: "{}",
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setMessage({
          ok: false,
          text: errJson?.error?.message ?? "无法下载导出文件，请确认 5 分钟内已完成再认证。",
        });
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `openforum-export-${jobId}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, status: "completed" } : j)));
      setMessage({ ok: true, text: `导出文件 #${jobId} 已开始下载并自动销毁。` });
    } catch {
      setMessage({ ok: false, text: "网络异常，下载失败" });
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelExport(jobId: string) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/account/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: "{}",
      });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (res.ok && json.ok) {
        setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, status: "cancelled" } : j)));
        setMessage({ ok: true, text: `任务 #${jobId} 已取消。` });
      } else {
        setMessage({ ok: false, text: json.error?.message ?? "取消失败" });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({
          username: usernameInput.trim(),
          confirm: confirmChecked,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { jobId: string; dueAt: string };
        error?: { message?: string };
      };
      if (res.ok && json.ok && json.data) {
        setMessage({
          ok: true,
          text: `已进入注销冷静期（任务 #${json.data.jobId}），到期时间：${json.data.dueAt.slice(0, 10)}。所有会话已冻结。`,
        });
      } else {
        setMessage({ ok: false, text: json.error?.message ?? "申请注销失败，请核对输入和认证状态。" });
      }
    } catch {
      setMessage({ ok: false, text: "网络异常，请重试" });
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelDelete(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/account/cancel-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: cancelToken.trim(),
          proof: cancelProof.trim(),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (res.ok && json.ok) {
        setMessage({ ok: true, text: "已撤销注销申请，账号恢复正常。" });
        setCancelToken("");
        setCancelProof("");
      } else {
        setMessage({ ok: false, text: json.error?.message ?? "撤销失败，请核对凭证。" });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {isAuthenticated && !recentlyElevated ? (
        <div className="rounded-[var(--radius-control)] border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-900 dark:text-amber-200">
          导出与注销属于敏感操作，需在 5 分钟内完成身份再认证。请先前往
          <Link href="/settings/security" className="mx-1 font-medium underline underline-offset-2">
            安全设置
          </Link>
          验证后再返回操作。
        </div>
      ) : null}

      {message ? (
        <div
          role="status"
          className={`rounded-[var(--radius-control)] border px-4 py-3 text-[13px] ${
            message.ok
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]"
              : "border-[var(--danger-border,var(--danger))] bg-[var(--danger-soft,rgba(220,38,38,0.08))] text-[var(--danger)]"
          }`}
        >
          {message.text}
        </div>
      ) : null}

      {isAuthenticated && username ? (
        <>
          <section className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6">
            <h1 className="m-0 text-[20px] font-semibold text-[var(--text)]">个人数据导出</h1>
            <p className="m-0 mt-1 text-[13px] text-[var(--muted)]">
              生成包含你的资料、发帖、回复、收藏、成长记录、抽奖参与及条款回执的 UTF-8 JSON 文件。不含密码、密钥、他人隐私、完整兑换码或原始外链。导出文件加密保存 24 小时，仅支持本人一次性下载。
            </p>
            <div className="mt-4">
              <Button disabled={busy || !recentlyElevated || !csrf} onClick={() => void handleExport()}>
                申请导出我的数据
              </Button>
            </div>

            {jobs.length > 0 ? (
              <div className="mt-5 space-y-2">
                <h2 className="m-0 text-[14px] font-medium text-[var(--text)]">最近任务</h2>
                {jobs.map((job) => (
                  <div
                    key={job.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--border)] px-3.5 py-2.5 text-[13px]"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[var(--muted)]">#{job.id}</span>
                      <span>{job.kind === "export" ? "数据导出" : "账号注销"}</span>
                      <Badge tone={job.status === "ready" ? "accent" : "neutral"}>
                        {JOB_STATUS_LABEL[job.status] ?? job.status}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void refreshJob(job.id)}
                        className={buttonClasses({ variant: "ghost", size: "sm" })}
                      >
                        刷新状态
                      </button>
                      {job.kind === "export" && job.status === "ready" ? (
                        <button
                          type="button"
                          disabled={busy || !recentlyElevated || !csrf}
                          onClick={() => void handleDownload(job.id)}
                          className={buttonClasses({ variant: "primary", size: "sm" })}
                        >
                          下载一次
                        </button>
                      ) : null}
                      {job.kind === "export" && ["queued", "processing", "ready"].includes(job.status) ? (
                        <button
                          type="button"
                          disabled={busy || !recentlyElevated || !csrf}
                          onClick={() => void handleCancelExport(job.id)}
                          className={buttonClasses({ variant: "secondary", size: "sm" })}
                        >
                          取消
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          <section className="rounded-[var(--radius-card)] border border-[var(--danger-border,var(--border))] bg-[var(--surface)] p-6">
            <h2 className="m-0 text-[18px] font-semibold text-[var(--danger)]">账号注销（7 日冷静期）</h2>
            <ul className="my-3 list-disc space-y-1 pl-5 text-[13px] text-[var(--muted)]">
              <li>提交后立即冻结全部业务会话与待发邮件投递。</li>
              <li>7 日冷静期内可通过邮件撤销凭据与原身份验证恢复账号。</li>
              <li>届满后清除第三方绑定、密码凭据、草稿、未引用资产及公开楼号识别信息，写入最小删除墓碑。</li>
              <li>如你正在抽奖候补队列中，注销后将自动跳过，不再补位。</li>
            </ul>

            <form onSubmit={(e) => void handleDelete(e)} className="mt-4 space-y-3">
              <label className="block text-[13px] text-[var(--text)]">
                请输入你的用户名 <code className="font-mono font-semibold">{username}</code> 以确认：
                <input
                  type="text"
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  required
                  autoComplete="off"
                  className="mt-1.5 block w-full max-w-xs rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[14px] text-[var(--text)]"
                />
              </label>
              <label className="flex cursor-pointer items-start gap-2 text-[13px] text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={confirmChecked}
                  onChange={(e) => setConfirmChecked(e.target.checked)}
                  required
                  className="mt-0.5 h-4 w-4 accent-[var(--danger)]"
                />
                <span>我已知晓注销后果并确认发起 7 日冷静期注销流程</span>
              </label>
              <Button
                type="submit"
                variant="danger"
                disabled={busy || !recentlyElevated || !csrf || !confirmChecked || usernameInput.trim() !== username}
              >
                确认发起注销
              </Button>
            </form>
          </section>
        </>
      ) : (
        <section className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6">
          <h1 className="m-0 text-[20px] font-semibold text-[var(--text)]">数据导出与注销确认</h1>
          <p className="m-0 mt-1 text-[13px] text-[var(--muted)]">
            若你已进入注销冷静期，可直接在下方填写邮件中的撤销令牌与原身份信息恢复账号。如需导出个人数据，请先
            <Link href="/login?returnTo=/settings/privacy/confirm" className="mx-1 font-medium underline underline-offset-2">
              登录
            </Link>
            。
          </p>
        </section>
      )}

      <section className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6">
        <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">冷静期内撤销注销</h2>
        <form onSubmit={(e) => void handleCancelDelete(e)} className="mt-3 flex flex-col gap-3 sm:max-w-md">
          <input
            type="text"
            value={cancelToken}
            onChange={(e) => setCancelToken(e.target.value)}
            placeholder="撤销令牌"
            required
            className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[14px] text-[var(--text)]"
          />
          <input
            type="text"
            value={cancelProof}
            onChange={(e) => setCancelProof(e.target.value)}
            placeholder="原用户名或注册邮箱"
            required
            className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[14px] text-[var(--text)]"
          />
          <div>
            <Button type="submit" variant="secondary" disabled={busy}>
              撤销注销并恢复
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
