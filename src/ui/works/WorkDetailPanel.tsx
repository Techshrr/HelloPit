"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Flag,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type {
  CommentExperienceInput,
  ControlledModuleKey,
  InteractiveDemoManifest,
  WorkDelivery,
  WorkDisplayStatus,
  WorkKind,
  WorkReviewState,
} from "@/contracts/works";
import { buildWorkVersionHref, resolveRequestedWorkVersion } from "@/lib/work-version-link";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Badge, Button, Dialog, Field, Select, Textarea, useToast } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
import {
  DEFAULT_MAX_CONSECUTIVE_NETWORK_FAILURES,
  DEFAULT_RUNTIME_LEASE_MS,
  DEFAULT_RUNTIME_POLL_INTERVAL_MS,
  DEFAULT_RUNTIME_REQUEST_TIMEOUT_MS,
  createRuntimeLeaseMonitor,
  fetchRuntimeAllowanceWithSignal,
  type RuntimeLeaseMonitor,
} from "./runtime-lease";
import {
  MODULE_KEY_LABELS,
  WORK_DELIVERY_LABELS,
  WORK_KIND_LABELS,
  formatExperienceSummary,
  type ExperienceSnapshot,
} from "./ExperienceCitationBar";
import type { ColorKeepManifestProps, ColorKeepRestoreRequest } from "./ColorKeepTool";
import type { PaperWingManifestProps } from "./PaperWingGame";
import type { TideLabManifestProps, TideLabRestoreRequest } from "./TideLabSim";
import {
  WorkVersionDialog,
  type WorkVersionFeedbackOption,
} from "./WorkVersionDialog";

function LazyModuleLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="of-panel px-4 py-6 text-center text-[13px] text-[var(--muted)]"
    >
      正在按需加载本地体验模块…
    </div>
  );
}

// 严格按需懒加载（ssr: false）：论坛首页与未点击启动的作品页零运行模块字节开销
const LazyPaperWingGame = dynamic(() => import("./PaperWingGame"), {
  ssr: false,
  loading: () => <LazyModuleLoading />,
});
const LazyTideLabSim = dynamic(() => import("./TideLabSim"), {
  ssr: false,
  loading: () => <LazyModuleLoading />,
});
const LazyNotePickAgent = dynamic(() => import("./NotePickAgent"), {
  ssr: false,
  loading: () => <LazyModuleLoading />,
});
const LazyColorKeepTool = dynamic(() => import("./ColorKeepTool"), {
  ssr: false,
  loading: () => <LazyModuleLoading />,
});
const LazyInteractiveDemoRunner = dynamic(() => import("./InteractiveDemoRunner"), {
  ssr: false,
  loading: () => <LazyModuleLoading />,
});

export interface WorkVersionDetailItem {
  id: string;
  label: string;
  tagline: string;
  changeNote: string;
  ask: string;
  privacyNote: string;
  runtimeNote: string;
  delivery: WorkDelivery;
  moduleKey: ControlledModuleKey | null;
  externalUrl: string | null;
  externalHostAscii: string | null;
  externalRequiresLogin: boolean;
  externalVerifiedAt: string | null;
  externalReputationStatus: string;
  /** 绑定当前版本的离站 ref（由服务端签发，禁止回退通用 /jump?to=） */
  externalJumpRef?: string | null;
  manifest: Record<string, unknown>;
  coverAssetId: string | null;
  coverUrl?: string | null;
  coverAlt: string;
  mediaAssetIds?: string[];
  externalGuard?: {
    allowed: boolean;
    reasonCode?: string;
    reason?: string;
    reputationLabel?: string;
  } | null;
  reviewState: WorkReviewState;
  reviewReason?: string | null;
  revokedAt?: string | null;
  revokedReason?: string | null;
  publishedAt: string | null;
  version?: number;
}

export interface WorkDetailData {
  id: string;
  topicId: string;
  kind: WorkKind;
  displayStatus: WorkDisplayStatus;
  currentVersionId: string | null;
  disabledReason?: string | null;
  allowedActions?: {
    canRun?: boolean;
    canOpenExternal?: boolean;
    canCreateVersion?: boolean;
    canSubmitVersion?: boolean;
  };
  moduleControl?: {
    moduleKey: string | null;
    disabled: boolean;
    reason: string | null;
  };
  badges?: {
    mediaScanBadge: string | null;
    externalBadge?: string | null;
    reputationBadge?: string | null;
  };
  versions: WorkVersionDetailItem[];
}

export interface WorkDetailPanelProps {
  work: WorkDetailData;
  /** 服务端 URL ?versionId= 指定的初始版本 ID（优先级最高） */
  initialVersionId?: string | null;
  /** 服务端 URL ?version= 指定的旧格式参数（兼容 label 或纯数字 id） */
  initialVersionParam?: string | null;
  /** 服务端 URL ?version= 指定的初始版本标签（兼容保留） */
  initialVersionLabel?: string | null;
  /** 服务端功能开关 features.workRuntime */
  workRuntimeEnabled: boolean;
  /** 当前查看者用户 ID（用于账号切换时清空内存体验记录与卸载运行态） */
  viewerId?: string | null;
  /** 当前是否已登录（用于举报风险跳转或弹窗） */
  isAuthenticated?: boolean;
  /** 作品/主题标题（用于新建版本弹窗与举报对象展示） */
  workTitle?: string;
  /** 可关联到新版本的已采纳/计划中反馈列表 */
  adoptedFeedbacks?: ReadonlyArray<WorkVersionFeedbackOption>;
  /** 是否允许在新建版本弹窗上传图片 */
  workImageUploadEnabled?: boolean;
  /** 运行中许可轮询间隔（毫秒，默认 15_000） */
  runtimePollIntervalMs?: number;
  /** 点击“引用到回复”时抛出不可变冻结快照 */
  onCiteExperience?: (snapshot: ExperienceSnapshot) => void;
  /** 可选：自定义举报风险触发器；未提供时使用内置版本举报弹窗 */
  onReportRisk?: () => void;
  /** 覆盖默认运行状态轮询端点 */
  runtimeStatusUrl?: string;
  className?: string;
}

type WorkReportReason =
  | "spam"
  | "harassment"
  | "sensitive"
  | "copyright"
  | "off_topic"
  | "cheating"
  | "other";

const DECIMAL_ID_RE = /^[1-9][0-9]*$/;
const MAX_LOCAL_RECORDS = 3;

function nowMs(): number {
  return Date.now();
}

function formatShortDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function getSafeExternalHost(ver: WorkVersionDetailItem): string | null {
  if (ver.externalHostAscii) return ver.externalHostAscii;
  if (!ver.externalUrl) return null;
  try {
    const parsed = new URL(ver.externalUrl);
    if (parsed.protocol !== "https:") return null;
    return parsed.hostname;
  } catch {
    return null;
  }
}

function buildVersionBoundJumpHref(externalJumpRef: string | null | undefined): string | null {
  if (typeof externalJumpRef !== "string") return null;
  const trimmed = externalJumpRef.trim();
  if (!trimmed) return null;
  return `/jump/${encodeURIComponent(trimmed)}`;
}

function expectedInputKindForVersion(
  ver: WorkVersionDetailItem,
): CommentExperienceInput["kind"] | null {
  if (ver.delivery === "interactive_demo") return "interactive_demo";
  if (ver.delivery === "local_module" || ver.delivery === "rule_demo") {
    switch (ver.moduleKey) {
      case "paper-wing":
        return "paper_wing";
      case "tide-lab":
        return "wave";
      case "note-pick":
        return "agent_rule";
      case "color-keep":
        return "palette";
      default:
        return null;
    }
  }
  return null;
}

function isInteractiveDemoManifest(raw: Record<string, unknown>): raw is InteractiveDemoManifest {
  return raw.schemaVersion === 1 && typeof raw.startStepId === "string" && Array.isArray(raw.steps);
}

export function WorkDetailPanel({
  work,
  initialVersionId,
  initialVersionParam,
  initialVersionLabel,
  workRuntimeEnabled,
  viewerId,
  isAuthenticated,
  workTitle,
  adoptedFeedbacks = [],
  workImageUploadEnabled = false,
  runtimePollIntervalMs = DEFAULT_RUNTIME_POLL_INTERVAL_MS,
  onCiteExperience,
  onReportRisk,
  runtimeStatusUrl,
  className,
}: WorkDetailPanelProps) {
  const router = useRouter();
  const { push } = useToast();

  const initialQuery = React.useMemo(() => {
    const hasExplicitId = initialVersionId !== undefined && initialVersionId !== null;
    const hasExplicitParam = initialVersionParam !== undefined && initialVersionParam !== null;
    return {
      versionId: hasExplicitId ? initialVersionId : null,
      version: hasExplicitParam ? initialVersionParam : (initialVersionLabel ?? null),
    };
  }, [initialVersionId, initialVersionLabel, initialVersionParam]);

  const initialPropKey = `${work.id}|${initialQuery.versionId ?? ""}|${initialQuery.version ?? ""}`;
  const [lastInitialPropKey, setLastInitialPropKey] = React.useState(initialPropKey);
  const [versionQuery, setVersionQuery] = React.useState<{
    versionId: string | null;
    version: string | null;
  }>(() => initialQuery);

  // 静态封面优先，仅在用户主动点击「启动体验」并通过服务端运行许可预检后才挂载动态模块
  const [launchedVersionId, setLaunchedVersionId] = React.useState<string | null>(null);
  const [checkingRuntime, setCheckingRuntime] = React.useState(false);
  const [suspendedForResume, setSuspendedForResume] = React.useState(false);
  const [coverFailedId, setCoverFailedId] = React.useState<string | null>(null);

  // 严格仅保存在当前标签页 React 内存，按 workId 分组，最多保留 3 条，零持久化
  const [recordsByWork, setRecordsByWork] = React.useState<Record<string, ExperienceSnapshot[]>>(
    {},
  );
  const [waveRestore, setWaveRestore] = React.useState<TideLabRestoreRequest | null>(null);
  const [paletteRestore, setPaletteRestore] = React.useState<ColorKeepRestoreRequest | null>(null);
  const [restoreNotice, setRestoreNotice] = React.useState<string | null>(null);
  const [runtimeHaltedReason, setRuntimeHaltedReason] = React.useState<string | null>(null);

  // 同页导航变更 props 时同步版本查询并停止旧版本运行态
  if (lastInitialPropKey !== initialPropKey) {
    setLastInitialPropKey(initialPropKey);
    setVersionQuery(initialQuery);
    setLaunchedVersionId(null);
    setSuspendedForResume(false);
    setCheckingRuntime(false);
    setRuntimeHaltedReason(null);
    setRestoreNotice(null);
  }

  // 举报弹窗状态（打开时冻结 reportTargetVersion，提交时严格使用冻结 ID）
  const [reportDialogOpen, setReportDialogOpen] = React.useState(false);
  const [reportTargetVersion, setReportTargetVersion] = React.useState<{
    id: string;
    label: string;
  } | null>(null);
  const [reportReason, setReportReason] = React.useState<WorkReportReason>("sensitive");
  const [reportDetail, setReportDetail] = React.useState("");
  const [reportBusy, setReportBusy] = React.useState(false);
  const [reportError, setReportError] = React.useState<string | null>(null);
  const [reportReceipt, setReportReceipt] = React.useState<{
    caseId: string;
    duplicate: boolean;
    versionLabel: string;
  } | null>(null);

  // 作者新建版本 / 提交审核弹窗状态
  const [versionDialogOpen, setVersionDialogOpen] = React.useState(false);
  const [submitDraftOpen, setSubmitDraftOpen] = React.useState(false);
  const [submitRightsConfirmed, setSubmitRightsConfirmed] = React.useState(false);
  const [submitDraftBusy, setSubmitDraftBusy] = React.useState(false);

  const restoreNonceRef = React.useRef(1);
  const runtimeCheckSeqRef = React.useRef(0);
  const launchAbortRef = React.useRef<AbortController | null>(null);
  const runtimeMonitorRef = React.useRef<RuntimeLeaseMonitor | null>(null);
  const prevViewerIdRef = React.useRef<string | null | undefined>(viewerId);
  const autoOpenedReportRef = React.useRef(false);

  const resolvedAuthenticated =
    typeof isAuthenticated === "boolean" ? isAuthenticated : Boolean(viewerId);

  const versionResolution = React.useMemo(
    () =>
      resolveRequestedWorkVersion(work.versions, {
        versionId: versionQuery.versionId,
        version: versionQuery.version,
        currentVersionId: work.currentVersionId,
      }),
    [versionQuery.version, versionQuery.versionId, work.currentVersionId, work.versions],
  );

  const fallbackCurrentVersion = React.useMemo(() => {
    if (work.currentVersionId) {
      const current = work.versions.find((v) => v.id === work.currentVersionId);
      if (current) return current;
    }
    return work.versions[0] ?? null;
  }, [work.currentVersionId, work.versions]);

  const activeVersion =
    versionResolution.status === "matched" || versionResolution.status === "default"
      ? versionResolution.version
      : null;
  const coverFailed = Boolean(activeVersion && coverFailedId === activeVersion.id);
  const activeVersionId = activeVersion?.id ?? null;
  const activeVersionLabel = activeVersion?.label ?? null;
  const activeRuntimePollUrl =
    runtimeStatusUrl ||
    (activeVersionId
      ? `/api/work-versions/${encodeURIComponent(activeVersionId)}/runtime-status`
      : undefined);

  const cancelPendingLaunchCheck = React.useCallback(() => {
    runtimeCheckSeqRef.current += 1;
    if (launchAbortRef.current) {
      launchAbortRef.current.abort();
      launchAbortRef.current = null;
    }
  }, []);

  // 组件卸载时彻底释放启动预检请求
  React.useEffect(() => {
    return () => {
      cancelPendingLaunchCheck();
      runtimeMonitorRef.current?.dispose();
      runtimeMonitorRef.current = null;
    };
  }, [cancelPendingLaunchCheck]);

  // 监听浏览器前进/后退（popstate），同步同页版本切换状态
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      try {
        const url = new URL(window.location.href);
        cancelPendingLaunchCheck();
        runtimeMonitorRef.current?.dispose();
        runtimeMonitorRef.current = null;
        setVersionQuery({
          versionId: url.searchParams.get("versionId"),
          version: url.searchParams.get("version"),
        });
        setLaunchedVersionId(null);
        setSuspendedForResume(false);
        setCheckingRuntime(false);
        setRuntimeHaltedReason(null);
        setRestoreNotice(null);
      } catch {
        // 忽略异常 URL
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [cancelPendingLaunchCheck]);

  // 账号切换或登出时（viewerId 变化）立即清空内存体验记录并卸载运行态，防止串号残留
  React.useEffect(() => {
    if (prevViewerIdRef.current !== viewerId) {
      prevViewerIdRef.current = viewerId;
      cancelPendingLaunchCheck();
      runtimeMonitorRef.current?.dispose();
      runtimeMonitorRef.current = null;
      setRecordsByWork({});
      setLaunchedVersionId(null);
      setSuspendedForResume(false);
      setCheckingRuntime(false);
      setWaveRestore(null);
      setPaletteRestore(null);
      setRestoreNotice(null);
      setRuntimeHaltedReason(null);
      setReportDialogOpen(false);
      setReportTargetVersion(null);
      setReportReceipt(null);
    }
  }, [cancelPendingLaunchCheck, viewerId]);

  // URL 含 ?reportWork=1 且已登录且已选定有效目标版本时，自动弹出一次作品风险举报弹窗并冻结目标版本
  React.useEffect(() => {
    if (
      autoOpenedReportRef.current ||
      !resolvedAuthenticated ||
      !activeVersionId ||
      !activeVersionLabel
    ) {
      return;
    }
    if (typeof window === "undefined") return;
    let shouldOpen = false;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("reportWork") === "1") {
        autoOpenedReportRef.current = true;
        shouldOpen = true;
        url.searchParams.delete("reportWork");
        const nextSearch = url.searchParams.toString();
        window.history.replaceState(
          null,
          "",
          url.pathname + (nextSearch ? `?${nextSearch}` : "") + url.hash,
        );
      }
    } catch {
      // 忽略异常 URL
    }
    if (!shouldOpen) return;
    const frozenTarget = { id: activeVersionId, label: activeVersionLabel };
    const timer = window.setTimeout(() => {
      setReportTargetVersion(frozenTarget);
      setReportError(null);
      setReportReceipt(null);
      setReportDialogOpen(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [activeVersionId, activeVersionLabel, resolvedAuthenticated]);

  // 统一覆盖全部 5 款运行态模块：独立 45s Deadline + 8s 请求超时 AbortController + epoch 防迟到响应 + 前后台切换先核验再恢复
  React.useEffect(() => {
    if (!activeVersionId || launchedVersionId !== activeVersionId || !activeRuntimePollUrl) {
      return;
    }
    const monitor = createRuntimeLeaseMonitor({
      check: (signal) => fetchRuntimeAllowanceWithSignal(activeRuntimePollUrl, signal),
      leaseMs: DEFAULT_RUNTIME_LEASE_MS,
      pollIntervalMs: Math.max(100, runtimePollIntervalMs),
      requestTimeoutMs: DEFAULT_RUNTIME_REQUEST_TIMEOUT_MS,
      maxConsecutiveNetworkFailures: DEFAULT_MAX_CONSECUTIVE_NETWORK_FAILURES,
      isHidden: () =>
        typeof document !== "undefined" && document.visibilityState === "hidden",
      onSuspend: () => {
        setCheckingRuntime(false);
        setSuspendedForResume(true);
      },
      onResuming: (resuming) => {
        setCheckingRuntime(resuming);
        setSuspendedForResume(resuming);
      },
      onVerified: () => {
        setRuntimeHaltedReason(null);
        setSuspendedForResume(false);
      },
      onHalt: ({ reason }) => {
        setLaunchedVersionId(null);
        setSuspendedForResume(false);
        setCheckingRuntime(false);
        setRuntimeHaltedReason(reason);
      },
    });
    runtimeMonitorRef.current = monitor;

    const handleVisibilityChange = () => {
      monitor.onVisibilityChange(document.visibilityState === "hidden");
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    void monitor.start({ verifiedNow: true });

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      monitor.dispose();
      if (runtimeMonitorRef.current === monitor) {
        runtimeMonitorRef.current = null;
      }
    };
  }, [activeRuntimePollUrl, activeVersionId, launchedVersionId, runtimePollIntervalMs]);

  // 监听全局暂停通知
  React.useEffect(() => {
    const onGlobalPause = () => {
      // PaperWingGame 自行暂停其 rAF 循环，此处保持监听兼容
    };
    window.addEventListener("openforum:pause-runtime", onGlobalPause);
    return () => window.removeEventListener("openforum:pause-runtime", onGlobalPause);
  }, []);

  const handleVersionSwitch = (nextVer: WorkVersionDetailItem) => {
    cancelPendingLaunchCheck();
    runtimeMonitorRef.current?.dispose();
    runtimeMonitorRef.current = null;
    setVersionQuery({ versionId: nextVer.id, version: null });
    setLaunchedVersionId(null);
    setSuspendedForResume(false);
    setCheckingRuntime(false);
    setRuntimeHaltedReason(null);
    setRestoreNotice(null);
    // 同步地址栏 ?versionId= 参数（移除旧 ?version=），保留其他 query 与评论锚点并写入历史栈以支持前进/后退
    if (typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("versionId", nextVer.id);
        url.searchParams.delete("version");
        const nextHref = url.pathname + url.search + url.hash;
        const currentHref = window.location.pathname + window.location.search + window.location.hash;
        if (nextHref !== currentHref) {
          window.history.pushState(window.history.state, "", nextHref);
        }
      } catch {
        // 忽略不支持 history.pushState 的受限环境
      }
    }
  };

  const handleSubmitWorkReport = async () => {
    if (reportBusy || !reportTargetVersion) return;
    const frozenTarget = reportTargetVersion;
    setReportBusy(true);
    setReportError(null);
    const res = await apiRequest<{ caseId: string; reportId?: string; duplicate?: boolean }>(
      "/api/reports",
      {
        method: "POST",
        body: {
          targetType: "work_version",
          targetId: frozenTarget.id,
          reason: reportReason,
          ...(reportDetail.trim() ? { detail: reportDetail.trim() } : {}),
        },
      },
    );
    setReportBusy(false);

    if (!res.ok) {
      if (res.status === 401) {
        const returnTo = `${buildWorkVersionHref(work.topicId, { versionId: frozenTarget.id })}&reportWork=1`;
        setReportDialogOpen(false);
        router.push(`/login?returnTo=${encodeURIComponent(returnTo)}`);
        return;
      }
      setReportError(res.message || "提交举报失败，请稍后重试。");
      push({ tone: "danger", title: "举报提交失败", description: res.message });
      return;
    }

    const receipt = {
      caseId: res.data.caseId,
      duplicate: Boolean(res.data.duplicate),
      versionLabel: frozenTarget.label,
    };
    setReportReceipt(receipt);
    setReportDetail("");
    push({
      tone: receipt.duplicate ? "info" : "success",
      title: receipt.duplicate ? "你已举报过该作品版本" : "作品风险举报已提交",
      description: `回执号：案件 #${receipt.caseId}`,
    });
  };

  const reportDialogNode = reportTargetVersion ? (
    <Dialog
      open={reportDialogOpen}
      onOpenChange={(next) => {
        if (reportBusy) return;
        setReportDialogOpen(next);
      }}
      title="举报作品风险"
      description="举报将精确关联打开弹窗时锁定的目标版本快照，仅治理团队可见，不会向被举报方公开你的身份。"
      footer={
        reportReceipt ? (
          <Button variant="primary" onClick={() => setReportDialogOpen(false)}>
            关闭
          </Button>
        ) : (
          <>
            <Button
              variant="secondary"
              disabled={reportBusy}
              onClick={() => setReportDialogOpen(false)}
            >
              取消
            </Button>
            <Button
              variant="primary"
              loading={reportBusy}
              loadingLabel="正在提交…"
              onClick={() => void handleSubmitWorkReport()}
            >
              提交举报
            </Button>
          </>
        )
      }
    >
      {reportReceipt ? (
        <div className="space-y-3 text-[14px] text-[var(--text)]">
          <div className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--op-border)] bg-[var(--op-bg)] p-3.5 text-[var(--op-text)]">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div className="space-y-1">
              <div className="font-semibold">
                {reportReceipt.duplicate ? "你已举报过该版本" : "举报已提交"}
              </div>
              <p className="m-0 text-[13px] leading-5">
                举报对象：{reportReceipt.versionLabel} 版本
              </p>
              <p className="of-num m-0 text-[13px] leading-5 font-medium">
                回执号：案件 #{reportReceipt.caseId}
              </p>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                {reportReceipt.duplicate
                  ? "系统已关联同一未结案件，无需重复提交，治理团队将继续跟进处理。"
                  : "感谢协助维护社区安全，版主或管理员将尽快核查该版本。"}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3.5">
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[13px] text-[var(--text)]">
            <div className="font-medium">
              举报对象：{reportTargetVersion.label} 版本（ID #{reportTargetVersion.id}）
            </div>
            {workTitle ? (
              <div className="mt-0.5 text-[12px] text-[var(--muted)] [overflow-wrap:anywhere]">
                所属作品：{workTitle}
              </div>
            ) : null}
          </div>

          <Field label="举报原因" required id={`work-report-reason-${reportTargetVersion.id}`}>
            {(controlProps) => (
              <Select
                {...controlProps}
                value={reportReason}
                disabled={reportBusy}
                onChange={(e) => setReportReason(e.target.value as WorkReportReason)}
              >
                <option value="sensitive">安全风险 / 恶意诱导 / 违规内容</option>
                <option value="copyright">抄袭 / 侵权 / 盗用作品</option>
                <option value="spam">垃圾广告 / 虚假宣传</option>
                <option value="harassment">人身攻击 / 骚扰</option>
                <option value="off_topic">与作品描述严重不符</option>
                <option value="cheating">作弊 / 刷数据 / 诱导裂变</option>
                <option value="other">其他风险原因</option>
              </Select>
            )}
          </Field>

          <Field
            label="补充说明（可选）"
            hint="最多 500 字，建议说明具体复现步骤或风险位置"
            id={`work-report-detail-${reportTargetVersion.id}`}
          >
            {(controlProps) => (
              <Textarea
                {...controlProps}
                rows={3}
                maxLength={500}
                disabled={reportBusy}
                value={reportDetail}
                onChange={(e) => setReportDetail(e.target.value)}
                placeholder="请描述你在该版本中发现的风险线索、异常跳转或违规内容…"
              />
            )}
          </Field>

          {reportError ? (
            <p role="alert" className="m-0 text-[12.5px] text-[var(--danger)]">
              {reportError}
            </p>
          ) : null}
        </div>
      )}
    </Dialog>
  ) : null;

  if (!activeVersion) {
    if (versionResolution.status === "unavailable") {
      return (
        <section
          aria-label="作品体验与版本说明"
          data-testid="work-detail-panel"
          data-version-resolution="unavailable"
          className={cn("of-panel space-y-3 p-4 sm:p-5", className)}
        >
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-4 text-[13px] leading-6 text-[var(--warn-text)] sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <div className="font-semibold">所请求的历史版本当前不可用</div>
                <p className="m-0 [overflow-wrap:anywhere]">
                  链接指定的版本「{versionResolution.raw}」
                  {versionResolution.reason === "invalid_id"
                    ? "格式无效。"
                    : "不存在、尚未公开或当前账号无权查看。"}
                  为避免误操作，已禁用版本启动、复测与举报按钮；下方讨论区仍可正常浏览。
                </p>
              </div>
            </div>
            {fallbackCurrentVersion ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                touch
                onClick={() => handleVersionSwitch(fallbackCurrentVersion)}
                className="shrink-0"
              >
                切换到当前最新版本（{fallbackCurrentVersion.label}）
              </Button>
            ) : null}
          </div>
          {reportDialogNode}
        </section>
      );
    }

    if (versionResolution.status === "ambiguous") {
      return (
        <section
          aria-label="作品体验与版本说明"
          data-testid="work-detail-panel"
          data-version-resolution="ambiguous"
          className={cn("of-panel space-y-3 p-4 sm:p-5", className)}
        >
          <div
            role="alert"
            className="space-y-3 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-4 text-[13px] leading-6 text-[var(--warn-text)]"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <div className="font-semibold">链接中的版本参数存在歧义，请手动选择</div>
                <p className="m-0 [overflow-wrap:anywhere]">
                  旧链接参数「{versionResolution.raw}」同时匹配了多个可见版本（可能是纯数字版本标签与另一版本的数字 ID 相同）。为防止误对错误版本执行操作，已暂缓加载运行与举报入口；下方讨论区仍可正常浏览。
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {versionResolution.candidates.map((cand) => (
                <Button
                  key={cand.id}
                  type="button"
                  variant="secondary"
                  size="sm"
                  touch
                  onClick={() => handleVersionSwitch(cand)}
                >
                  <span className="of-num">
                    {cand.label}（ID #{cand.id}
                    {cand.id === work.currentVersionId ? " · 当前" : ""}
                    {cand.revokedAt ? " · 已撤销" : cand.reviewState !== "approved" ? " · 非公开" : ""}
                    ）
                  </span>
                </Button>
              ))}
            </div>
          </div>
          {reportDialogNode}
        </section>
      );
    }

    return reportDialogNode;
  }

  const workRecords = recordsByWork[work.id] ?? [];
  const versionIsApproved =
    activeVersion.reviewState === "approved" && !activeVersion.revokedAt;
  const moduleDisabled = Boolean(work.moduleControl?.disabled);
  const isExternalWeb = activeVersion.delivery === "external_web";
  const serverAllowsRun = work.allowedActions?.canRun !== false;
  const baseRunnableEligible = isExternalWeb
    ? work.displayStatus === "published" && versionIsApproved && !moduleDisabled
    : workRuntimeEnabled &&
      work.displayStatus === "published" &&
      versionIsApproved &&
      !moduleDisabled &&
      serverAllowsRun;
  const workIsRunnable = baseRunnableEligible && !runtimeHaltedReason;
  const isLaunched =
    launchedVersionId === activeVersion.id && workIsRunnable && !suspendedForResume;

  const canLaunchInteractive =
    workIsRunnable &&
    (activeVersion.delivery === "interactive_demo" ||
      ((activeVersion.delivery === "local_module" || activeVersion.delivery === "rule_demo") &&
        Boolean(activeVersion.moduleKey)));

  // 严格仅当服务端返回已过审派生 coverUrl 且已签发 mediaScanBadge 时才挂检测绿标
  const hasApprovedMedia = Boolean(
    activeVersion.coverAssetId &&
      DECIMAL_ID_RE.test(activeVersion.coverAssetId) &&
      (activeVersion.coverUrl === undefined || Boolean(activeVersion.coverUrl)) &&
      (work.badges === undefined || Boolean(work.badges.mediaScanBadge)),
  );
  const effectiveCoverSrc =
    activeVersion.coverUrl ||
    (activeVersion.coverAssetId
      ? `/api/work-media/${encodeURIComponent(activeVersion.coverAssetId)}`
      : null);

  // 离站严格绑定版本 externalJumpRef，禁止回退通用 /jump?to=
  const externalGuardAllowed =
    activeVersion.externalGuard?.allowed !== false &&
    work.allowedActions?.canOpenExternal !== false;
  const externalReputationFlagged = activeVersion.externalReputationStatus === "flagged";
  const externalJumpHref =
    externalGuardAllowed && !externalReputationFlagged
      ? buildVersionBoundJumpHref(activeVersion.externalJumpRef)
      : null;
  const externalHost = getSafeExternalHost(activeVersion);

  const canAuthorCreateVersion = Boolean(work.allowedActions?.canCreateVersion);
  const canAuthorSubmitDraft =
    Boolean(work.allowedActions?.canSubmitVersion) && activeVersion.reviewState === "draft";

  const verifyAndLaunchVersion = async (targetVersionId: string): Promise<boolean> => {
    cancelPendingLaunchCheck();
    const seq = runtimeCheckSeqRef.current;
    const controller = new AbortController();
    launchAbortRef.current = controller;
    let settled = false;
    setCheckingRuntime(true);
    setRuntimeHaltedReason(null);
    const pollUrl =
      runtimeStatusUrl ||
      `/api/work-versions/${encodeURIComponent(targetVersionId)}/runtime-status`;

    const result = await new Promise<
      { ok: true } | { ok: false; kind: "denied" | "network"; reason: string }
    >((resolve) => {
      const timeoutTimer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        controller.abort();
        resolve({
          ok: false,
          kind: "network",
          reason: "运行许可校验超时（超过 8 秒未响应），为确保安全已暂停启动，请稍后重试。",
        });
      }, DEFAULT_RUNTIME_REQUEST_TIMEOUT_MS);

      void fetchRuntimeAllowanceWithSignal(pollUrl, controller.signal).then(
        (res) => {
          window.clearTimeout(timeoutTimer);
          if (settled) return;
          settled = true;
          resolve(res);
        },
        () => {
          window.clearTimeout(timeoutTimer);
          if (settled) return;
          settled = true;
          resolve({
            ok: false,
            kind: "network",
            reason: "无法连接运行许可校验服务，为确保安全已暂停启动，请检查网络后重试。",
          });
        },
      );
    });

    if (launchAbortRef.current === controller) {
      launchAbortRef.current = null;
    }
    if (seq !== runtimeCheckSeqRef.current) return false;
    setCheckingRuntime(false);

    if (!result.ok) {
      setLaunchedVersionId(null);
      setSuspendedForResume(false);
      setRuntimeHaltedReason(result.reason);
      return false;
    }

    setRuntimeHaltedReason(null);
    setLaunchedVersionId(targetVersionId);
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      setSuspendedForResume(true);
    } else {
      setSuspendedForResume(false);
    }
    return true;
  };

  const handleRecordExperience = (
    payload: Omit<CommentExperienceInput, "versionId">,
  ) => {
    const fullInput = {
      ...payload,
      versionId: activeVersion.id,
    } as CommentExperienceInput;

    const snapshot: ExperienceSnapshot = {
      id: `exp_${nowMs()}_${Math.random().toString(36).slice(2, 7)}`,
      workId: work.id,
      versionId: activeVersion.id,
      versionLabel: activeVersion.label,
      input: fullInput,
      summaryText: formatExperienceSummary(fullInput),
      createdAtLabel: new Date().toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    };

    setRecordsByWork((prev) => {
      const existing = prev[work.id] ?? [];
      return {
        ...prev,
        [work.id]: [snapshot, ...existing].slice(0, MAX_LOCAL_RECORDS),
      };
    });
  };

  const handleClearRecords = () => {
    setRecordsByWork((prev) => ({
      ...prev,
      [work.id]: [],
    }));
    setRestoreNotice(null);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("openforum:clear-experience", {
          detail: { topicId: work.topicId, workId: work.id },
        }),
      );
    }
  };

  const handleCite = (record: ExperienceSnapshot) => {
    // 抛出冻结副本，防止新一局覆盖待发送引用
    const frozenValues = { ...record.input.values };
    const frozenInput = {
      ...record.input,
      values: frozenValues,
    } as CommentExperienceInput;
    const frozenSnapshot: ExperienceSnapshot = Object.freeze({
      ...record,
      input: Object.freeze(frozenInput),
    });
    if (onCiteExperience) {
      onCiteExperience(frozenSnapshot);
      return;
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("openforum:cite-experience", {
          detail: { topicId: work.topicId, snapshot: frozenSnapshot },
        }),
      );
      const editor = document.getElementById("reply-editor");
      if (editor) {
        editor.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  };

  const handleRestore = async (record: ExperienceSnapshot) => {
    if (launchedVersionId !== activeVersion.id) {
      const allowed = await verifyAndLaunchVersion(activeVersion.id);
      if (!allowed) return;
    }
    if (record.input.kind === "wave") {
      restoreNonceRef.current += 1;
      setWaveRestore({
        nonce: restoreNonceRef.current,
        frequency: record.input.values.frequency,
        phaseDegrees: record.input.values.phaseDegrees,
      });
      setRestoreNotice(
        `已准备还原至频率 ${record.input.values.frequency} · 相位 ${record.input.values.phaseDegrees}°`,
      );
    } else if (record.input.kind === "palette") {
      restoreNonceRef.current += 1;
      setPaletteRestore({
        nonce: restoreNonceRef.current,
        hue: record.input.values.hue,
        spread: record.input.values.spread,
        lum: record.input.values.lum,
      });
      setRestoreNotice(
        `已准备还原至色相 ${record.input.values.hue}° · 跨度 ${record.input.values.spread}° · 亮度 ${record.input.values.lum}%`,
      );
    }
  };

  const handleReportButtonClick = () => {
    if (onReportRisk) {
      onReportRisk();
      return;
    }
    const frozenTarget = { id: activeVersion.id, label: activeVersion.label };
    const returnTo = `${buildWorkVersionHref(work.topicId, { versionId: frozenTarget.id })}&reportWork=1`;
    if (!resolvedAuthenticated) {
      router.push(`/login?returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    setReportTargetVersion(frozenTarget);
    setReportError(null);
    setReportReceipt(null);
    setReportDialogOpen(true);
  };

  const handleSubmitActiveDraft = async () => {
    if (submitDraftBusy) return;
    if (!submitRightsConfirmed) {
      push({
        tone: "danger",
        title: "请先确认提交声明",
        description: "提交审核前须勾选确认内容归属与说明合规。",
      });
      return;
    }
    setSubmitDraftBusy(true);
    const res = await apiRequest<{ id: string; reviewState?: string; version?: number }>(
      `/api/work-versions/${encodeURIComponent(activeVersion.id)}/submit`,
      {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("wver_sub_detail"),
        body: {
          ...(typeof activeVersion.version === "number" ? { version: activeVersion.version } : {}),
          rightsConfirmed: true,
        },
      },
    );
    setSubmitDraftBusy(false);
    if (!res.ok) {
      push({ tone: "danger", title: "提交审核失败", description: res.message });
      return;
    }
    setSubmitDraftOpen(false);
    setSubmitRightsConfirmed(false);
    push({
      tone: "success",
      title: `版本 ${activeVersion.label} 已提交审核`,
      description: "版本快照已锁定，审核员将按流程核查。",
    });
    router.refresh();
  };

  const renderInteractiveModule = () => {
    if (activeVersion.delivery === "interactive_demo") {
      if (!isInteractiveDemoManifest(activeVersion.manifest)) {
        return (
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4 text-[13px] text-[var(--muted)]">
            当前版本的步骤配置暂不可用，请阅读文字说明或切换其他版本。
          </div>
        );
      }
      return (
        <LazyInteractiveDemoRunner
          manifest={activeVersion.manifest}
          versionId={activeVersion.id}
          versionLabel={activeVersion.label}
          onRecordExperience={handleRecordExperience}
        />
      );
    }

    if (activeVersion.moduleKey === "paper-wing") {
      return (
        <LazyPaperWingGame
          manifest={activeVersion.manifest as PaperWingManifestProps}
          versionId={activeVersion.id}
          versionLabel={activeVersion.label}
          onRecordExperience={handleRecordExperience}
        />
      );
    }

    if (activeVersion.moduleKey === "tide-lab") {
      return (
        <LazyTideLabSim
          manifest={activeVersion.manifest as TideLabManifestProps}
          versionId={activeVersion.id}
          versionLabel={activeVersion.label}
          restoreRequest={waveRestore}
          onRecordExperience={handleRecordExperience}
        />
      );
    }

    if (activeVersion.moduleKey === "note-pick") {
      return (
        <LazyNotePickAgent
          versionId={activeVersion.id}
          versionLabel={activeVersion.label}
          onRecordExperience={handleRecordExperience}
        />
      );
    }

    if (activeVersion.moduleKey === "color-keep") {
      return (
        <LazyColorKeepTool
          manifest={activeVersion.manifest as ColorKeepManifestProps}
          versionId={activeVersion.id}
          versionLabel={activeVersion.label}
          restoreRequest={paletteRestore}
          onRecordExperience={handleRecordExperience}
        />
      );
    }

    return null;
  };

  const currentExpectedKind = expectedInputKindForVersion(activeVersion);

  return (
    <section
      aria-label="作品体验与版本说明"
      data-testid="work-detail-panel"
      data-version-resolution={versionResolution.status}
      data-active-version-id={activeVersion.id}
      data-active-version-label={activeVersion.label}
      className={cn("of-panel space-y-4 p-4 sm:p-5", className)}
    >
      {/* 头部：类型、准确范围标识、版本切换、作者版本操作、举报风险 */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="accent">{WORK_KIND_LABELS[work.kind]}</Badge>
            <Badge tone="link">{WORK_DELIVERY_LABELS[activeVersion.delivery]}</Badge>
            {activeVersion.moduleKey ? (
              <Badge tone="neutral">{MODULE_KEY_LABELS[activeVersion.moduleKey]}</Badge>
            ) : null}
            {hasApprovedMedia ? (
              <Badge tone="good">图片检测未发现已知威胁</Badge>
            ) : null}
            {activeVersion.delivery === "external_web" ? (
              <>
                <Badge tone="warn">外部网站 · 离开本站，目标内容可能变化</Badge>
                {externalReputationFlagged ? (
                  <Badge tone="danger">外部信誉检测存在风险，已暂停入口</Badge>
                ) : activeVersion.externalReputationStatus === "clean" ? (
                  <Badge tone="good">已完成外部信誉检测</Badge>
                ) : (
                  <Badge tone="neutral">未进行外部信誉检测</Badge>
                )}
              </>
            ) : null}
          </div>
          <p className="m-0 text-[15px] font-medium leading-6 text-[var(--text)]">
            {activeVersion.tagline}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {work.versions.length > 1 ? (
            <div className="flex items-center gap-1.5">
              <label htmlFor={`work-ver-${work.id}`} className="text-[12px] text-[var(--muted)]">
                版本
              </label>
              <select
                id={`work-ver-${work.id}`}
                value={activeVersion.id}
                onChange={(e) => {
                  const found = work.versions.find((v) => v.id === e.target.value);
                  if (found) handleVersionSwitch(found);
                }}
                className="of-num h-9 rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--text)]"
              >
                {work.versions.map((ver) => (
                  <option key={ver.id} value={ver.id}>
                    {ver.label}
                    {ver.id === work.currentVersionId ? "（当前）" : ""}
                    {ver.revokedAt ? "（已撤销）" : ver.reviewState !== "approved" ? "（非公开）" : ""}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <Badge tone="neutral" className="of-num">
              {activeVersion.label}
            </Badge>
          )}

          {canAuthorSubmitDraft ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              touch
              onClick={() => {
                setSubmitRightsConfirmed(false);
                setSubmitDraftOpen(true);
              }}
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>提交审核</span>
            </Button>
          ) : null}

          {canAuthorCreateVersion ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              touch
              onClick={() => setVersionDialogOpen(true)}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{activeVersion.reviewState === "rejected" ? "修订重提" : "新建版本"}</span>
            </Button>
          ) : null}

          <Button
            type="button"
            variant="ghost"
            size="sm"
            touch
            onClick={handleReportButtonClick}
          >
            <Flag className="h-3.5 w-3.5" aria-hidden="true" />
            <span>举报风险</span>
          </Button>
        </div>
      </div>

      {/* 已提审锁定提示或举报回执条 */}
      {activeVersion.reviewState === "submitted" && canAuthorCreateVersion ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] leading-5 text-[var(--muted)]"
        >
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            当前所选版本（{activeVersion.label}）正处于待审状态，快照已锁定不可原地编辑；如需修改请点击「新建版本」。
          </span>
        </div>
      ) : null}

      {reportReceipt && !reportDialogOpen ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--op-border)] bg-[var(--op-bg)] px-3.5 py-2 text-[12.5px] text-[var(--op-text)]"
        >
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {reportReceipt.duplicate
                ? `你已举报过 ${reportReceipt.versionLabel} 版本，我们将继续跟进`
                : `已提交 ${reportReceipt.versionLabel} 版本风险举报`}
              （<strong className="of-num">案件 #{reportReceipt.caseId}</strong>）
            </span>
          </span>
          <button
            type="button"
            onClick={() => setReportReceipt(null)}
            className="text-[12px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
          >
            知道了
          </button>
        </div>
      ) : null}

      {/* 体验区：严格封面先行 + 点击前 fail-closed 许可校验 + 切回前台前重新校验 */}
      {!workRuntimeEnabled && !isExternalWeb ? (
        <div
          role="note"
          className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3.5 text-[13px] leading-6 text-[var(--warn-text)]"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>站内体验运行已全局暂停，下方作品说明与社区讨论仍可正常浏览。</span>
        </div>
      ) : !baseRunnableEligible || runtimeHaltedReason ? (
        <div
          role="note"
          className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3.5 text-[13px] leading-6 text-[var(--warn-text)] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {runtimeHaltedReason
                ? runtimeHaltedReason
                : moduleDisabled
                  ? `该受控模块当前已停用${work.moduleControl?.reason ? `：${work.moduleControl.reason}` : ""}，下方讨论仍保持可读。`
                  : activeVersion.revokedAt
                    ? `该版本（${activeVersion.label}）已被撤销运行入口${activeVersion.revokedReason ? `：${activeVersion.revokedReason}` : ""}。文字记录与历史讨论保持可读。`
                    : work.displayStatus === "paused" || work.displayStatus === "disabled"
                      ? `该作品运行入口当前已暂停${work.disabledReason ? `：${work.disabledReason}` : ""}，讨论区保持正常开放。`
                      : `该版本（${activeVersion.label}）尚未通过公开运行审核，当前仅展示文字信息。`}
            </span>
          </div>
          {runtimeHaltedReason && baseRunnableEligible ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              touch
              loading={checkingRuntime}
              loadingLabel="正在校验…"
              onClick={() => void verifyAndLaunchVersion(activeVersion.id)}
              className="shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>重新校验并恢复</span>
            </Button>
          ) : null}
        </div>
      ) : activeVersion.delivery === "external_web" ? (
        <div className="space-y-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4">
          <div className="space-y-1 text-[13px] leading-6 text-[var(--text)]">
            <p className="m-0 font-medium">
              外部网站 · 离开本站，目标内容可能变化
            </p>
            <p className="m-0 text-[var(--muted)]">
              目标域名：<span className="font-mono text-[var(--text)]">{externalHost || "未提供"}</span>
              {activeVersion.externalRequiresLogin ? " · 需登录目标站点账号" : ""}
              {activeVersion.externalVerifiedAt
                ? ` · 最近核验：${formatShortDate(activeVersion.externalVerifiedAt)}`
                : " · 尚未核验"}
            </p>
            {externalReputationFlagged ? (
              <p className="m-0 text-[12px] text-[var(--danger)]">
                安全提示：该外部域名存在信誉风险，入口已暂停访问。
              </p>
            ) : activeVersion.externalGuard && !activeVersion.externalGuard.allowed ? (
              <p className="m-0 text-[12px] text-[var(--danger)]">
                安全提示：{activeVersion.externalGuard.reason || "该外部链接未通过复核或已停用，入口已暂停。"}
              </p>
            ) : activeVersion.externalReputationStatus !== "clean" ? (
              <p className="m-0 text-[12px] text-[var(--muted)]">
                状态说明：未进行外部信誉检测，请自行判断访问风险。
              </p>
            ) : null}
          </div>
          {externalJumpHref ? (
            <Link
              href={externalJumpHref}
              rel="noopener noreferrer nofollow"
              className="of-press inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-control)] bg-[var(--accent)] px-4 text-[14px] font-medium text-[var(--on)]"
            >
              <span>前往作者网站</span>
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </Link>
          ) : (
            <p className="m-0 text-[13px] text-[var(--muted)]">
              外部入口当前暂不可用，请刷新重试或查看停用说明。
            </p>
          )}
        </div>
      ) : canLaunchInteractive ? (
        suspendedForResume && launchedVersionId === activeVersion.id ? (
          <div
            role="status"
            aria-live="polite"
            className="of-panel px-4 py-6 text-center text-[13px] text-[var(--muted)]"
          >
            正在重新校验运行许可，确认有效后恢复体验模块…
          </div>
        ) : isLaunched ? (
          renderInteractiveModule()
        ) : (
          <div className="flex flex-col gap-4 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              {hasApprovedMedia && effectiveCoverSrc && !coverFailed ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={effectiveCoverSrc}
                  alt={activeVersion.coverAlt || `${activeVersion.label} 作品封面`}
                  onError={() => setCoverFailedId(activeVersion.id)}
                  className="h-20 w-28 shrink-0 rounded-[var(--radius-control)] border border-[var(--border)] object-cover"
                />
              ) : null}
              <div className="min-w-0 space-y-1">
                <p className="m-0 text-[14px] font-semibold text-[var(--text)]">
                  {WORK_DELIVERY_LABELS[activeVersion.delivery]}
                  {activeVersion.moduleKey ? ` · ${MODULE_KEY_LABELS[activeVersion.moduleKey]}` : ""}
                </p>
                <p className="m-0 text-[13px] leading-5 text-[var(--muted)]">
                  为节省首屏带宽，体验模块不会在进入页面时自动加载或运行。点击「启动体验」核验运行许可后按需载入。
                </p>
              </div>
            </div>
            <Button
              variant="primary"
              touch
              loading={checkingRuntime}
              loadingLabel="正在校验许可…"
              disabled={checkingRuntime}
              onClick={() => void verifyAndLaunchVersion(activeVersion.id)}
              className="shrink-0 sm:min-w-[128px]"
            >
              <Play className="h-4 w-4" aria-hidden="true" />
              <span>启动体验</span>
            </Button>
          </div>
        )
      ) : (
        <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4 text-[13px] leading-6 text-[var(--muted)]">
          {activeVersion.delivery === "prerecorded"
            ? "此版本为预录示例，仅展示静态说明与已审材料。"
            : "此版本为纯文字介绍，暂未提供站内互动入口。"}
        </div>
      )}

      <noscript>
        <p className="m-0 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] text-[var(--muted)]">
          当前未启用 JavaScript，互动模块暂无法运行，但作品说明、版本记录与讨论内容仍可正常阅读。
        </p>
      </noscript>

      {/* 版本说明 / 想听的反馈 / 隐私与运行说明 */}
      <div className="grid gap-3 border-t border-[var(--border)] pt-3 sm:grid-cols-2">
        {activeVersion.ask ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--op-border)] bg-[var(--op-bg)]/60 p-3">
            <div className="text-[12px] font-semibold text-[var(--op-text)]">想听的反馈</div>
            <p className="mt-1 mb-0 text-[13px] leading-5 text-[var(--text)]">
              {activeVersion.ask}
            </p>
          </div>
        ) : null}
        {activeVersion.changeNote ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3">
            <div className="text-[12px] font-semibold text-[var(--text)]">
              {activeVersion.label} 改动说明
              {formatShortDate(activeVersion.publishedAt) ? (
                <span className="of-num ml-2 font-normal text-[var(--muted)]">
                  {formatShortDate(activeVersion.publishedAt)}
                </span>
              ) : null}
            </div>
            <p className="mt-1 mb-0 text-[13px] leading-5 text-[var(--muted)]">
              {activeVersion.changeNote}
            </p>
          </div>
        ) : null}
        {activeVersion.privacyNote ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3">
            <div className="text-[12px] font-semibold text-[var(--text)]">隐私与数据去向</div>
            <p className="mt-1 mb-0 text-[13px] leading-5 text-[var(--muted)]">
              {activeVersion.privacyNote}
            </p>
          </div>
        ) : null}
        {activeVersion.runtimeNote ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3">
            <div className="text-[12px] font-semibold text-[var(--text)]">运行条件说明</div>
            <p className="mt-1 mb-0 text-[13px] leading-5 text-[var(--muted)]">
              {activeVersion.runtimeNote}
            </p>
          </div>
        ) : null}
      </div>

      {/* 标签页内存态最近 3 次体验记录（绝不写入 localStorage / URL / 统计） */}
      {workRecords.length > 0 ? (
        <div className="space-y-2 border-t border-[var(--border)] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-semibold text-[var(--text)]">
                本次标签页体验记录（最多 {MAX_LOCAL_RECORDS} 条）
              </span>
              <Badge tone="neutral">仅内存保存 · 刷新即清空</Badge>
            </div>
            <Button
              variant="ghost"
              size="sm"
              touch
              onClick={handleClearRecords}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>清空记录</span>
            </Button>
          </div>

          <ul className="m-0 list-none space-y-2 p-0">
            {workRecords.map((rec) => {
              const compatibleForRestore =
                workIsRunnable &&
                rec.input.kind === currentExpectedKind &&
                (rec.input.kind === "wave" || rec.input.kind === "palette");
              return (
                <li
                  key={rec.id}
                  className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-0.5 text-[13px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="neutral">{rec.versionLabel}</Badge>
                      <Badge tone="neutral">用户自报</Badge>
                      <span className="of-num text-[12px] text-[var(--muted)]">
                        {rec.createdAtLabel}
                      </span>
                    </div>
                    <p className="of-num m-0 break-words text-[var(--text)]">{rec.summaryText}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {compatibleForRestore ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        touch
                        disabled={checkingRuntime}
                        onClick={() => void handleRestore(rec)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>还原参数</span>
                      </Button>
                    ) : null}
                    <Button
                      variant="primary"
                      size="sm"
                      touch
                      onClick={() => handleCite(rec)}
                    >
                      引用到回复
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>

          {restoreNotice ? (
            <p role="status" aria-live="polite" className="m-0 text-[12px] text-[var(--good)]">
              {restoreNotice}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* 作品版本风险举报弹窗（打开时冻结目标版本 ID 与标签） */}
      {reportDialogNode}

      {/* 作者新建版本 / 修订重提弹窗 */}
      {canAuthorCreateVersion ? (
        <WorkVersionDialog
          open={versionDialogOpen}
          onOpenChange={setVersionDialogOpen}
          workId={work.id}
          workKind={work.kind}
          workTitle={workTitle || activeVersion.tagline || "当前作品"}
          baseVersion={activeVersion}
          existingLabels={work.versions.map((v) => v.label)}
          adoptedFeedbacks={adoptedFeedbacks}
          rejectionReason={
            activeVersion.reviewState === "rejected" ? activeVersion.reviewReason : null
          }
          imageUploadEnabled={workImageUploadEnabled}
          mode={activeVersion.reviewState === "rejected" ? "revise_rejected" : "create"}
        />
      ) : null}

      {/* 作者提交当前草稿版本审核弹窗 */}
      {canAuthorSubmitDraft ? (
        <Dialog
          open={submitDraftOpen}
          onOpenChange={(next) => {
            if (submitDraftBusy) return;
            setSubmitDraftOpen(next);
          }}
          title={`提交 ${activeVersion.label} 版本审核`}
          description="提交后该版本快照将锁定为待审状态，审核通过后才会替换作品公开版本。"
          footer={
            <>
              <Button
                variant="secondary"
                disabled={submitDraftBusy}
                onClick={() => setSubmitDraftOpen(false)}
              >
                取消
              </Button>
              <Button
                variant="primary"
                loading={submitDraftBusy}
                loadingLabel="正在提交…"
                disabled={!submitRightsConfirmed}
                onClick={() => void handleSubmitActiveDraft()}
              >
                确认提交审核
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-[13px] text-[var(--text)]">
            <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3 space-y-1">
              <div className="font-medium">
                {workTitle || activeVersion.tagline} · {activeVersion.label}
              </div>
              <div className="text-[var(--muted)]">
                体验方式：{WORK_DELIVERY_LABELS[activeVersion.delivery]}
                {activeVersion.moduleKey ? `（${MODULE_KEY_LABELS[activeVersion.moduleKey]}）` : ""}
              </div>
            </div>
            <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 leading-5">
              <input
                type="checkbox"
                checked={submitRightsConfirmed}
                disabled={submitDraftBusy}
                onChange={(e) => setSubmitRightsConfirmed(e.target.checked)}
                className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
              />
              <span>
                我确认有权展示本版本介绍、图片素材与外部链接，并已如实说明数据去向与运行限制。
              </span>
            </label>
          </div>
        </Dialog>
      ) : null}
    </section>
  );
}
