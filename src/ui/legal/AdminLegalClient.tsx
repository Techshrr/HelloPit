"use client";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  useToast,
} from "@/ui/primitives";
import { settingsStateLabel, settingsStateTone } from "@/ui/admin/format";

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

const LEGAL_SLUG_LABELS: Record<(typeof SLUGS)[number], string> = {
  terms: "用户协议",
  privacy: "隐私政策",
  guidelines: "社区准则",
  cookies: "Cookie 政策",
  disclaimer: "免责声明",
  dmca: "版权投诉",
  about: "关于本站",
};

const LOCALE_LABELS: Record<string, string> = {
  "zh-CN": "简体中文",
  en: "English",
};

export function AdminLegalClient() {
  const toast = useToast();
  const [docs, setDocs] = React.useState<LegalDocRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [slug, setSlug] = React.useState<(typeof SLUGS)[number]>("terms");
  const [locale, setLocale] = React.useState<"zh-CN" | "en">("zh-CN");
  const [body, setBody] = React.useState("");
  const [mandatory, setMandatory] = React.useState(true);
  const [reason, setReason] = React.useState("发布法律条款更新");
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const loadDocs = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<{ items: LegalDocRow[] }>("/api/admin/legal", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setDocs(Array.isArray(res.data.items) ? res.data.items : []);
  }, []);

  React.useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadDocs();
    });
    return () => {
      active = false;
    };
  }, [loadDocs]);

  async function createDraft(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const res = await apiRequest("/api/admin/legal", {
      method: "POST",
      body: { slug, locale, body },
      idempotencyKey: makeIdempotencyKey("legal"),
    });
    setBusy(false);
    if (res.ok) {
      setBody("");
      const text = "已创建草稿，核对无误后可不可变发布。";
      setMessage({ ok: true, text });
      toast.push({ title: text, tone: "success" });
      await loadDocs();
    } else {
      setMessage({ ok: false, text: res.message || "创建草稿失败" });
    }
  }

  async function publishDraft(id: string) {
    setBusy(true);
    setMessage(null);
    const res = await apiRequest(`/api/admin/legal/${encodeURIComponent(id)}/publish`, {
      method: "POST",
      body: {
        effectiveAt: new Date().toISOString(),
        mandatory,
        reason: reason.trim() || "发布法律文档版本",
      },
      idempotencyKey: makeIdempotencyKey("legalpub"),
    });
    setBusy(false);
    if (res.ok) {
      const text = "已发布新版本（旧版本已归档，不可覆盖）。";
      setMessage({ ok: true, text });
      toast.push({ title: text, tone: "success" });
      await loadDocs();
    } else {
      setMessage({ ok: false, text: res.message || "发布失败（需近期二次认证）" });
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
              : "border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]"
          }`}
        >
          {message.text}
        </div>
      ) : null}

      <form
        onSubmit={(e) => void createDraft(e)}
        className="of-panel space-y-4 p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">新建法律文档草稿</h2>
          <Button variant="secondary" size="sm" onClick={() => void loadDocs()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新版本</span>
          </Button>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:max-w-[520px]">
          <Field id="legal-slug" label="文档类型">
            {(props) => (
              <Select
                {...props}
                value={slug}
                onChange={(e) => setSlug(e.target.value as (typeof SLUGS)[number])}
              >
                {SLUGS.map((s) => (
                  <option key={s} value={s}>
                    {LEGAL_SLUG_LABELS[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="legal-locale" label="语言版本">
            {(props) => (
              <Select
                {...props}
                value={locale}
                onChange={(e) => setLocale(e.target.value as "zh-CN" | "en")}
              >
                <option value="zh-CN">简体中文</option>
                <option value="en">English</option>
              </Select>
            )}
          </Field>
        </div>
        <Field id="legal-body" label="正文内容（Markdown）" required>
          {(props) => (
            <Textarea
              {...props}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={6}
              required
              placeholder="# 文档标题&#10;请输入条款正文 Markdown 内容…"
              className="font-mono text-[13px]"
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-[var(--text)]">
            <input
              type="checkbox"
              checked={mandatory}
              onChange={(e) => setMandatory(e.target.checked)}
              className="h-4 w-4"
            />
            <span>重大变更（强制下次写入前重新确认）</span>
          </label>
          <div className="min-w-[200px] flex-1 sm:max-w-[320px]">
            <Input
              aria-label="发布原因"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="发布原因（用于审计留痕）"
            />
          </div>
          <Button type="submit" variant="primary" loading={busy} disabled={body.trim().length < 10}>
            保存草稿
          </Button>
        </div>
      </form>

      <section className="of-panel overflow-hidden">
        {error ? (
          <ErrorState
            title="加载法律文档版本失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void loadDocs()}>重试</Button>}
          />
        ) : loading && docs.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载版本记录…</div>
        ) : docs.length === 0 ? (
          <EmptyState title="暂无数据库版本记录" description="请先在上方创建法律文档草稿后再发布。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>文档</TableHead>
                <TableHead>语言</TableHead>
                <TableHead numeric>修订</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>强制重签</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {docs.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="whitespace-nowrap">
                    <div className="font-medium text-[var(--text)]">
                      {LEGAL_SLUG_LABELS[d.slug as (typeof SLUGS)[number]] ?? d.slug}
                    </div>
                    <div className="font-mono text-[11px] text-[var(--muted)]">{d.slug}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{LOCALE_LABELS[d.locale] ?? d.locale}</TableCell>
                  <TableCell numeric className="font-mono">r{d.revision}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge tone={settingsStateTone(d.status)}>{settingsStateLabel(d.status)}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {d.mandatory ? <Badge tone="warn">是</Badge> : <span className="text-[var(--muted)]">否</span>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {d.status === "draft" ? (
                      <Button size="sm" variant="primary" disabled={busy} onClick={() => void publishDraft(d.id)}>
                        发布
                      </Button>
                    ) : (
                      <a
                        href={
                          d.slug === "about"
                            ? `/about?locale=${d.locale}&revision=${d.revision}`
                            : `/legal/${d.slug}?locale=${d.locale}&revision=${d.revision}`
                        }
                        className="text-[13px] text-[var(--link)] hover:underline"
                      >
                        查看
                      </a>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
