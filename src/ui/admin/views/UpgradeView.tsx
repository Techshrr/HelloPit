"use client";

import * as React from "react";
import { RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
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
import { formatShortDate } from "../format";

interface ReleaseItem {
  id: string;
  versionTag: string;
  digest: string;
  state: string;
  backupRef: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

interface StreamProgressEvent {
  seq: number;
  stage: string;
  percent: number;
  message: string;
  at: string;
}

function stateBadgeTone(state: string): "good" | "warn" | "danger" | "neutral" {
  if (state === "succeeded" || state === "checked") return "good";
  if (state === "maintenance" || state === "check_failed") return "danger";
  if (state === "rolled_back" || state === "switching" || state === "checking") return "warn";
  return "neutral";
}

export function UpgradeView() {
  const toast = useToast();
  const [items, setItems] = React.useState<ReleaseItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [updaterConfigured, setUpdaterConfigured] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [pendingAction, setPendingAction] = React.useState<{
    mode: "apply" | "rollback";
    release: ReleaseItem;
  } | null>(null);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const [streamEvents, setStreamEvents] = React.useState<StreamProgressEvent[]>([]);
  const [streamingId, setStreamingId] = React.useState<string | null>(null);
  const eventSourceRef = React.useRef<EventSource | null>(null);

  React.useEffect(() => {
    return () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
    };
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<{
      items: ReleaseItem[];
      total: number;
      updaterConfigured: boolean;
    }>("/api/admin/upgrade?page=1", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setItems(res.data.items);
    setTotal(res.data.total);
    setUpdaterConfigured(res.data.updaterConfigured);
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const watchStream = React.useCallback((releaseId: string) => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    setStreamingId(releaseId);
    setStreamEvents([]);
    const es = new EventSource(`/api/admin/upgrade/stream?jobId=${encodeURIComponent(releaseId)}`);
    eventSourceRef.current = es;
    es.addEventListener("progress", (evt) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent<string>).data) as StreamProgressEvent;
        setStreamEvents((prev) =>
          prev.some((e) => e.seq === parsed.seq) ? prev : [...prev, parsed],
        );
      } catch {
        // 忽略非法事件帧
      }
    });
    es.addEventListener("done", () => {
      es.close();
      if (eventSourceRef.current === es) eventSourceRef.current = null;
      setStreamingId(null);
      void load();
    });
    es.onerror = () => {
      es.close();
      if (eventSourceRef.current === es) eventSourceRef.current = null;
      setStreamingId(null);
    };
  }, [load]);

  const handleCheck = async (releaseId?: string) => {
    setBusy(true);
    const res = await apiRequest<{ releaseId: string; stage: string }>("/api/admin/upgrade/check", {
      method: "POST",
      body: releaseId ? { releaseId } : {},
      idempotencyKey: makeIdempotencyKey("upchk"),
    });
    setBusy(false);
    if (!res.ok) {
      const msg =
        res.code === "REAUTH_REQUIRED"
          ? "请先前往「安全与二步」完成近期身份验证后再执行预检。"
          : res.message;
      toast.push({ title: msg, tone: "danger" });
      return;
    }
    toast.push({ title: `预检完成：${res.data.stage}`, tone: "success" });
    await load();
    watchStream(res.data.releaseId);
  };

  const handleConfirmAction = async (reason: string) => {
    if (!pendingAction) return;
    setBusy(true);
    setDialogError(null);
    const endpoint =
      pendingAction.mode === "apply" ? "/api/admin/upgrade/apply" : "/api/admin/upgrade/rollback";
    const res = await apiRequest<{ releaseId: string; stage: string }>(endpoint, {
      method: "POST",
      body: { releaseId: pendingAction.release.id, reason },
      idempotencyKey: makeIdempotencyKey(pendingAction.mode === "apply" ? "upapp" : "uprb"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(
        res.code === "REAUTH_REQUIRED"
          ? "请先前往「安全与二步」完成近期身份验证后再执行升级或回滚。"
          : res.message,
      );
      return;
    }
    toast.push({
      title: pendingAction.mode === "apply" ? "升级任务已提交" : "回滚任务已提交",
      tone: "success",
    });
    const targetId = pendingAction.release.id;
    setPendingAction(null);
    await load();
    watchStream(targetId);
  };

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="受控在线升级"
        description="仅限所有者且需近期二步验证。仅接受离线 Ed25519 验签通过且与当前 worker 兼容的不可变镜像摘要。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
              <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>刷新</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!updaterConfigured || busy}
              onClick={() => void handleCheck()}
            >
              <ShieldCheck className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>执行签名预检</span>
            </Button>
          </div>
        }
      />

      <div className="of-panel flex flex-wrap items-center justify-between gap-3 p-4 text-[13px]">
        <div className="flex items-center gap-2">
          {updaterConfigured ? (
            <>
              <ShieldCheck className="h-4 w-4 text-[var(--good)]" aria-hidden="true" />
              <span className="text-[var(--text)]">隔离升级器已连接（HMAC-SHA256 + 60s 时间窗 + nonce 防重放）</span>
            </>
          ) : (
            <>
              <ShieldAlert className="h-4 w-4 text-[var(--warn)]" aria-hidden="true" />
              <span className="text-[var(--muted)]">
                受控升级器当前未启用（默认关闭）。仅在启动 updater profile 并配置密钥后可执行预检与升级。
              </span>
            </>
          )}
        </div>
        <Badge tone={updaterConfigured ? "good" : "warn"}>
          {updaterConfigured ? "已连接" : "默认禁用"}
        </Badge>
      </div>

      {streamEvents.length > 0 || streamingId ? (
        <section className="of-panel p-4" aria-live="polite">
          <div className="mb-2 flex items-center justify-between text-[13px] font-medium text-[var(--text)]">
            <span>升级进度流（任务 #{streamingId ?? "已完成"}）</span>
            <span className="text-[var(--muted)]">支持 Last-Event-ID 断线续传</span>
          </div>
          <ol className="space-y-1.5 text-[13px]">
            {streamEvents.map((ev) => (
              <li key={ev.seq} className="flex items-center gap-3 rounded-[var(--radius-control)] bg-[var(--bg)] px-3 py-1.5">
                <span className="of-num font-mono text-[12px] text-[var(--muted)]">#{ev.seq}</span>
                <Badge tone={stateBadgeTone(ev.stage)}>{ev.stage}</Badge>
                <span className="of-num w-10 text-right text-[12px] text-[var(--muted)]">{ev.percent}%</span>
                <span className="flex-1 text-[var(--text)]">{ev.message}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <section className="of-panel overflow-hidden">
        <div className="border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
          <span className="of-num">共 {total} 条发布记录</span>
        </div>

        {error ? (
          <ErrorState
            title="加载发布历史失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载发布记录…</div>
        ) : items.length === 0 ? (
          <EmptyState
            title="暂无发布记录"
            description="导入离线 Ed25519 签名发布清单后，将在此展示版本摘要与升级状态。"
          />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>ID</TableHead>
                <TableHead>版本</TableHead>
                <TableHead>不可变摘要</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>时间</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="of-num font-mono">#{row.id}</TableCell>
                  <TableCell className="font-medium text-[var(--text)]">{row.versionTag}</TableCell>
                  <TableCell className="max-w-[260px] truncate font-mono text-[12px] text-[var(--muted)]">
                    {row.digest}
                  </TableCell>
                  <TableCell>
                    <Badge tone={stateBadgeTone(row.state)}>{row.state}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    {formatShortDate(row.finishedAt ?? row.startedAt ?? row.createdAt)}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!updaterConfigured || busy}
                        onClick={() => void handleCheck(row.id)}
                      >
                        预检
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={!updaterConfigured || busy}
                        onClick={() => {
                          setDialogError(null);
                          setPendingAction({ mode: "apply", release: row });
                        }}
                      >
                        升级
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!updaterConfigured || busy}
                        onClick={() => {
                          setDialogError(null);
                          setPendingAction({ mode: "rollback", release: row });
                        }}
                      >
                        回滚
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => watchStream(row.id)}
                      >
                        进度
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <ReasonConfirmDialog
        open={Boolean(pendingAction)}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null);
        }}
        title={
          pendingAction?.mode === "apply"
            ? `应用签名版本 ${pendingAction.release.versionTag}`
            : `回滚至兼容版本 ${pendingAction?.release.versionTag ?? ""}`
        }
        targetSummary={pendingAction ? `${pendingAction.release.versionTag} (${pendingAction.release.digest.slice(0, 32)}…)` : ""}
        impactCount={1}
        reversibleNote="切换期间写入暂停并返回 503 + Retry-After: 15；若候选探针失败将自动回退旧版或停留在维护态"
        destructive={pendingAction?.mode === "rollback"}
        loading={busy}
        error={dialogError}
        onConfirm={handleConfirmAction}
      />
    </div>
  );
}
