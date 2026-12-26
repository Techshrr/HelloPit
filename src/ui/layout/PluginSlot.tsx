"use client";

import * as React from "react";

/**
 * 仓内静态白名单 UI 槽位（对齐 docs/02-architecture.md）。
 * 严禁动态执行第三方脚本或任意外部组件。
 */
export const PLUGIN_SLOT_NAMES = [
  "header.after",
  "home.sidebar",
  "topic.afterBody",
  "editor.beforeSubmit",
  "footer.before",
] as const;

export type PluginSlotName = (typeof PLUGIN_SLOT_NAMES)[number];

export interface PluginSlotEntry {
  id: string;
  priority: number;
  render: (context?: Record<string, unknown>) => React.ReactNode;
}

export type PluginSlotRegistry = Partial<Record<PluginSlotName, ReadonlyArray<PluginSlotEntry>>>;

/** 默认仓内静态注册表（空槽零 DOM） */
export const DEFAULT_SLOT_REGISTRY: Readonly<PluginSlotRegistry> = Object.freeze({});

export interface SlotErrorBoundaryProps {
  slotName: string;
  entryId: string;
  children: React.ReactNode;
  onError?: (error: Error, meta: { slotName: string; entryId: string }) => void;
}

interface SlotErrorBoundaryState {
  hasError: boolean;
}

/**
 * 槽位级错误边界：单个扩展异常绝不拖垮主页面或同槽其他扩展。
 */
export class SlotErrorBoundary extends React.Component<
  SlotErrorBoundaryProps,
  SlotErrorBoundaryState
> {
  public override state: SlotErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): SlotErrorBoundaryState {
    return { hasError: true };
  }

  public override componentDidCatch(error: Error): void {
    this.props.onError?.(error, {
      slotName: this.props.slotName,
      entryId: this.props.entryId,
    });
  }

  public override render(): React.ReactNode {
    if (this.state.hasError) {
      return null;
    }
    return this.props.children;
  }
}

export function isAllowedSlotName(name: string): name is PluginSlotName {
  return (PLUGIN_SLOT_NAMES as readonly string[]).includes(name);
}

export function getSortedSlotEntries(
  name: PluginSlotName,
  registry: PluginSlotRegistry = DEFAULT_SLOT_REGISTRY,
): PluginSlotEntry[] {
  const entries = registry[name];
  if (!entries || entries.length === 0) return [];
  // docs/02：按优先级再按唯一名称排序
  return [...entries].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.id.localeCompare(b.id);
  });
}

export interface PluginSlotProps {
  name: PluginSlotName;
  context?: Record<string, unknown>;
  registry?: PluginSlotRegistry;
  onSlotError?: SlotErrorBoundaryProps["onError"];
}

/**
 * 静态白名单槽位渲染器：
 * - 空槽严格返回 null（零 DOM 节点）
 * - 每个注册项独立包裹 SlotErrorBoundary，异常隔离不影响主页面
 */
export function PluginSlot({
  name,
  context,
  registry = DEFAULT_SLOT_REGISTRY,
  onSlotError,
}: PluginSlotProps) {
  if (!isAllowedSlotName(name)) {
    return null;
  }
  const entries = getSortedSlotEntries(name, registry);
  if (entries.length === 0) {
    return null;
  }

  return (
    <>
      {entries.map((entry) => (
        <SlotErrorBoundary
          key={entry.id}
          slotName={name}
          entryId={entry.id}
          onError={onSlotError}
        >
          {entry.render(context)}
        </SlotErrorBoundary>
      ))}
    </>
  );
}
