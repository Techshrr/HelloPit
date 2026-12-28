"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  DualPagination,
  EmptyState,
  ErrorState,
  Field,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import { hasAdminRole, type AdminRole } from "../nav";
import { ADMIN_PAGE_SIZE, extractArray, formatShortDate } from "../format";

interface JobRow {
  id: string;
  eventKey?: string;
  kind?: string;
  type?: string;
  state: string;
  attempts?: number;
  lastError?: string | null;
  nextAt?: string | null;
  createdAt?: string | null;
}

export function JobsView({ actorRole = "admin" }: { actorRole?: AdminRole }) {
  const canReplay = hasAdminRole(actorRole, "owner");
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  const status = searchParams.get("status") ?? "";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);

  const [data, setData] = React.useState<{ items: JobRow[]; total: number }>({ items: [], total: 0 });
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [retryId, setRetryId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const sp = new URLSearchParams({ page: String(page) });
    if (status) sp.set("status", status);
    const res = await apiRequest<unknown>(`/api/admin/jobs?${sp.toString()}`, { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    const parsed = extractArray<JobRow>(res.data);
    setData({ items: parsed.items, total: parsed.total });
  }, [page, status]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const handleRetry = async (reason: string) => {
    if (!retryId) return;
    setBusy(true);
    setDialogError(null);
    const res = await apiRequest(`/api/admin/jobs/${retryId}/retry`, {
      method: "POST",
      body: { reason },
      idempotencyKey: makeIdempotencyKey("jretry"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    toast.push({ title: "死信任务已幂等重新入队", tone: "success" });
    setRetryId(null);
    await load();
  };

  const totalPages = Math.max(1, Math.ceil(data.total / ADMIN_PAGE_SIZE));

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title={canReplay ? "后台任务队列" : "后台任务队列（只读）"}
        description="查看异步作业状态与失败摘要。仅所有者可幂等重放死信任务，严禁执行任意 SQL 或命令。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      <div className="of-panel flex flex-wrap items-end gap-3 p-4">
        <div className="w-48">
          <Field id="jobs-status" label="任务状态">
            {(props) => (
              <Select
                {...props}
                value={status}
                onChange={(e) => {
                  const next = e.target.value;
                  router.replace(next ? `/admin/jobs?status=${next}` : "/admin/jobs");
                }}
              >
                <option value="">全部</option>
                <option value="pending">待执行（pending）</option>
                <option value="leased">执行中（leased）</option>
                <option value="done">已完成（done）</option>
                <option value="retry">待重试（retry）</option>
                <option value="dead">死信（dead）</option>
              </Select>
            )}
          </Field>
        </div>
      </div>

      <section className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
          <span className="of-num">共 {data.total} 条任务</span>
          <DualPagination
            variant="top"
            page={page}
            totalPages={totalPages}
            basePath="/admin/jobs"
            query={{ status }}
          />
        </div>

        {error ? (
          <ErrorState
            title="加载任务队列失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && data.items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载任务队列…</div>
        ) : data.items.length === 0 ? (
          <EmptyState title="暂无任务记录" description="当前筛选条件下没有后台作业。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>ID</TableHead>
                <TableHead>类型</TableHead>
                <TableHead>状态</TableHead>
                <TableHead numeric>尝试</TableHead>
                <TableHead>最近错误摘要</TableHead>
                <TableHead>创建时间</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {data.items.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="of-num font-mono">#{row.id}</TableCell>
                  <TableCell className="font-mono text-[13px]">{row.kind ?? row.type ?? "—"}</TableCell>
                  <TableCell>
                    <Badge tone={row.state === "dead" ? "danger" : row.state === "done" ? "good" : "warn"}>
                      {row.state}
                    </Badge>
                  </TableCell>
                  <TableCell numeric>{row.attempts ?? 0}</TableCell>
                  <TableCell className="max-w-[260px] truncate text-[12px] text-[var(--muted)]">
                    {row.lastError ?? "—"}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    {formatShortDate(row.createdAt ?? row.nextAt)}
                  </TableCell>
                  <TableCell>
                    {canReplay && (row.state === "dead" || row.state === "retry") ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setDialogError(null);
                          setRetryId(row.id);
                        }}
                      >
                        重放
                      </Button>
                    ) : (
                      <span className="text-[12px] text-[var(--muted)]">—</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {data.total > 0 ? (
          <DualPagination
            variant="bottom"
            page={page}
            totalPages={totalPages}
            basePath="/admin/jobs"
            query={{ status }}
          />
        ) : null}
      </section>

      <ReasonConfirmDialog
        open={Boolean(retryId)}
        onOpenChange={(open) => {
          if (!open) setRetryId(null);
        }}
        title={`重放任务 #${retryId ?? ""}`}
        targetSummary={`后台任务 #${retryId ?? ""}`}
        impactCount={1}
        reversibleNote="任务将按幂等键重新入队，请确认外部依赖已恢复"
        destructive={false}
        loading={busy}
        error={dialogError}
        onConfirm={handleRetry}
      />
    </div>
  );
}
