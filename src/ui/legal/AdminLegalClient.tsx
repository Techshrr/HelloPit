"use client";

import * as React from "react";
import { Badge, Button } from "@/ui/primitives";

interface LegalDocRow {
  id: string;
  slug: string;
  locale: "zh-CN" | "en";
  revision: number;
  title: string;
  bodyMd: string;
  checksum: string;
  status: "draft" | "published" | "archived";
  mandatory: boolean;
  effectiveAt: string | null;
}

const SLUGS = ["terms", "privacy", "guidelines", "cookies", "disclaimer", "dmca", "about"] as const;

export function AdminLegalClient() {
  const [csrf, setCsrf] = React.useState("");
  const [docs, setDocs] = React.useState<LegalDocRow[]>([]);
  const [slug, setSlug] = React.useState<(typeof SLUGS)[number]>("terms");
  const [locale, setLocale] = React.useState<"zh-CN" | "en">("zh-CN");
  const [body, setBody] = React.useState("");
  const [mandatory, setMandatory] = React.useState(true);
  const [reason, setReason] = React.useState("发布法律条款更新");
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const loadDocs = React.useCallback(async () => {
    const res = await fetch("/api/admin/legal", { cache: "no-store" });
    const json = (await res.json()) as { ok?: boolean; data?: { items: LegalDocRow[] } };
    if (res.ok && json.ok && json.data) {
      setDocs(json.data.items);
    }
  }, []);

  React.useEffect(() => {
    let active = true;
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((r) => r.json() as Promise<{ ok?: boolean; data?: { csrf?: string } }>)
      .then((json) => {
        if (active && json.ok && json.data?.csrf) setCsrf(json.data.csrf);
      })
      .catch(() => undefined);
    fetch("/api/admin/legal", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ ok?: boolean; data?: { items: LegalDocRow[] } }>)
      .then((json) => {
        if (active && json.ok && json.data) setDocs(json.data.items);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  async function createDraft(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/legal", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({ slug, locale, body }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (res.ok && json.ok) {
        setBody("");
        setMessage({ ok: true, text: "已创建草稿，核对后可不可变发布。" });
        await loadDocs();
      } else {
        setMessage({ ok: false, text: json.error?.message ?? "创建草稿失败" });
      }
    } finally {
      setBusy(false);
    }
  }

  async function publishDraft(id: string) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/legal/${encodeURIComponent(id)}/publish`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({
          effectiveAt: new Date().toISOString(),
          mandatory,
          reason: reason.trim() || "发布法律文档版本",
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (res.ok && json.ok) {
        setMessage({ ok: true, text: "已发布新版本（旧版本已归档，不可覆盖）。" });
        await loadDocs();
      } else {
        setMessage({ ok: false, text: json.error?.message ?? "发布失败（需近期认证）" });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {message ? (
        <div
          role="status"
          className={`rounded-[var(--radius-control)] border px-4 py-2.5 text-[13px] ${
            message.ok
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]"
              : "border-[var(--danger)] text-[var(--danger)]"
          }`}
        >
          {message.text}
        </div>
      ) : null}

      <form
        onSubmit={(e) => void createDraft(e)}
        className="space-y-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5"
      >
        <h2 className="m-0 text-[15px] font-semibold">新建法律文档草稿</h2>
        <div className="flex flex-wrap gap-3">
          <select
            value={slug}
            onChange={(e) => setSlug(e.target.value as typeof slug)}
            className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]"
          >
            {SLUGS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <select
            value={locale}
            onChange={(e) => setLocale(e.target.value as typeof locale)}
            className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]"
          >
            <option value="zh-CN">中文 (zh-CN)</option>
            <option value="en">English (en)</option>
          </select>
        </div>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={6}
          required
          placeholder="# 标题\n正文 Markdown..."
          className="w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-[13px]"
        />
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={mandatory}
              onChange={(e) => setMandatory(e.target.checked)}
            />
            <span>重大变更（强制下次写入前重签）</span>
          </label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="发布原因"
            className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[13px]"
          />
          <Button type="submit" disabled={busy || body.trim().length < 10}>
            保存草稿
          </Button>
        </div>
      </form>

      <div className="overflow-x-auto rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
        <table className="w-full border-collapse text-left text-[13px]">
          <thead className="border-b border-[var(--border)] text-[var(--muted)]">
            <tr>
              <th className="px-4 py-2.5">文档</th>
              <th className="px-4 py-2.5">语言</th>
              <th className="px-4 py-2.5">修订</th>
              <th className="px-4 py-2.5">状态</th>
              <th className="px-4 py-2.5">强制重签</th>
              <th className="px-4 py-2.5">操作</th>
            </tr>
          </thead>
          <tbody>
            {docs.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[var(--muted)]">暂无数据库版本记录</td>
              </tr>
            ) : (
              docs.map((d) => (
                <tr key={d.id} className="border-b border-[var(--border)] last:border-b-0">
                  <td className="px-4 py-2.5 font-mono">{d.slug}</td>
                  <td className="px-4 py-2.5">{d.locale}</td>
                  <td className="px-4 py-2.5 font-mono">r{d.revision}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={d.status === "published" ? "accent" : "neutral"}>{d.status}</Badge>
                  </td>
                  <td className="px-4 py-2.5">{d.mandatory ? "是" : "否"}</td>
                  <td className="px-4 py-2.5">
                    {d.status === "draft" ? (
                      <Button size="sm" disabled={busy} onClick={() => void publishDraft(d.id)}>
                        发布
                      </Button>
                    ) : (
                      <a
                        href={d.slug === "about" ? `/about?locale=${d.locale}&revision=${d.revision}` : `/legal/${d.slug}?locale=${d.locale}&revision=${d.revision}`}
                        className="text-[12px] text-[var(--accent)] underline"
                      >
                        查看
                      </a>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
