"use client";

import * as React from "react";
import { Bookmark, X } from "lucide-react";
import type {
  CommentExperienceInput,
  ControlledModuleKey,
  WorkDelivery,
  WorkKind,
} from "@/contracts/works";
import { Badge, Button } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export const WORK_KIND_LABELS: Record<WorkKind, string> = {
  tool: "小工具",
  agent: "Agent",
  game: "小游戏",
  simulator: "模拟器",
  miniprogram: "小程序",
  app: "App",
};

export const WORK_DELIVERY_LABELS: Record<WorkDelivery, string> = {
  local_module: "本地互动演示",
  interactive_demo: "互动演示",
  rule_demo: "规则演示 · 本地运行",
  prerecorded: "预录示例",
  external_web: "外部网站",
  intro_only: "纯文字介绍",
};

export const MODULE_KEY_LABELS: Record<ControlledModuleKey, string> = {
  "paper-wing": "纸翼飞行",
  "tide-lab": "潮汐叠加模拟器",
  "note-pick": "摘记分拣助手",
  "color-keep": "色板与对比度检查",
};

export interface ExperienceSnapshot {
  id: string;
  workId: string;
  versionId: string;
  versionLabel: string;
  input: CommentExperienceInput;
  summaryText: string;
  createdAtLabel: string;
}

function computeWavePeakForSummary(frequency: number, phaseDegrees: number): string {
  const f = Math.min(8, Math.max(1, Math.round(frequency)));
  const phaseRad = (Math.min(360, Math.max(0, Math.round(phaseDegrees))) * Math.PI) / 180;
  let peak = 0;
  for (let i = 0; i <= 720; i++) {
    const t = (i / 720) * Math.PI * 2;
    const val = Math.abs(Math.sin(f * t) + Math.sin(f * t + phaseRad));
    if (val > peak) peak = val;
  }
  return (peak < 1e-9 ? 0 : peak).toFixed(2);
}

/**
 * 将最小结构化体验摘要格式化为确定性中文纯文本。
 */
export function formatExperienceSummary(input: CommentExperienceInput): string {
  switch (input.kind) {
    case "paper_wing":
      return `纸翼飞行：通过 ${input.values.ringsPassed} 圈 · 用时 ${input.values.durationSeconds} 秒${
        input.values.routeIndex ? ` · 第 ${input.values.routeIndex} 局` : ""
      }`;
    case "wave":
      return `潮汐模拟：频率 ${input.values.frequency} · 相位 ${input.values.phaseDegrees}° · 峰值 ${computeWavePeakForSummary(
        input.values.frequency,
        input.values.phaseDegrees,
      )}`;
    case "agent_rule":
      return `规则分拣：共拆解 ${input.values.itemCount} 条（待分配 ${input.values.unassignedCount} 条，不含原文）`;
    case "palette":
      return `配色检查：色相 ${input.values.hue}° · 跨度 ${input.values.spread}° · 亮度 ${input.values.lum}%`;
    case "interactive_demo":
      return `互动演示：完成 ${input.values.completedSteps} 步 · 终点节点 ${input.values.endStepId}`;
  }
}

export interface ExperienceCitationBarProps {
  citation: ExperienceSnapshot | null;
  onRemove: () => void;
  disabled?: boolean;
  className?: string;
}

/**
 * 回复框上方的已引用体验快照条。
 * - 移除引用仅调用 onRemove()，绝不清空用户已输入的回复正文。
 */
export function ExperienceCitationBar({
  citation,
  onRemove,
  disabled = false,
  className,
}: ExperienceCitationBarProps) {
  if (!citation) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="experience-citation-bar"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--op-border)] bg-[var(--op-bg)] px-3 py-2 text-[13px]",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <Bookmark className="h-4 w-4 shrink-0 text-[var(--op-text)]" aria-hidden="true" />
        <span className="font-medium text-[var(--op-text)]">引用体验</span>
        <Badge tone="neutral">{citation.versionLabel}</Badge>
        <Badge tone="neutral">用户自报</Badge>
        <span className="of-num min-w-0 break-words text-[var(--text)]">
          {citation.summaryText}
        </span>
      </div>

      <Button
        variant="ghost"
        size="sm"
        touch
        disabled={disabled}
        onClick={onRemove}
        aria-label="移除体验引用（保留已输入回复）"
        className="shrink-0 text-[var(--op-text)]"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
        <span>移除引用</span>
      </Button>
    </div>
  );
}
