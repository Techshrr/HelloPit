"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, RefreshCw, X } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  DualPagination,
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
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { BatchResultBanner, type BatchResultItem } from "../BatchResultBanner";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import {
  ADMIN_PAGE_SIZE,
  CASE_KIND_LABELS,
  caseStatusLabel,
  caseStatusTone,
  formatAdminDateTime,
  formatShortDate,
  type AdminBadgeTone,
} from "../format";

const TARGET_TYPE_LABELS: Record<string, string> = {
  topic: "主题",
  comment: "评论",
  user: "用户",
  giveaway: "抽奖活动",
  giveaway_entry: "抽奖参与",
  work_version: "作品版本",
  outbound_link: "外链",
  link: "外链",
  invite: "邀请",
};

const REPORT_REASON_LABELS: Record<string, string> = {
  spam: "广告/灌水",
  abuse: "辱骂/人身攻击",
  harassment: "骚扰",
  nsfw: "不当内容",
  scam: "诈骗/诱导",
  phishing: "钓鱼风险",
  malware: "恶意链接",
  copyright: "侵权",
  illegal: "违法违规",
  off_topic: "偏离主题",
  privacy: "泄露隐私",
  other: "其他原因",
};

function renderCaseStatusLabel(status: string): string {
  switch (status) {
    case "resolved":
      return "已裁决";
    case "dismissed":
      return "已驳回";
    case "pending_review":
      return "待审核";
    default:
      return caseStatusLabel(status);
  }
}

function renderCaseStatusTone(status: string): AdminBadgeTone {
  switch (status) {
    case "resolved":
      return "good";
    case "dismissed":
      return "neutral";
    case "pending_review":
      return "warn";
    default:
      return caseStatusTone(status);
  }
}

interface QueueRow {
  id: string;
  kind: string;
  resourceId: string;
  categoryId: string | null;
  categorySlug: string | null;
  categoryName: string | null;
  status: string;
  priority: number;
  assigneeId: string | null;
  leaseUntil: string | null;
  reportCount: number;
  createdAt: string;
  version: number;
  workVersionLabel?: string | null;
  workId?: string | null;
  topicId?: string | null;
}

interface QueuePage {
  items: QueueRow[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}

interface CaseDetail {
  id: string;
  kind: string;
  resourceId: string;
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
  version: number;
  createdAt: string;
  updatedAt: string;
  reportSummary: {
    totalCount: number;
    eligibleCount: number;
    reasons: string[];
  };
  needsRecusal: boolean;
  recusalReason: string | null;
}

type ModActionKey =
  | "approve"
  | "reject"
  | "fold"
  | "unfold"
  | "hide"
  | "restore"
  | "lock"
  | "unlock"
  | "pin"
  | "unpin"
  | "feature"
  | "unfeature"
  | "move";

const MOD_ACTION_LABELS: Record<ModActionKey, string> = {
  approve: "通过",
  reject: "退回",
  fold: "折叠",
  unfold: "展开",
  hide: "隐藏",
  restore: "恢复",
  lock: "锁帖",
  unlock: "解锁",
  pin: "置顶",
  unpin: "取消置顶",
  feature: "加精",
  unfeature: "取消加精",
  move: "移区",
};

export function ModerationView({ defaultStatus = "" }: { defaultStatus?: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  const basePath = defaultStatus === "reported" ? "/admin/reports" : "/admin/moderation";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const status = searchParams.get("status") ?? defaultStatus;
  const category = searchParams.get("category") ?? "";
  const reasonFilter = searchParams.get("reason") ?? "";

  const [data, setData] = React.useState<QueuePage | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [batchResults, setBatchResults] = React.useState<BatchResultItem[]>([]);
  const [activeCase, setActiveCase] = React.useState<CaseDetail | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [detailError, setDetailError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [confirmState, setConfirmState] = React.useState<{
    mode: "batch" | "decision" | "transfer" | "local";
    action: string;
    title: string;
    targetSummary: string;
    impactCount: number;
    reversibleNote: string;
    destructive: boolean;
    publicSummary?: string;
    muteHours?: "1" | "6" | "24";
    moveCategoryId?: string;
  } | null>(null);
  const [dialogError, setDialogError] = React.useState<string | null>(null);
  const [moveCategoryId, setMoveCategoryId] = React.useState("");
  const [muteHours, setMuteHours] = React.useState<"1" | "6" | "24">("1");
  const [publicSummary, setPublicSummary] = React.useState("");

  const updateUrl = React.useCallback(
    (next: { status?: string; category?: string; reason?: string; page?: number }) => {
      const sp = new URLSearchParams();
      const s = next.status ?? status;
      const c = next.category ?? category;
      const r = next.reason ?? reasonFilter;
      const p = next.page ?? 1;
      if (s) sp.set("status", s);
      if (c) sp.set("category", c);
      if (r) sp.set("reason", r);
      if (p > 1) sp.set("page", String(p));
      const qs = sp.toString();
      router.replace(qs ? `${basePath}?${qs}` : basePath);
    },
    [basePath, category, reasonFilter, router, status],
  );

  const loadQueue = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const sp = new URLSearchParams({ page: String(page) });
    if (status) sp.set("status", status);
    if (category) sp.set("category", category);
    if (reasonFilter) sp.set("reason", reasonFilter);
    const res = await apiRequest<QueuePage>(`/api/admin/moderation/queue?${sp.toString()}`, {
      method: "GET",
    });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setData(res.data);
    // 切换页码或筛选时清空选择，禁止带走下一页选择
    setSelectedIds([]);
  }, [category, page, reasonFilter, status]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void loadQueue();
    });
    return () => {
      cancelled = true;
    };
  }, [loadQueue]);

  const openCase = async (caseId: string) => {
    setDetailLoading(true);
    setDetailError(null);
    const res = await apiRequest<CaseDetail>(`/api/admin/cases/${caseId}`, { method: "GET" });
    setDetailLoading(false);
    if (!res.ok) {
      setDetailError(res.message);
      return;
    }
    setActiveCase(res.data);
  };

  const handleClaim = async (caseId: string) => {
    setBusy(true);
    const res = await apiRequest(`/api/admin/cases/${caseId}/claim`, {
      method: "POST",
      body: {},
      idempotencyKey: makeIdempotencyKey("claim"),
    });
    setBusy(false);
    if (!res.ok) {
      setDetailError(res.message);
      return;
    }
    toast.push({ title: "已领取案件", tone: "success" });
    await Promise.all([loadQueue(), openCase(caseId)]);
  };

  const items = data?.items ?? [];
  const allCurrentSelected = items.length > 0 && items.every((row) => selectedIds.includes(row.id));

  const toggleAllCurrent = () => {
    if (allCurrentSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(items.slice(0, ADMIN_PAGE_SIZE).map((r) => r.id));
    }
  };

  const toggleOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id)
        ? prev.filter((x) => x !== id)
        : prev.length >= ADMIN_PAGE_SIZE
          ? prev
          : [...prev, id],
    );
  };

  const openBatchConfirm = (action: ModActionKey) => {
    if (selectedIds.length === 0) return;
    setDialogError(null);
    setMoveCategoryId("");
    setConfirmState({
      mode: "batch",
      action,
      title: `批量${MOD_ACTION_LABELS[action]}`,
      targetSummary: `当前页已选案件/内容（${selectedIds.slice(0, 5).map((id) => `#${id}`).join("、")}${selectedIds.length > 5 ? "…" : ""}）`,
      impactCount: selectedIds.length,
      reversibleNote: action === "hide" || action === "reject" || action === "fold"
        ? "可后续通过“恢复/展开”操作撤销"
        : "可通过反向审核动作调整",
      destructive: action === "reject" || action === "hide" || action === "fold" || action === "lock",
    });
  };

  const executeConfirmed = async (reason: string) => {
    if (!confirmState) return;
    setBusy(true);
    setDialogError(null);

    if (confirmState.mode === "batch") {
      const selectedRows = selectedIds
        .slice(0, ADMIN_PAGE_SIZE)
        .map((id) => items.find((r) => r.id === id))
        .filter((r): r is QueueRow => Boolean(r));

      // 按 case.kind 推导内容类型，禁止非内容案件或混合类型走内容批处理
      const resolvedTypes = new Set<"topic" | "comment">();
      const nonContentIds: string[] = [];
      for (const row of selectedRows) {
        if (row.kind.includes("comment")) {
          resolvedTypes.add("comment");
        } else if (row.kind.includes("topic")) {
          resolvedTypes.add("topic");
        } else {
          nonContentIds.push(`#${row.id}（${CASE_KIND_LABELS[row.kind] ?? row.kind}）`);
        }
      }
      if (nonContentIds.length > 0) {
        setBusy(false);
        setDialogError(`以下案件非主题/回复内容，请点开右侧详情单独裁决：${nonContentIds.join("、")}`);
        return;
      }
      if (resolvedTypes.size !== 1) {
        setBusy(false);
        setDialogError("禁止在同一批次混选主题与回复案件，请分开勾选后再执行");
        return;
      }
      const targetType = Array.from(resolvedTypes)[0]!;
      const resourceIds = Array.from(new Set(selectedRows.map((r) => r.resourceId)));
      const action = confirmState.action as ModActionKey;
      const params: Record<string, unknown> = { targetType };
      if (action === "move") {
        if (!moveCategoryId.trim()) {
          setBusy(false);
          setDialogError("移区操作必须填写目标分类 ID");
          return;
        }
        params.categoryId = moveCategoryId.trim();
      }
      const res = await apiRequest<{ items?: BatchResultItem[] }>("/api/admin/moderation/action", {
        method: "POST",
        body: {
          action,
          ids: resourceIds,
          // 队列行仅含案件版本而非内容版本，传空对象避免用 case.version 误触发 409
          versions: {},
          reason,
          params,
        },
        idempotencyKey: makeIdempotencyKey("mod"),
      });
      setBusy(false);
      if (!res.ok) {
        setDialogError(res.message);
        return;
      }
      setBatchResults(res.data.items ?? []);
      setConfirmState(null);
      toast.push({ title: "批量操作已提交", tone: "success" });
      await loadQueue();
      return;
    }

    if (!activeCase) {
      setBusy(false);
      return;
    }

    if (confirmState.mode === "decision") {
      const res = await apiRequest(`/api/admin/cases/${activeCase.id}/decision`, {
        method: "POST",
        body: {
          decision: confirmState.action,
          reason,
          ...(publicSummary.trim() ? { publicSummary: publicSummary.trim() } : {}),
        },
        idempotencyKey: makeIdempotencyKey("dec"),
      });
      setBusy(false);
      if (!res.ok) {
        setDialogError(res.message);
        return;
      }
      setConfirmState(null);
      toast.push({ title: "裁决已提交并记录审计", tone: "success" });
      await Promise.all([loadQueue(), openCase(activeCase.id)]);
      return;
    }

    if (confirmState.mode === "transfer") {
      const res = await apiRequest(`/api/admin/cases/${activeCase.id}/transfer`, {
        method: "POST",
        body: { reason },
        idempotencyKey: makeIdempotencyKey("tr"),
      });
      setBusy(false);
      if (!res.ok) {
        setDialogError(res.message);
        return;
      }
      setConfirmState(null);
      setActiveCase(null);
      toast.push({ title: "已回避并移交该案件", tone: "success" });
      await loadQueue();
      return;
    }

    const res = await apiRequest(`/api/admin/cases/${activeCase.id}/local-action`, {
      method: "POST",
      body: {
        action: confirmState.action,
        ...(confirmState.action === "mute" ? { hours: Number(muteHours) } : {}),
        reason,
      },
      idempotencyKey: makeIdempotencyKey("la"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    setConfirmState(null);
    toast.push({ title: "辖区处置已生效", tone: "success" });
    await openCase(activeCase.id);
  };

  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? ADMIN_PAGE_SIZE)));

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title={defaultStatus === "reported" ? "举报队列" : "内容审核"}
        description="按状态、分类与原因筛选待处理案件。全选仅限当前页（最多 25 项），所有敏感动作均写入不可变审计日志。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void loadQueue()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      {/* 筛选栏 */}
      <form
        className="of-panel flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          updateUrl({
            status: String(fd.get("status") ?? ""),
            category: String(fd.get("category") ?? "").trim(),
            reason: String(fd.get("reason") ?? "").trim(),
            page: 1,
          });
        }}
      >
        <div className="w-40">
          <Field id="mod-filter-status" label="状态">
            {(props) => (
              <Select {...props} name="status" defaultValue={status}>
                <option value="">全部</option>
                <option value="pending_review">待审核</option>
                <option value="open">待处理</option>
                <option value="reported">已举报</option>
                <option value="folded">已折叠</option>
                <option value="hidden">已隐藏</option>
              </Select>
            )}
          </Field>
        </div>
        <div className="w-44">
          <Field id="mod-filter-category" label="分类 Slug">
            {(props) => (
              <Input {...props} name="category" defaultValue={category} placeholder="如 qa / general" />
            )}
          </Field>
        </div>
        <div className="w-44">
          <Field id="mod-filter-reason" label="原因关键字">
            {(props) => (
              <Input {...props} name="reason" defaultValue={reasonFilter} placeholder="如 spam / abuse" />
            )}
          </Field>
        </div>
        <Button type="submit" variant="primary" size="md">
          筛选
        </Button>
        <Button
          variant="ghost"
          size="md"
          onClick={() => updateUrl({ status: defaultStatus, category: "", reason: "", page: 1 })}
        >
          重置
        </Button>
      </form>

      {/* 批量操作条 */}
      {selectedIds.length > 0 ? (
        <div
          role="region"
          aria-label="批量操作栏"
          className="of-panel flex flex-wrap items-center justify-between gap-2 border-[var(--accent)] px-4 py-3"
        >
          <div className="text-[14px] text-[var(--text)]">
            已选择当前页 <span className="of-num font-semibold">{selectedIds.length}</span> 项（单批最多 25 项）
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(
              ["approve", "reject", "fold", "hide", "restore", "lock", "unlock", "pin", "feature", "move"] as ModActionKey[]
            ).map((act) => (
              <Button
                key={act}
                variant={act === "reject" || act === "hide" ? "danger" : "secondary"}
                size="sm"
                onClick={() => openBatchConfirm(act)}
              >
                {MOD_ACTION_LABELS[act]}
              </Button>
            ))}
            <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
              清空
            </Button>
          </div>
        </div>
      ) : null}

      <BatchResultBanner items={batchResults} onDismiss={() => setBatchResults([])} />

      <div className={activeCase ? "grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]" : "block"}>
        {/* 列表主区 */}
        <section className="of-panel min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
            <span className="of-num">共 {data?.total ?? 0} 条案件</span>
            <DualPagination
              variant="top"
              page={page}
              totalPages={totalPages}
              basePath={basePath}
              query={{ status, category, reason: reasonFilter }}
            />
          </div>

          {error ? (
            <ErrorState
              title="加载审核队列失败"
              reason={error.message}
              requestId={error.requestId}
              action={<Button variant="secondary" onClick={() => void loadQueue()}>重试</Button>}
            />
          ) : loading && !data ? (
            <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载队列…</div>
          ) : items.length === 0 ? (
            <EmptyState
              title="当前筛选下没有案件"
              description="可以调整状态、分类筛选条件，或稍后刷新。"
            />
          ) : (
            <Table>
              <TableHeader>
                <tr>
                  <TableHead className="w-10">
                    <input
                      type="checkbox"
                      aria-label="全选当前页（最多 25 项）"
                      checked={allCurrentSelected}
                      onChange={toggleAllCurrent}
                      className="h-4 w-4 cursor-pointer"
                    />
                  </TableHead>
                  <TableHead>案件</TableHead>
                  <TableHead>类型</TableHead>
                  <TableHead>分类</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead numeric>举报数</TableHead>
                  <TableHead numeric>版本</TableHead>
                  <TableHead>时间</TableHead>
                  <TableHead>操作</TableHead>
                </tr>
              </TableHeader>
              <TableBody>
                {items.map((row) => {
                  const isActive = activeCase?.id === row.id;
                  return (
                    <TableRow
                      key={row.id}
                      className={isActive ? "bg-[var(--soft)]" : undefined}
                    >
                      <TableCell>
                        <input
                          type="checkbox"
                          aria-label={`选择案件 #${row.id}`}
                          checked={selectedIds.includes(row.id)}
                          onChange={() => toggleOne(row.id)}
                          className="h-4 w-4 cursor-pointer"
                        />
                      </TableCell>
                      <TableCell>
                        <button
                          type="button"
                          onClick={() => void openCase(row.id)}
                          className="of-num font-medium text-[var(--link)] hover:underline cursor-pointer"
                        >
                          #{row.id}
                        </button>
                        <div className="text-[12px] text-[var(--muted)]">
                          对象 #{row.resourceId}
                          {row.workVersionLabel ? ` · 版本 ${row.workVersionLabel}` : ""}
                        </div>
                        {row.kind === "report_work_version" && row.topicId ? (
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px]">
                            <Link
                              href={`/t/${row.topicId}${row.workVersionLabel ? `?version=${encodeURIComponent(row.workVersionLabel)}` : ""}`}
                              className="text-[var(--link)] hover:underline"
                            >
                              定位版本
                            </Link>
                            <Link href="/admin/works" className="text-[var(--muted)] hover:text-[var(--link)] hover:underline">
                              作品停用控制
                            </Link>
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{CASE_KIND_LABELS[row.kind] ?? row.kind}</TableCell>
                      <TableCell className="whitespace-nowrap">{row.categoryName ?? row.categorySlug ?? "全站"}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Badge tone={renderCaseStatusTone(row.status)}>
                          {renderCaseStatusLabel(row.status)}
                        </Badge>
                      </TableCell>
                      <TableCell numeric>{row.reportCount}</TableCell>
                      <TableCell numeric>v{row.version}</TableCell>
                      <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                        {formatShortDate(row.createdAt)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Button variant="ghost" size="sm" onClick={() => void openCase(row.id)}>
                          查看
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}

          {data && data.total > 0 ? (
            <DualPagination
              variant="bottom"
              page={page}
              totalPages={totalPages}
              basePath={basePath}
              query={{ status, category, reason: reasonFilter }}
            />
          ) : null}
        </section>

        {/* 右侧 340px 案件上下文检查栏 */}
        {activeCase ? (
          <aside
            aria-label="案件详情检查"
            className="of-panel min-w-0 space-y-4 p-5 xl:sticky xl:top-[88px] xl:self-start"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">
                  案件 #{activeCase.id}
                </h2>
                <p className="mt-0.5 mb-0 text-[12px] text-[var(--muted)]">
                  {CASE_KIND_LABELS[activeCase.kind] ?? activeCase.kind} · v{activeCase.version}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label="关闭详情面板"
                onClick={() => setActiveCase(null)}
              >
                <X className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              </Button>
            </div>

            {detailLoading ? <p className="text-[13px] text-[var(--muted)]">正在刷新详情…</p> : null}
            {detailError ? (
              <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
                {detailError}
              </p>
            ) : null}

            {activeCase.needsRecusal ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2.5 text-[13px] text-[var(--warn-text)]"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                <div>
                  <p className="m-0 font-medium">触发利益冲突回避</p>
                  <p className="mt-0.5 mb-0">{activeCase.recusalReason ?? "请移交给其他无冲突复核者。"}</p>
                </div>
              </div>
            ) : null}

            <dl className="space-y-2 border-y border-[var(--border)] py-3 text-[13px]">
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--muted)]">状态</dt>
                <dd className="m-0">
                  <Badge tone={renderCaseStatusTone(activeCase.status)}>
                    {renderCaseStatusLabel(activeCase.status)}
                  </Badge>
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--muted)]">对象类型</dt>
                <dd className="m-0">{TARGET_TYPE_LABELS[activeCase.targetType] ?? activeCase.targetType} #{activeCase.resourceId}</dd>
              </div>
              {activeCase.topicId ? (
                <div className="flex justify-between gap-2">
                  <dt className="text-[var(--muted)]">关联主题</dt>
                  <dd className="m-0 min-w-0 truncate">
                    <Link
                      href={
                        activeCase.kind === "report_work_version" && activeCase.workVersionLabel
                          ? `/t/${activeCase.topicId}?version=${encodeURIComponent(activeCase.workVersionLabel)}`
                          : `/t/${activeCase.topicId}`
                      }
                      title={activeCase.topicTitle ?? `主题 #${activeCase.topicId}`}
                      className="text-[var(--link)] hover:underline"
                    >
                      {activeCase.topicTitle ?? `#${activeCase.topicId}`}
                    </Link>
                    {activeCase.workVersionLabel ? `（${activeCase.workVersionLabel}）` : ""}
                    {activeCase.commentFloor ? ` #${activeCase.commentFloor}楼` : ""}
                  </dd>
                </div>
              ) : null}
              {activeCase.kind === "report_work_version" ? (
                <div className="flex justify-between gap-2">
                  <dt className="text-[var(--muted)]">作品停用控制</dt>
                  <dd className="m-0">
                    <Link href="/admin/works" className="text-[var(--link)] hover:underline">
                      前往作品管理停用/处置
                    </Link>
                  </dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--muted)]">举报汇总</dt>
                <dd className="of-num m-0">
                  共 {activeCase.reportSummary.totalCount} 条（有效 {activeCase.reportSummary.eligibleCount}）
                </dd>
              </div>
              {activeCase.reportSummary.reasons.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {activeCase.reportSummary.reasons.map((r) => (
                    <Badge key={r} tone="neutral">{REPORT_REASON_LABELS[r] ?? r}</Badge>
                  ))}
                </div>
              ) : null}
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--muted)]">创建时间</dt>
                <dd className="m-0 text-right">{formatAdminDateTime(activeCase.createdAt)}</dd>
              </div>
              {activeCase.leaseUntil ? (
                <div className="flex justify-between gap-2">
                  <dt className="text-[var(--muted)]">领取租约至</dt>
                  <dd className="m-0 text-right">{formatShortDate(activeCase.leaseUntil)}</dd>
                </div>
              ) : null}
            </dl>

            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || activeCase.needsRecusal}
                  onClick={() => void handleClaim(activeCase.id)}
                >
                  领取案件
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy || activeCase.needsRecusal}
                  onClick={() => {
                    setDialogError(null);
                    setPublicSummary("");
                    setConfirmState({
                      mode: "decision",
                      action: "confirm",
                      title: `确认违规 · 案件 #${activeCase.id}`,
                      targetSummary: `案件 #${activeCase.id}（${TARGET_TYPE_LABELS[activeCase.targetType] ?? activeCase.targetType} #${activeCase.resourceId}）`,
                      impactCount: 1,
                      reversibleNote: "被处置用户可在规定窗口内提出申诉，由其他无冲突复核者改判",
                      destructive: true,
                    });
                  }}
                >
                  确认违规
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || activeCase.needsRecusal}
                  onClick={() => {
                    setDialogError(null);
                    setPublicSummary("");
                    setConfirmState({
                      mode: "decision",
                      action: "dismiss",
                      title: `驳回案件 #${activeCase.id}`,
                      targetSummary: `案件 #${activeCase.id}`,
                      impactCount: 1,
                      reversibleNote: "若后续产生新举报可重新建案",
                      destructive: false,
                    });
                  }}
                >
                  驳回
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setDialogError(null);
                    setConfirmState({
                      mode: "transfer",
                      action: "transfer",
                      title: `回避移交 · 案件 #${activeCase.id}`,
                      targetSummary: `案件 #${activeCase.id}`,
                      impactCount: 1,
                      reversibleNote: "释放当前领取租约并回到待移交队列",
                      destructive: false,
                    });
                  }}
                >
                  回避/移交
                </Button>
              </div>

              <div className="border-t border-[var(--border)] pt-3">
                <p className="mt-0 mb-2 text-[12px] font-medium text-[var(--muted)]">
                  辖区局部处置
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy || activeCase.needsRecusal}
                    onClick={() => {
                      setDialogError(null);
                      setConfirmState({
                        mode: "local",
                        action: "warn",
                        title: `发送警告 · 案件 #${activeCase.id}`,
                        targetSummary: `案件 #${activeCase.id} 当事人`,
                        impactCount: 1,
                        reversibleNote: "仅记录提醒与审计",
                        destructive: false,
                      });
                    }}
                  >
                    警告
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={busy || activeCase.needsRecusal}
                    onClick={() => {
                      setDialogError(null);
                      setMuteHours("1");
                      setConfirmState({
                        mode: "local",
                        action: "mute",
                        title: `辖区禁言 · 案件 #${activeCase.id}`,
                        targetSummary: `案件 #${activeCase.id} 当事人（仅限本分类辖区）`,
                        impactCount: 1,
                        reversibleNote: "可随时通过“解除禁言”恢复",
                        destructive: true,
                      });
                    }}
                  >
                    辖区禁言
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || activeCase.needsRecusal}
                    onClick={() => {
                      setDialogError(null);
                      setConfirmState({
                        mode: "local",
                        action: "unmute",
                        title: `解除禁言 · 案件 #${activeCase.id}`,
                        targetSummary: `案件 #${activeCase.id} 当事人`,
                        impactCount: 1,
                        reversibleNote: "立即恢复该辖区发言权限",
                        destructive: false,
                      });
                    }}
                  >
                    解除禁言
                  </Button>
                </div>
              </div>
            </div>
          </aside>
        ) : null}
      </div>

      <ReasonConfirmDialog
        open={Boolean(confirmState)}
        onOpenChange={(open) => {
          if (!open) setConfirmState(null);
        }}
        title={confirmState?.title ?? ""}
        targetSummary={confirmState?.targetSummary}
        impactCount={confirmState?.impactCount}
        reversibleNote={confirmState?.reversibleNote}
        destructive={confirmState?.destructive ?? true}
        loading={busy}
        error={dialogError}
        extraFields={
          confirmState?.mode === "batch" && confirmState.action === "move" ? (
            <Field id="move-cat-id" label="目标分类 ID" required>
              {(props) => (
                <Input
                  {...props}
                  value={moveCategoryId}
                  onChange={(e) => setMoveCategoryId(e.target.value)}
                  placeholder="请输入十进制分类 ID（须具备双区权限）"
                />
              )}
            </Field>
          ) : confirmState?.mode === "local" && confirmState.action === "mute" ? (
            <Field id="mute-hours-select" label="禁言时长" required>
              {(props) => (
                <Select
                  {...props}
                  value={muteHours}
                  onChange={(e) => setMuteHours(e.target.value as "1" | "6" | "24")}
                >
                  <option value="1">1 小时</option>
                  <option value="6">6 小时</option>
                  <option value="24">24 小时</option>
                </Select>
              )}
            </Field>
          ) : confirmState?.mode === "decision" ? (
            <Field id="public-summary-input" label="公开裁决摘要（可选，脱敏展示于 /ruling）">
              {(props) => (
                <Input
                  {...props}
                  value={publicSummary}
                  onChange={(e) => setPublicSummary(e.target.value)}
                  placeholder="例如：违反社区广告规范，已折叠处理"
                  maxLength={1000}
                />
              )}
            </Field>
          ) : null
        }
        onConfirm={executeConfirmed}
      />
    </div>
  );
}
