"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Info, Lock, PenLine, Plus, RotateCcw, Send } from "lucide-react";
import type {
  ControlledModuleKey,
  WorkDelivery,
  WorkKind,
  WorkReviewState,
} from "@/contracts/works";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Badge, Button, buttonClasses, Dialog, EmptyState, ErrorState, useToast } from "@/ui/primitives";
import type { BadgeTone } from "@/ui/primitives";
import {
  WorkVersionDialog,
  type WorkVersionFeedbackOption,
} from "@/ui/works";

export interface MyWorkSummaryItem {
  workId: string;
  topicId: string;
  topicTitle: string;
  kind: WorkKind;
  displayStatus: string;
  hasPublishedVersion: boolean;
  featured: boolean;
  disabledReason: string | null;
  updatedAt: string;
  existingLabels: string[];
  adoptedFeedbacks: WorkVersionFeedbackOption[];
  latestVersion: {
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
    externalRequiresLogin: boolean;
    manifest: Record<string, unknown>;
    coverAssetId: string | null;
    coverAlt: string;
    mediaAssetIds: string[];
    reviewState: WorkReviewState;
    reviewReason: string | null;
    publishedAt: string | null;
    version: number;
  } | null;
  feedbackCounts: {
    adopted: number;
    planned: number;
    deferred: number;
  };
}

const KIND_LABELS: Record<string, string> = {
  tool: "工具",
  agent: "Agent",
  game: "游戏",
  simulator: "模拟器",
  miniprogram: "小程序",
  app: "应用",
};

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
  submitted: { label: "待审核", tone: "warn" },
  approved: { label: "已通过", tone: "good" },
  rejected: { label: "已驳回", tone: "danger" },
  paused: { label: "已暂停", tone: "warn" },
  revoked: { label: "已撤销", tone: "danger" },
};

const DISPLAY_STATUS_META: Record<string, { label: string; tone: BadgeTone }> = {
  draft: { label: "未发布", tone: "neutral" },
  published: { label: "已发布", tone: "good" },
  paused: { label: "已暂停", tone: "warn" },
  disabled: { label: "已停用", tone: "danger" },
  hidden: { label: "已隐藏", tone: "danger" },
};

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16);
  }
}

export function MyWorksClient({
  initialItems,
  worksEnabled,
  submissionsEnabled,
  imageUploadEnabled = false,
  loadError,
}: {
  initialItems: MyWorkSummaryItem[];
  worksEnabled: boolean;
  submissionsEnabled: boolean;
  imageUploadEnabled?: boolean;
  loadError: string | null;
}) {
  const router = useRouter();
  const { push } = useToast();
  const [items, setItems] = React.useState(initialItems);
  const [prevInitialItems, setPrevInitialItems] = React.useState(initialItems);
  const [submitTarget, setSubmitTarget] = React.useState<MyWorkSummaryItem | null>(null);
  const [rightsConfirmed, setRightsConfirmed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [versionDialogState, setVersionDialogState] = React.useState<{
    item: MyWorkSummaryItem;
    mode: "create" | "revise_rejected";
  } | null>(null);

  // 当服务端 router.refresh() 拉回最新列表时同步更新本地展示
  if (initialItems !== prevInitialItems) {
    setPrevInitialItems(initialItems);
    setItems(initialItems);
  }

  const canSubmitNew = worksEnabled && submissionsEnabled;

  const openSubmitDialog = (item: MyWorkSummaryItem) => {
    setSubmitTarget(item);
    setRightsConfirmed(false);
  };

  const handleConfirmSubmit = async () => {
    if (!submitTarget?.latestVersion || busy) return;
    if (!rightsConfirmed) {
      push({
        tone: "danger",
        title: "请先确认提交声明",
        description: "需勾选确认内容归属与合规声明后再提交审核。",
      });
      return;
    }
    setBusy(true);
    const versionId = submitTarget.latestVersion.id;
    const res = await apiRequest<{ reviewState?: WorkReviewState }>(
      `/api/work-versions/${encodeURIComponent(versionId)}/submit`,
      {
        method: "POST",
        body: {
          version: submitTarget.latestVersion.version,
          rightsConfirmed: true,
        },
        idempotencyKey: makeIdempotencyKey("work_submit"),
      },
    );
    setBusy(false);
    if (!res.ok) {
      push({ tone: "danger", title: "提交审核失败", description: res.message });
      return;
    }
    setItems((prev) =>
      prev.map((row) =>
        row.workId === submitTarget.workId && row.latestVersion
          ? {
              ...row,
              latestVersion: {
                ...row.latestVersion,
                reviewState: res.data?.reviewState ?? "submitted",
                reviewReason: null,
              },
            }
          : row,
      ),
    );
    setSubmitTarget(null);
    push({
      tone: "success",
      title: "已提交审核",
      description: "审核员将按文件检测与内容审核流程核查。",
    });
    router.refresh();
  };

  return (
    <div className="space-y-4">
      {!worksEnabled ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--soft)] px-4 py-3 text-[13px] leading-5 text-[var(--muted)]"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--muted)]" aria-hidden="true" />
          <span>
            互动作品模块当前已关闭，历史作品记录仍以只读方式保留，暂不支持提交新版本或公开发布。
          </span>
        </div>
      ) : !submissionsEnabled ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] leading-5 text-[var(--warn-text)]"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>站点当前已暂停会员提交新作品或新版本，已有已通过审核的作品不受影响。</span>
        </div>
      ) : null}

      {loadError ? (
        <div className="of-panel p-6">
          <ErrorState
            title="无法加载作品列表"
            reason={loadError}
            action={
              <Button variant="secondary" size="sm" onClick={() => router.refresh()}>
                刷新重试
              </Button>
            }
          />
        </div>
      ) : items.length === 0 ? (
        <div className="of-panel">
          <EmptyState
            title="还没有作品记录"
            description={
              canSubmitNew
                ? "发布主题时可附带受控模块演示、无代码互动步骤或经规范化检查的外部入口。"
                : "你当前没有历史互动作品记录，可前往「我的稿件」查看普通主题。"
            }
            action={
              canSubmitNew ? (
                <Link href="/new?type=work" className={buttonClasses({ variant: "primary" })}>
                  <PenLine className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                  <span>发布主题与作品</span>
                </Link>
              ) : (
                <Link href="/me/posts" className={buttonClasses({ variant: "secondary" })}>
                  前往我的稿件
                </Link>
              )
            }
          />
        </div>
      ) : (
        <div className="of-panel divide-y divide-[var(--border)] overflow-hidden">
          {items.map((item) => {
            const latest = item.latestVersion;
            const reviewMeta = latest
              ? REVIEW_STATE_META[latest.reviewState] ?? { label: latest.reviewState, tone: "neutral" as BadgeTone }
              : { label: "无版本", tone: "neutral" as BadgeTone };
            const displayMeta =
              DISPLAY_STATUS_META[item.displayStatus] ?? { label: item.displayStatus, tone: "neutral" as BadgeTone };
            const workAllowsMutate =
              canSubmitNew &&
              item.displayStatus !== "disabled" &&
              item.displayStatus !== "hidden";
            const canSubmitDraft = workAllowsMutate && latest && latest.reviewState === "draft";
            const isRejectedLatest = latest?.reviewState === "rejected";
            const isSubmittedLocked = latest?.reviewState === "submitted";

            return (
              <article
                key={item.workId}
                className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-5"
              >
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/t/${encodeURIComponent(item.topicId)}`}
                      className="text-[15px] font-medium leading-6 text-[var(--text)] of-hover-link [overflow-wrap:anywhere]"
                    >
                      {item.topicTitle}
                    </Link>
                    {latest ? <Badge tone="neutral">{latest.label}</Badge> : null}
                    <Badge tone="link">{KIND_LABELS[item.kind] ?? item.kind}</Badge>
                    <Badge tone={reviewMeta.tone}>审核：{reviewMeta.label}</Badge>
                    <Badge tone={displayMeta.tone}>展示：{displayMeta.label}</Badge>
                    {item.featured ? <Badge tone="accent">精选</Badge> : null}
                  </div>

                  {latest?.tagline ? (
                    <p className="m-0 text-[13px] leading-5 text-[var(--muted)] [overflow-wrap:anywhere]">
                      {latest.tagline}
                    </p>
                  ) : null}

                  <div className="of-num flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--muted)]">
                    <span>
                      形态：{latest ? DELIVERY_LABELS[latest.delivery] ?? latest.delivery : "—"}
                      {latest?.moduleKey ? `（${latest.moduleKey}）` : ""}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{item.hasPublishedVersion ? "已有公开版本" : "尚未公开"}</span>
                    <span aria-hidden="true">·</span>
                    <span>更新于 {formatDate(item.updatedAt)}</span>
                  </div>

                  <div className="of-num flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
                    <span className="text-[var(--good)]">已采纳 {item.feedbackCounts.adopted}</span>
                    <span className="text-[var(--link)]">计划中 {item.feedbackCounts.planned}</span>
                    <span className="text-[var(--muted)]">暂缓 {item.feedbackCounts.deferred}</span>
                  </div>

                  {isSubmittedLocked ? (
                    <div className="flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
                      <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>待审版本快照已锁定不可原地编辑，如需补充改动可创建新版本号。</span>
                    </div>
                  ) : null}

                  {latest?.reviewReason ? (
                    <div className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-[12px] leading-5 text-[var(--warn-text)] [overflow-wrap:anywhere]">
                      审核备注：{latest.reviewReason}
                    </div>
                  ) : null}

                  {item.disabledReason ? (
                    <div className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[12px] leading-5 text-[var(--danger)] [overflow-wrap:anywhere]">
                      停用说明：{item.disabledReason}
                    </div>
                  ) : null}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Link
                    href={`/t/${encodeURIComponent(item.topicId)}`}
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    <span>查看主题</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                  {workAllowsMutate ? (
                    isRejectedLatest ? (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={() =>
                          setVersionDialogState({ item, mode: "revise_rejected" })
                        }
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>修订重提</span>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          setVersionDialogState({ item, mode: "create" })
                        }
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>创建新版</span>
                      </Button>
                    )
                  ) : null}
                  {canSubmitDraft ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => openSubmitDialog(item)}
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>提交审核</span>
                    </Button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* 草稿提交审核确认弹窗 */}
      <Dialog
        open={Boolean(submitTarget)}
        onOpenChange={(next) => {
          if (!next && !busy) setSubmitTarget(null);
        }}
        title="提交作品版本审核"
        description="提交后该版本将锁定为待审快照，任何修改均需新建版本并重新经过审核。"
        cancelLabel="取消"
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setSubmitTarget(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={busy}
              loadingLabel="正在提交…"
              disabled={!rightsConfirmed}
              onClick={() => void handleConfirmSubmit()}
            >
              确认提交审核
            </Button>
          </>
        }
      >
        {submitTarget?.latestVersion ? (
          <div className="space-y-4 text-[14px] text-[var(--text)]">
            <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3 text-[13px] space-y-1">
              <div className="font-medium [overflow-wrap:anywhere]">{submitTarget.topicTitle}</div>
              <div className="text-[var(--muted)]">
                版本：{submitTarget.latestVersion.label} · 形态：
                {DELIVERY_LABELS[submitTarget.latestVersion.delivery] ?? submitTarget.latestVersion.delivery}
              </div>
            </div>
            <label className="flex cursor-pointer items-start gap-2.5 text-[13px] leading-5 text-[var(--text)]">
              <input
                type="checkbox"
                checked={rightsConfirmed}
                onChange={(e) => setRightsConfirmed(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[var(--accent)]"
              />
              <span>
                我确认所提交的内容、图片及外部链接均为本人拥有或已获授权，不含仿登录、诱导收款、索取密钥或未经核验的跳转二维码。
              </span>
            </label>
          </div>
        ) : null}
      </Dialog>

      {/* 创建新版本 / 修订重提弹窗 */}
      {versionDialogState ? (
        <WorkVersionDialog
          open={Boolean(versionDialogState)}
          onOpenChange={(next) => {
            if (!next) setVersionDialogState(null);
          }}
          workId={versionDialogState.item.workId}
          workKind={versionDialogState.item.kind}
          workTitle={versionDialogState.item.topicTitle}
          baseVersion={versionDialogState.item.latestVersion}
          existingLabels={versionDialogState.item.existingLabels}
          adoptedFeedbacks={versionDialogState.item.adoptedFeedbacks}
          rejectionReason={
            versionDialogState.mode === "revise_rejected"
              ? versionDialogState.item.latestVersion?.reviewReason
              : null
          }
          imageUploadEnabled={imageUploadEnabled}
          mode={versionDialogState.mode}
        />
      ) : null}
    </div>
  );
}
