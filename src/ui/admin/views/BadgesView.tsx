"use client";

import * as React from "react";
import Link from "next/link";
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
import { TRUSTED_ICON_OPTIONS, extractArray } from "../format";

const ICON_LABEL_MAP = new Map(TRUSTED_ICON_OPTIONS.map((o) => [o.value, o.label]));

interface BadgeRow {
  id: string;
  slug: string;
  name: string;
  icon: string;
  color: string;
  priority: number;
  holderCount?: number;
}

export function BadgesView() {
  const toast = useToast();
  const [items, setItems] = React.useState<BadgeRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [pageSize, setPageSize] = React.useState(20);
  const [hasMore, setHasMore] = React.useState(false);
  const [seedInfo, setSeedInfo] = React.useState<{
    enabled?: boolean;
    launchAt?: string | null;
    windowDays?: number;
    badge?: string;
    label?: string;
  } | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const [editOpen, setEditOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<BadgeRow | null>(null);
  const [form, setForm] = React.useState({
    slug: "",
    name: "",
    icon: "Award",
    color: "#334155",
    priority: 10,
    reason: "",
  });
  const [formError, setFormError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async (targetPage = page) => {
    setLoading(true);
    setError(null);
    const [bRes, sRes] = await Promise.all([
      apiRequest<unknown>(`/api/admin/badges?page=${targetPage}`, { method: "GET" }),
      apiRequest<{ values?: typeof seedInfo }>("/api/admin/settings?section=seed", { method: "GET" }),
    ]);
    setLoading(false);
    if (!bRes.ok) {
      setError({ message: bRes.message, requestId: bRes.requestId });
      return;
    }
    const parsed = extractArray<BadgeRow>(bRes.data);
    setItems(parsed.items);
    setTotal(parsed.total);
    setPageSize(parsed.pageSize);
    setHasMore(parsed.hasMore);
    setPage(parsed.page);
    if (sRes.ok && sRes.data.values) {
      setSeedInfo(sRes.data.values);
    }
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
      slug: form.slug.trim(),
      name: form.name.trim(),
      icon: form.icon,
      color: form.color.trim(),
      priority: Number(form.priority) || 0,
    };
    if (editing && form.reason.trim().length < 5) {
      setFormError("修改原因至少 5 个字符");
      return;
    }
    setBusy(true);
    const res = editing
      ? await apiRequest(`/api/admin/badges/${editing.id}`, {
          method: "PATCH",
          body: { fields, reason: form.reason.trim() },
          idempotencyKey: makeIdempotencyKey("badge"),
        })
      : await apiRequest("/api/admin/badges", {
          method: "POST",
          body: { fields },
          idempotencyKey: makeIdempotencyKey("badge"),
        });
    setBusy(false);
    if (!res.ok) {
      setFormError(res.message);
      return;
    }
    toast.push({ title: editing ? "徽章已更新" : "徽章已创建", tone: "success" });
    setEditOpen(false);
    await load();
  };

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="徽章管理"
        description="维护社区荣誉徽章与优先级，手授或回收请前往具体用户详情页操作。"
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
                setFormError(null);
                setForm({ slug: "", name: "", icon: "Award", color: "#334155", priority: 10, reason: "" });
                setEditOpen(true);
              }}
            >
              <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>新建徽章</span>
            </Button>
          </>
        }
      />

      {seedInfo ? (
        <section className="of-panel flex flex-wrap items-center justify-between gap-3 p-4 text-[14px]">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[var(--text)]">种子成员窗口</span>
              <Badge tone={seedInfo.enabled ? "good" : "neutral"}>
                {seedInfo.enabled ? "已开启" : "已关闭"}
              </Badge>
            </div>
            <p className="m-0 text-[13px] text-[var(--muted)]">
              徽章：{seedInfo.label ?? "种子成员"}（{seedInfo.badge ?? "—"}） · 窗口天数：{seedInfo.windowDays ?? "—"} 天
            </p>
          </div>
          <Link href="/admin/settings?section=seed" className="text-[13px] text-[var(--link)] hover:underline">
            前往调整种子窗口配置
          </Link>
        </section>
      ) : null}

      <section className="of-panel overflow-hidden">
        {error ? (
          <ErrorState
            title="加载徽章失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载徽章…</div>
        ) : items.length === 0 ? (
          <EmptyState title="暂无徽章" description="点击“新建徽章”添加社区徽章。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead numeric>优先级</TableHead>
                <TableHead>徽章名称 / Slug</TableHead>
                <TableHead>图标 / 颜色</TableHead>
                <TableHead numeric>持有数</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((b) => (
                <TableRow key={b.id}>
                  <TableCell numeric>{b.priority}</TableCell>
                  <TableCell>
                    <div className="font-medium text-[var(--text)]">{b.name}</div>
                    <div className="text-[12px] font-mono text-[var(--muted)]">{b.slug}（#{b.id}）</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <span className="inline-flex items-center gap-2 text-[13px]" title={b.icon}>
                      <span
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border)]"
                        style={{ backgroundColor: b.color }}
                        aria-hidden="true"
                      />
                      <span>{ICON_LABEL_MAP.get(b.icon) ?? b.icon}</span>
                    </span>
                  </TableCell>
                  <TableCell numeric>{b.holderCount ?? "—"}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditing(b);
                        setFormError(null);
                        setForm({
                          slug: b.slug,
                          name: b.name,
                          icon: b.icon,
                          color: b.color,
                          priority: b.priority,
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
        title={editing ? `编辑徽章 · ${editing.name}` : "新建徽章"}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)}>取消</Button>
            <Button type="submit" form="badge-form" variant="primary" loading={busy}>保存</Button>
          </>
        }
      >
        <form id="badge-form" onSubmit={handleSave} className="space-y-4">
          {formError ? (
            <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {formError}
            </p>
          ) : null}
          <Field id="badge-name" label="徽章名称" required>
            {(props) => <Input {...props} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
          </Field>
          <Field id="badge-slug" label="短标识 Slug" required>
            {(props) => <Input {...props} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} />}
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id="badge-icon" label="受信图标" required>
              {(props) => (
                <Select {...props} value={form.icon} onChange={(e) => setForm({ ...form, icon: e.target.value })}>
                  {TRUSTED_ICON_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field id="badge-color" label="颜色 HEX" required>
              {(props) => <Input {...props} value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} />}
            </Field>
          </div>
          <Field id="badge-prio" label="优先级（0–999，越大越靠前）" required>
            {(props) => <Input {...props} type="number" min={0} max={999} value={form.priority} onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })} />}
          </Field>
          {editing ? (
            <Field id="badge-reason" label="变更原因（5–500 字）" required>
              {(props) => <Textarea {...props} rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />}
            </Field>
          ) : null}
        </form>
      </Dialog>
    </div>
  );
}
