"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Clock3, PauseCircle } from "lucide-react";
import { buildWorkVersionHref } from "@/lib/work-version-link";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Badge, Button, Input, useToast } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export type FeedbackAuthorState = "adopted" | "planned" | "deferred";
export type FeedbackRetestResult = "improved" | "still_broken";

export interface FeedbackReleaseRound {
  id: string;
  workVersionId: string;
  versionLabel: string;
  releaseNote: string;
  reviewerResult: FeedbackRetestResult | null;
  reviewerNote?: string | null;
  reviewedAt?: string | null;
  versionHref?: string;
}

export interface CommentFeedbackData {
  id: string;
  commentId: string;
  workId: string;
  originVersionId?: string | null;
  originVersionLabel?: string | null;
  authorState: FeedbackAuthorState;
  authorNote?: string;
  releases: FeedbackReleaseRound[];
}

export interface FeedbackTimelineProps {
  commentId: string;
  topicId: string;
  feedback: CommentFeedbackData | null;
  canDecide: boolean;
  canRetest: boolean;
  onUpdated?: (next: CommentFeedbackData) => void;
  className?: string;
}

const STATE_META: Record<
  FeedbackAuthorState,
  { label: string; actionLabel: string; tone: "good" | "link" | "neutral" }
> = {
  adopted: { label: "已采纳", actionLabel: "采纳", tone: "good" },
  planned: { label: "计划中", actionLabel: "计划中", tone: "link" },
  deferred: { label: "暂缓", actionLabel: "暂缓", tone: "neutral" },
};

export function FeedbackTimeline({
  commentId,
  topicId,
  feedback: initialFeedback,
  canDecide,
  canRetest,
  onUpdated,
  className,
}: FeedbackTimelineProps) {
  const router = useRouter();
  const { push } = useToast();
  const [feedback, setFeedback] = React.useState<CommentFeedbackData | null>(initialFeedback);
  const [lastInitial, setLastInitial] = React.useState<CommentFeedbackData | null>(initialFeedback);
  const [pendingState, setPendingState] = React.useState<FeedbackAuthorState | null>(null);
  const [decisionNote, setDecisionNote] = React.useState("");
  const [retestTargetVersionId, setRetestTargetVersionId] = React.useState<string | null>(null);
  const [retestPreferredResult, setRetestPreferredResult] =
    React.useState<FeedbackRetestResult | null>(null);
  const [retestNote, setRetestNote] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [flashAdopted, setFlashAdopted] = React.useState(false);

  if (initialFeedback !== lastInitial) {
    setLastInitial(initialFeedback);
    setFeedback(initialFeedback);
    if (
      initialFeedback?.authorState === "adopted" &&
      feedback?.authorState !== "adopted"
    ) {
      setFlashAdopted(true);
    }
  }

  if (!feedback && !canDecide) {
    return null;
  }

  const submitDecision = async (state: FeedbackAuthorState) => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    const res = await apiRequest<{ feedback?: CommentFeedbackData } & Partial<CommentFeedbackData>>(
      `/api/comments/${encodeURIComponent(commentId)}/feedback`,
      {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("wfb"),
        body: {
          state,
          note: decisionNote.trim().slice(0, 300),
          originVersionId: feedback?.originVersionId ?? null,
        },
      },
    );
    setSubmitting(false);

    if (!res.ok) {
      if (res.status === 401) setErrorMsg("登录状态已失效，请重新登录后操作。");
      else if (res.status === 403) setErrorMsg("当前账号无权对该评论标记反馈状态。");
      else if (res.status === 409) setErrorMsg("反馈状态已更新，请刷新页面后重试。");
      else setErrorMsg(res.message || "提交反馈状态失败，请稍后重试。");
      return;
    }

    const payload = res.data.feedback ?? (res.data.id ? (res.data as CommentFeedbackData) : null);
    const next: CommentFeedbackData = payload
      ? {
          ...payload,
          releases: Array.isArray(payload.releases) ? payload.releases : feedback?.releases ?? [],
        }
      : {
          id: feedback?.id ?? commentId,
          commentId,
          workId: feedback?.workId ?? "",
          originVersionId: feedback?.originVersionId ?? null,
          originVersionLabel: feedback?.originVersionLabel ?? null,
          authorState: state,
          authorNote: decisionNote.trim(),
          releases: feedback?.releases ?? [],
        };

    const newlyAdopted = state === "adopted" && feedback?.authorState !== "adopted";
    setFeedback(next);
    setFlashAdopted(newlyAdopted);
    setPendingState(null);
    setDecisionNote("");
    push({
      tone: "success",
      title: `已标记为「${STATE_META[state].label}」`,
      description: "反馈状态已保存并同步给原反馈成员。",
    });
    onUpdated?.(next);
    router.refresh();
  };

  const submitRetest = async (versionId: string, result: FeedbackRetestResult) => {
    if (!feedback || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    const res = await apiRequest<{ release?: Partial<FeedbackReleaseRound> }>(
      `/api/work-versions/${encodeURIComponent(versionId)}/retests`,
      {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("wrt"),
        body: {
          feedbackId: feedback.id,
          result,
          note: retestNote.trim().slice(0, 300),
        },
      },
    );
    setSubmitting(false);

    if (!res.ok) {
      if (res.status === 401) setErrorMsg("请先登录后再提交复测确认。");
      else if (res.status === 403) setErrorMsg("仅原反馈作者可提交该版本的复测结论。");
      else if (res.status === 409) setErrorMsg("复测记录发生冲突，请刷新页面后重试。");
      else setErrorMsg(res.message || "提交复测结果失败，请稍后重试。");
      return;
    }

    const updatedReleases = feedback.releases.map((round) =>
      round.workVersionId === versionId
        ? {
            ...round,
            reviewerResult: result,
            reviewerNote: retestNote.trim() || round.reviewerNote || null,
            reviewedAt: res.data.release?.reviewedAt ?? new Date().toISOString(),
          }
        : round,
    );
    const next: CommentFeedbackData = { ...feedback, releases: updatedReleases };
    setFeedback(next);
    setRetestTargetVersionId(null);
    setRetestPreferredResult(null);
    setRetestNote("");
    push({
      tone: "success",
      title: result === "improved" ? "已提交复测结论：已改善" : "已提交复测结论：仍有问题",
      description: "复测记录已同步至版本时间线。",
    });
    onUpdated?.(next);
    router.refresh();
  };

  const stateMeta = feedback ? STATE_META[feedback.authorState] : null;
  const latestReleaseId =
    feedback && feedback.releases.length > 0
      ? feedback.releases[feedback.releases.length - 1]!.workVersionId
      : null;

  return (
    <div
      data-testid="feedback-timeline"
      className={cn(
        "mt-2.5 space-y-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/65 px-3 py-2.5 text-[13px]",
        flashAdopted && "of-adopt-once",
        className,
      )}
    >
      {/* 当前反馈状态与作者说明 */}
      {feedback && stateMeta ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={stateMeta.tone}>
            {feedback.authorState === "adopted" ? (
              <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : feedback.authorState === "planned" ? (
              <Clock3 className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : (
              <PauseCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
            )}
            <span>{stateMeta.label}</span>
          </Badge>
          {feedback.originVersionLabel ? (
            <span className="text-[12px] text-[var(--muted)]">
              来源版本：{feedback.originVersionLabel}
            </span>
          ) : (
            <span className="text-[12px] text-[var(--muted)]">来源版本：未指定</span>
          )}
          {feedback.authorNote ? (
            <span className="min-w-0 break-words text-[var(--text)]">
              · {feedback.authorNote}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* 多轮版本回应与原反馈者复测时间线 */}
      {feedback && feedback.releases.length > 0 ? (
        <ol className="m-0 list-none space-y-2 border-l-2 border-[var(--border-strong)] pl-3">
          {feedback.releases.map((round) => {
            const href =
              round.versionHref ||
              buildWorkVersionHref(topicId, {
                versionId: round.workVersionId,
                label: round.versionLabel,
              });
            const showRetestButtons =
              canRetest &&
              (round.workVersionId === latestReleaseId || round.reviewerResult === null);
            return (
              <li key={round.id} className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={href}
                    className="of-hover-link font-medium text-[var(--link)] underline"
                  >
                    作者已在 {round.versionLabel} 更新
                  </Link>
                  {round.reviewerResult === "improved" ? (
                    <Badge tone="good">
                      <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>已改善</span>
                    </Badge>
                  ) : round.reviewerResult === "still_broken" ? (
                    <Badge tone="warn">
                      <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>仍有问题</span>
                    </Badge>
                  ) : (
                    <Badge tone="neutral">待原反馈者复测</Badge>
                  )}
                </div>

                {round.releaseNote ? (
                  <p className="m-0 text-[12px] leading-5 text-[var(--muted)]">
                    更新说明：{round.releaseNote}
                  </p>
                ) : null}
                {round.reviewerNote ? (
                  <p className="m-0 text-[12px] leading-5 text-[var(--text)]">
                    复测说明：{round.reviewerNote}
                  </p>
                ) : null}

                {showRetestButtons ? (
                  <div className="pt-1">
                    {retestTargetVersionId === round.workVersionId ? (
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <Input
                          value={retestNote}
                          maxLength={300}
                          onChange={(e) => setRetestNote(e.target.value)}
                          placeholder="可选：补充一句复测体验"
                          aria-label="复测说明"
                          className="h-9 flex-1 text-[13px]"
                        />
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            variant={retestPreferredResult === "still_broken" ? "secondary" : "primary"}
                            size="sm"
                            touch
                            loading={submitting}
                            onClick={() => void submitRetest(round.workVersionId, "improved")}
                          >
                            确认已改善
                          </Button>
                          <Button
                            variant={retestPreferredResult === "still_broken" ? "primary" : "secondary"}
                            size="sm"
                            touch
                            loading={submitting}
                            onClick={() => void submitRetest(round.workVersionId, "still_broken")}
                          >
                            确认仍有问题
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            touch
                            disabled={submitting}
                            onClick={() => {
                              setRetestTargetVersionId(null);
                              setRetestPreferredResult(null);
                              setRetestNote("");
                            }}
                          >
                            取消
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          touch
                          disabled={submitting}
                          onClick={() => {
                            setRetestTargetVersionId(round.workVersionId);
                            setRetestPreferredResult("improved");
                          }}
                        >
                          已改善
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          touch
                          disabled={submitting}
                          onClick={() => {
                            setRetestTargetVersionId(round.workVersionId);
                            setRetestPreferredResult("still_broken");
                          }}
                        >
                          仍有问题
                        </Button>
                      </div>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}

      {/* 作者操作区（仅当服务端判定 canDecide === true 时出现） */}
      {canDecide ? (
        <div className="space-y-2 border-t border-[var(--border)] pt-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[12px] text-[var(--muted)]">作者回应：</span>
            {(["adopted", "planned", "deferred"] as const).map((st) => (
              <Button
                key={st}
                variant={
                  feedback?.authorState === st || pendingState === st ? "primary" : "secondary"
                }
                size="sm"
                touch
                disabled={submitting}
                onClick={() => setPendingState(st)}
              >
                {STATE_META[st].actionLabel}
              </Button>
            ))}
          </div>
          {pendingState ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Input
                value={decisionNote}
                maxLength={300}
                onChange={(e) => setDecisionNote(e.target.value)}
                placeholder={`可选：说明为何设为「${STATE_META[pendingState].label}」`}
                aria-label="作者反馈回应说明"
                className="h-9 flex-1 text-[13px]"
              />
              <div className="flex items-center gap-1.5">
                <Button
                  variant="primary"
                  size="sm"
                  touch
                  loading={submitting}
                  onClick={() => submitDecision(pendingState)}
                >
                  保存
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  touch
                  disabled={submitting}
                  onClick={() => {
                    setPendingState(null);
                    setDecisionNote("");
                  }}
                >
                  取消
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {errorMsg ? (
        <p role="alert" className="m-0 text-[12px] text-[var(--danger)]">
          {errorMsg}
        </p>
      ) : null}
    </div>
  );
}
