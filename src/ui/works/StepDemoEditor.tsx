"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Plus, Trash2 } from "lucide-react";
import type { DemoStep, InteractiveDemoManifest } from "@/contracts/works";
import { Badge, Button, Input, Select, Textarea } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export interface StepMediaOption {
  id: string;
  label: string;
  alt?: string;
}

export interface StepDemoEditorProps {
  value: InteractiveDemoManifest;
  onChange: (next: InteractiveDemoManifest) => void;
  mediaOptions?: ReadonlyArray<StepMediaOption>;
  disabled?: boolean;
  className?: string;
}

const STEP_ID_RE = /^[a-z0-9_-]{1,32}$/i;

/**
 * 与服务端规则严格对齐的互动步骤校验：
 * - 步数 2..8
 * - ID 唯一且格式合法
 * - 起点存在
 * - 每步最多 3 个选项，目标步骤必须存在
 * - 检测环（循环引用）
 * - 检测从起点不可达的孤立步骤
 * - 检测至少存在一个可达的终止步骤（choices.length === 0）
 */
export function validateInteractiveDemoManifest(manifest: InteractiveDemoManifest): string[] {
  const issues: string[] = [];
  const steps = manifest.steps;

  if (steps.length < 2) issues.push("至少需要 2 个步骤。");
  if (steps.length > 8) issues.push("最多支持 8 个步骤。");

  const map = new Map<string, DemoStep>();
  for (const [idx, step] of steps.entries()) {
    const id = step.id.trim();
    if (!STEP_ID_RE.test(id)) {
      issues.push(`第 ${idx + 1} 步标识「${id || "空"}」仅允许字母、数字、下划线与连字符。`);
    } else if (map.has(id)) {
      issues.push(`存在重复步骤标识「${id}」。`);
    } else {
      map.set(id, step);
    }

    if (!step.title.trim()) {
      issues.push(`步骤「${id || idx + 1}」缺少标题。`);
    } else if (step.title.trim().length > 60) {
      issues.push(`步骤「${id}」标题超出 60 字上限。`);
    }

    if (!step.description.trim()) {
      issues.push(`步骤「${id || idx + 1}」缺少说明文案。`);
    } else if (step.description.trim().length > 300) {
      issues.push(`步骤「${id}」说明超出 300 字上限。`);
    }

    if (step.choices.length > 3) {
      issues.push(`步骤「${id}」的分支选项超出 3 个上限。`);
    }

    for (const [cIdx, choice] of step.choices.entries()) {
      if (!choice.label.trim()) {
        issues.push(`步骤「${id}」第 ${cIdx + 1} 个选项缺少文字。`);
      }
      if (!choice.nextStepId.trim()) {
        issues.push(`步骤「${id}」第 ${cIdx + 1} 个选项未选择目标步骤。`);
      } else if (!steps.some((s) => s.id === choice.nextStepId)) {
        issues.push(`步骤「${id}」选项「${choice.label || cIdx + 1}」指向不存在的目标「${choice.nextStepId}」。`);
      }
    }
  }

  if (!map.has(manifest.startStepId)) {
    issues.push(`起始步骤「${manifest.startStepId || "未设置"}」不存在。`);
    return issues;
  }

  // BFS 可达性检测（找出孤立步骤）
  const reachable = new Set<string>();
  const queue: string[] = [manifest.startStepId];
  reachable.add(manifest.startStepId);
  while (queue.length > 0) {
    const currId = queue.shift()!;
    const curr = map.get(currId);
    if (!curr) continue;
    for (const choice of curr.choices) {
      if (map.has(choice.nextStepId) && !reachable.has(choice.nextStepId)) {
        reachable.add(choice.nextStepId);
        queue.push(choice.nextStepId);
      }
    }
  }

  const orphans = steps.filter((s) => map.has(s.id) && !reachable.has(s.id));
  if (orphans.length > 0) {
    issues.push(
      `存在从起点不可达的孤立步骤：${orphans.map((o) => o.title.trim() || o.id).join("、")}。`,
    );
  }

  // DFS 三色环检测
  const color = new Map<string, 0 | 1 | 2>();
  let foundCycle = false;
  const dfs = (id: string) => {
    if (foundCycle) return;
    color.set(id, 1);
    const step = map.get(id);
    if (step) {
      for (const choice of step.choices) {
        if (!map.has(choice.nextStepId)) continue;
        const c = color.get(choice.nextStepId) ?? 0;
        if (c === 1) {
          foundCycle = true;
          issues.push(`检测到循环跳转（${id} → ${choice.nextStepId}），演示步骤必须是无环路径。`);
          return;
        }
        if (c === 0) dfs(choice.nextStepId);
      }
    }
    color.set(id, 2);
  };
  for (const id of map.keys()) {
    if ((color.get(id) ?? 0) === 0) dfs(id);
  }

  // 至少存在一个可达的终止步骤
  const hasReachableTerminal = Array.from(reachable).some((id) => {
    const step = map.get(id);
    return step ? step.choices.length === 0 : false;
  });
  if (!hasReachableTerminal) {
    issues.push("未找到可结束的终点步骤（请至少保留一个无后续选项的结束步骤）。");
  }

  return issues;
}

export function createDefaultDemoManifest(): InteractiveDemoManifest {
  return {
    schemaVersion: 1,
    startStepId: "step_1",
    steps: [
      {
        id: "step_1",
        title: "第一步：选择要体验的路径",
        description: "说明这一步展示什么，并给出 1–3 个公开预设选择。",
        imageAssetId: null,
        imageAlt: "",
        choices: [{ label: "进入下一步", nextStepId: "step_2" }],
      },
      {
        id: "step_2",
        title: "第二步：查看演示结果",
        description: "不添加后续选项的步骤即作为演示终点。",
        imageAssetId: null,
        imageAlt: "",
        resultSummary: "已完成路径演示。你可以在下方留言指出哪一步可以更清晰。",
        choices: [],
      },
    ],
  };
}

export function StepDemoEditor({
  value,
  onChange,
  mediaOptions = [],
  disabled = false,
  className,
}: StepDemoEditorProps) {
  const issues = React.useMemo(() => validateInteractiveDemoManifest(value), [value]);

  const updateStep = (index: number, patch: Partial<DemoStep>) => {
    const nextSteps = value.steps.map((s, i) => (i === index ? { ...s, ...patch } : s));
    onChange({ ...value, steps: nextSteps });
  };

  const handleAddStep = () => {
    if (value.steps.length >= 8) return;
    let n = value.steps.length + 1;
    let newId = `step_${n}`;
    while (value.steps.some((s) => s.id === newId)) {
      n += 1;
      newId = `step_${n}`;
    }
    const nextSteps: DemoStep[] = [
      ...value.steps,
      {
        id: newId,
        title: `第 ${value.steps.length + 1} 步`,
        description: "",
        imageAssetId: null,
        imageAlt: "",
        resultSummary: "",
        choices: [],
      },
    ];
    onChange({ ...value, steps: nextSteps });
  };

  const handleRemoveStep = (index: number) => {
    if (value.steps.length <= 2) return;
    const removed = value.steps[index]!;
    const remaining = value.steps.filter((_, i) => i !== index);
    const cleaned = remaining.map((step) => ({
      ...step,
      choices: step.choices.filter((c) => c.nextStepId !== removed.id),
    }));
    const startStepId =
      value.startStepId === removed.id ? (cleaned[0]?.id ?? "") : value.startStepId;
    onChange({ ...value, startStepId, steps: cleaned });
  };

  const handleAddChoice = (stepIndex: number) => {
    const step = value.steps[stepIndex]!;
    if (step.choices.length >= 3) return;
    const fallbackTarget =
      value.steps.find((s, i) => i !== stepIndex)?.id ?? "";
    updateStep(stepIndex, {
      choices: [...step.choices, { label: "", nextStepId: fallbackTarget }],
    });
  };

  const handleUpdateChoice = (
    stepIndex: number,
    choiceIndex: number,
    patch: { label?: string; nextStepId?: string },
  ) => {
    const step = value.steps[stepIndex]!;
    updateStep(stepIndex, {
      choices: step.choices.map((c, i) => (i === choiceIndex ? { ...c, ...patch } : c)),
    });
  };

  const handleRemoveChoice = (stepIndex: number, choiceIndex: number) => {
    const step = value.steps[stepIndex]!;
    updateStep(stepIndex, {
      choices: step.choices.filter((_, i) => i !== choiceIndex),
    });
  };

  return (
    <div className={cn("space-y-4", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-[var(--text)]">无代码步骤编辑器</span>
          <Badge tone="neutral" className="of-num">
            {value.steps.length} / 8 步
          </Badge>
        </div>
        <Button
          variant="secondary"
          size="sm"
          touch
          disabled={disabled || value.steps.length >= 8}
          onClick={handleAddStep}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>新增步骤</span>
        </Button>
      </div>

      {/* 起始步骤选择 */}
      <div className="flex flex-col gap-1.5 sm:max-w-[320px]">
        <label htmlFor="demo-start-step" className="text-[13px] font-medium text-[var(--text)]">
          起始步骤
        </label>
        <Select
          id="demo-start-step"
          value={value.startStepId}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, startStepId: e.target.value })}
        >
          {value.steps.map((s, idx) => (
            <option key={s.id} value={s.id}>
              {idx + 1}. {s.title.trim() || s.id}（{s.id}）
            </option>
          ))}
        </Select>
      </div>

      {/* 实时校验结果 */}
      {issues.length > 0 ? (
        <div
          role="alert"
          className="space-y-1 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2.5 text-[13px] text-[var(--danger)]"
        >
          <div className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>请修正以下步骤校验问题（共 {issues.length} 项）：</span>
          </div>
          <ul className="m-0 list-disc space-y-0.5 pl-5 leading-5">
            {issues.map((msg, i) => (
              <li key={i}>{msg}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div
          role="status"
          className="flex items-center gap-2 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3 py-2 text-[13px] text-[var(--mod-text)]"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>步骤结构校验通过：无循环、无孤立步骤，可从起点到达结束步骤。</span>
        </div>
      )}

      {/* 步骤卡片 */}
      <div className="space-y-3">
        {value.steps.map((step, sIdx) => {
          const isStart = value.startStepId === step.id;
          const isTerminal = step.choices.length === 0;
          return (
            <div
              key={step.id}
              className="space-y-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="of-num font-mono text-[12px] text-[var(--muted)]">
                    #{sIdx + 1} · {step.id}
                  </span>
                  {isStart ? <Badge tone="link">起点</Badge> : null}
                  {isTerminal ? <Badge tone="good">终点</Badge> : null}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  touch
                  disabled={disabled || value.steps.length <= 2}
                  onClick={() => handleRemoveStep(sIdx)}
                  aria-label={`删除步骤 ${step.id}`}
                  className="text-[var(--danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>删除</span>
                </Button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-[12px] font-medium text-[var(--text)]">
                    步骤标题（1–60 字）
                  </label>
                  <Input
                    value={step.title}
                    maxLength={60}
                    disabled={disabled}
                    onChange={(e) => updateStep(sIdx, { title: e.target.value })}
                    placeholder="例如：第一步：输入模拟场景"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[12px] font-medium text-[var(--text)]">
                    可选展示图（仅限已通过检测的图片）
                  </label>
                  <Select
                    value={step.imageAssetId ?? ""}
                    disabled={disabled || mediaOptions.length === 0}
                    onChange={(e) => {
                      const picked = mediaOptions.find((m) => m.id === e.target.value);
                      updateStep(sIdx, {
                        imageAssetId: e.target.value || null,
                        imageAlt: picked?.alt || step.imageAlt || "",
                      });
                    }}
                  >
                    <option value="">不使用图片（纯文字步骤）</option>
                    {mediaOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>

              {step.imageAssetId ? (
                <div className="space-y-1">
                  <label className="text-[12px] font-medium text-[var(--text)]">
                    图片替代文字（Alt，最多 120 字）
                  </label>
                  <Input
                    value={step.imageAlt ?? ""}
                    maxLength={120}
                    disabled={disabled}
                    onChange={(e) => updateStep(sIdx, { imageAlt: e.target.value })}
                    placeholder="简要描述图中关键操作与状态"
                  />
                </div>
              ) : null}

              <div className="space-y-1">
                <label className="text-[12px] font-medium text-[var(--text)]">
                  步骤说明（1–300 字）
                </label>
                <Textarea
                  rows={2}
                  maxLength={300}
                  value={step.description}
                  disabled={disabled}
                  onChange={(e) => updateStep(sIdx, { description: e.target.value })}
                  placeholder="描述本步骤界面状态或用户需要观察的点"
                  className="text-[14px]"
                />
              </div>

              {/* 分支选项 */}
              <div className="space-y-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-[var(--text)]">
                    跳转选项（0–3 个；留空即为终点步骤）
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    touch
                    disabled={disabled || step.choices.length >= 3}
                    onClick={() => handleAddChoice(sIdx)}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>加选项</span>
                  </Button>
                </div>

                {step.choices.length === 0 ? (
                  <div className="space-y-1">
                    <label className="text-[12px] text-[var(--muted)]">
                      终点结果说明（最多 240 字）
                    </label>
                    <Textarea
                      rows={2}
                      maxLength={240}
                      value={step.resultSummary ?? ""}
                      disabled={disabled}
                      onChange={(e) => updateStep(sIdx, { resultSummary: e.target.value })}
                      placeholder="例如：演示结束，你已走完记账主流程。"
                      className="text-[14px]"
                    />
                  </div>
                ) : (
                  <div className="space-y-2">
                    {step.choices.map((choice, cIdx) => (
                      <div key={cIdx} className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <Input
                          value={choice.label}
                          maxLength={40}
                          disabled={disabled}
                          aria-label={`步骤 ${step.id} 第 ${cIdx + 1} 个选项文字`}
                          onChange={(e) =>
                            handleUpdateChoice(sIdx, cIdx, { label: e.target.value })
                          }
                          placeholder="选项按钮文案（最多 40 字）"
                          className="flex-1 text-[14px]"
                        />
                        <Select
                          value={choice.nextStepId}
                          disabled={disabled}
                          aria-label={`步骤 ${step.id} 第 ${cIdx + 1} 个选项目标步骤`}
                          onChange={(e) =>
                            handleUpdateChoice(sIdx, cIdx, { nextStepId: e.target.value })
                          }
                          className="sm:w-[200px]"
                        >
                          <option value="">选择目标步骤…</option>
                          {value.steps
                            .filter((target) => target.id !== step.id)
                            .map((target) => (
                              <option key={target.id} value={target.id}>
                                → {target.title.trim() || target.id}
                              </option>
                            ))}
                        </Select>
                        <Button
                          variant="ghost"
                          size="sm"
                          touch
                          disabled={disabled}
                          onClick={() => handleRemoveChoice(sIdx, cIdx)}
                          aria-label="移除该选项"
                          className="shrink-0 text-[var(--danger)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
