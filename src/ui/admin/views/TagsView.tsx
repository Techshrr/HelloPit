"use client";

import * as React from "react";
import { Plus, RefreshCw, Merge } from "lucide-react";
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
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import { extractArray } from "../format";

interface TagRow {
  id: string;
  slug: string;
  name: string;
  aliases?: string[];
  status: "active" | "archived" | "hidden";
  usage?: number;
}

export function TagsView() {
  const toast = useToast();
  const [items, setItems] = React.useState<TagRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [pageSize, setPageSize] = React.useState(20);
  const [hasMore, setHasMore] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const [editOpen, setEditOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<TagRow | null>(null);
  const [form, setForm] = React.useState({
    slug: "",
    name: "",
    aliasesText: "",
    status: "active" as "active" | "archived" | "hidden",
    reason: "",
  });
  const [formError, setFormError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  // 标签合并预检与执行
  const [mergeOpen, setMergeOpen] = React.useState(false);
  const [sourceId, setSourceId] = React.useState("");
  const [targetId, setTargetId] = React.useState("");
  const [mergeReason, setMergeReason] = React.useState("");
  const [mergePreview, setMergePreview] = React.useState<{ affectedCount?: number; message?: string } | null>(null);
  const [mergeError, setMergeError] = React.useState<string | null>(null);
  const [mergeConfirmOpen, setMergeConfirmOpen] = React.useState(false);

  const load = React.useCallback(async (targetPage = page) => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<unknown>(`/api/admin/tags?page=${targetPage}`, { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    const parsed = extractArray<TagRow>(res.data);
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
    const aliases = form.aliasesText
      .split(/[\s,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const fields = {
      slug: form.slug.trim(),
      name: form.name.trim(),
      aliases,
      status: form.status,
    };
    if (editing && form.reason.trim().length < 5) {
      setFormError("修改原因至少 5 个字符");
      return;
    }
    setBusy(true);
    const res = editing
      ? await apiRequest(`/api/admin/tags/${editing.id}`, {
          method: "PATCH",
          body: { fields, reason: form.reason.trim() },
          idempotencyKey: makeIdempotencyKey("tag"),
        })
      : await apiRequest("/api/admin/tags", {
          method: "POST",
          body: { fields },
          idempotencyKey: makeIdempotencyKey("tag"),
        });
    setBusy(false);
    if (!res.ok) {
      setFormError(res.message);
      return;
    }
    toast.push({ title: editing ? "标签已更新" : "标签已创建", tone: "success" });
    setEditOpen(false);
    await load();
  };

  const runMergePreview = async () => {
    setMergeError(null);
    setMergePreview(null);
    if (!sourceId || !targetId || sourceId === targetId) {
      setMergeError("请选择不同的源标签与目标标签");
      return;
    }
    if (mergeReason.trim().length < 5) {
      setMergeError("合并原因至少 5 个字符");
      return;
    }
    setBusy(true);
    const res = await apiRequest<{
      affectedTopics?: number;
      deduplicatedTopics?: number;
      projectedTargetUsage?: number;
      aliasesToMove?: string[];
      message?: string;
    }>(
      "/api/admin/tags/merge",
      {
        method: "POST",
        body: {
          sourceId,
          targetId,
          preview: true,
          reason: mergeReason.trim(),
        },
        idempotencyKey: makeIdempotencyKey("tagmg"),
      },
    );
    setBusy(false);
    if (!res.ok) {
      setMergeError(res.message);
      return;
    }
    const affectedTopics = res.data.affectedTopics ?? 0;
    const dedup = res.data.deduplicatedTopics ?? 0;
    const projected = res.data.projectedTargetUsage ?? 0;
    setMergePreview({
      affectedCount: affectedTopics,
      message:
        res.data.message ??
        `合并预检通过：影响 ${affectedTopics} 篇主题，去重 ${dedup} 篇，合并后目标引用预计 ${projected}`,
    });
  };

  const executeMerge = async (reason: string) => {
    setBusy(true);
    setMergeError(null);
    const res = await apiRequest("/api/admin/tags/merge", {
      method: "POST",
      body: { sourceId, targetId, preview: false, reason },
      idempotencyKey: makeIdempotencyKey("tagmg"),
    });
    setBusy(false);
    if (!res.ok) {
      setMergeError(res.message);
      return;
    }
    toast.push({ title: "标签合并已完成", tone: "success" });
    setMergeConfirmOpen(false);
    setMergeOpen(false);
    await load();
  };

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="标签管理"
        description="管理标签名称、Slug、别名与启用状态。标签合并前必须执行预检以核验冲突。"
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
              <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>刷新</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setMergeError(null);
                setMergePreview(null);
                setMergeReason("");
                setMergeOpen(true);
              }}
            >
              <Merge className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>标签合并</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setEditing(null);
                setFormError(null);
                setForm({ slug: "", name: "", aliasesText: "", status: "active", reason: "" });
                setEditOpen(true);
              }}
            >
              <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>新建标签</span>
            </Button>
          </>
        }
      />

      <section className="of-panel overflow-hidden">
        {error ? (
          <ErrorState
            title="加载标签失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载标签…</div>
        ) : items.length === 0 ? (
          <EmptyState title="暂无标签" description="点击“新建标签”创建社区标签。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>名称 / Slug</TableHead>
                <TableHead>别名</TableHead>
                <TableHead>状态</TableHead>
                <TableHead numeric>引用次数</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((t) => (
                <TableRow key={t.id}>
                  <TableCell>
                    <div className="font-medium text-[var(--text)]">{t.name}</div>
                    <div className="text-[12px] font-mono text-[var(--muted)]">{t.slug}（#{t.id}）</div>
                  </TableCell>
                  <TableCell className="text-[13px] text-[var(--muted)]">
                    {t.aliases && t.aliases.length > 0 ? t.aliases.join("、") : "—"}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge tone={t.status === "active" ? "good" : t.status === "archived" ? "warn" : "neutral"}>
                      {t.status === "active" ? "启用" : t.status === "archived" ? "已归档" : "已隐藏"}
                    </Badge>
                  </TableCell>
                  <TableCell numeric>{t.usage ?? 0}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditing(t);
                        setFormError(null);
                        setForm({
                          slug: t.slug,
                          name: t.name,
                          aliasesText: (t.aliases ?? []).join(", "),
                          status: t.status,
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
        title={editing ? `编辑标签 · ${editing.name}` : "新建标签"}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)}>取消</Button>
            <Button type="submit" form="tag-form" variant="primary" loading={busy}>保存</Button>
          </>
        }
      >
        <form id="tag-form" onSubmit={handleSave} className="space-y-4">
          {formError ? (
            <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {formError}
            </p>
          ) : null}
          <Field id="tag-name" label="标签名称" required>
            {(props) => <Input {...props} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
          </Field>
          <Field id="tag-slug" label="短标识 Slug" required>
            {(props) => <Input {...props} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} />}
          </Field>
          <Field id="tag-aliases" label="别名（逗号或空格分隔）">
            {(props) => <Input {...props} value={form.aliasesText} onChange={(e) => setForm({ ...form, aliasesText: e.target.value })} />}
          </Field>
          <Field id="tag-status" label="状态" required>
            {(props) => (
              <Select {...props} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as "active" | "archived" | "hidden" })}>
                <option value="active">启用</option>
                <option value="archived">归档</option>
                <option value="hidden">隐藏</option>
              </Select>
            )}
          </Field>
          {editing ? (
            <Field id="tag-reason" label="变更原因（5–500 字）" required>
              {(props) => <Textarea {...props} rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />}
            </Field>
          ) : null}
        </form>
      </Dialog>

      <Dialog
        open={mergeOpen}
        onOpenChange={setMergeOpen}
        title="标签合并预检"
        description="将源标签全部关联迁移至目标标签，源标签转为归档别名。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setMergeOpen(false)}>关闭</Button>
            <Button variant="secondary" onClick={() => void runMergePreview()} loading={busy}>执行预检</Button>
            <Button variant="danger" disabled={!mergePreview} onClick={() => setMergeConfirmOpen(true)}>
              确认合并
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {mergeError ? (
            <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {mergeError}
            </p>
          ) : null}
          {mergePreview ? (
            <div className="rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3 py-2.5 text-[13px] text-[var(--mod-text)]">
              {mergePreview.message}
            </div>
          ) : null}
          <Field id="mg-src" label="源标签" required>
            {(props) => (
              <Select {...props} value={sourceId} onChange={(e) => { setSourceId(e.target.value); setMergePreview(null); }}>
                <option value="">请选择源标签</option>
                {items.map((t) => <option key={t.id} value={t.id}>{t.name}（{t.slug}）</option>)}
              </Select>
            )}
          </Field>
          <Field id="mg-dst" label="目标标签" required>
            {(props) => (
              <Select {...props} value={targetId} onChange={(e) => { setTargetId(e.target.value); setMergePreview(null); }}>
                <option value="">请选择目标标签</option>
                {items.map((t) => <option key={t.id} value={t.id}>{t.name}（{t.slug}）</option>)}
              </Select>
            )}
          </Field>
          <Field id="mg-reason" label="合并原因（5–500 字）" required>
            {(props) => <Textarea {...props} rows={2} value={mergeReason} onChange={(e) => setMergeReason(e.target.value)} />}
          </Field>
        </div>
      </Dialog>

      <ReasonConfirmDialog
        open={mergeConfirmOpen}
        onOpenChange={setMergeConfirmOpen}
        title="确认执行标签合并"
        targetSummary={`将标签 #${sourceId} 合并至 #${targetId}`}
        impactCount={mergePreview?.affectedCount}
        reversibleNote="合并后源标签主题关系不可自动拆分，请确认已备份或预检无误"
        defaultReason={mergeReason}
        loading={busy}
        error={mergeError}
        onConfirm={executeMerge}
      />
    </div>
  );
}
