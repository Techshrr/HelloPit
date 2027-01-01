"use client";

import * as React from "react";
import { Plus, RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  Dialog,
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
import { AdminPageHeader } from "../AdminPageHeader";
import {
  extractArray,
  formatShortDate,
  fromDatetimeLocalValue,
  toDatetimeLocalValue,
} from "../format";

interface AnnouncementRow {
  id: string;
  title: string;
  body: string;
  startsAt: string;
  endsAt: string;
  categoryId: string | null;
  status: "draft" | "published" | "withdrawn";
}

export function AnnouncementsView() {
  const toast = useToast();
  const [items, setItems] = React.useState<AnnouncementRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [pageSize, setPageSize] = React.useState(20);
  const [hasMore, setHasMore] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const [editOpen, setEditOpen] = React.useState(false);
  const [previewMode, setPreviewMode] = React.useState(false);
  const [editing, setEditing] = React.useState<AnnouncementRow | null>(null);
  const [form, setForm] = React.useState({
    title: "",
    body: "",
    startsAt: "",
    endsAt: "",
    categoryId: "",
    status: "draft" as "draft" | "published" | "withdrawn",
    reason: "",
  });
  const [formError, setFormError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async (targetPage = page) => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<unknown>(`/api/admin/announcements?page=${targetPage}`, { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    const parsed = extractArray<AnnouncementRow>(res.data);
    setItems(parsed.items);
    setTotal(parsed.total);
    setPageSize(parsed.pageSize);
    setHasMore(parsed.hasMore);
    setPage(parsed.page);
  }, [page]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const fields = {
      title: form.title.trim(),
      body: form.body.trim(),
      startsAt: fromDatetimeLocalValue(form.startsAt),
      endsAt: fromDatetimeLocalValue(form.endsAt),
      categoryId: form.categoryId.trim() || null,
      status: form.status,
    };
    if (editing && form.reason.trim().length < 5) {
      setFormError("修改原因至少 5 个字符");
      return;
    }
    setBusy(true);
    const res = editing
      ? await apiRequest(`/api/admin/announcements/${editing.id}`, {
          method: "PATCH",
          body: { fields, reason: form.reason.trim() },
          idempotencyKey: makeIdempotencyKey("ann"),
        })
      : await apiRequest("/api/admin/announcements", {
          method: "POST",
          body: { fields },
          idempotencyKey: makeIdempotencyKey("ann"),
        });
    setBusy(false);
    if (!res.ok) {
      setFormError(res.message);
      return;
    }
    toast.push({ title: editing ? "公告已更新" : "公告已创建", tone: "success" });
    setEditOpen(false);
    await load();
  };

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="公告管理"
        description="支持 Markdown 正文预览、起止时间窗口、可见分区范围与随时撤下。"
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
              <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>刷新</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setEditing(null);
                setPreviewMode(false);
                setFormError(null);
                const now = new Date();
                const later = new Date(now.getTime() + 7 * 86400_000);
                setForm({
                  title: "",
                  body: "",
                  startsAt: toDatetimeLocalValue(now.toISOString()),
                  endsAt: toDatetimeLocalValue(later.toISOString()),
                  categoryId: "",
                  status: "draft",
                  reason: "",
                });
                setEditOpen(true);
              }}
            >
              <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>新建公告</span>
            </Button>
          </>
        }
      />

      <section className="of-panel overflow-hidden">
        {error ? (
          <ErrorState
            title="加载公告失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载公告…</div>
        ) : items.length === 0 ? (
          <EmptyState title="暂无公告" description="点击“新建公告”发布站点通知。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>标题</TableHead>
                <TableHead>范围</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>展示时段</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="min-w-[180px]">
                    <div className="font-medium text-[var(--text)]">{a.title}</div>
                    <div className="text-[12px] text-[var(--muted)]">#{a.id}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{a.categoryId ? `分类 #${a.categoryId}` : "全站"}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge tone={a.status === "published" ? "good" : a.status === "withdrawn" ? "danger" : "neutral"}>
                      {a.status === "published" ? "已发布" : a.status === "withdrawn" ? "已撤下" : "草稿"}
                    </Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    <div>{formatShortDate(a.startsAt)}</div>
                    <div>至 {formatShortDate(a.endsAt)}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditing(a);
                        setPreviewMode(false);
                        setFormError(null);
                        setForm({
                          title: a.title,
                          body: a.body,
                          startsAt: toDatetimeLocalValue(a.startsAt),
                          endsAt: toDatetimeLocalValue(a.endsAt),
                          categoryId: a.categoryId ?? "",
                          status: a.status,
                          reason: "",
                        });
                        setEditOpen(true);
                      }}
                    >
                      编辑
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {total > pageSize || page > 1 || hasMore ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-3 text-[13px] text-[var(--muted)]">
            <span className="of-num">第 {page} / {Math.max(1, Math.ceil(total / Math.max(1, pageSize)))} 页 · 共 {total} 条</span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" disabled={loading || page <= 1} onClick={() => void load(Math.max(1, page - 1))}>上一页</Button>
              <Button size="sm" variant="secondary" disabled={loading || (!hasMore && page >= Math.max(1, Math.ceil(total / Math.max(1, pageSize))))} onClick={() => void load(page + 1)}>下一页</Button>
            </div>
          </div>
        ) : null}
      </section>

      <Dialog
        open={editOpen}
        onOpenChange={setEditOpen}
        title={editing ? `编辑公告 · ${editing.title}` : "新建公告"}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPreviewMode((p) => !p)}>
              {previewMode ? "返回编辑" : "纯文本预览"}
            </Button>
            <Button variant="secondary" onClick={() => setEditOpen(false)}>取消</Button>
            <Button type="submit" form="ann-form" variant="primary" loading={busy}>保存</Button>
          </>
        }
      >
        <form id="ann-form" onSubmit={handleSave} className="space-y-4">
          {formError ? (
            <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {formError}
            </p>
          ) : null}
          {previewMode ? (
            <div className="space-y-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4">
              <h3 className="m-0 text-[16px] font-semibold text-[var(--text)]">{form.title || "（无标题）"}</h3>
              <pre className="m-0 whitespace-pre-wrap break-words font-sans text-[14px] leading-6 text-[var(--text)]">
                {form.body || "（暂无正文）"}
              </pre>
            </div>
          ) : (
            <>
              <Field id="ann-title" label="公告标题" required>
                {(props) => <Input {...props} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
              </Field>
              <Field id="ann-body" label="Markdown 正文（最多 5000 字）" required>
                {(props) => <Textarea {...props} rows={6} maxLength={5000} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />}
              </Field>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field id="ann-start" label="开始时间" required>
                  {(props) => <Input {...props} type="datetime-local" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} />}
                </Field>
                <Field id="ann-end" label="结束时间" required>
                  {(props) => <Input {...props} type="datetime-local" value={form.endsAt} onChange={(e) => setForm({ ...form, endsAt: e.target.value })} />}
                </Field>
                <Field id="ann-cat" label="限定分类 ID（留空为全站）">
                  {(props) => <Input {...props} value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })} />}
                </Field>
                <Field id="ann-status" label="发布状态" required>
                  {(props) => (
                    <Select {...props} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as "draft" | "published" | "withdrawn" })}>
                      <option value="draft">草稿</option>
                      <option value="published">已发布</option>
                      <option value="withdrawn">已撤下</option>
                    </Select>
                  )}
                </Field>
              </div>
              {editing ? (
                <Field id="ann-reason" label="变更原因（5–500 字）" required>
                  {(props) => <Textarea {...props} rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />}
                </Field>
              ) : null}
            </>
          )}
        </form>
      </Dialog>
    </div>
  );
}
