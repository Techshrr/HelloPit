"use client";

import * as React from "react";
import { ArrowLeft, CheckCircle2, ChevronRight, RotateCcw } from "lucide-react";
import {
  InteractiveDemoManifestSchema,
  type DemoStep,
  type InteractiveDemoManifest,
} from "@/contracts/works";
import { Badge, Button, ErrorState } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export interface InteractiveDemoExperienceInput {
  kind: "interactive_demo";
  schemaVersion: 1;
  values: {
    completedSteps: number;
    endStepId: string;
  };
}

export interface InteractiveDemoRunnerProps {
  manifest: InteractiveDemoManifest;
  versionId?: string;
  versionLabel?: string;
  onRecordExperience?: (input: InteractiveDemoExperienceInput) => void;
  className?: string;
}

const DECIMAL_ID_RE = /^[1-9][0-9]*$/;

export default function InteractiveDemoRunner({
  manifest,
  versionLabel = "互动演示",
  onRecordExperience,
  className,
}: InteractiveDemoRunnerProps) {
  const parsed = React.useMemo(
    () => InteractiveDemoManifestSchema.safeParse(manifest),
    [manifest],
  );

  const stepMap = React.useMemo(() => {
    const map = new Map<string, DemoStep>();
    if (parsed.success) {
      for (const step of parsed.data.steps) {
        map.set(step.id, step);
      }
    }
    return map;
  }, [parsed]);

  const startStepId = parsed.success ? parsed.data.startStepId : "";
  const [history, setHistory] = React.useState<string[]>(() =>
    startStepId ? [startStepId] : [],
  );
  const [imgFailedMap, setImgFailedMap] = React.useState<Record<string, boolean>>({});
  const [recordedNotice, setRecordedNotice] = React.useState<string | null>(null);
  const [trackedManifest, setTrackedManifest] = React.useState<InteractiveDemoManifest>(manifest);

  // 当切换版本导致 manifest 变化时安全重置进度（无 cascading effect）
  if (trackedManifest !== manifest) {
    setTrackedManifest(manifest);
    setHistory(startStepId ? [startStepId] : []);
    setImgFailedMap({});
    setRecordedNotice(null);
  }

  if (!parsed.success || !stepMap.has(parsed.data.startStepId)) {
    return (
      <div className={cn("of-panel", className)}>
        <ErrorState
          title="互动演示结构暂不可用"
          reason="当前版本的步骤定义未通过校验，请阅读文字说明或查看历史版本。"
        />
      </div>
    );
  }

  const currentStepId = history[history.length - 1] ?? parsed.data.startStepId;
  const currentStep = stepMap.get(currentStepId) ?? parsed.data.steps[0]!;
  const isTerminal = currentStep.choices.length === 0;
  const totalSteps = parsed.data.steps.length;
  const safeCompleted = Math.min(8, Math.max(1, history.length));

  const validImageId =
    currentStep.imageAssetId && DECIMAL_ID_RE.test(currentStep.imageAssetId)
      ? currentStep.imageAssetId
      : null;

  const handleChoose = (nextStepId: string) => {
    if (!stepMap.has(nextStepId) || history.length >= 8) return;
    const nextHistory = [...history, nextStepId];
    setHistory(nextHistory);
    setRecordedNotice(null);

    const nextStep = stepMap.get(nextStepId);
    if (nextStep && nextStep.choices.length === 0 && onRecordExperience) {
      onRecordExperience({
        kind: "interactive_demo",
        schemaVersion: 1,
        values: {
          completedSteps: Math.min(8, Math.max(1, nextHistory.length)),
          endStepId: nextStep.id,
        },
      });
      setRecordedNotice(
        `已自动记录路径：共 ${nextHistory.length} 步 · 终点「${nextStep.title}」`,
      );
    }
  };

  const handleBack = () => {
    if (history.length <= 1) return;
    setHistory((prev) => prev.slice(0, -1));
    setRecordedNotice(null);
  };

  const handleRestart = () => {
    setHistory([parsed.data.startStepId]);
    setRecordedNotice(null);
  };

  const handleRecordTerminal = () => {
    if (!onRecordExperience || !isTerminal) return;
    onRecordExperience({
      kind: "interactive_demo",
      schemaVersion: 1,
      values: {
        completedSteps: safeCompleted,
        endStepId: currentStep.id,
      },
    });
    setRecordedNotice(`已记录：完成 ${safeCompleted} 步 · 终点「${currentStep.title}」`);
  };

  return (
    <div data-module="interactive-demo" className={cn("of-panel overflow-hidden", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--soft)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-[var(--text)]">互动步骤演示</span>
          <Badge tone="neutral">{versionLabel}</Badge>
          <Badge tone="link" className="of-num">
            已走 {safeCompleted} 步 / 共 {totalSteps} 个节点
          </Badge>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            touch
            disabled={history.length <= 1}
            onClick={handleBack}
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>上一步</span>
          </Button>
          <Button variant="ghost" size="sm" touch onClick={handleRestart}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>重新开始</span>
          </Button>
        </div>
      </div>

      <div className="space-y-4 p-4">
        <p className="m-0 text-[12px] text-[var(--muted)]">
          作者制作的互动演示，仅使用预设公开选项，未连接真实账户或提交任何个人输入。
        </p>

        {/* 步骤进度条 */}
        <div className="flex items-center gap-1.5" aria-label="演示进度">
          {Array.from({ length: Math.min(totalSteps, Math.max(safeCompleted, 1)) }).map((_, idx) => (
            <span
              key={idx}
              className={cn(
                "h-1.5 flex-1 rounded-full",
                idx < safeCompleted ? "bg-[var(--accent)]" : "bg-[var(--border)]",
              )}
            />
          ))}
        </div>

        {/* 仅允许通过受控派生图端点 /api/work-media/{id} 渲染 */}
        {validImageId && !imgFailedMap[validImageId] ? (
          <div className="overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/api/work-media/${encodeURIComponent(validImageId)}`}
              alt={currentStep.imageAlt?.trim() || `${currentStep.title} 演示截图`}
              onError={() =>
                setImgFailedMap((prev) => ({ ...prev, [validImageId]: true }))
              }
              className="mx-auto block max-h-[360px] w-auto max-w-full object-contain"
            />
          </div>
        ) : validImageId && imgFailedMap[validImageId] ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--muted)]">
            步骤图片暂无法加载，请根据以下文字说明继续体验。
          </div>
        ) : null}

        <div className="space-y-2">
          <h3 className="m-0 text-[17px] font-semibold leading-6 text-[var(--text)]">
            {currentStep.title}
          </h3>
          <p className="m-0 whitespace-pre-wrap text-[14px] leading-6 text-[var(--text)]">
            {currentStep.description}
          </p>
        </div>

        {isTerminal ? (
          <div className="space-y-3 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] p-4">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--mod-text)]">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>已到达演示终点</span>
            </div>
            {currentStep.resultSummary ? (
              <p className="m-0 text-[14px] leading-6 text-[var(--text)]">
                {currentStep.resultSummary}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" touch onClick={handleRestart}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>重新体验</span>
              </Button>
              {onRecordExperience ? (
                <Button variant="primary" touch onClick={handleRecordTerminal}>
                  记录本次路径
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {currentStep.choices.map((choice, idx) => (
              <Button
                key={`${currentStep.id}-${idx}`}
                variant="secondary"
                touch
                onClick={() => handleChoose(choice.nextStepId)}
                className="h-auto min-h-[44px] justify-between py-2.5 text-left"
              >
                <span className="truncate">{choice.label}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted)]" aria-hidden="true" />
              </Button>
            ))}
          </div>
        )}

        {recordedNotice ? (
          <p role="status" aria-live="polite" className="m-0 text-[13px] text-[var(--good)]">
            {recordedNotice}
          </p>
        ) : null}
      </div>
    </div>
  );
}
