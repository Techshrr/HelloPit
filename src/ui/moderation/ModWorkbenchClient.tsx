"use client";

import * as React from "react";
import Link from "next/link";
import { ShieldCheck, ArrowRight, RefreshCw, AlertTriangle } from "lucide-react";
import { buildWorkVersionHref } from "@/lib/work-version-link";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Badge, Button, EmptyState, Select, Textarea } from "@/ui/primitives";
import type { WorkbenchItem, WorkbenchScopeSummary, WorkbenchTab } from "@/modules/moderators";

type ClientWorkbenchTab = WorkbenchTab | "works";

interface ScopedWorkSummary {
  versionId: string;
  workId: string;
  topicId: string | null;
  title: string;
  versionLabel: string;
  version: number;
  createdBy: string | null;
  categoryName: string | null;
  fileScanStatus: string;
  fileScanEngine: string | null;
  fileScanDbUpdatedAt: string | null;
  readyPreviewIds: string[];
  reviewState: string;
  reviewer: string | null;
  delivery: string;
  moduleKey: string | null;
  externalHost: string | null;
  externalReputationStatus: string;
  externalExpiresAt: string | null;
  lastReviewedAt: string | null;
  isSelf: boolean;
}

const WORK_DELIVERY_ZH: Record<string, string> = {
  local_module: "站内受控模块",
  interactive_demo: "本地互动演示",
  prerecorded: "预录演示",
  rule_demo: "规则示例",
  external_web: "外部网站",
  intro_only: "图文介绍",
};

const WORK_REVIEW_ZH: Record<string, string> = {
  draft: "草稿",
  submitted: "待审核",
  approved: "已通过",
  rejected: "已驳回",
  paused: "已暂停",
  revoked: "已撤销",
};

const WORK_SCAN_ZH: Record<string, string> = {
  none: "无新图片",
  not_applicable: "无新图片",
  pending_scan: "待检测",
  scanning: "检测中",
  pending_review: "图片待人工复核",
  ready: "图片检测未发现已知威胁",
  clean: "图片检测未发现已知威胁",
  scan_unavailable: "暂时无法检测",
  scan_failed: "检测异常",
  rejected_format: "需要更换文件（格式不符）",
  infected: "需要更换文件（命中特征）",
};

function normalizeScopedWork(raw: unknown, currentUserId?: string): ScopedWorkSummary {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const scan = (r.fileScan && typeof r.fileScan === "object" ? r.fileScan : {}) as Record<string, unknown>;
  const rev = (r.contentReview && typeof r.contentReview === "object" ? r.contentReview : {}) as Record<string, unknown>;
  const acc = (r.accessMode && typeof r.accessMode === "object" ? r.accessMode : {}) as Record<string, unknown>;
  const rep = (r.externalReputation && typeof r.externalReputation === "object" ? r.externalReputation : {}) as Record<string, unknown>;

  const asStr = (v: unknown) => (typeof v === "string" && v.trim() ? v : typeof v === "number" ? String(v) : null);
  const createdBy = asStr(r.createdBy) ?? asStr(r.authorId);
  const previews = Array.isArray(scan.readyPreviews) ? scan.readyPreviews : [];
  const readyPreviewIds = previews
    .map((p) => (p && typeof p === "object" ? (p as Record<string, unknown>) : {}))
    .filter((p) => asStr(p.id) && (p.status === "ready" || p.status === "clean"))
    .map((p) => asStr(p.id)!);

  return {
    versionId: asStr(r.versionId) ?? asStr(r.id) ?? "",
    workId: asStr(r.workId) ?? "",
    topicId: asStr(r.topicId),
    title: asStr(r.title) ?? asStr(r.topicTitle) ?? "未命名作品",
    versionLabel: asStr(r.versionLabel) ?? asStr(r.label) ?? "v1.0",
    version: typeof r.version === "number" ? r.version : Number(r.version ?? 1) || 1,
    createdBy,
    categoryName: asStr(r.categoryName),
    fileScanStatus: asStr(scan.status) ?? asStr(r.scanStatus) ?? "none",
    fileScanEngine: asStr(scan.engine) ?? asStr(r.scanEngine),
    fileScanDbUpdatedAt: asStr(scan.dbUpdatedAt) ?? asStr(r.scanDbUpdatedAt),
    readyPreviewIds,
    reviewState: asStr(rev.state) ?? asStr(r.reviewState) ?? "draft",
    reviewer: asStr(rev.reviewer) ?? asStr(r.reviewerName),
    delivery: asStr(acc.delivery) ?? asStr(r.delivery) ?? "intro_only",
    moduleKey: asStr(acc.moduleKey) ?? asStr(r.moduleKey),
    externalHost: asStr(acc.externalHost) ?? asStr(r.externalHostAscii),
    externalReputationStatus: asStr(rep.status) ?? asStr(r.externalReputationStatus) ?? "unverified_local_only",
    externalExpiresAt: asStr(rep.expiresAt) ?? asStr(r.externalExpiresAt),
    lastReviewedAt: asStr(r.lastReviewedAt) ?? asStr(r.reviewedAt),
    isSelf:
      r.isSelf === true ||
      r.needsRecusal === true ||
      r.canReview === false ||
      Boolean(currentUserId && createdBy && currentUserId === createdBy),
  };
}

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

const TAB_LABELS: Array<{ key: ClientWorkbenchTab; label: string }> = [
  { key: "pending", label: "待审核" },
  { key: "reports", label: "举报" },
  { key: "requests", label: "楼主申请" },
  { key: "transfers", label: "待移交" },
  { key: "mine", label: "我的操作" },
  { key: "works", label: "辖区作品" },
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

const CASE_KIND_ZH: Record<string, string> = {
  risk_topic: "主题待审核",
  risk_comment: "评论待审核",
  turnstile_topic: "人机复核主题",
  turnstile_comment: "人机复核评论",
  report_topic: "主题举报",
  report_comment: "评论举报",
  report_user: "用户举报",
  report_giveaway: "抽奖举报",
  report_work_version: "作品版本风险",
  invite_review: "候补邀请审核",
  topic_request: "楼主管理申请",
};

const CASE_STATUS_ZH: Record<string, string> = {
  open: "待处理",
  claimed: "处理中",
  resolved: "已结案",
  dismissed: "已驳回",
  appealed: "申诉复核中",
  submitted: "待审批",
  accepted: "已通过",
  rejected: "已拒绝",
  ok: "成功",
  denied: "已拒绝",
  error: "异常",
};

function labelKind(kind?: string, fallback?: string): string {
  if (fallback) return fallback;
  if (!kind) return "治理事项";
  return CASE_KIND_ZH[kind] ?? "治理事项";
}

function labelStatus(status: string, fallback?: string): string {
  if (fallback) return fallback;
  return CASE_STATUS_ZH[status] ?? status;
}

interface CaseDetailView {
  id: string;
  kind: string;
  resourceId?: string;
  targetType: string;
  topicId: string | null;
  topicTitle: string | null;
  commentFloor: number | null;
  workId?: string | null;
  workVersionLabel?: string | null;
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
      timeZone: "Asia/Shanghai",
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

export function ModWorkbenchClient({
  initial,
  currentUserId,
}: {
  initial: ModWorkbenchInitialData;
  currentUserId?: string;
}) {
  const [data, setData] = React.useState(initial);
  const [activeTab, setActiveTab] = React.useState<ClientWorkbenchTab>(initial.tab);
  const [categoryId, setCategoryId] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const [works, setWorks] = React.useState<ScopedWorkSummary[]>([]);
  const [worksTotal, setWorksTotal] = React.useState(0);
  const [selectedWork, setSelectedWork] = React.useState<ScopedWorkSummary | null>(null);

  const [selectedCase, setSelectedCase] = React.useState<CaseDetailView | null>(null);
  const [selectedRequest, setSelectedRequest] = React.useState<WorkbenchItem | null>(null);
  const [reason, setReason] = React.useState("");
  const [publicSummary, setPublicSummary] = React.useState("");
  const [muteHours, setMuteHours] = React.useState<"1" | "6" | "24">("1");
  const [busy, setBusy] = React.useState(false);

  const loadWorks = React.useCallback(async (catId = categoryId) => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ scope: "assigned" });
    if (catId) params.set("categoryId", catId);
    const res = await apiRequest<{ items?: unknown[]; works?: unknown[]; total?: number } | unknown[]>(
      `/api/admin/works?${params.toString()}`,
      { method: "GET" },
    );
    setLoading(false);
    if (!res.ok) {
      setError(res.message);
      setWorks([]);
      setWorksTotal(0);
      return;
    }
    const rawList = Array.isArray(res.data)
      ? res.data
      : Array.isArray(res.data?.items)
        ? res.data.items
        : Array.isArray(res.data?.works)
          ? res.data.works
          : [];
    const normalized = rawList.map((row) => normalizeScopedWork(row, currentUserId));
    setWorks(normalized);
    setWorksTotal(
      !Array.isArray(res.data) && typeof res.data?.total === "number"
        ? res.data.total
        : normalized.length,
    );
  }, [categoryId, currentUserId]);

  const reload = React.useCallback(async (tab: ClientWorkbenchTab, catId = categoryId, page = 1) => {
    setActiveTab(tab);
    if (tab === "works") {
      await loadWorks(catId);
      return;
    }
    setLoading(true);
    setError(null);
    const safePage = Math.max(1, Math.trunc(page) || 1);
    const params = new URLSearchParams({ tab, page: String(safePage) });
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
  }, [categoryId, loadWorks]);

  const handleWorkAction = async (action: "approve" | "reject" | "pause") => {
    if (!selectedWork) return;
    if (reason.trim().length < 5) {
      setError("请填写至少 5 个字的处理原因。");
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    const res = await apiRequest<unknown>(
      `/api/work-versions/${encodeURIComponent(selectedWork.versionId)}/review`,
      {
        method: "POST",
        body: {
          action,
          reason: reason.trim(),
          expectedVersion: selectedWork.version,
        },
        idempotencyKey: makeIdempotencyKey("mod_work_rev"),
      },
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNotice("作品审核状态已更新并写入审计日志");
    setSelectedWork(null);
    setReason("");
    await loadWorks(categoryId);
  };

  const openCase = async (caseId: string, options?: { preserveNotice?: boolean }) => {
    setError(null);
    if (!options?.preserveNotice) {
      setNotice(null);
    }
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
      await openCase(selectedCase.id, { preserveNotice: true });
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
              <ShieldCheck className="h-5 w-5 text-[var(--good)]" strokeWidth={1.8} aria-hidden="true" />
              <h1 className="m-0 text-[20px] font-semibold text-[var(--text)]">版主工作台</h1>
              <Badge tone="good">
                {data.identity === "owner" ? "站点所有者" : data.identity === "admin" ? "管理员" : "分区版主"}
              </Badge>
            </div>
            {activeScope ? (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-[var(--muted)]">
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
              <p className="m-0 text-[13px] text-[var(--muted)]">当前无有效辖区。</p>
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
                  void reload(activeTab, next, 1);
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
              onClick={() => void reload(activeTab, categoryId, data.page)}
              disabled={loading}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              刷新
            </Button>
          </div>
        </div>

        <div role="tablist" aria-label="工作台队列" className="mt-4 flex flex-wrap gap-2 border-t border-[var(--border)] pt-4">
          {TAB_LABELS.map((t) => {
            const active = activeTab === t.key;
            const countVal = t.key === "works" ? worksTotal : data.counts[t.key];
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setSelectedCase(null);
                  setSelectedRequest(null);
                  setSelectedWork(null);
                  void reload(t.key, categoryId, 1);
                }}
                className={`of-press inline-flex min-h-[38px] items-center gap-2 rounded-[var(--radius-control)] border px-3 text-[14px] cursor-pointer ${
                  active
                    ? "border-[var(--accent)] bg-[var(--soft)] font-semibold text-[var(--text)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]"
                }`}
              >
                <span>{t.label}</span>
                <span className="of-num rounded-[4px] bg-[var(--bg)] px-1.5 py-0.5 text-[12px] text-[var(--muted)]">
                  {countVal}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {error ? (
        <div role="alert" className="rounded-[var(--radius-panel)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-4 py-3 text-[14px] text-[var(--danger)]">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="rounded-[var(--radius-panel)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-4 py-3 text-[14px] text-[var(--mod-text)]">
          {notice}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* 队列列表 */}
        <section className="of-panel divide-y divide-[var(--border)]">
          {activeTab === "works" ? (
            loading ? (
              <div className="p-6 text-center text-[13px] text-[var(--muted)]">正在加载辖区作品…</div>
            ) : works.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  title="辖区内暂时没有作品待办"
                  description="仅展示辖区分类下的作品版本；未通过技术检测的文件不会进入可用状态。"
                />
              </div>
            ) : (
              works.map((w) => {
                const isSelected = selectedWork?.versionId === w.versionId;
                const unverifiedRep =
                  w.delivery === "external_web" &&
                  (!w.externalReputationStatus || w.externalReputationStatus === "unverified_local_only");
                return (
                  <div
                    key={w.versionId || w.workId}
                    className={`of-hover-row space-y-2.5 p-4 ${isSelected ? "bg-[var(--soft)]" : ""}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[15px] font-medium text-[var(--text)] [overflow-wrap:anywhere]">
                            {w.title}
                          </span>
                          <Badge tone="neutral">{w.versionLabel}</Badge>
                          {w.categoryName ? <Badge tone="neutral">{w.categoryName}</Badge> : null}
                        </div>
                        <div className="grid grid-cols-1 gap-1.5 text-[12px] text-[var(--muted)] sm:grid-cols-2 lg:grid-cols-3">
                          <div>
                            <span className="font-medium text-[var(--text)]">文件检测：</span>
                            <span>{WORK_SCAN_ZH[w.fileScanStatus] ?? w.fileScanStatus}</span>
                          </div>
                          <div>
                            <span className="font-medium text-[var(--text)]">内容审核：</span>
                            <span>{WORK_REVIEW_ZH[w.reviewState] ?? w.reviewState}</span>
                          </div>
                          <div>
                            <span className="font-medium text-[var(--text)]">访问方式：</span>
                            <span>
                              {WORK_DELIVERY_ZH[w.delivery] ?? w.delivery}
                              {w.moduleKey ? `（${w.moduleKey}）` : w.externalHost ? `（${w.externalHost}）` : ""}
                            </span>
                          </div>
                          <div>
                            <span className="font-medium text-[var(--text)]">外链信誉：</span>
                            <span>
                              {w.delivery !== "external_web"
                                ? "不适用"
                                : unverifiedRep
                                  ? "未进行外部信誉检测"
                                  : w.externalReputationStatus}
                            </span>
                          </div>
                          <div className="of-num">
                            <span className="font-medium text-[var(--text)]">最近复核：</span>
                            <span>{w.lastReviewedAt ? formatDate(w.lastReviewedAt) : "—"}</span>
                          </div>
                        </div>
                        {w.readyPreviewIds.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            {w.readyPreviewIds.slice(0, 2).map((pid) => (
                              // 仅展示派生副本 /api/work-media/{id}，不展示原件
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                key={pid}
                                src={`/api/work-media/${encodeURIComponent(pid)}`}
                                alt="已处理派生预览图"
                                className="h-9 w-9 rounded-[6px] border border-[var(--border)] object-cover"
                              />
                            ))}
                            <span className="text-[11px] text-[var(--muted)]">只读派生副本</span>
                          </div>
                        ) : null}
                      </div>
                      <Button
                        size="sm"
                        variant={isSelected ? "primary" : "secondary"}
                        onClick={() => {
                          setSelectedCase(null);
                          setSelectedRequest(null);
                          setSelectedWork(w);
                          setReason("");
                        }}
                      >
                        处置
                      </Button>
                    </div>
                  </div>
                );
              })
            )
          ) : data.items.length === 0 ? (
            <div className="p-6">
              <EmptyState title="辖区内暂时没有待办" description="切换其他标签或稍后刷新查看最新队列。" />
            </div>
          ) : (
            data.items.map((item) => {
              const isSelected =
                (item.itemType === "case" && selectedCase?.id === item.id) ||
                (item.itemType === "topic_request" && selectedRequest?.id === item.id);
              return (
                <div
                  key={`${item.itemType}-${item.id}`}
                  data-testid={`workbench-item-${item.itemType}-${item.id}`}
                  data-case-id={item.itemType === "case" ? item.id : undefined}
                  data-case-status={item.status}
                  className={`of-hover-row flex flex-wrap items-start justify-between gap-3 p-4 ${
                    isSelected ? "bg-[var(--soft)]" : ""
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={item.kind?.startsWith("report_") ? "danger" : "link"}>
                        {labelKind(item.kind, item.kindLabel)}
                      </Badge>
                      {item.workVersionLabel ? <Badge tone="neutral">{item.workVersionLabel}</Badge> : null}
                      {item.categoryName ? <Badge tone="neutral">{item.categoryName}</Badge> : null}
                      <Badge tone={item.status === "claimed" ? "warn" : item.status === "appealed" ? "danger" : "neutral"}>
                        {labelStatus(item.status, item.statusLabel)}
                      </Badge>
                    </div>
                    <div className="text-[15px] font-medium text-[var(--text)] [overflow-wrap:anywhere]">
                      {item.title}
                    </div>
                    <p className="m-0 text-[13px] leading-5 text-[var(--muted)] line-clamp-2 [overflow-wrap:anywhere]">
                      {item.subtitle}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[var(--muted)]">
                      <span className="of-num">{formatDate(item.createdAt)}</span>
                      {item.nextActionHint ? (
                        <>
                          <span>·</span>
                          <span>{item.nextActionHint}</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {item.itemType === "case" ? (
                      <Button size="sm" variant={isSelected ? "primary" : "secondary"} onClick={() => void openCase(item.id)}>
                        查看案件
                      </Button>
                    ) : item.itemType === "topic_request" ? (
                      <>
                        <Link href={item.link} className="inline-flex items-center gap-1 text-[13px] text-[var(--link)] hover:underline">
                          原帖 <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </Link>
                        <Button
                          size="sm"
                          variant={isSelected ? "primary" : "secondary"}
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
              );
            })
          )}
          {activeTab !== "works" && (data.total > data.pageSize || data.page > 1 || data.hasMore) ? (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[13px] text-[var(--muted)]">
              <span className="of-num">
                第 {data.page} / {Math.max(1, Math.ceil(data.total / Math.max(1, data.pageSize)))} 页 · 共 {data.total} 条
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={loading || data.page <= 1}
                  onClick={() => {
                    setSelectedCase(null);
                    setSelectedRequest(null);
                    void reload(data.tab, categoryId, Math.max(1, data.page - 1));
                  }}
                >
                  上一页
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={loading || (!data.hasMore && data.page >= Math.max(1, Math.ceil(data.total / Math.max(1, data.pageSize))))}
                  onClick={() => {
                    setSelectedCase(null);
                    setSelectedRequest(null);
                    void reload(data.tab, categoryId, data.page + 1);
                  }}
                >
                  下一页
                </Button>
              </div>
            </div>
          ) : null}
        </section>

        {/* 右侧操作侧栏 */}
        <aside className="of-panel h-fit space-y-4 p-5">
          {activeTab === "works" && selectedWork ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="m-0 text-[16px] font-semibold text-[var(--text)] [overflow-wrap:anywhere]">
                    {selectedWork.title}
                  </h2>
                  <Badge tone="neutral">{selectedWork.versionLabel}</Badge>
                </div>
                <div className="space-y-1 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-3 text-[12px] leading-5 text-[var(--muted)]">
                  <div>文件检测：{WORK_SCAN_ZH[selectedWork.fileScanStatus] ?? selectedWork.fileScanStatus}</div>
                  <div>引擎：{selectedWork.fileScanEngine ?? "未记录"}</div>
                  <div>内容审核：{WORK_REVIEW_ZH[selectedWork.reviewState] ?? selectedWork.reviewState}</div>
                  <div>访问方式：{WORK_DELIVERY_ZH[selectedWork.delivery] ?? selectedWork.delivery}</div>
                  <div>
                    外链信誉：
                    {selectedWork.delivery !== "external_web"
                      ? "不适用"
                      : !selectedWork.externalReputationStatus || selectedWork.externalReputationStatus === "unverified_local_only"
                        ? "未进行外部信誉检测"
                        : selectedWork.externalReputationStatus}
                  </div>
                  <div className="of-num">
                    最近复核：{selectedWork.lastReviewedAt ? formatDate(selectedWork.lastReviewedAt) : "—"}
                  </div>
                </div>
              </div>

              {selectedWork.isSelf ? (
                <div className="flex gap-2 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3 text-[13px] text-[var(--warn-text)]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>本人提交的作品禁止自审，请联系其他辖区版主或管理员复核。</span>
                </div>
              ) : null}

              <div className="space-y-2">
                <label htmlFor="work-mod-reason" className="block text-[13px] font-medium text-[var(--text)]">
                  处理原因（5–500 字）
                </label>
                <Textarea
                  id="work-mod-reason"
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="说明审核或暂停依据（禁止跳过技术检测）..."
                />
              </div>

              <div className="flex flex-wrap gap-2">
                {!selectedWork.isSelf ? (
                  <>
                    <Button size="sm" disabled={busy} onClick={() => void handleWorkAction("approve")}>
                      通过
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleWorkAction("reject")}>
                      驳回
                    </Button>
                  </>
                ) : null}
                <Button size="sm" variant="danger" disabled={busy} onClick={() => void handleWorkAction("pause")}>
                  暂停
                </Button>
              </div>
              {selectedWork.topicId ? (
                <Link
                  href={`/t/${encodeURIComponent(selectedWork.topicId)}`}
                  className="inline-flex items-center gap-1 text-[13px] text-[var(--link)] hover:underline"
                >
                  查看关联主题 <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              ) : null}
            </div>
          ) : selectedCase ? (
            <div
              className="space-y-4"
              data-testid="workbench-case-detail"
              data-selected-case-id={selectedCase.id}
              data-selected-case-status={selectedCase.status}
            >
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">
                    {labelKind(selectedCase.kind)}
                  </h2>
                  <Badge tone={selectedCase.status === "claimed" ? "warn" : "neutral"}>
                    {labelStatus(selectedCase.status)}
                  </Badge>
                </div>
                {selectedCase.topicTitle ? (
                  <p className="m-0 text-[14px] font-medium text-[var(--text)] [overflow-wrap:anywhere]">
                    《{selectedCase.topicTitle}》
                  </p>
                ) : null}
                <p className="m-0 text-[13px] text-[var(--muted)] of-num">
                  编号 #{selectedCase.id} · 举报 {selectedCase.reportSummary.totalCount} 次（有效 {selectedCase.reportSummary.eligibleCount} 次）
                </p>
                <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] leading-5 text-[var(--muted)]">
                  操作身份：
                  <strong className="text-[var(--text)]">
                    {data.identity === "owner" ? "站点所有者" : data.identity === "admin" ? "管理员" : "分区版主"}
                  </strong>
                  {" · 范围："}
                  {activeScope?.categoryName ?? "所属辖区"}
                  {" · 影响对象："}
                  {selectedCase.kind === "report_work_version"
                    ? `作品版本 ${selectedCase.workVersionLabel ?? (selectedCase.resourceId ? `#${selectedCase.resourceId}` : `#${selectedCase.id}`)}`
                    : selectedCase.commentFloor
                      ? `回复 #${selectedCase.commentFloor} 楼`
                      : selectedCase.topicTitle
                        ? `主题《${selectedCase.topicTitle}》`
                        : `案件 #${selectedCase.id}`}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {selectedCase.topicId ? (
                    <Link
                      href={
                        selectedCase.kind === "report_work_version" && selectedCase.resourceId
                          ? buildWorkVersionHref(selectedCase.topicId, { versionId: selectedCase.resourceId })
                          : `/t/${selectedCase.topicId}${selectedCase.commentFloor ? `#floor-${selectedCase.commentFloor}` : ""}`
                      }
                      className="inline-flex items-center gap-1 text-[13px] text-[var(--link)] hover:underline"
                    >
                      {selectedCase.kind === "report_work_version" && selectedCase.workVersionLabel
                        ? `查看对应作品版本（${selectedCase.workVersionLabel}）`
                        : `查看原帖${selectedCase.commentFloor ? ` #${selectedCase.commentFloor} 楼` : ""}`}
                    </Link>
                  ) : null}
                  {selectedCase.kind === "report_work_version" ? (
                    <Link
                      href="/admin/works"
                      className="inline-flex items-center gap-1 text-[13px] text-[var(--link)] hover:underline"
                    >
                      前往作品管理停用控制 <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  ) : null}
                </div>
              </div>

              {selectedCase.needsRecusal ? (
                <div className="flex gap-2 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3 text-[13px] text-[var(--warn-text)]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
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
                      领取 15 分钟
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
                <div className="space-y-2 border-t border-[var(--border)] pt-3">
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
            </div>
          ) : selectedRequest ? (
            <>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">审批楼主申请</h2>
                  <Badge tone="link">{labelKind(selectedRequest.kind, selectedRequest.kindLabel)}</Badge>
                </div>
                <p className="m-0 text-[14px] font-medium text-[var(--text)]">{selectedRequest.title}</p>
                <p className="m-0 text-[13px] text-[var(--muted)]">{selectedRequest.subtitle}</p>
              </div>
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
            <p className="m-0 text-[13px] text-[var(--muted)]">从左侧选择案件或申请以查看详情与可执行动作。</p>
          )}
        </aside>
      </div>
    </div>
  );
}
