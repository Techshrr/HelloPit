"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckSquare, Lock, Send } from "lucide-react";
import type {
  ControlledModuleKey,
  TopicWorkDraftInput,
  WorkDelivery,
  WorkKind,
  WorkReviewState,
} from "@/contracts/works";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Badge, Button, Dialog, useToast } from "@/ui/primitives";
import {
  WorkPublishSection,
  createDefaultWorkDraft,
  type WorkPublishDraftValue,
} from "./WorkPublishSection";

export interface WorkVersionFeedbackOption {
  id: string;
  commentId: string;
  authorState: "adopted" | "planned" | "deferred";
  authorNote?: string;
  excerpt: string;
  authorName?: string;
  floor?: number | null;
  originVersionLabel?: string | null;
}

export interface WorkVersionBaseInput {
  id?: string;
  label: string;
  tagline: string;
  changeNote?: string;
  ask?: string;
  privacyNote?: string;
  runtimeNote?: string;
  delivery: WorkDelivery;
  moduleKey?: ControlledModuleKey | null;
  externalUrl?: string | null;
  externalRequiresLogin?: boolean;
  manifest?: Record<string, unknown>;
  coverAssetId?: string | null;
  coverAlt?: string;
  mediaAssetIds?: string[];
  reviewState?: WorkReviewState;
  reviewReason?: string | null;
  version?: number;
}

export interface WorkVersionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workId: string;
  workKind: WorkKind;
  workTitle: string;
  baseVersion?: WorkVersionBaseInput | null;
  existingLabels?: readonly string[];
  adoptedFeedbacks?: ReadonlyArray<WorkVersionFeedbackOption>;
  rejectionReason?: string | null;
  imageUploadEnabled?: boolean;
  mode?: "create" | "revise_rejected";
  onSuccess?: (result: { versionId: string; label: string; submitted: boolean }) => void;
}

function cloneManifestSafe(raw: unknown): TopicWorkDraftInput["manifest"] {
  if (!raw || typeof raw !== "object") return undefined;
  try {
    return JSON.parse(JSON.stringify(raw)) as TopicWorkDraftInput["manifest"];
  } catch {
    return undefined;
  }
}

function incrementVersionString(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "v1.0";
  const match = /^(.*?)(\d+)([^0-9]*)$/.exec(trimmed);
  if (match) {
    const prefix = match[1] ?? "";
    const num = Number.parseInt(match[2] ?? "0", 10);
    const suffix = match[3] ?? "";
    return `${prefix}${num + 1}${suffix}`.slice(0, 32);
  }
  return `${trimmed}-2`.slice(0, 32);
}

/**
 * 基于上一版本号自动建议递增版本号（如 v1.2 -> v1.3），并避开已有标签。
 */
export function suggestNextVersionLabel(
  baseLabel?: string | null,
  existingLabels?: readonly string[],
): string {
  const taken = new Set((existingLabels ?? []).map((l) => l.trim().toLowerCase()));
  if (baseLabel?.trim()) {
    taken.add(baseLabel.trim().toLowerCase());
  }
  let candidate = baseLabel?.trim() ? incrementVersionString(baseLabel) : "v1.0";
  let guard = 0;
  while (taken.has(candidate.toLowerCase()) && guard < 30) {
    candidate = incrementVersionString(candidate);
    guard += 1;
  }
  return candidate;
}

function buildInitialDraft(
  workKind: WorkKind,
  baseVersion: WorkVersionBaseInput | null | undefined,
  existingLabels?: readonly string[],
): WorkPublishDraftValue {
  const def = createDefaultWorkDraft();
  const nextLabel = suggestNextVersionLabel(baseVersion?.label, existingLabels);
  if (!baseVersion) {
    return {
      ...def,
      kind: workKind,
      label: nextLabel,
    };
  }
  const clonedManifest = cloneManifestSafe(baseVersion.manifest);
  return {
    ...def,
    kind: workKind,
    label: nextLabel,
    tagline: baseVersion.tagline ?? "",
    changeNote: "",
    ask: baseVersion.ask ?? "",
    privacyNote: baseVersion.privacyNote ?? "",
    runtimeNote: baseVersion.runtimeNote ?? "",
    delivery: baseVersion.delivery,
    moduleKey: baseVersion.moduleKey ?? null,
    externalUrl: baseVersion.externalUrl ?? null,
    externalRequiresLogin: Boolean(baseVersion.externalRequiresLogin),
    manifest: clonedManifest ?? def.manifest,
    coverAssetId: baseVersion.coverAssetId ?? null,
    coverAlt: baseVersion.coverAlt ?? "",
    mediaAssetIds: Array.isArray(baseVersion.mediaAssetIds) ? [...baseVersion.mediaAssetIds] : [],
    rightsConfirmed: false,
    mediaItems: [],
  };
}

const FEEDBACK_STATE_META: Record<
  WorkVersionFeedbackOption["authorState"],
  { label: string; tone: "good" | "link" | "neutral" }
> = {
  adopted: { label: "已采纳", tone: "good" },
  planned: { label: "计划中", tone: "link" },
  deferred: { label: "暂缓", tone: "neutral" },
};

export function WorkVersionDialog({
  open,
  onOpenChange,
  workId,
  workKind,
  workTitle,
  baseVersion,
  existingLabels,
  adoptedFeedbacks = [],
  rejectionReason,
  imageUploadEnabled = false,
  mode = "create",
  onSuccess,
}: WorkVersionDialogProps) {
  const router = useRouter();
  const { push } = useToast();

  const [draft, setDraft] = React.useState<WorkPublishDraftValue>(() =>
    buildInitialDraft(workKind, baseVersion, existingLabels),
  );
  const [selectedFeedbackIds, setSelectedFeedbackIds] = React.useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = React.useState<Partial<Record<string, string>>>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = React.useState<"draft" | "submit" | null>(null);
  // 若创建草稿成功但紧接提交审核失败，暂存新版本句柄避免重试时产生重复版本号冲突
  const [createdDraftRef, setCreatedDraftRef] = React.useState<{
    id: string;
    label: string;
    version: number;
  } | null>(null);
  const [wasOpen, setWasOpen] = React.useState(open);
  const inFlightRef = React.useRef(false);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft(buildInitialDraft(workKind, baseVersion, existingLabels));
      setSelectedFeedbackIds([]);
      setFieldErrors({});
      setFormError(null);
      setSubmittingAction(null);
      setCreatedDraftRef(null);
    }
  }

  React.useEffect(() => {
    if (open) {
      inFlightRef.current = false;
    }
  }, [open]);

  const effectiveRejectionReason =
    rejectionReason?.trim() ||
    (baseVersion?.reviewState === "rejected" ? baseVersion.reviewReason?.trim() : "") ||
    "";

  const isReviseMode = mode === "revise_rejected" || Boolean(effectiveRejectionReason);
  const isBaseLocked =
    baseVersion?.reviewState === "submitted" ||
    baseVersion?.reviewState === "approved" ||
    baseVersion?.reviewState === "rejected" ||
    baseVersion?.reviewState === "revoked";

  const toggleFeedback = (feedbackId: string) => {
    setSelectedFeedbackIds((prev) =>
      prev.includes(feedbackId) ? prev.filter((id) => id !== feedbackId) : [...prev, feedbackId],
    );
  };

  const validateBeforeSave = (requireRights: boolean): boolean => {
    const nextErrors: Partial<Record<string, string>> = {};
    const label = draft.label.trim();
    const tagline = draft.tagline.trim();

    if (!label) {
      nextErrors.label = "请填写新版本标签（例如 v1.3）";
    } else if (label.length > 32) {
      nextErrors.label = "版本标签不能超过 32 个字符";
    } else if (
      existingLabels?.some((item) => item.trim().toLowerCase() === label.toLowerCase()) ||
      (baseVersion?.label && baseVersion.label.trim().toLowerCase() === label.toLowerCase())
    ) {
      nextErrors.label = `版本「${label}」已存在，请填写新的版本号（不可原地覆盖旧版本快照）`;
    }

    if (tagline.length < 2) {
      nextErrors.tagline = "一句话介绍至少需要 2 个字符";
    }

    if (draft.delivery === "external_web") {
      const rawUrl = (draft.externalUrl ?? "").trim();
      if (!rawUrl || !rawUrl.startsWith("https://")) {
        nextErrors.externalUrl = "外部网站必须填写以 https:// 开头的规范地址";
      }
    }

    if (requireRights && !draft.rightsConfirmed) {
      nextErrors.rightsConfirmed = "提交审核前请先勾选确认有权展示全部素材与说明";
    }

    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setFormError(Object.values(nextErrors)[0] ?? "请先修正表单中的必填项");
      return false;
    }
    return true;
  };

  const formatApiFailure = (
    status: number,
    code: string,
    message: string,
    phase: "create" | "submit",
  ): string => {
    if (status === 409 || code === "VERSION_CONFLICT") {
      return phase === "create"
        ? `版本号冲突或状态已变化（409）：${message || "该版本标签可能已被使用，请更换版本号后重试。"}`
        : `提交审核发生并发冲突（409）：${message || "版本状态已更新，请刷新页面核查后重试。"}`;
    }
    if (status === 403 || code === "FORBIDDEN") {
      return `当前账号无权执行此操作（403）：${message || "仅作品作者本人在开放投稿期间可创建或提交新版本。"}`;
    }
    if (status === 401 || code === "UNAUTHORIZED") {
      return "登录状态已失效，请重新登录后再操作。";
    }
    return message || (phase === "create" ? "创建新版本失败，请稍后重试。" : "提交审核失败，请稍后重试。");
  };

  const handleAction = async (shouldSubmit: boolean) => {
    if (inFlightRef.current) return;
    setFormError(null);
    setFieldErrors({});

    // 若草稿已在本弹窗创建成功且用户选择「保存并提交审核」，直接补发提交审核请求
    if (shouldSubmit && createdDraftRef) {
      if (!draft.rightsConfirmed) {
        setFieldErrors({ rightsConfirmed: "提交审核前请先勾选确认有权展示全部素材与说明" });
        setFormError("提交审核前请先勾选权利确认");
        return;
      }
      inFlightRef.current = true;
      setSubmittingAction("submit");
      const subRes = await apiRequest<{ id: string; reviewState: string; version: number }>(
        `/api/work-versions/${encodeURIComponent(createdDraftRef.id)}/submit`,
        {
          method: "POST",
          idempotencyKey: makeIdempotencyKey("wver_sub"),
          body: {
            version: createdDraftRef.version,
            ...(selectedFeedbackIds.length > 0 ? { feedbackIds: selectedFeedbackIds } : {}),
            rightsConfirmed: true,
          },
        },
      );
      inFlightRef.current = false;
      setSubmittingAction(null);

      if (!subRes.ok) {
        const msg = formatApiFailure(subRes.status, subRes.code, subRes.message, "submit");
        setFormError(msg);
        push({ tone: "danger", title: "提交审核失败", description: msg });
        return;
      }

      push({
        tone: "success",
        title: `版本 ${createdDraftRef.label} 已提交审核`,
        description: "已锁定为待审快照，审核通过后将对社区公开。",
      });
      onSuccess?.({ versionId: createdDraftRef.id, label: createdDraftRef.label, submitted: true });
      onOpenChange(false);
      router.refresh();
      return;
    }

    if (!validateBeforeSave(shouldSubmit)) return;

    inFlightRef.current = true;
    setSubmittingAction(shouldSubmit ? "submit" : "draft");

    const createRes = await apiRequest<{
      id: string;
      workId: string;
      label: string;
      reviewState: string;
      version: number;
    }>(`/api/works/${encodeURIComponent(workId)}/versions`, {
      method: "POST",
      idempotencyKey: makeIdempotencyKey("wver_new"),
      body: {
        label: draft.label.trim(),
        tagline: draft.tagline.trim(),
        changeNote: (draft.changeNote ?? "").trim(),
        ask: (draft.ask ?? "").trim(),
        privacyNote: (draft.privacyNote ?? "").trim(),
        runtimeNote: (draft.runtimeNote ?? "").trim(),
        delivery: draft.delivery,
        ...(draft.moduleKey !== undefined ? { moduleKey: draft.moduleKey } : {}),
        ...(draft.externalUrl !== undefined ? { externalUrl: draft.externalUrl } : {}),
        ...(draft.externalRequiresLogin !== undefined
          ? { externalRequiresLogin: Boolean(draft.externalRequiresLogin) }
          : {}),
        ...(draft.manifest ? { manifest: draft.manifest } : {}),
        ...(draft.coverAssetId !== undefined ? { coverAssetId: draft.coverAssetId } : {}),
        coverAlt: (draft.coverAlt ?? "").trim(),
        mediaAssetIds: draft.mediaAssetIds ?? [],
        feedbackIds: selectedFeedbackIds,
        rightsConfirmed: Boolean(draft.rightsConfirmed),
      },
    });

    if (!createRes.ok) {
      inFlightRef.current = false;
      setSubmittingAction(null);
      const msg = formatApiFailure(createRes.status, createRes.code, createRes.message, "create");
      setFormError(msg);
      push({ tone: "danger", title: "创建新版本失败", description: msg });
      return;
    }

    const createdId = createRes.data.id;
    const createdLabel = createRes.data.label || draft.label.trim();
    const createdVer = createRes.data.version ?? 1;

    if (!shouldSubmit) {
      inFlightRef.current = false;
      setSubmittingAction(null);
      push({
        tone: "success",
        title: `新版本草稿 ${createdLabel} 已保存`,
        description: "草稿仅你本人可见，确认无误后可随时提交审核。",
      });
      onSuccess?.({ versionId: createdId, label: createdLabel, submitted: false });
      onOpenChange(false);
      router.refresh();
      return;
    }

    setCreatedDraftRef({ id: createdId, label: createdLabel, version: createdVer });

    const submitRes = await apiRequest<{
      id: string;
      workId: string;
      reviewState: string;
      version: number;
    }>(`/api/work-versions/${encodeURIComponent(createdId)}/submit`, {
      method: "POST",
      idempotencyKey: makeIdempotencyKey("wver_sub"),
      body: {
        version: createdVer,
        ...(selectedFeedbackIds.length > 0 ? { feedbackIds: selectedFeedbackIds } : {}),
        rightsConfirmed: true,
      },
    });

    inFlightRef.current = false;
    setSubmittingAction(null);

    if (!submitRes.ok) {
      const msg = formatApiFailure(submitRes.status, submitRes.code, submitRes.message, "submit");
      setFormError(`草稿 ${createdLabel} 已保存，但提交审核未完成：${msg}`);
      push({
        tone: "danger",
        title: "草稿已保存，提交审核失败",
        description: msg,
      });
      router.refresh();
      return;
    }

    push({
      tone: "success",
      title: `新版本 ${createdLabel} 已提交审核`,
      description: "已锁定为待审快照，审核通过后将更新作品公开版本并通知关联反馈成员。",
    });
    onSuccess?.({ versionId: createdId, label: createdLabel, submitted: true });
    onOpenChange(false);
    router.refresh();
  };

  const busy = submittingAction !== null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        onOpenChange(next);
      }}
      size="lg"
      title={isReviseMode ? `修订并重提版本 · ${workTitle}` : `创建作品新版本 · ${workTitle}`}
      description="创建新版本不会覆盖或影响当前已公开版本，已提审/已驳回版本快照保持只读锁定。"
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          {!createdDraftRef ? (
            <Button
              variant="secondary"
              loading={submittingAction === "draft"}
              loadingLabel="正在保存草稿…"
              disabled={busy}
              onClick={() => void handleAction(false)}
            >
              保存草稿
            </Button>
          ) : null}
          <Button
            variant="primary"
            loading={submittingAction === "submit"}
            loadingLabel="正在提交审核…"
            disabled={busy}
            onClick={() => void handleAction(true)}
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{createdDraftRef ? "继续提交审核" : "保存并提交审核"}</span>
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {effectiveRejectionReason ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3.5 py-3 text-[13px] leading-5 text-[var(--danger)]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <div className="font-semibold">
                上版（{baseVersion?.label ?? "驳回版"}）审核驳回原因
              </div>
              <p className="m-0 [overflow-wrap:anywhere]">{effectiveRejectionReason}</p>
            </div>
          </div>
        ) : null}

        {isBaseLocked && baseVersion ? (
          <div className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] leading-5 text-[var(--muted)]">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              已预填参考版本「{baseVersion.label}」的参数配置与已有封面/配图引用。原版本快照保持锁定不可原地编辑，本次将生成新版本记录。
            </span>
          </div>
        ) : null}

        {createdDraftRef ? (
          <div
            role="status"
            className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-2.5 text-[13px] text-[var(--warn-text)]"
          >
            新版本草稿「{createdDraftRef.label}」已保存成功，但提交审核未完成。你可以点击「继续提交审核」重试，或关闭弹窗稍后在「我的作品」中提交。
          </div>
        ) : null}

        {adoptedFeedbacks.length > 0 ? (
          <section
            aria-label="关联本次回应的社区反馈"
            className="space-y-2.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                <CheckSquare className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                <span>关联本版回应的已采纳/计划中反馈（可选，多选）</span>
              </div>
              <span className="of-num text-[12px] text-[var(--muted)]">
                已选 {selectedFeedbackIds.length} / {adoptedFeedbacks.length}
              </span>
            </div>
            <p className="m-0 text-[12px] leading-5 text-[var(--muted)]">
              勾选后，本版审核通过发布时将在对应回复的时间线上展示更新记录，并通知原反馈成员前来复测。
            </p>
            <div className="max-h-[200px] space-y-2 overflow-y-auto pr-1">
              {adoptedFeedbacks.map((fb) => {
                const checked = selectedFeedbackIds.includes(fb.id);
                const meta = FEEDBACK_STATE_META[fb.authorState];
                return (
                  <label
                    key={fb.id}
                    className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-2.5 text-[13px] hover:border-[var(--border-strong)]"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={() => toggleFeedback(fb.id)}
                      className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        {fb.floor ? (
                          <span className="of-num text-[12px] text-[var(--muted)]">#{fb.floor}</span>
                        ) : null}
                        {fb.authorName ? (
                          <span className="text-[12px] font-medium text-[var(--text)]">
                            {fb.authorName}
                          </span>
                        ) : null}
                        {fb.originVersionLabel ? (
                          <span className="text-[12px] text-[var(--muted)]">
                            · 来自 {fb.originVersionLabel}
                          </span>
                        ) : null}
                      </div>
                      <p className="m-0 line-clamp-2 text-[12.5px] leading-5 text-[var(--text)] [overflow-wrap:anywhere]">
                        {fb.excerpt}
                      </p>
                      {fb.authorNote ? (
                        <p className="m-0 text-[12px] text-[var(--muted)] [overflow-wrap:anywhere]">
                          作者备注：{fb.authorNote}
                        </p>
                      ) : null}
                    </div>
                  </label>
                );
              })}
            </div>
          </section>
        ) : null}

        <WorkPublishSection
          enabled
          value={draft}
          onChange={(next) => {
            // 新建版本固定作品大类与既有作品一致
            setDraft({ ...next, kind: workKind });
          }}
          imageUploadEnabled={imageUploadEnabled}
          errors={fieldErrors}
          disabled={busy || Boolean(createdDraftRef)}
          className="border-0 p-0 shadow-none"
        />

        {formError ? (
          <div
            role="alert"
            className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-[13px] leading-5 text-[var(--danger)]"
          >
            {formError}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
