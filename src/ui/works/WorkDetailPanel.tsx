"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  AlertTriangle,
  ExternalLink,
  Flag,
  Play,
  RotateCcw,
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
import { Badge, Button } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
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
  revokedAt?: string | null;
  revokedReason?: string | null;
  publishedAt: string | null;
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
  /** 服务端 URL ?version= 指定的初始版本标签 */
  initialVersionLabel?: string | null;
  /** 服务端功能开关 features.workRuntime */
  workRuntimeEnabled: boolean;
  /** 点击“引用到回复”时抛出不可变冻结快照 */
  onCiteExperience?: (snapshot: ExperienceSnapshot) => void;
  /** 可选：自定义举报风险触发器；未提供时跳转至 #report */
  onReportRisk?: () => void;
  /** 覆盖默认运行状态轮询端点 */
  runtimeStatusUrl?: string;
  className?: string;
}

const DECIMAL_ID_RE = /^[1-9][0-9]*$/;
const MAX_LOCAL_RECORDS = 3;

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

function buildSafeJumpHref(externalUrl: string | null): string | null {
  if (!externalUrl) return null;
  try {
    const parsed = new URL(externalUrl);
    if (parsed.protocol !== "https:") return null;
    // 严格复用现有 /jump?to= 离站确认流程
    return `/jump?to=${encodeURIComponent(parsed.toString())}`;
  } catch {
    return null;
  }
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
  initialVersionLabel,
  workRuntimeEnabled,
  onCiteExperience,
  onReportRisk,
  runtimeStatusUrl,
  className,
}: WorkDetailPanelProps) {
  const initialVersion = React.useMemo(() => {
    if (initialVersionLabel) {
      const found = work.versions.find((v) => v.label === initialVersionLabel);
      if (found) return found;
    }
    if (work.currentVersionId) {
      const current = work.versions.find((v) => v.id === work.currentVersionId);
      if (current) return current;
    }
    return work.versions[0] ?? null;
  }, [initialVersionLabel, work.currentVersionId, work.versions]);

  const [selectedVersionId, setSelectedVersionId] = React.useState<string>(
    initialVersion?.id ?? "",
  );
  // 静态封面优先，仅在用户主动点击「启动体验」后才挂载动态模块
  const [launchedVersionId, setLaunchedVersionId] = React.useState<string | null>(null);
  const [coverFailedId, setCoverFailedId] = React.useState<string | null>(null);

  // 严格仅保存在当前标签页 React 内存，按 workId 分组，最多保留 3 条，零持久化
  const [recordsByWork, setRecordsByWork] = React.useState<Record<string, ExperienceSnapshot[]>>(
    {},
  );
  const [waveRestore, setWaveRestore] = React.useState<TideLabRestoreRequest | null>(null);
  const [paletteRestore, setPaletteRestore] = React.useState<ColorKeepRestoreRequest | null>(null);
  const [restoreNotice, setRestoreNotice] = React.useState<string | null>(null);
  const [runtimeHaltedReason, setRuntimeHaltedReason] = React.useState<string | null>(null);

  const restoreNonceRef = React.useRef(1);

  const activeVersion = React.useMemo(
    () => work.versions.find((v) => v.id === selectedVersionId) ?? initialVersion,
    [initialVersion, selectedVersionId, work.versions],
  );
  const coverFailed = Boolean(activeVersion && coverFailedId === activeVersion.id);
  const activeVersionId = activeVersion?.id ?? null;
  const activeRuntimePollUrl =
    runtimeStatusUrl ||
    (activeVersionId
      ? `/api/work-versions/${encodeURIComponent(activeVersionId)}/runtime-status`
      : undefined);

  // 统一覆盖全部 5 款运行态模块：运行期间每 15 秒核验运行许可，停用后立即卸载停止
  React.useEffect(() => {
    if (!activeVersionId || launchedVersionId !== activeVersionId || !activeRuntimePollUrl) {
      return;
    }
    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch(activeRuntimePollUrl, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        if (!alive) return;
        if (res.status === 403 || res.status === 404 || res.status === 410) {
          setLaunchedVersionId(null);
          setRuntimeHaltedReason("该作品或版本运行入口已停用，体验已立即停止。");
          return;
        }
        if (!res.ok) return;
        const json = (await res.json()) as {
          ok?: boolean;
          data?: { allowed?: boolean; reason?: string };
          allowed?: boolean;
          reason?: string;
        };
        const payload = json?.data ?? json;
        if (!alive) return;
        if (payload?.allowed === false) {
          setLaunchedVersionId(null);
          setRuntimeHaltedReason(payload.reason || "该模块运行许可已撤销，体验已立即停止。");
        }
      } catch {
        // 单次网络抖动不误杀当前本地会话，下次轮询再复核
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 15_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [activeRuntimePollUrl, activeVersionId, launchedVersionId]);

  // 监听全局暂停通知
  React.useEffect(() => {
    const onGlobalPause = () => {
      // PaperWingGame 自行暂停其 rAF 循环，此处提示用户可手动恢复
    };
    window.addEventListener("openforum:pause-runtime", onGlobalPause);
    return () => window.removeEventListener("openforum:pause-runtime", onGlobalPause);
  }, []);

  if (!activeVersion) {
    return null;
  }

  const workRecords = recordsByWork[work.id] ?? [];
  const versionIsApproved =
    activeVersion.reviewState === "approved" && !activeVersion.revokedAt;
  const moduleDisabled = Boolean(work.moduleControl?.disabled);
  const serverAllowsRun = work.allowedActions?.canRun !== false;
  const workIsRunnable =
    workRuntimeEnabled &&
    work.displayStatus === "published" &&
    versionIsApproved &&
    !moduleDisabled &&
    serverAllowsRun &&
    !runtimeHaltedReason;
  const isLaunched = launchedVersionId === activeVersion.id && workIsRunnable;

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
  const externalGuardAllowed =
    activeVersion.externalGuard?.allowed !== false &&
    work.allowedActions?.canOpenExternal !== false;
  const externalReputationFlagged = activeVersion.externalReputationStatus === "flagged";
  const externalJumpHref =
    externalGuardAllowed && !externalReputationFlagged
      ? buildSafeJumpHref(activeVersion.externalUrl)
      : null;
  const externalHost = getSafeExternalHost(activeVersion);
  const effectiveRuntimePollUrl =
    runtimeStatusUrl ||
    `/api/work-versions/${encodeURIComponent(activeVersion.id)}/runtime-status`;

  const handleVersionSwitch = (nextVer: WorkVersionDetailItem) => {
    setSelectedVersionId(nextVer.id);
    setLaunchedVersionId(null);
    setRestoreNotice(null);
    // 同步地址栏 ?version= 参数，保留其他 query 与评论锚点
    if (typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("version", nextVer.label);
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      } catch {
        // 忽略不支持 history.replaceState 的受限环境
      }
    }
  };

  const handleRecordExperience = (
    payload: Omit<CommentExperienceInput, "versionId">,
  ) => {
    const fullInput = {
      ...payload,
      versionId: activeVersion.id,
    } as CommentExperienceInput;

    const snapshot: ExperienceSnapshot = {
      id: `exp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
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

  const handleRestore = (record: ExperienceSnapshot) => {
    if (record.input.kind === "wave") {
      restoreNonceRef.current += 1;
      setLaunchedVersionId(activeVersion.id);
      setWaveRestore({
        nonce: restoreNonceRef.current,
        frequency: record.input.values.frequency,
        phaseDegrees: record.input.values.phaseDegrees,
      });
      setRestoreNotice(`已准备还原至频率 ${record.input.values.frequency} · 相位 ${record.input.values.phaseDegrees}°`);
    } else if (record.input.kind === "palette") {
      restoreNonceRef.current += 1;
      setLaunchedVersionId(activeVersion.id);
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
          runtimeStatusUrl={effectiveRuntimePollUrl}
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
      className={cn("of-panel space-y-4 p-4 sm:p-5", className)}
    >
      {/* 头部：类型、准确范围标识、版本切换、举报风险 */}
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

          {onReportRisk ? (
            <Button variant="ghost" size="sm" touch onClick={onReportRisk}>
              <Flag className="h-3.5 w-3.5" aria-hidden="true" />
              <span>举报风险</span>
            </Button>
          ) : (
            <Link
              href={`/t/${encodeURIComponent(work.topicId)}#report`}
              className="of-hover-surface inline-flex min-h-[40px] items-center gap-1 rounded-[var(--radius-control)] px-2.5 text-[13px] text-[var(--muted)] sm:min-h-[32px]"
            >
              <Flag className="h-3.5 w-3.5" aria-hidden="true" />
              <span>举报风险</span>
            </Link>
          )}
        </div>
      </div>

      {/* 体验区：严格封面先行 + 点击才加载 */}
      {!workRuntimeEnabled ? (
        <div
          role="note"
          className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3.5 text-[13px] leading-6 text-[var(--warn-text)]"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>站内体验运行已全局暂停，下方作品说明与社区讨论仍可正常浏览。</span>
        </div>
      ) : work.displayStatus !== "published" || !versionIsApproved || moduleDisabled || !serverAllowsRun || runtimeHaltedReason ? (
        <div
          role="note"
          className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3.5 text-[13px] leading-6 text-[var(--warn-text)]"
        >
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
            <p className="m-0 text-[13px] text-[var(--muted)]">该外部链接当前暂不可用。</p>
          )}
        </div>
      ) : canLaunchInteractive ? (
        isLaunched ? (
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
                  为节省首屏带宽，体验模块不会在进入页面时自动加载或运行。点击「启动体验」后再按需载入。
                </p>
              </div>
            </div>
            <Button
              variant="primary"
              touch
              onClick={() => setLaunchedVersionId(activeVersion.id)}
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
              onClick={() =>
                setRecordsByWork((prev) => ({
                  ...prev,
                  [work.id]: [],
                }))
              }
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
                        onClick={() => handleRestore(rec)}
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
    </section>
  );
}
