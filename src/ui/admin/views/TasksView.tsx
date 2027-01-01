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
  settingsStateLabel,
  settingsStateTone,
  taskEventLabel,
  taskPeriodLabel,
} from "../format";

interface AdminTaskRow {
  id: string;
  slug: string;
  title: string;
  periodType: "once" | "day" | "lifetime";
  event: "profile" | "first_topic" | "check_today" | "save_today" | "useful_answers" | "days_30";
  target: number;
  xp: number;
  badgeSlug?: string | null;
  state: "draft" | "published" | "disabled" | string;
}

export function TasksView() {
  const toast = useToast();
  const [items, setItems] = React.useState<AdminTaskRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [pageSize, setPageSize] = React.useState(20);
  const [hasMore, setHasMore] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const [editOpen, setEditOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<AdminTaskRow | null>(null);
  const [form, setForm] = React.useState({
    slug: "",
    title: "",
    type: "day" as AdminTaskRow["periodType"],
    event: "check_today" as AdminTaskRow["event"],
    target: 1,
    xp: 5,
    badgeSlug: "",
    enabled: true,
    reason: "",
  });
  const [formError, setFormError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async (targetPage = page) => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<unknown>(`/api/admin/tasks?page=${targetPage}`, { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    const parsed = extractArray<AdminTaskRow>(res.data);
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
      slug: form.slug.trim(),
      title: form.title.trim(),
      type: form.type,
      event: form.event,
      target: Number(form.target) || 1,
      xp: Number(form.xp) || 0,
      badgeSlug: form.badgeSlug.trim() || null,
      enabled: form.enabled,
    };
    if (editing && form.reason.trim().length < 5) {
      setFormError("修改原因至少 5 个字符");
      return;
    }
    setBusy(true);
    const res = editing
      ? await apiRequest(`/api/admin/tasks/${editing.id}`, {
          method: "PATCH",
          body: { fields, reason: form.reason.trim() },
          idempotencyKey: makeIdempotencyKey("task"),
        })
      : await apiRequest("/api/admin/tasks", {
          method: "POST",
          body: { fields },
          idempotencyKey: makeIdempotencyKey("task"),
        });
    setBusy(false);
    if (!res.ok) {
      setFormError(res.message);
      return;
    }
    toast.push({ title: editing ? "任务已更新" : "任务已创建", tone: "success" });
    setEditOpen(false);
    await load();
  };

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="任务运营"
        description="配置一次性、每日与终身成就任务，支持启停控制与奖励 XP 设定（单任务上限 100 XP）。"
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
                setForm({
                  slug: "",
                  title: "",
                  type: "day",
                  event: "check_today",
                  target: 1,
                  xp: 5,
                  badgeSlug: "",
                  enabled: true,
                  reason: "",
                });
                setEditOpen(true);
              }}
            >
              <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>新建任务</span>
            </Button>
          </>
        }
      />

      <section className="of-panel overflow-hidden">
        {error ? (
          <ErrorState
            title="加载任务列表失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载任务…</div>
        ) : items.length === 0 ? (
          <EmptyState title="暂无任务" description="点击右上角“新建任务”创建社区成长任务。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>任务名称 / 标识</TableHead>
                <TableHead>周期类型</TableHead>
                <TableHead>触发事件</TableHead>
                <TableHead numeric>目标值</TableHead>
                <TableHead numeric>奖励 XP</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((t) => (
                <TableRow key={t.id}>
                  <TableCell>
                    <div className="font-medium text-[var(--text)]">{t.title}</div>
                    <div className="text-[12px] font-mono text-[var(--muted)]">{t.slug}</div>
                  </TableCell>
                  <TableCell>{taskPeriodLabel(t.periodType)}</TableCell>
                  <TableCell className="text-[13px] text-[var(--text)]">
                    {taskEventLabel(t.event)}
                  </TableCell>
                  <TableCell numeric>{t.target}</TableCell>
                  <TableCell numeric>{t.xp}</TableCell>
                  <TableCell>
                    <Badge
                      tone={
                        t.state === "disabled"
                          ? "neutral"
                          : settingsStateTone(t.state)
                      }
                    >
                      {t.state === "disabled"
                        ? "已停用"
                        : settingsStateLabel(t.state)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditing(t);
                        setFormError(null);
                        setForm({
                          slug: t.slug,
                          title: t.title,
                          type: t.periodType,
                          event: t.event,
                          target: t.target,
                          xp: t.xp,
                          badgeSlug: t.badgeSlug ?? "",
                          enabled: t.state === "published",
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
        title={editing ? `编辑任务 · ${editing.title}` : "新建任务"}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)}>取消</Button>
            <Button type="submit" form="task-form" variant="primary" loading={busy}>保存</Button>
          </>
        }
      >
        <form id="task-form" onSubmit={handleSave} className="space-y-4">
          {formError ? (
            <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {formError}
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id="t-title" label="任务标题" required>
              {(props) => <Input {...props} placeholder="例如 完成每日签到" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
            </Field>
            <Field id="t-slug" label="唯一标识（Slug）" required hint="小写字母、数字、连字符或下划线">
              {(props) => <Input {...props} placeholder="例如 daily_checkin" value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} />}
            </Field>
            <Field id="t-type" label="周期类型" required>
              {(props) => (
                <Select {...props} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as AdminTaskRow["periodType"] })}>
                  <option value="once">一次性任务</option>
                  <option value="day">每日重复任务</option>
                  <option value="lifetime">终身成就任务</option>
                </Select>
              )}
            </Field>
            <Field id="t-event" label="触发事件" required>
              {(props) => (
                <Select {...props} value={form.event} onChange={(e) => setForm({ ...form, event: e.target.value as AdminTaskRow["event"] })}>
                  <option value="profile">完善个人资料</option>
                  <option value="first_topic">发布首个主题</option>
                  <option value="check_today">完成每日签到</option>
                  <option value="save_today">收藏社区内容</option>
                  <option value="useful_answers">获得有用回答</option>
                  <option value="days_30">累计活跃 30 天</option>
                </Select>
              )}
            </Field>
            <Field id="t-target" label="目标值（1–365）" required>
              {(props) => <Input {...props} type="number" min={1} max={365} value={form.target} onChange={(e) => setForm({ ...form, target: Number(e.target.value) })} />}
            </Field>
            <Field id="t-xp" label="奖励 XP（0–100）" required>
              {(props) => <Input {...props} type="number" min={0} max={100} value={form.xp} onChange={(e) => setForm({ ...form, xp: Number(e.target.value) })} />}
            </Field>
          </div>
          <Field id="t-badge" label="可选奖励徽章标识" hint="留空则仅发放经验值，不授予徽章">
            {(props) => <Input {...props} placeholder="例如 helper" value={form.badgeSlug} onChange={(e) => setForm({ ...form, badgeSlug: e.target.value })} />}
          </Field>
          <label className="inline-flex items-center gap-2 text-[14px] cursor-pointer">
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="h-4 w-4" />
            <span>启用此任务</span>
          </label>
          {editing ? (
            <Field id="t-reason" label="变更原因（5–500 字）" required>
              {(props) => <Textarea {...props} rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />}
            </Field>
          ) : null}
        </form>
      </Dialog>
    </div>
  );
}
