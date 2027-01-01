"use client";

import * as React from "react";
import { Plus, RefreshCw, ArrowRightLeft } from "lucide-react";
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
import { TRUSTED_ICON_OPTIONS, extractArray } from "../format";

const ICON_LABEL_MAP = new Map(TRUSTED_ICON_OPTIONS.map((o) => [o.value, o.label]));

interface CategoryRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  position: number;
  isQa: boolean;
  status: "active" | "archived" | "hidden";
  topicCount?: number;
}

export function CategoriesView() {
  const toast = useToast();
  const [items, setItems] = React.useState<CategoryRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [pageSize, setPageSize] = React.useState(20);
  const [hasMore, setHasMore] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const [editOpen, setEditOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<CategoryRow | null>(null);
  const [form, setForm] = React.useState({
    slug: "",
    name: "",
    description: "",
    icon: "Hash",
    color: "#334155",
    position: 0,
    isQa: false,
    status: "active" as "active" | "archived" | "hidden",
    reason: "",
  });
  const [formError, setFormError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  // 分类迁移预检与执行
  const [moveOpen, setMoveOpen] = React.useState(false);
  const [sourceId, setSourceId] = React.useState("");
  const [targetId, setTargetId] = React.useState("");
  const [moveReason, setMoveReason] = React.useState("");
  const [movePreview, setMovePreview] = React.useState<{ affectedCount?: number; message?: string } | null>(null);
  const [moveError, setMoveError] = React.useState<string | null>(null);
  const [moveConfirmOpen, setMoveConfirmOpen] = React.useState(false);

  const load = React.useCallback(async (targetPage = page) => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<unknown>(`/api/admin/categories?page=${targetPage}`, { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    const parsed = extractArray<CategoryRow>(res.data);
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

  const openCreate = () => {
    setEditing(null);
    setFormError(null);
    setForm({
      slug: "",
      name: "",
      description: "",
      icon: "Hash",
      color: "#334155",
      position: items.length,
      isQa: false,
      status: "active",
      reason: "",
    });
    setEditOpen(true);
  };

  const openEdit = (row: CategoryRow) => {
    setEditing(row);
    setFormError(null);
    setForm({
      slug: row.slug,
      name: row.name,
      description: row.description ?? "",
      icon: row.icon ?? "Hash",
      color: row.color ?? "#334155",
      position: row.position ?? 0,
      isQa: Boolean(row.isQa),
      status: row.status,
      reason: "",
    });
    setEditOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const fields = {
      slug: form.slug.trim(),
      name: form.name.trim(),
      description: form.description.trim(),
      icon: form.icon,
      color: form.color.trim(),
      position: Number(form.position) || 0,
      isQa: form.isQa,
      status: form.status,
    };
    if (editing && form.reason.trim().length < 5) {
      setFormError("修改原因至少 5 个字符");
      return;
    }
    setBusy(true);
    const res = editing
      ? await apiRequest(`/api/admin/categories/${editing.id}`, {
          method: "PATCH",
          body: { fields, reason: form.reason.trim() },
          idempotencyKey: makeIdempotencyKey("cat"),
        })
      : await apiRequest("/api/admin/categories", {
          method: "POST",
          body: { fields },
          idempotencyKey: makeIdempotencyKey("cat"),
        });
    setBusy(false);
    if (!res.ok) {
      setFormError(res.message);
      return;
    }
    toast.push({ title: editing ? "分类已更新" : "分类已创建", tone: "success" });
    setEditOpen(false);
    await load();
  };

  const runMovePreview = async () => {
    setMoveError(null);
    setMovePreview(null);
    if (!sourceId || !targetId || sourceId === targetId) {
      setMoveError("请选择不同的源分类与目标分类");
      return;
    }
    if (moveReason.trim().length < 5) {
      setMoveError("迁移原因至少 5 个字符");
      return;
    }
    setBusy(true);
    const res = await apiRequest<{
      affectedTopics?: number;
      affectedAnnouncements?: number;
      affectedCases?: number;
      message?: string;
    }>(
      "/api/admin/categories/move",
      {
        method: "POST",
        body: {
          sourceId,
          targetId,
          preview: true,
          reason: moveReason.trim(),
        },
        idempotencyKey: makeIdempotencyKey("catmv"),
      },
    );
    setBusy(false);
    if (!res.ok) {
      setMoveError(res.message);
      return;
    }
    const topics = res.data.affectedTopics ?? 0;
    const announcements = res.data.affectedAnnouncements ?? 0;
    const cases = res.data.affectedCases ?? 0;
    setMovePreview({
      affectedCount: topics,
      message:
        res.data.message ??
        `预检通过：预计迁移 ${topics} 篇主题、${announcements} 条公告、${cases} 条未决案件`,
    });
  };

  const executeMove = async (reason: string) => {
    setBusy(true);
    setMoveError(null);
    const res = await apiRequest("/api/admin/categories/move", {
      method: "POST",
      body: {
        sourceId,
        targetId,
        preview: false,
        reason,
      },
      idempotencyKey: makeIdempotencyKey("catmv"),
    });
    setBusy(false);
    if (!res.ok) {
      setMoveError(res.message);
      return;
    }
    toast.push({ title: "分类迁移已执行", tone: "success" });
    setMoveConfirmOpen(false);
    setMoveOpen(false);
    await load();
  };

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="分类管理"
        description="维护分类排序、受信图标、颜色点、问答开关、归档停用以及主题批量迁移预检。"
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
                setMoveError(null);
                setMovePreview(null);
                setMoveReason("");
                setMoveOpen(true);
              }}
            >
              <ArrowRightLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>分类迁移</span>
            </Button>
            <Button variant="primary" size="sm" onClick={openCreate}>
              <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>新建分类</span>
            </Button>
          </>
        }
      />

      <section className="of-panel overflow-hidden">
        {error ? (
          <ErrorState
            title="加载分类失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载分类…</div>
        ) : items.length === 0 ? (
          <EmptyState title="暂无分类" description="点击“新建分类”创建首个讨论分类。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead numeric>顺序</TableHead>
                <TableHead>名称 / Slug</TableHead>
                <TableHead>图标 / 色点</TableHead>
                <TableHead>问答</TableHead>
                <TableHead>状态</TableHead>
                <TableHead numeric>主题数</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((c) => (
                <TableRow key={c.id}>
                  <TableCell numeric>{c.position}</TableCell>
                  <TableCell>
                    <div className="font-medium text-[var(--text)]">{c.name}</div>
                    <div className="text-[12px] font-mono text-[var(--muted)]">{c.slug}（#{c.id}）</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <span className="inline-flex items-center gap-2 text-[13px]" title={c.icon}>
                      <span
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border)]"
                        style={{ backgroundColor: c.color }}
                        aria-hidden="true"
                      />
                      <span>{ICON_LABEL_MAP.get(c.icon) ?? c.icon}</span>
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge tone={c.isQa ? "link" : "neutral"}>{c.isQa ? "开启" : "关闭"}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge tone={c.status === "active" ? "good" : c.status === "archived" ? "warn" : "neutral"}>
                      {c.status === "active" ? "启用" : c.status === "archived" ? "已归档" : "已隐藏"}
                    </Badge>
                  </TableCell>
                  <TableCell numeric>{c.topicCount ?? "—"}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Button variant="ghost" size="sm" onClick={() => openEdit(c)}>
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
        title={editing ? `编辑分类 · ${editing.name}` : "新建分类"}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)}>取消</Button>
            <Button type="submit" form="cat-form" variant="primary" loading={busy}>保存</Button>
          </>
        }
      >
        <form id="cat-form" onSubmit={handleSave} className="space-y-4">
          {formError ? (
            <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {formError}
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id="cat-name" label="名称" required>
              {(props) => <Input {...props} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
            </Field>
            <Field id="cat-slug" label="短标识 Slug（小写字母/数字/短横线）" required>
              {(props) => <Input {...props} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} />}
            </Field>
            <Field id="cat-icon" label="受信图标" required>
              {(props) => (
                <Select {...props} value={form.icon} onChange={(e) => setForm({ ...form, icon: e.target.value })}>
                  {TRUSTED_ICON_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}（{opt.value}）</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field id="cat-color" label="色点 HEX" required>
              {(props) => <Input {...props} value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} placeholder="#334155" />}
            </Field>
            <Field id="cat-pos" label="排序权重（0–999）" required>
              {(props) => <Input {...props} type="number" min={0} max={999} value={form.position} onChange={(e) => setForm({ ...form, position: Number(e.target.value) })} />}
            </Field>
            <Field id="cat-status" label="状态" required>
              {(props) => (
                <Select {...props} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as "active" | "archived" | "hidden" })}>
                  <option value="active">启用</option>
                  <option value="archived">归档</option>
                  <option value="hidden">隐藏</option>
                </Select>
              )}
            </Field>
          </div>
          <Field id="cat-desc" label="简介（最多 240 字）">
            {(props) => <Textarea {...props} rows={2} maxLength={240} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}
          </Field>
          <label className="inline-flex items-center gap-2 text-[14px] cursor-pointer">
            <input
              type="checkbox"
              checked={form.isQa}
              onChange={(e) => setForm({ ...form, isQa: e.target.checked })}
              className="h-4 w-4"
            />
            <span>启用问答模式（支持采纳最佳回答）</span>
          </label>
          {editing ? (
            <Field id="cat-reason" label="变更原因（5–500 字）" required>
              {(props) => <Textarea {...props} rows={2} maxLength={500} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />}
            </Field>
          ) : null}
        </form>
      </Dialog>

      <Dialog
        open={moveOpen}
        onOpenChange={setMoveOpen}
        title="分类批量迁移预检"
        description="先执行预检确认影响主题数量，再确认正式迁移。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setMoveOpen(false)}>关闭</Button>
            <Button variant="secondary" onClick={() => void runMovePreview()} loading={busy}>
              执行预检
            </Button>
            <Button
              variant="danger"
              disabled={!movePreview}
              onClick={() => setMoveConfirmOpen(true)}
            >
              确认正式迁移
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {moveError ? (
            <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {moveError}
            </p>
          ) : null}
          {movePreview ? (
            <div className="rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3 py-2.5 text-[13px] text-[var(--mod-text)]">
              {movePreview.message}
            </div>
          ) : null}
          <Field id="mv-src" label="源分类" required>
            {(props) => (
              <Select {...props} value={sourceId} onChange={(e) => { setSourceId(e.target.value); setMovePreview(null); }}>
                <option value="">请选择源分类</option>
                {items.map((c) => <option key={c.id} value={c.id}>{c.name}（#{c.id}）</option>)}
              </Select>
            )}
          </Field>
          <Field id="mv-dst" label="目标分类" required>
            {(props) => (
              <Select {...props} value={targetId} onChange={(e) => { setTargetId(e.target.value); setMovePreview(null); }}>
                <option value="">请选择目标分类</option>
                {items.map((c) => <option key={c.id} value={c.id}>{c.name}（#{c.id}）</option>)}
              </Select>
            )}
          </Field>
          <Field id="mv-reason" label="迁移原因（5–500 字）" required>
            {(props) => <Textarea {...props} rows={2} value={moveReason} onChange={(e) => setMoveReason(e.target.value)} />}
          </Field>
        </div>
      </Dialog>

      <ReasonConfirmDialog
        open={moveConfirmOpen}
        onOpenChange={setMoveConfirmOpen}
        title="确认执行分类批量迁移"
        targetSummary={`从分类 #${sourceId} 迁移至 #${targetId}`}
        impactCount={movePreview?.affectedCount}
        reversibleNote="迁移后如需还原需手动移回主题"
        defaultReason={moveReason}
        loading={busy}
        error={moveError}
        onConfirm={executeMove}
      />
    </div>
  );
}
