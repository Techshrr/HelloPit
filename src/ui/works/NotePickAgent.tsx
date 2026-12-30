"use client";

import * as React from "react";
import { ShieldCheck } from "lucide-react";
import { Badge, Button, Textarea } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export interface NotePickExperienceInput {
  kind: "agent_rule";
  schemaVersion: 1;
  values: {
    itemCount: number;
    unassignedCount: number;
  };
}

export interface NotePickAgentProps {
  versionId?: string;
  versionLabel?: string;
  onRecordExperience?: (input: NotePickExperienceInput) => void;
  className?: string;
}

interface PresetSample {
  id: string;
  label: string;
  text: string;
}

const PRESET_SAMPLES: ReadonlyArray<PresetSample> = [
  {
    id: "release",
    label: "版本发布清单",
    text: [
      "- 核对数据库迁移回滚脚本",
      "- 修复窄屏导航按钮换行报错",
      "- 补充版本更新日志说明",
      "- 执行类型检查并部署测试机",
      "- 整理待下周讨论的优化想法",
    ].join("\n"),
  },
  {
    id: "bugfix",
    label: "接口排查备忘",
    text: [
      "1. 排查列表分页重复返回的问题",
      "2. 编写边界测试验收零条结果空态",
      "3. 记录复现步骤到说明文档",
      "4. 确认告警阈值设置是否合理",
    ].join("\n"),
  },
  {
    id: "reading",
    label: "周末阅读整理",
    text: [
      "整理关于缓存失效策略的笔记文档",
      "检查示例脚本输出是否一致",
      "试着画一张流程草图",
    ].join("\n"),
  },
];

type BucketKey = "bug" | "verify" | "docs" | "ship" | "unassigned";

const BUCKETS: ReadonlyArray<{ key: BucketKey; label: string; hint: string }> = [
  { key: "bug", label: "问题排查", hint: "匹配：修复 / bug / 排查 / 报错 / 异常" },
  { key: "verify", label: "验证验收", hint: "匹配：测试 / 验收 / 检查 / 核对 / 边界" },
  { key: "docs", label: "文档说明", hint: "匹配：文档 / 说明 / 记录 / 日志 / 笔记" },
  { key: "ship", label: "构建发布", hint: "匹配：发布 / 上线 / 构建 / 部署 / 迁移" },
  { key: "unassigned", label: "待分配", hint: "未命中固定关键词" },
];

function classifyLine(line: string): BucketKey {
  const lower = line.toLowerCase();
  if (/修复|bug|排查|报错|异常|故障|重复/.test(lower)) return "bug";
  if (/测试|验收|检查|核对|边界|确认/.test(lower)) return "verify";
  if (/文档|说明|记录|日志|笔记|整理/.test(lower)) return "docs";
  if (/发布|上线|构建|部署|迁移/.test(lower)) return "ship";
  return "unassigned";
}

function splitTasksLocally(raw: string): Array<{ id: number; text: string; bucket: BucketKey }> {
  const lines = raw.split(/\r?\n/);
  const result: Array<{ id: number; text: string; bucket: BucketKey }> = [];
  for (const rawLine of lines) {
    const cleaned = rawLine
      .trim()
      .replace(/^(?:[-*•]\s+|\d+[.)、]\s*)/, "")
      .trim();
    if (!cleaned) continue;
    result.push({
      id: result.length + 1,
      text: cleaned.slice(0, 160),
      bucket: classifyLine(cleaned),
    });
    if (result.length >= 100) break;
  }
  return result;
}

export default function NotePickAgent({
  versionLabel = "受控模块",
  onRecordExperience,
  className,
}: NotePickAgentProps) {
  const [selectedPreset, setSelectedPreset] = React.useState<string>(PRESET_SAMPLES[0]!.id);
  const [inputText, setInputText] = React.useState<string>(PRESET_SAMPLES[0]!.text);
  const [recordedNotice, setRecordedNotice] = React.useState<string | null>(null);
  const textareaId = React.useId();

  const items = React.useMemo(() => splitTasksLocally(inputText), [inputText]);
  const unassignedCount = React.useMemo(
    () => items.filter((item) => item.bucket === "unassigned").length,
    [items],
  );
  const grouped = React.useMemo(() => {
    const map: Record<BucketKey, typeof items> = {
      bug: [],
      verify: [],
      docs: [],
      ship: [],
      unassigned: [],
    };
    for (const item of items) {
      map[item.bucket].push(item);
    }
    return map;
  }, [items]);

  const handleSelectPreset = (preset: PresetSample) => {
    setSelectedPreset(preset.id);
    setInputText(preset.text);
    setRecordedNotice(null);
  };

  const handleRecord = () => {
    if (!onRecordExperience || items.length === 0) return;
    const safeCount = Math.min(100, Math.max(1, items.length));
    const safeUnassigned = Math.min(safeCount, Math.max(0, unassignedCount));
    onRecordExperience({
      kind: "agent_rule",
      schemaVersion: 1,
      values: {
        itemCount: safeCount,
        unassignedCount: safeUnassigned,
      },
    });
    setRecordedNotice(`已记录条数：共 ${safeCount} 条，其中待分配 ${safeUnassigned} 条（不含原文）`);
  };

  return (
    <div data-module="note-pick" className={cn("of-panel overflow-hidden", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--soft)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-[var(--text)]">摘记分拣助手</span>
          <Badge tone="neutral">{versionLabel}</Badge>
        </div>
        <div className="of-num flex items-center gap-2 text-[13px] text-[var(--muted)]">
          <span>共 {items.length} 条</span>
          <span>·</span>
          <span>待分配 {unassignedCount} 条</span>
        </div>
      </div>

      <div className="space-y-4 p-4">
        {/* 诚实的能力边界提示 */}
        <div className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--op-border)] bg-[var(--op-bg)] px-3 py-2.5 text-[13px] leading-5 text-[var(--op-text)]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>规则演示 · 数据仅在本地处理（未接入大模型，无账号/网络权限）</span>
        </div>

        {/* 固定公开示例选择 */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] text-[var(--muted)]">示例文本：</span>
          {PRESET_SAMPLES.map((preset) => (
            <Button
              key={preset.id}
              variant={selectedPreset === preset.id ? "primary" : "secondary"}
              size="sm"
              touch
              onClick={() => handleSelectPreset(preset)}
            >
              {preset.label}
            </Button>
          ))}
        </div>

        {/* 本地纯文本输入（零联网、零持久化） */}
        <div className="space-y-1.5">
          <label htmlFor={textareaId} className="block text-[13px] font-medium text-[var(--text)]">
            每行一条备忘（仅在当前浏览器内存按关键词规则拆解，最多 100 条）
          </label>
          <Textarea
            id={textareaId}
            rows={5}
            value={inputText}
            onChange={(e) => {
              setInputText(e.target.value);
              setSelectedPreset("");
              setRecordedNotice(null);
            }}
            placeholder="例如：- 修复登录按钮错位"
            className="text-[14px] leading-6"
          />
        </div>

        {/* 纯文本分类结果 */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {BUCKETS.map((bucket) => {
            const list = grouped[bucket.key];
            return (
              <div
                key={bucket.key}
                className="flex flex-col gap-1.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[var(--text)]">{bucket.label}</span>
                  <Badge tone={bucket.key === "unassigned" && list.length > 0 ? "warn" : "neutral"} className="of-num">
                    {list.length}
                  </Badge>
                </div>
                <p className="m-0 text-[11px] text-[var(--muted)]">{bucket.hint}</p>
                {list.length === 0 ? (
                  <p className="mt-1 mb-0 text-[12px] text-[var(--muted)]">暂无条目</p>
                ) : (
                  <ul className="mt-1 mb-0 list-disc space-y-1 pl-4 text-[13px] leading-5 text-[var(--text)]">
                    {list.map((item) => (
                      <li key={item.id} className="break-words">
                        {item.text}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
          <p className="m-0 text-[12px] text-[var(--muted)]">
            仅记录拆解条数与待分配数，不会发送或保存任何原文内容。
          </p>
          {onRecordExperience ? (
            <Button
              variant="primary"
              touch
              disabled={items.length === 0}
              onClick={handleRecord}
            >
              记录拆解条数
            </Button>
          ) : null}
        </div>

        {recordedNotice ? (
          <p role="status" aria-live="polite" className="m-0 text-[13px] text-[var(--good)]">
            {recordedNotice}
          </p>
        ) : null}
      </div>
    </div>
  );
}
