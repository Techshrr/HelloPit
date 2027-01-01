"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ExternalLink, RefreshCw, ShieldAlert, Star } from "lucide-react";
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
import type { BadgeTone } from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import { formatShortDate, toDatetimeLocalValue, fromDatetimeLocalValue } from "../format";
import type { AdminRole } from "../nav";

export type WorkReviewAction = "approve" | "reject" | "pause" | "revoke";
export type ControlScope = "work" | "module" | "domain" | "digest";

export interface DerivedMediaPreview {
  id: string;
  alt: string;
  status: string;
}

export interface NormalizedWorkRow {
  versionId: string;
  workId: string;
  topicId: string | null;
  title: string;
  versionLabel: string;
  version: number;
  createdBy: string | null;
  authorName: string | null;
  categoryName: string | null;
  displayStatus: string;
  featured: boolean;
  featuredUntil: string | null;
  featuredNote: string | null;
  // 1) 文件检测
  fileScan: {
    status: string;
    engine: string | null;
    dbUpdatedAt: string | null;
    failureCategory: string | null;
    failureReason: string | null;
    retryCount: number;
    nextRetryAt: string | null;
    mediaCount: number;
    readyPreviews: DerivedMediaPreview[];
  };
  // 2) 内容审核
  contentReview: {
    state: string;
    reviewer: string | null;
    reason: string | null;
  };
  // 3) 访问方式
  accessMode: {
    delivery: string;
    moduleKey: string | null;
    externalHost: string | null;
    externalUrl: string | null;
  };
  // 4) 外链信誉
  externalReputation: {
    status: string;
    verifiedAt: string | null;
    expiresAt: string | null;
  };
  // 5) 最近复核
  lastReviewedAt: string | null;
}

export interface ControlEntry {
  id: string;
  scope: ControlScope;
  targetKey: string;
  enabled: boolean;
  reason: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

const DELIVERY_LABELS: Record<string, string> = {
  local_module: "站内受控模块",
  interactive_demo: "本地互动演示",
  prerecorded: "预录演示",
  rule_demo: "规则示例",
  external_web: "外部网站",
  intro_only: "图文介绍",
};

const REVIEW_STATE_META: Record<string, { label: string; tone: BadgeTone }> = {
  draft: { label: "草稿", tone: "neutral" },
  submitted: { label: "待内容审核", tone: "warn" },
  approved: { label: "已通过", tone: "good" },
  rejected: { label: "已驳回", tone: "danger" },
  paused: { label: "已暂停", tone: "warn" },
  revoked: { label: "已撤销", tone: "danger" },
};

const SCAN_STATUS_META: Record<string, { label: string; tone: BadgeTone }> = {
  none: { label: "无新图片", tone: "neutral" },
  not_applicable: { label: "无新图片", tone: "neutral" },
  pending_scan: { label: "待检测", tone: "warn" },
  scanning: { label: "检测中", tone: "link" },
  pending_review: { label: "图片待人工复核", tone: "warn" },
  ready: { label: "图片检测未发现已知威胁", tone: "good" },
  clean: { label: "图片检测未发现已知威胁", tone: "good" },
  scan_unavailable: { label: "暂时无法检测", tone: "warn" },
  scan_failed: { label: "检测异常", tone: "danger" },
  rejected_format: { label: "需要更换文件（格式不符）", tone: "danger" },
  infected: { label: "需要更换文件（命中特征）", tone: "danger" },
  disabled: { label: "已禁用", tone: "danger" },
};

const CONTROL_SCOPE_LABELS: Record<ControlScope, string> = {
  work: "指定作品",
  module: "受控模块",
  domain: "外部域名",
  digest: "素材摘要（SHA-256）",
};

const REVIEW_ACTION_META: Record<
  WorkReviewAction,
  { label: string; title: string; destructive: boolean; note: string }
> = {
  approve: {
    label: "通过",
    title: "通过作品版本审核",
    destructive: false,
    note: "仅在文件检测与内容审核均满足条件时可生效；若作者再次修改将重新送审。",
  },
  reject: {
    label: "驳回",
    title: "驳回作品版本",
    destructive: true,
    note: "作者可查看驳回原因并修改后新建版本重新提交。",
  },
  pause: {
    label: "暂停",
    title: "暂停作品展示",
    destructive: true,
    note: "暂停后立即阻断新的访问与运行请求，讨论区保持只读保留。",
  },
  revoke: {
    label: "撤销",
    title: "撤销已审作品版本",
    destructive: true,
    note: "撤销后不得自动回退到已撤销版本，恢复需重新检测与人工复核。",
  },
};

function str(val: unknown): string | null {
  if (typeof val === "string" && val.trim().length > 0) return val;
  if (typeof val === "number" && Number.isFinite(val)) return String(val);
  return null;
}

function num(val: unknown, fallback = 0): number {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function obj(val: unknown): Record<string, unknown> {
  return val && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
}

export function normalizeAdminWorkRow(raw: unknown): NormalizedWorkRow {
  const r = obj(raw);
  const scan = obj(r.fileScan);
  const review = obj(r.contentReview);
  const access = obj(r.accessMode);
  const rep = obj(r.externalReputation);

  const rawPreviews = Array.isArray(scan.readyPreviews)
    ? scan.readyPreviews
    : Array.isArray(r.mediaPreviews)
      ? r.mediaPreviews
      : Array.isArray(r.media)
        ? r.media
        : [];
  const readyPreviews: DerivedMediaPreview[] = rawPreviews
    .map((m) => obj(m))
    .filter((m) => str(m.id) && (m.status === "ready" || m.status === "clean" || m.status === "pending_review"))
    .map((m) => ({
      id: str(m.id)!,
      alt: str(m.alt) ?? "已处理派生图片",
      status: str(m.status) ?? "ready",
    }));

  const delivery = str(access.delivery) ?? str(r.delivery) ?? "intro_only";
  const externalUrl = str(access.externalUrl) ?? str(r.externalUrl);
  let externalHost = str(access.externalHost) ?? str(r.externalHostAscii) ?? str(r.externalHost);
  if (!externalHost && externalUrl) {
    try {
      externalHost = new URL(externalUrl).host;
    } catch {
      externalHost = null;
    }
  }

  return {
    versionId: str(r.versionId) ?? str(r.id) ?? "",
    workId: str(r.workId) ?? str(r.work_id) ?? "",
    topicId: str(r.topicId) ?? str(r.topic_id),
    title: str(r.title) ?? str(r.topicTitle) ?? "未命名作品",
    versionLabel: str(r.versionLabel) ?? str(r.label) ?? "v1.0",
    version: num(r.version, 1),
    createdBy: str(r.createdBy) ?? str(r.authorId),
    authorName: str(r.authorName) ?? str(r.authorUsername),
    categoryName: str(r.categoryName),
    displayStatus: str(r.displayStatus) ?? "draft",
    featured: Boolean(r.featured),
    featuredUntil: str(r.featuredUntil),
    featuredNote: str(r.featuredNote),
    fileScan: {
      status: str(scan.status) ?? str(r.scanStatus) ?? "none",
      engine: str(scan.engine) ?? str(r.scanEngine),
      dbUpdatedAt: str(scan.dbUpdatedAt) ?? str(r.scanDbUpdatedAt),
      failureCategory: str(scan.failureCategory) ?? str(r.failureCategory),
      failureReason: str(scan.failureReason) ?? str(r.failureReason),
      retryCount: num(scan.retryCount ?? r.retryCount, 0),
      nextRetryAt: str(scan.nextRetryAt) ?? str(r.nextRetryAt),
      mediaCount: num(scan.mediaCount ?? r.mediaCount, readyPreviews.length),
      readyPreviews,
    },
    contentReview: {
      state: str(review.state) ?? str(r.reviewState) ?? "draft",
      reviewer: str(review.reviewer) ?? str(review.reviewerName) ?? str(r.reviewerName) ?? str(r.reviewerId),
      reason: str(review.reason) ?? str(r.reviewReason),
    },
    accessMode: {
      delivery,
      moduleKey: str(access.moduleKey) ?? str(r.moduleKey),
      externalHost,
      externalUrl,
    },
    externalReputation: {
      status: str(rep.status) ?? str(r.externalReputationStatus) ?? "unverified_local_only",
      verifiedAt: str(rep.verifiedAt) ?? str(r.externalVerifiedAt),
      expiresAt: str(rep.expiresAt) ?? str(r.externalExpiresAt),
    },
    lastReviewedAt: str(r.lastReviewedAt) ?? str(r.reviewedAt),
  };
}

function normalizeControlEntry(raw: unknown): ControlEntry {
  const r = obj(raw);
  const scopeRaw = str(r.scope);
  const scope: ControlScope =
    scopeRaw === "module" || scopeRaw === "domain" || scopeRaw === "digest" ? scopeRaw : "work";
  return {
    id: str(r.id) ?? `${scope}:${str(r.targetKey) ?? ""}`,
    scope,
    targetKey: str(r.targetKey) ?? "",
    enabled: r.enabled === true,
    reason: str(r.reason) ?? "",
    updatedAt: str(r.updatedAt),
    updatedBy: str(r.updatedByName) ?? str(r.updatedBy),
  };
}

function formatExpiryCountdown(expiresAt: string | null): { text: string; tone: BadgeTone } {
  if (!expiresAt) return { text: "未设置核验到期", tone: "neutral" };
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (Number.isNaN(ms)) return { text: "到期时间无效", tone: "warn" };
  if (ms <= 0) return { text: "已过期（应暂停外链）", tone: "danger" };
  const hours = Math.ceil(ms / (3600 * 1000));
  if (hours <= 24) return { text: `约 ${hours} 小时后到期`, tone: "warn" };
  const days = Math.ceil(hours / 24);
  return { text: `剩余 ${days} 天复核`, tone: "neutral" };
}

function renderExternalReputation(row: NormalizedWorkRow) {
  if (row.accessMode.delivery !== "external_web" && !row.accessMode.externalUrl) {
    return <span className="text-[12px] text-[var(--muted)]">不适用（无外部入口）</span>;
  }
  const repStatus = row.externalReputation.status;
  const unverified = !repStatus || repStatus === "unverified_local_only" || repStatus === "unverified";
  const expiry = formatExpiryCountdown(row.externalReputation.expiresAt);
  return (
    <div className="space-y-1 text-[12px]">
      <div>
        <Badge tone={unverified ? "warn" : repStatus === "flagged" ? "danger" : "neutral"}>
          {unverified
            ? "未进行外部信誉检测"
            : repStatus === "flagged"
              ? "外部信誉告警"
              : repStatus}
        </Badge>
      </div>
      <div className="of-num text-[var(--muted)]">
        最后核验：{formatShortDate(row.externalReputation.verifiedAt)}
      </div>
      <div>
        <Badge tone={expiry.tone}>{expiry.text}</Badge>
      </div>
    </div>
  );
}

function renderFileScanCell(row: NormalizedWorkRow) {
  const meta = SCAN_STATUS_META[row.fileScan.status] ?? {
    label: row.fileScan.status,
    tone: "neutral" as BadgeTone,
  };
  return (
    <div className="space-y-1.5 text-[12px]">
      <div>
        <Badge tone={meta.tone}>{meta.label}</Badge>
      </div>
      <div className="space-y-0.5 text-[var(--muted)]">
        <div>引擎：{row.fileScan.engine ?? "未记录"}</div>
        <div className="of-num">库时间：{formatShortDate(row.fileScan.dbUpdatedAt)}</div>
        {row.fileScan.failureCategory ? (
          <div className="text-[var(--danger)] [overflow-wrap:anywhere]">
            失败类别：{row.fileScan.failureCategory}
            {row.fileScan.failureReason ? `（${row.fileScan.failureReason}）` : ""}
          </div>
        ) : null}
        <div className="of-num">
          重试：{row.fileScan.retryCount} 次
          {row.fileScan.nextRetryAt ? ` · 下次 ${formatShortDate(row.fileScan.nextRetryAt)}` : ""}
        </div>
      </div>
      {row.fileScan.readyPreviews.length > 0 ? (
        <div className="space-y-1 pt-1">
          <div className="flex flex-wrap gap-1.5">
            {row.fileScan.readyPreviews.slice(0, 3).map((img) => (
              // 严格仅展示已处理派生副本 /api/work-media/{id}，绝不读取原件隔离区
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={img.id}
                src={`/api/work-media/${encodeURIComponent(img.id)}`}
                alt={img.alt}
                className="h-10 w-10 rounded-[6px] border border-[var(--border)] object-cover"
              />
            ))}
          </div>
          <div className="text-[11px] text-[var(--muted)]">仅展示派生副本（不含原件）</div>
        </div>
      ) : null}
    </div>
  );
}

export function WorksModerationView({
  role,
  currentUserId,
}: {
  role: AdminRole;
  currentUserId: string;
}) {
  const { push } = useToast();
  const isAdminOrOwner = role === "admin" || role === "owner";

  const [statusFilter, setStatusFilter] = React.useState("");
  const [rows, setRows] = React.useState<NormalizedWorkRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const [controls, setControls] = React.useState<ControlEntry[]>([]);
  const [controlsLoading, setControlsLoading] = React.useState(true);
  const [controlsError, setControlsError] = React.useState<string | null>(null);

  // 审核弹窗状态
  const [reviewDialog, setReviewDialog] = React.useState<{
    row: NormalizedWorkRow;
    action: WorkReviewAction;
  } | null>(null);
  const [reviewBusy, setReviewBusy] = React.useState(false);
  const [reviewErr, setReviewErr] = React.useState<string | null>(null);

  // 精选弹窗状态（仅 admin/owner）
  const [featureTarget, setFeatureTarget] = React.useState<NormalizedWorkRow | null>(null);
  const [featureEnabled, setFeatureEnabled] = React.useState(true);
  const [featureUntilLocal, setFeatureUntilLocal] = React.useState("");
  const [featureNote, setFeatureNote] = React.useState("");
  const [featureBusy, setFeatureBusy] = React.useState(false);

  // 紧急停用表单（仅 admin/owner）
  const [ctrlScope, setCtrlScope] = React.useState<ControlScope>("work");
  const [ctrlTargetKey, setCtrlTargetKey] = React.useState("");
  const [ctrlEnableFlag, setCtrlEnableFlag] = React.useState(false);
  const [ctrlConfirmOpen, setCtrlConfirmOpen] = React.useState(false);
  const [ctrlBusy, setCtrlBusy] = React.useState(false);
  const [ctrlSubmitErr, setCtrlSubmitErr] = React.useState<string | null>(null);

  const fetchQueue = React.useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const params = new URLSearchParams();
    if (statusFilter) params.set("reviewState", statusFilter);
    const qs = params.toString();
    const res = await apiRequest<{ items?: unknown[]; works?: unknown[] } | unknown[]>(
      `/api/admin/works${qs ? `?${qs}` : ""}`,
      { method: "GET" },
    );
    setLoading(false);
    if (!res.ok) {
      setLoadError(res.message);
      setRows([]);
      return;
    }
    const rawList = Array.isArray(res.data)
      ? res.data
      : Array.isArray(res.data?.items)
        ? res.data.items
        : Array.isArray(res.data?.works)
          ? res.data.works
          : [];
    setRows(rawList.map(normalizeAdminWorkRow));
  }, [statusFilter]);

  const fetchControls = React.useCallback(async () => {
    setControlsLoading(true);
    setControlsError(null);
    const res = await apiRequest<{ items?: unknown[]; controls?: unknown[] } | unknown[]>(
      "/api/admin/works/controls",
      { method: "GET" },
    );
    setControlsLoading(false);
    if (!res.ok) {
      setControlsError(res.message);
      setControls([]);
      return;
    }
    const rawList = Array.isArray(res.data)
      ? res.data
      : Array.isArray(res.data?.items)
        ? res.data.items
        : Array.isArray(res.data?.controls)
          ? res.data.controls
          : [];
    setControls(rawList.map(normalizeControlEntry));
  }, []);

  React.useEffect(() => {
    let alive = true;
    const params = new URLSearchParams();
    if (statusFilter) params.set("reviewState", statusFilter);
    const qs = params.toString();
    void apiRequest<{ items?: unknown[]; works?: unknown[] } | unknown[]>(
      `/api/admin/works${qs ? `?${qs}` : ""}`,
      { method: "GET" },
    ).then((res) => {
      if (!alive) return;
      setLoading(false);
      if (!res.ok) {
        setLoadError(res.message);
        setRows([]);
        return;
      }
      setLoadError(null);
      const rawList = Array.isArray(res.data)
        ? res.data
        : Array.isArray(res.data?.items)
          ? res.data.items
          : Array.isArray(res.data?.works)
            ? res.data.works
            : [];
      setRows(rawList.map(normalizeAdminWorkRow));
    });
    return () => {
      alive = false;
    };
  }, [statusFilter]);

  React.useEffect(() => {
    let alive = true;
    void apiRequest<{ items?: unknown[]; controls?: unknown[] } | unknown[]>(
      "/api/admin/works/controls",
      { method: "GET" },
    ).then((res) => {
      if (!alive) return;
      setControlsLoading(false);
      if (!res.ok) {
        setControlsError(res.message);
        setControls([]);
        return;
      }
      setControlsError(null);
      const rawList = Array.isArray(res.data)
        ? res.data
        : Array.isArray(res.data?.items)
          ? res.data.items
          : Array.isArray(res.data?.controls)
            ? res.data.controls
            : [];
      setControls(rawList.map(normalizeControlEntry));
    });
    return () => {
      alive = false;
    };
  }, []);

  const handleReviewConfirm = async (reason: string) => {
    if (!reviewDialog) return;
    setReviewBusy(true);
    setReviewErr(null);
    const { row, action } = reviewDialog;
    const res = await apiRequest<unknown>(
      `/api/work-versions/${encodeURIComponent(row.versionId)}/review`,
      {
        method: "POST",
        body: {
          action,
          reason,
          expectedVersion: row.version,
        },
        idempotencyKey: makeIdempotencyKey("work_review"),
      },
    );
    setReviewBusy(false);
    if (!res.ok) {
      setReviewErr(res.message);
      return;
    }
    push({
      tone: "success",
      title: `已执行「${REVIEW_ACTION_META[action].label}」`,
      description: `${row.title}（${row.versionLabel}）状态已更新并写入审计记录。`,
    });
    setReviewDialog(null);
    await fetchQueue();
  };

  const openFeatureDialog = (row: NormalizedWorkRow) => {
    setFeatureTarget(row);
    setFeatureEnabled(!row.featured);
    setFeatureUntilLocal(toDatetimeLocalValue(row.featuredUntil));
    setFeatureNote(row.featuredNote ?? "");
  };

  const handleFeatureSave = async () => {
    if (!featureTarget) return;
    setFeatureBusy(true);
    const res = await apiRequest<unknown>(`/api/works/${encodeURIComponent(featureTarget.workId)}`, {
      method: "PATCH",
      body: {
        featured: featureEnabled,
        featuredUntil: featureEnabled && featureUntilLocal ? fromDatetimeLocalValue(featureUntilLocal) : null,
        featuredNote: featureEnabled && featureNote.trim() ? featureNote.trim() : null,
      },
      idempotencyKey: makeIdempotencyKey("work_feature"),
    });
    setFeatureBusy(false);
    if (!res.ok) {
      push({ tone: "danger", title: "更新精选状态失败", description: res.message });
      return;
    }
    push({
      tone: "success",
      title: featureEnabled ? "已设为精选展位" : "已取消精选展位",
      description: featureTarget.title,
    });
    setFeatureTarget(null);
    await fetchQueue();
  };

  const handleControlConfirm = async (reason: string) => {
    const key = ctrlTargetKey.trim();
    if (!key) {
      setCtrlSubmitErr("请填写受控目标标识");
      return;
    }
    setCtrlBusy(true);
    setCtrlSubmitErr(null);
    const res = await apiRequest<unknown>("/api/admin/works/controls", {
      method: "POST",
      body: {
        scope: ctrlScope,
        targetKey: key,
        enabled: ctrlEnableFlag,
        reason,
      },
      idempotencyKey: makeIdempotencyKey("work_ctrl"),
    });
    setCtrlBusy(false);
    if (!res.ok) {
      setCtrlSubmitErr(res.message);
      return;
    }
    push({
      tone: "success",
      title: ctrlEnableFlag ? "已恢复目标" : "已紧急停用目标",
      description: `${CONTROL_SCOPE_LABELS[ctrlScope]}：${key}（新请求即时生效）`,
    });
    setCtrlConfirmOpen(false);
    setCtrlTargetKey("");
    await Promise.all([fetchControls(), fetchQueue()]);
  };

  const renderActions = (row: NormalizedWorkRow) => {
    const isSelf = Boolean(currentUserId && row.createdBy && currentUserId === row.createdBy);
    return (
      <div className="space-y-2">
        <div className="of-num text-[12px] text-[var(--muted)]">
          最近复核：{formatShortDate(row.lastReviewedAt)}
        </div>
        {isSelf ? (
          <div className="flex items-start gap-1.5 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2 py-1.5 text-[11px] leading-4 text-[var(--warn-text)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>本人提交的作品，禁止自审。</span>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-1.5">
          {!isSelf ? (
            <>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setReviewErr(null);
                  setReviewDialog({ row, action: "approve" });
                }}
              >
                通过
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setReviewErr(null);
                  setReviewDialog({ row, action: "reject" });
                }}
              >
                驳回
              </Button>
            </>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setReviewErr(null);
              setReviewDialog({ row, action: "pause" });
            }}
          >
            暂停
          </Button>
          <Button
            size="sm"
            variant="danger"
            onClick={() => {
              setReviewErr(null);
              setReviewDialog({ row, action: "revoke" });
            }}
          >
            撤销
          </Button>
          {isAdminOrOwner && row.workId ? (
            <Button size="sm" variant="ghost" onClick={() => openFeatureDialog(row)}>
              <Star className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{row.featured ? "取消精选" : "精选"}</span>
            </Button>
          ) : null}
        </div>
      </div>
    );
  };

  const renderContentReview = (row: NormalizedWorkRow) => {
    const meta = REVIEW_STATE_META[row.contentReview.state] ?? {
      label: row.contentReview.state,
      tone: "neutral" as BadgeTone,
    };
    const isSelf = Boolean(currentUserId && row.createdBy && currentUserId === row.createdBy);
    return (
      <div className="space-y-1 text-[12px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={meta.tone}>{meta.label}</Badge>
          {row.featured ? <Badge tone="accent">精选</Badge> : null}
        </div>
        <div className="text-[var(--muted)]">审核员：{row.contentReview.reviewer ?? "待分配"}</div>
        {row.contentReview.reason ? (
          <div className="text-[var(--muted)] [overflow-wrap:anywhere]">备注：{row.contentReview.reason}</div>
        ) : null}
        {isSelf ? (
          <div className="text-[var(--warn-text)] font-medium">利益冲突回避：本人稿件</div>
        ) : null}
      </div>
    );
  };

  const renderAccessMode = (row: NormalizedWorkRow) => (
    <div className="space-y-1 text-[12px]">
      <div>
        <Badge tone={row.accessMode.delivery === "external_web" ? "warn" : "link"}>
          {DELIVERY_LABELS[row.accessMode.delivery] ?? row.accessMode.delivery}
        </Badge>
      </div>
      {row.accessMode.moduleKey ? (
        <div className="font-mono text-[var(--text)]">模块：{row.accessMode.moduleKey}</div>
      ) : null}
      {row.accessMode.externalHost ? (
        <div className="inline-flex items-center gap-1 break-all text-[var(--muted)]">
          <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{row.accessMode.externalHost}</span>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="作品与模块"
        description="分栏核查文件检测、内容审核、访问方式与外链信誉。禁止人工跳过技术检测或本人自审。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="筛选审核状态"
              value={statusFilter}
              onChange={(e) => {
                setLoading(true);
                setStatusFilter(e.target.value);
              }}
            >
              <option value="">全部状态</option>
              <option value="submitted">待内容审核</option>
              <option value="approved">已通过</option>
              <option value="paused">已暂停</option>
              <option value="rejected">已驳回</option>
              <option value="revoked">已撤销</option>
            </Select>
            <Button
              variant="secondary"
              size="sm"
              disabled={loading}
              onClick={() => {
                void fetchQueue();
                void fetchControls();
              }}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>刷新</span>
            </Button>
          </div>
        }
      />

      {/* 五栏审核队列 */}
      <section aria-label="作品安全与内容审核队列" className="space-y-3">
        {loading ? (
          <div className="of-panel p-8 text-center text-[14px] text-[var(--muted)]">
            正在加载作品审核队列…
          </div>
        ) : loadError ? (
          <div className="of-panel p-6">
            <ErrorState
              title="无法加载作品审核队列"
              reason={loadError}
              action={
                <Button variant="secondary" size="sm" onClick={() => void fetchQueue()}>
                  重试
                </Button>
              }
            />
          </div>
        ) : rows.length === 0 ? (
          <div className="of-panel p-6">
            <EmptyState
              title="暂无待处理作品"
              description="当前筛选条件下没有作品记录。技术检测失败或跳过的文件不会进入可用状态。"
            />
          </div>
        ) : (
          <>
            {/* 桌面端严格五栏安全状态表 */}
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>文件检测</TableHead>
                    <TableHead>内容审核</TableHead>
                    <TableHead>访问方式</TableHead>
                    <TableHead>外链信誉</TableHead>
                    <TableHead>最近复核</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.versionId || row.workId}>
                      <TableCell>
                        <div className="mb-2 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {row.topicId ? (
                              <Link
                                href={`/t/${encodeURIComponent(row.topicId)}`}
                                className="text-[13px] font-semibold text-[var(--text)] hover:underline [overflow-wrap:anywhere]"
                              >
                                {row.title}
                              </Link>
                            ) : (
                              <span className="text-[13px] font-semibold text-[var(--text)] [overflow-wrap:anywhere]">
                                {row.title}
                              </span>
                            )}
                            <Badge tone="neutral">{row.versionLabel}</Badge>
                          </div>
                          <div className="text-[11px] text-[var(--muted)]">
                            {row.authorName ? `作者：${row.authorName}` : ""}
                            {row.categoryName ? ` · ${row.categoryName}` : ""}
                          </div>
                        </div>
                        {renderFileScanCell(row)}
                      </TableCell>
                      <TableCell>{renderContentReview(row)}</TableCell>
                      <TableCell>{renderAccessMode(row)}</TableCell>
                      <TableCell>{renderExternalReputation(row)}</TableCell>
                      <TableCell>{renderActions(row)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {/* 移动端堆叠卡片（md 以下） */}
            <div className="space-y-3 md:hidden">
              {rows.map((row) => (
                <article
                  key={`m-${row.versionId || row.workId}`}
                  className="of-panel space-y-3 p-4"
                >
                  <div className="border-b border-[var(--border)] pb-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {row.topicId ? (
                        <Link
                          href={`/t/${encodeURIComponent(row.topicId)}`}
                          className="text-[15px] font-semibold text-[var(--text)] hover:underline [overflow-wrap:anywhere]"
                        >
                          {row.title}
                        </Link>
                      ) : (
                        <span className="text-[15px] font-semibold text-[var(--text)] [overflow-wrap:anywhere]">
                          {row.title}
                        </span>
                      )}
                      <Badge tone="neutral">{row.versionLabel}</Badge>
                    </div>
                    <div className="mt-1 text-[12px] text-[var(--muted)]">
                      {row.authorName ? `作者：${row.authorName}` : ""}
                      {row.categoryName ? ` · ${row.categoryName}` : ""}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 text-[12px]">
                    <div>
                      <div className="mb-1 font-medium text-[var(--muted)]">文件检测</div>
                      {renderFileScanCell(row)}
                    </div>
                    <div>
                      <div className="mb-1 font-medium text-[var(--muted)]">内容审核</div>
                      {renderContentReview(row)}
                    </div>
                    <div>
                      <div className="mb-1 font-medium text-[var(--muted)]">访问方式</div>
                      {renderAccessMode(row)}
                    </div>
                    <div>
                      <div className="mb-1 font-medium text-[var(--muted)]">外链信誉</div>
                      {renderExternalReputation(row)}
                    </div>
                    <div className="border-t border-[var(--border)] pt-2.5">
                      <div className="mb-1 font-medium text-[var(--muted)]">最近复核与操作</div>
                      {renderActions(row)}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      {/* 紧急停用控制面板 */}
      <section aria-label="紧急停用与恢复控制" className="of-panel space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-[var(--danger)]" aria-hidden="true" />
              <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">紧急停用控制</h2>
            </div>
            <p className="m-0 text-[13px] text-[var(--muted)]">
              按作品、受控模块、外部域名或素材摘要即时停用或恢复；操作立即阻断新请求并留存审计记录，不影响正常讨论。
            </p>
          </div>
          <Badge tone="neutral">变更即时生效</Badge>
        </div>

        {isAdminOrOwner ? (
          <div className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/50 p-4 md:grid-cols-[180px_minmax(0,1fr)_140px_auto] md:items-end">
            <Field id="ctrl-scope" label="控制范围">
              {(props) => (
                <Select
                  {...props}
                  value={ctrlScope}
                  onChange={(e) => setCtrlScope(e.target.value as ControlScope)}
                >
                  <option value="work">指定作品（work ID）</option>
                  <option value="module">受控模块（moduleKey）</option>
                  <option value="domain">外部域名（hostname）</option>
                  <option value="digest">素材摘要（SHA-256）</option>
                </Select>
              )}
            </Field>
            <Field id="ctrl-target" label="目标标识">
              {(props) => (
                <Input
                  {...props}
                  placeholder={
                    ctrlScope === "work"
                      ? "例如 12345"
                      : ctrlScope === "module"
                        ? "例如 paper-wing"
                        : ctrlScope === "domain"
                          ? "例如 example.com"
                          : "64 位 SHA-256 摘要"
                  }
                  value={ctrlTargetKey}
                  onChange={(e) => setCtrlTargetKey(e.target.value)}
                />
              )}
            </Field>
            <Field id="ctrl-action" label="动作">
              {(props) => (
                <Select
                  {...props}
                  value={ctrlEnableFlag ? "restore" : "disable"}
                  onChange={(e) => setCtrlEnableFlag(e.target.value === "restore")}
                >
                  <option value="disable">紧急停用</option>
                  <option value="restore">恢复启用</option>
                </Select>
              )}
            </Field>
            <Button
              variant={ctrlEnableFlag ? "primary" : "danger"}
              disabled={!ctrlTargetKey.trim()}
              onClick={() => {
                setCtrlSubmitErr(null);
                setCtrlConfirmOpen(true);
              }}
            >
              {ctrlEnableFlag ? "恢复" : "停用"}
            </Button>
          </div>
        ) : (
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-4 py-3 text-[13px] text-[var(--muted)]">
            当前为版主视角，仅管理员或站点所有者可提交全局作品、模块、域名或摘要级紧急停用策略；你可在上方队列对辖区内作品执行暂停操作。
          </div>
        )}

        <div className="space-y-2">
          <h3 className="m-0 text-[14px] font-medium text-[var(--text)]">当前控制条目</h3>
          {controlsLoading ? (
            <div className="text-[13px] text-[var(--muted)]">正在加载控制条目…</div>
          ) : controlsError ? (
            <div className="text-[13px] text-[var(--muted)]">
              未能获取控制列表：{controlsError}
            </div>
          ) : controls.length === 0 ? (
            <div className="rounded-[var(--radius-control)] border border-dashed border-[var(--border)] px-3 py-3 text-[13px] text-[var(--muted)]">
              当前没有已记录的停用或覆盖策略。
            </div>
          ) : (
            <ul className="m-0 list-none divide-y divide-[var(--border)] rounded-[var(--radius-control)] border border-[var(--border)] p-0">
              {controls.map((c) => (
                <li
                  key={c.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[13px]"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={c.enabled ? "good" : "danger"}>
                        {c.enabled ? "已恢复" : "已停用"}
                      </Badge>
                      <Badge tone="neutral">{CONTROL_SCOPE_LABELS[c.scope]}</Badge>
                      <span className="font-mono text-[var(--text)] break-all">{c.targetKey}</span>
                    </div>
                    <div className="text-[12px] text-[var(--muted)] [overflow-wrap:anywhere]">
                      原因：{c.reason || "—"}
                      {c.updatedAt ? ` · ${formatShortDate(c.updatedAt)}` : ""}
                      {c.updatedBy ? ` · ${c.updatedBy}` : ""}
                    </div>
                  </div>
                  {isAdminOrOwner ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setCtrlScope(c.scope);
                        setCtrlTargetKey(c.targetKey);
                        setCtrlEnableFlag(!c.enabled);
                        setCtrlSubmitErr(null);
                        setCtrlConfirmOpen(true);
                      }}
                    >
                      {c.enabled ? "再次停用" : "申请恢复"}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* 审核确认弹窗（带乐观锁 expectedVersion 与必填原因） */}
      <ReasonConfirmDialog
        open={Boolean(reviewDialog)}
        onOpenChange={(open) => {
          if (!open) setReviewDialog(null);
        }}
        title={reviewDialog ? REVIEW_ACTION_META[reviewDialog.action].title : ""}
        description={reviewDialog ? REVIEW_ACTION_META[reviewDialog.action].note : undefined}
        targetSummary={
          reviewDialog
            ? `${reviewDialog.row.title} · ${reviewDialog.row.versionLabel}（版本 v${reviewDialog.row.version}）`
            : undefined
        }
        confirmLabel={reviewDialog ? `确认${REVIEW_ACTION_META[reviewDialog.action].label}` : "确认"}
        destructive={reviewDialog ? REVIEW_ACTION_META[reviewDialog.action].destructive : true}
        loading={reviewBusy}
        error={reviewErr}
        onConfirm={handleReviewConfirm}
      />

      {/* 紧急控制确认弹窗 */}
      <ReasonConfirmDialog
        open={ctrlConfirmOpen}
        onOpenChange={setCtrlConfirmOpen}
        title={ctrlEnableFlag ? "确认恢复受控目标" : "确认紧急停用目标"}
        description="变更将即时生效并写入不可变审计日志。新请求与运行中模块校验会按最新状态执行。"
        targetSummary={`${CONTROL_SCOPE_LABELS[ctrlScope]}：${ctrlTargetKey.trim() || "—"}`}
        confirmLabel={ctrlEnableFlag ? "确认恢复" : "确认停用"}
        destructive={!ctrlEnableFlag}
        loading={ctrlBusy}
        error={ctrlSubmitErr}
        onConfirm={handleControlConfirm}
      />

      {/* 精选展位弹窗（仅 admin/owner） */}
      <Dialog
        open={Boolean(featureTarget)}
        onOpenChange={(open) => {
          if (!open) setFeatureTarget(null);
        }}
        title="配置精选展位"
        description="精选展位仅展示已审核通过且未停用的作品。"
        cancelLabel="取消"
        footer={
          <>
            <Button variant="secondary" disabled={featureBusy} onClick={() => setFeatureTarget(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={featureBusy}
              loadingLabel="正在保存…"
              onClick={() => void handleFeatureSave()}
            >
              保存精选设置
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <label className="flex cursor-pointer items-center gap-2 text-[14px] text-[var(--text)]">
            <input
              type="checkbox"
              checked={featureEnabled}
              onChange={(e) => setFeatureEnabled(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]"
            />
            <span>在发现页展示为精选作品</span>
          </label>
          {featureEnabled ? (
            <>
              <Field id="feature-until" label="精选到期时间（可选）">
                {(props) => (
                  <Input
                    {...props}
                    type="datetime-local"
                    value={featureUntilLocal}
                    onChange={(e) => setFeatureUntilLocal(e.target.value)}
                  />
                )}
              </Field>
              <Field id="feature-note" label="推荐语（最多 200 字，可选）">
                {(props) => (
                  <Textarea
                    {...props}
                    rows={3}
                    maxLength={200}
                    value={featureNote}
                    onChange={(e) => setFeatureNote(e.target.value)}
                    placeholder="简要说明推荐理由或体验亮点…"
                  />
                )}
              </Field>
            </>
          ) : null}
        </div>
      </Dialog>
    </div>
  );
}
