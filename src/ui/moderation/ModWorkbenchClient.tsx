"use client";

import * as React from "react";
import Link from "next/link";
import { ShieldCheck, ArrowRight, RefreshCw, AlertTriangle } from "lucide-react";
import { apiRequest } from "@/ui/forum/api-client";
import { Badge, Button, EmptyState, Select, Textarea } from "@/ui/primitives";
import type { WorkbenchItem, WorkbenchScopeSummary, WorkbenchTab } from "@/modules/moderators";

export interface ModWorkbenchInitialData {
  identity: string;
  scopes: WorkbenchScopeSummary[];
  tab: WorkbenchTab;
  counts: Record<WorkbenchTab, number>;
  items: WorkbenchItem[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}

const TAB_LABELS: Array<{ key: WorkbenchTab; label: string }> = [
  { key: "pending", label: "待审核" },
  { key: "reports", label: "举报" },
  { key: "requests", label: "楼主申请" },
  { key: "transfers", label: "待移交" },
  { key: "mine", label: "我的操作" },
];

const PERM_LABELS: Record<string, string> = {
  review: "审核",
  lock: "锁定",
  report: "举报处理",
  move: "移区",
  pin: "置顶",
  feature: "加精",
  resolve: "采纳代处",
  mute: "分区禁言",
};

interface CaseDetailView {
  id: string;
  kind: string;
  targetType: string;
  topicId: string | null;
  topicTitle: string | null;
  commentFloor: number | null;
  categoryId: string | null;
  assigneeId: string | null;
  leaseUntil: string | null;
  status: string;
  priority: number;
  decision: string | null;
  reason: string | null;
  reportSummary: {
    totalCount: number;
    eligibleCount: number;
    reasons: string[];
  };
  needsRecusal: boolean;
  recusalReason: string | null;
}

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16);
  }
}

export function ModWorkbenchClient({ initial }: { initial: ModWorkbenchInitialData }) {
  const [data, setData] = React.useState(initial);
  const [categoryId, setCategoryId] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const [selectedCase, setSelectedCase] = React.useState<CaseDetailView | null>(null);
  const [selectedRequest, setSelectedRequest] = React.useState<WorkbenchItem | null>(null);
  const [reason, setReason] = React.useState("");
  const [publicSummary, setPublicSummary] = React.useState("");
  const [muteHours, setMuteHours] = React.useState<"1" | "6" | "24">("1");
  const [busy, setBusy] = React.useState(false);

  const reload = React.useCallback(async (tab: WorkbenchTab, catId = categoryId, page = 1) => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ tab, page: String(page) });
    if (catId) params.set("categoryId", catId);
    const res = await apiRequest<ModWorkbenchInitialData>(`/api/moderation/workbench?${params.toString()}`, {
      method: "GET",
    });
    setLoading(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setData(res.data);
  }, [categoryId]);

  const openCase = async (caseId: string) => {
    setError(null);
    setNotice(null);
    setSelectedRequest(null);
    const res = await apiRequest<CaseDetailView>(`/api/admin/cases/${caseId}`, { method: "GET" });
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setSelectedCase(res.data);
    setReason("");
    setPublicSummary("");
  };

  const handleCaseAction = async (
    action: "claim" | "confirm" | "dismiss" | "transfer" | "warn" | "mute" | "unmute",
  ) => {
    if (!selectedCase) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    let result: { ok: boolean; message?: string };

    if (action === "claim") {
      result = await apiRequest(`/api/admin/cases/${selectedCase.id}/claim`, {
        method: "POST",
        body: {},
      });
    } else if (action === "confirm" || action === "dismiss") {
      result = await apiRequest(`/api/admin/cases/${selectedCase.id}/decision`, {
        method: "POST",
        body: {
          decision: action,
          reason: reason.trim(),
          ...(publicSummary.trim() ? { publicSummary: publicSummary.trim() } : {}),
        },
      });
    } else if (action === "transfer") {
      result = await apiRequest(`/api/admin/cases/${selectedCase.id}/transfer`, {
        method: "POST",
        body: { reason: reason.trim() },
      });
    } else {
      result = await apiRequest(`/api/admin/cases/${selectedCase.id}/local-action`, {
        method: "POST",
        body: {
          action,
          ...(action === "mute" ? { hours: Number(muteHours) } : {}),
          reason: reason.trim(),
        },
      });
    }
    setBusy(false);
    if (!result.ok) {
      setError(result.message ?? "操作失败");
      return;
    }
    setNotice("操作已生效并记录审计日志");
    await reload(data.tab, categoryId, data.page);
    if (action === "claim") {
      await openCase(selectedCase.id);
    } else if (action === "confirm" || action === "dismiss" || action === "transfer") {
      setSelectedCase(null);
    }
  };

  const handleResolveRequest = async (decision: "accept" | "reject") => {
    if (!selectedRequest) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    const res = await apiRequest(`/api/admin/topic-requests/${selectedRequest.id}/resolve`, {
      method: "POST",
      body: { decision, reason: reason.trim() },
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNotice(decision === "accept" ? "已通过该楼主申请" : "已驳回该楼主申请");
    setSelectedRequest(null);
    setReason("");
    await reload(data.tab, categoryId, data.page);
  };

  const activeScope = categoryId
    ? data.scopes.find((s) => s.categoryId === categoryId)
    : data.scopes[0];

  return (
    <div className="space-y-5">
      {/* 顶部辖区与任期摘要 */}
      <section className="of-panel p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-600" strokeWidth={1.8} aria-hidden="true" />
              <h1 className="text-[20px] font-semibold text-[var(--text)]">版主工作台</h1>
              <Badge tone="good">
                {data.identity === "owner" ? "所有者" : data.identity === "admin" ? "管理员" : "版主"}
              </Badge>
            </div>
            {activeScope ? (
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--muted)]">
                <span>辖区：{activeScope.categoryName}</span>
                <span>·</span>
                <span>
                  权限：{activeScope.permissions.map((p) => PERM_LABELS[p] ?? p).join("、")}
                </span>
                {data.identity === "moderator" ? (
                  <>
                    <span>·</span>
                    <span>任期至 {formatDate(activeScope.endsAt)}</span>
                  </>
                ) : null}
              </div>
            ) : (
              <p className="text-[13px] text-[var(--muted)]">当前无有效辖区。</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data.scopes.length > 1 ? (
              <Select
                aria-label="筛选分类辖区"
                value={categoryId}
                onChange={(e) => {
                  const next = e.target.value;
                  setCategoryId(next);
                  void reload(data.tab, next, 1);
                }}
              >
                <option value="">全部辖区</option>
                {data.scopes.map((s) => (
                  <option key={s.categoryId} value={s.categoryId}>
                    {s.categoryName}
                  </option>
                ))}
              </Select>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void reload(data.tab, categoryId, data.page)}
              disabled={loading}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              刷新
            </Button>
          </div>
        </div>

        <div role="tablist" aria-label="工作台队列" className="mt-4 flex flex-wrap gap-2 border-t border-[var(--border)] pt-4">
          {TAB_LABELS.map((t) => {
            const active = data.tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setSelectedCase(null);
                  setSelectedRequest(null);
                  void reload(t.key, categoryId, 1);
                }}
                className={`of-press inline-flex min-h-[38px] items-center gap-2 rounded-[var(--radius-control)] border px-3 text-[14px] cursor-pointer ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] of-hover-surface"
                }`}
              >
                <span>{t.label}</span>
                <span className="of-num rounded-[4px] bg-[var(--soft)] px-1.5 py-0.5 text-[12px] text-[var(--muted)]">
                  {data.counts[t.key]}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {error ? (
        <div role="alert" className="rounded-[var(--radius-card)] border border-red-300 bg-red-50 px-4 py-3 text-[14px] text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="rounded-[var(--radius-card)] border border-emerald-300 bg-emerald-50 px-4 py-3 text-[14px] text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* 队列列表 */}
        <section className="of-panel divide-y divide-[var(--border)]">
          {data.items.length === 0 ? (
            <div className="p-6">
              <EmptyState title="辖区内暂时没有待办" description="切换其他标签或稍后刷新查看最新队列。" />
            </div>
          ) : (
            data.items.map((item) => (
              <div key={`${item.itemType}-${item.id}`} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-[15px] text-[var(--text)]">{item.title}</span>
                    {item.categoryName ? <Badge tone="neutral">{item.categoryName}</Badge> : null}
                    <Badge tone={item.status === "claimed" ? "warn" : "neutral"}>{item.status}</Badge>
                  </div>
                  <p className="text-[13px] text-[var(--muted)] line-clamp-2">{item.subtitle}</p>
                  <p className="text-[12px] text-[var(--muted)]">{formatDate(item.createdAt)}</p>
                </div>
                <div className="flex items-center gap-2">
                  {item.itemType === "case" ? (
                    <Button size="sm" variant="secondary" onClick={() => void openCase(item.id)}>
                      查看案件
                    </Button>
                  ) : item.itemType === "topic_request" ? (
                    <>
                      <Link href={item.link} className="inline-flex items-center gap-1 text-[13px] text-[var(--link)] hover:underline">
                        原帖 <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setSelectedCase(null);
                          setSelectedRequest(item);
                          setReason("");
                        }}
                      >
                        审批
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
            ))
          )}
        </section>

        {/* 右侧操作侧栏 */}
        <aside className="of-panel h-fit p-5 space-y-4">
          {selectedCase ? (
            <>
              <div className="space-y-1">
                <h2 className="text-[16px] font-semibold text-[var(--text)]">案件 #{selectedCase.id}</h2>
                <p className="text-[13px] text-[var(--muted)]">
                  类型：{selectedCase.kind} · 状态：{selectedCase.status}
                </p>
                <p className="text-[13px] text-[var(--muted)]">
                  举报次数：{selectedCase.reportSummary.totalCount}（有效 {selectedCase.reportSummary.eligibleCount}）
                </p>
                {selectedCase.topicId ? (
                  <Link
                    href={`/t/${selectedCase.topicId}${selectedCase.commentFloor ? `#floor-${selectedCase.commentFloor}` : ""}`}
                    className="inline-flex items-center gap-1 text-[13px] text-[var(--link)] hover:underline"
                  >
                    返回原帖{selectedCase.commentFloor ? ` #${selectedCase.commentFloor} 楼` : ""}
                  </Link>
                ) : null}
              </div>

              {selectedCase.needsRecusal ? (
                <div className="rounded-[var(--radius-control)] border border-amber-300 bg-amber-50 p-3 text-[13px] text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200 flex gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{selectedCase.recusalReason ?? "存在利益冲突，请移交其他无冲突人员处理。"}</span>
                </div>
              ) : null}

              <div className="space-y-2">
                <label htmlFor="mod-reason" className="block text-[13px] font-medium text-[var(--text)]">
                  处理原因（5–500 字）
                </label>
                <Textarea
                  id="mod-reason"
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="说明规则依据与处理原因..."
                />
              </div>

              <div className="space-y-2">
                <label htmlFor="mod-public-summary" className="block text-[13px] font-medium text-[var(--text)]">
                  公开脱敏摘要（可选）
                </label>
                <Textarea
                  id="mod-public-summary"
                  rows={2}
                  value={publicSummary}
                  onChange={(e) => setPublicSummary(e.target.value)}
                  placeholder="排除私密信息与可识别线索..."
                />
              </div>

              <div className="flex flex-wrap gap-2">
                {!selectedCase.needsRecusal ? (
                  <>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleCaseAction("claim")}>
                      领取 15m
                    </Button>
                    <Button size="sm" disabled={busy} onClick={() => void handleCaseAction("confirm")}>
                      确认违规
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleCaseAction("dismiss")}>
                      驳回
                    </Button>
                  </>
                ) : null}
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleCaseAction("transfer")}>
                  移交其他人员
                </Button>
              </div>

              {!selectedCase.needsRecusal && selectedCase.categoryId ? (
                <div className="border-t border-[var(--border)] pt-3 space-y-2">
                  <div className="text-[13px] font-medium text-[var(--text)]">分区处置（仅限本分类）</div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      aria-label="禁言时长"
                      value={muteHours}
                      onChange={(e) => setMuteHours(e.target.value as "1" | "6" | "24")}
                    >
                      <option value="1">1 小时</option>
                      <option value="6">6 小时</option>
                      <option value="24">24 小时</option>
                    </Select>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleCaseAction("warn")}>
                      警告
                    </Button>
                    <Button size="sm" variant="danger" disabled={busy} onClick={() => void handleCaseAction("mute")}>
                      分区禁言
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleCaseAction("unmute")}>
                      解禁
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          ) : selectedRequest ? (
            <>
              <h2 className="text-[16px] font-semibold text-[var(--text)]">审批楼主申请</h2>
              <p className="text-[14px] text-[var(--text)]">{selectedRequest.title}</p>
              <p className="text-[13px] text-[var(--muted)]">{selectedRequest.subtitle}</p>
              <div className="space-y-2">
                <label htmlFor="req-reason" className="block text-[13px] font-medium text-[var(--text)]">
                  审批意见（5–500 字）
                </label>
                <Textarea
                  id="req-reason"
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="说明通过或驳回原因..."
                />
              </div>
              <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => void handleResolveRequest("accept")}>
                  通过
                </Button>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleResolveRequest("reject")}>
                  驳回
                </Button>
              </div>
            </>
          ) : (
            <p className="text-[13px] text-[var(--muted)]">从左侧选择案件或申请以查看详情与可执行动作。</p>
          )}
        </aside>
      </div>
    </div>
  );
}
