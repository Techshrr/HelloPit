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
import { formatShortDate, upgradeStateLabel } from "../format";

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
  if (state === "maintenance" || state === "check_failed" || state === "failed") return "danger";
  if (state === "rolled_back" || state === "switching" || state === "checking") return "warn";
  return "neutral";
}

function modeLabel(mode: string): string {
  if (mode === "managed_process") return "受控本地双槽进程";
  if (mode === "managed_local_containers") return "受控本地容器蓝绿";
  if (mode === "custom") return "自定义受控驱动";
  if (mode === "unreachable") return "升级器不可达";
  return "默认禁用";
}

const CAPABILITY_LABELS: Record<string, string> = {
  verify: "签名校验能力",
  backup: "数据备份能力",
  migrate: "数据库迁移能力",
  switch: "实例切换能力",
  probe: "健康探针能力",
  rollback: "自动回滚能力",
  maintenance: "维护态切换能力",
};

function formatCapability(cap: string): string {
  return CAPABILITY_LABELS[cap] ?? cap;
}

export function UpgradeView() {
  const toast = useToast();
  const [items, setItems] = React.useState<ReleaseItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [updaterConfigured, setUpdaterConfigured] = React.useState(false);
  const [updaterMode, setUpdaterMode] = React.useState<string>("disabled");
  const [maintenanceMode, setMaintenanceMode] = React.useState(false);
  const [missingCapabilities, setMissingCapabilities] = React.useState<string[]>([]);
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
  const streamAbortRef = React.useRef<AbortController | null>(null);
  const lastSeqRef = React.useRef<Map<string, number>>(new Map());

  const stopStream = React.useCallback(() => {
    if (streamAbortRef.current) {
      streamAbortRef.current.abort();
      streamAbortRef.current = null;
    }
    setStreamingId(null);
  }, []);

  React.useEffect(() => {
    return () => {
      if (streamAbortRef.current) {
        streamAbortRef.current.abort();
        streamAbortRef.current = null;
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
      updaterMode?: string;
      maintenanceMode?: boolean;
      missingCapabilities?: string[];
    }>("/api/admin/upgrade?page=1", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setItems(res.data.items);
    setTotal(res.data.total);
    setUpdaterConfigured(res.data.updaterConfigured);
    setUpdaterMode(res.data.updaterMode ?? (res.data.updaterConfigured ? "unreachable" : "disabled"));
    setMaintenanceMode(Boolean(res.data.maintenanceMode));
    setMissingCapabilities(res.data.missingCapabilities ?? []);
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

  const watchStream = React.useCallback(
    async (releaseId: string, resetHistory = false) => {
      stopStream();
      if (resetHistory) {
        lastSeqRef.current.delete(releaseId);
        setStreamEvents([]);
      }
      const controller = new AbortController();
      streamAbortRef.current = controller;
      setStreamingId(releaseId);

      const parseBlock = (block: string): { eventName: string; id: string | null; data: string } | null => {
        const lines = block.split(/\r?\n/);
        let eventName = "message";
        let id: string | null = null;
        const dataLines: string[] = [];
        for (const line of lines) {
          if (!line || line.startsWith(":")) continue;
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("id:")) id = line.slice(3).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length === 0) return null;
        return { eventName, id, data: dataLines.join("\n") };
      };

      const maxRetries = 2;
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        if (controller.signal.aborted) break;
        const lastSeq = lastSeqRef.current.get(releaseId) ?? 0;
        const headers: Record<string, string> = { accept: "text/event-stream" };
        if (lastSeq > 0) {
          headers["Last-Event-ID"] = String(lastSeq);
        }

        try {
          const url =
            lastSeq > 0
              ? `/api/admin/upgrade/stream?jobId=${encodeURIComponent(releaseId)}&lastEventId=${encodeURIComponent(String(lastSeq))}`
              : `/api/admin/upgrade/stream?jobId=${encodeURIComponent(releaseId)}`;
          const resp = await fetch(url, {
            method: "GET",
            headers,
            cache: "no-store",
            signal: controller.signal,
          });
          if (!resp.ok || !resp.body) {
            break;
          }

          const reader = resp.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let receivedDone = false;

          while (!controller.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? "";
            for (const block of blocks) {
              const frame = parseBlock(block);
              if (!frame) continue;
              if (frame.eventName === "progress") {
                try {
                  const parsed = JSON.parse(frame.data) as StreamProgressEvent;
                  const seqNum = frame.id ? Number.parseInt(frame.id, 10) : parsed.seq;
                  if (Number.isFinite(seqNum) && seqNum > (lastSeqRef.current.get(releaseId) ?? 0)) {
                    lastSeqRef.current.set(releaseId, seqNum);
                  }
                  setStreamEvents((prev) =>
                    prev.some((e) => e.seq === parsed.seq) ? prev : [...prev, parsed].sort((a, b) => a.seq - b.seq),
                  );
                } catch {
                  // 忽略非法事件帧
                }
              } else if (frame.eventName === "done") {
                receivedDone = true;
              }
            }
          }

          if (receivedDone || controller.signal.aborted) {
            void load();
            break;
          }
        } catch {
          if (controller.signal.aborted) break;
        }
      }

      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
        setStreamingId(null);
      }
    },
    [load, stopStream],
  );

  const canExecuteUpgrade =
    updaterConfigured &&
    updaterMode !== "disabled" &&
    updaterMode !== "unreachable" &&
    missingCapabilities.length === 0;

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
    toast.push({ title: `预检完成：${upgradeStateLabel(res.data.stage)}`, tone: "success" });
    await load();
    void watchStream(res.data.releaseId);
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
      await load();
      return;
    }
    toast.push({
      title: pendingAction.mode === "apply" ? "升级任务已提交" : "回滚任务已提交",
      tone: "success",
    });
    const targetId = pendingAction.release.id;
    setPendingAction(null);
    await load();
    void watchStream(targetId);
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
              disabled={!canExecuteUpgrade || busy}
              onClick={() => void handleCheck()}
            >
              <ShieldCheck className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>执行签名预检</span>
            </Button>
          </div>
        }
      />

      {maintenanceMode ? (
        <div
          role="alert"
          className="of-panel flex items-center gap-2 border border-[var(--danger)] p-4 text-[13px] text-[var(--danger)]"
        >
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            当前系统处于安全维护态（503 + Retry-After: 15）。请核验候选与旧版健康状态并按恢复手册人工解除维护标志。
          </span>
        </div>
      ) : null}

      <div className="of-panel space-y-2 p-4 text-[13px]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {canExecuteUpgrade ? (
              <>
                <ShieldCheck className="h-4 w-4 text-[var(--good)]" aria-hidden="true" />
                <span className="text-[var(--text)]">
                  隔离升级器已就绪（{modeLabel(updaterMode)} · HMAC-SHA256 + 60s 时间窗 + nonce 防重放）
                </span>
              </>
            ) : (
              <>
                <ShieldAlert className="h-4 w-4 text-[var(--warn)]" aria-hidden="true" />
                <span className="text-[var(--muted)]">
                  {!updaterConfigured
                    ? "受控升级器当前未启用（默认关闭）。仅在启动升级器服务并配置共享密钥后可执行预检与升级。"
                    : updaterMode === "disabled"
                      ? "升级器已连接但处于默认禁用安全态，所有在线升级与回滚操作将被安全拒绝。"
                      : updaterMode === "unreachable"
                        ? "已配置升级器地址，但当前无法访问健康检查接口（/internal/healthz）。"
                        : "升级器缺少必需的真实执行能力，系统已禁止空壳或模拟执行。"}
                </span>
              </>
            )}
          </div>
          <Badge tone={canExecuteUpgrade ? "good" : "warn"}>
            {canExecuteUpgrade ? "已就绪" : modeLabel(updaterMode)}
          </Badge>
        </div>

        {missingCapabilities.length > 0 ? (
          <p className="m-0 text-[12px] text-[var(--muted)]">
            缺失执行能力：
            <span className="font-medium text-[var(--text)]">
              {missingCapabilities.map(formatCapability).join("、")}
            </span>
          </p>
        ) : null}
      </div>

      {streamEvents.length > 0 || streamingId ? (
        <section className="of-panel p-4" aria-live="polite">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[13px] font-medium text-[var(--text)]">
            <span>升级进度流（任务 #{streamingId ?? "已完成"}）</span>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-[var(--muted)]">支持断线续传</span>
              {streamingId ? (
                <Button variant="ghost" size="sm" onClick={stopStream}>
                  停止监听
                </Button>
              ) : null}
            </div>
          </div>
          <ol className="m-0 list-none space-y-1.5 p-0 text-[13px]">
            {streamEvents.map((ev) => (
              <li
                key={ev.seq}
                className="flex items-center gap-3 rounded-[var(--radius-control)] bg-[var(--bg)] px-3 py-1.5"
              >
                <span className="of-num font-mono text-[12px] text-[var(--muted)]">#{ev.seq}</span>
                <Badge tone={stateBadgeTone(ev.stage)}>{upgradeStateLabel(ev.stage)}</Badge>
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
                <TableHead>恢复快照</TableHead>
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
                  <TableCell className="max-w-[240px] truncate font-mono text-[12px] text-[var(--muted)]">
                    {row.digest}
                  </TableCell>
                  <TableCell className="max-w-[200px] truncate font-mono text-[12px] text-[var(--muted)]">
                    {row.backupRef ?? "—"}
                  </TableCell>
                  <TableCell>
                    <Badge tone={stateBadgeTone(row.state)}>{upgradeStateLabel(row.state)}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    {formatShortDate(row.finishedAt ?? row.startedAt ?? row.createdAt)}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!canExecuteUpgrade || busy}
                        onClick={() => void handleCheck(row.id)}
                      >
                        预检
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={!canExecuteUpgrade || busy}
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
                        disabled={!canExecuteUpgrade || busy}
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
                        onClick={() => void watchStream(row.id)}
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
        targetSummary={
          pendingAction
            ? `${pendingAction.release.versionTag} (${pendingAction.release.digest.slice(0, 32)}…)`
            : ""
        }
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
