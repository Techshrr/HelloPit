"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Command, defaultFilter } from "cmdk";
import {
  Award,
  Bookmark,
  CalendarCheck,
  ChartNoAxesColumn,
  Compass,
  FileText,
  Gift,
  History,
  Layers,
  ListChecks,
  MessagesSquare,
  Monitor,
  Moon,
  PenLine,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Ticket,
  Upload,
  User,
} from "lucide-react";
import type { ThemePreference } from "@/ui/appearance/preferences";
import { cn } from "@/ui/utils/cn";
import { useAppearance } from "./AppearanceProvider";
import {
  getCommandPaletteLinks,
  type CommandPaletteLinkDef,
  type NavIconKey,
  type NavUserLike,
  type PublicFeatureFlags,
} from "./nav-model";

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean, options?: { skipFocusRestore?: boolean }) => void;
  user?: NavUserLike | null;
  features?: Partial<PublicFeatureFlags>;
}

const GROUP_LABELS: Record<CommandPaletteLinkDef["group"], string> = {
  create: "创作",
  browse: "导航与发现",
  personal: "我的",
  manage: "治理工作台",
};

function renderCommandIcon(iconKey: NavIconKey) {
  const cls = "h-4 w-4 shrink-0 text-[var(--muted)]";
  switch (iconKey) {
    case "discussions":
      return <MessagesSquare className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "works":
      return <Layers className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "discover":
      return <Compass className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "samples":
      return <Sparkles className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "recent":
      return <History className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "giveaways":
      return <Ticket className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "my-prizes":
      return <Gift className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "rankings":
      return <ChartNoAxesColumn className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "growth":
      return <Award className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "checkin":
      return <CalendarCheck className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "tasks":
      return <ListChecks className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "bookmarks":
      return <Bookmark className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "drafts":
      return <FileText className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "compose":
      return <PenLine className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "publish-work":
      return <Upload className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "search":
      return <Search className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "profile":
      return <User className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "settings":
      return <Settings className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "mod":
      return <ShieldCheck className={cls} strokeWidth={1.8} aria-hidden="true" />;
    case "admin":
      return <Settings className={cls} strokeWidth={1.8} aria-hidden="true" />;
    default:
      return <MessagesSquare className={cls} strokeWidth={1.8} aria-hidden="true" />;
  }
}

/**
 * 兼容中文子串与英文关键词的轻过滤函数。
 */
function commandPaletteFilter(value: string, search: string, keywords?: string[]): number {
  const q = search.trim().toLowerCase();
  if (!q) return 1;
  const haystacks = [value, ...(keywords ?? [])].map((s) => s.toLowerCase());
  for (const h of haystacks) {
    if (h === q) return 1;
    if (h.startsWith(q)) return 0.9;
    if (h.includes(q)) return 0.75;
  }
  return defaultFilter(value, search, keywords);
}

const THEME_ITEMS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  keywords: string[];
}> = [
  { value: "light", label: "切换为浅色主题", keywords: ["浅色", "亮色", "白天", "light", "sun"] },
  { value: "dark", label: "切换为深色主题", keywords: ["深色", "暗色", "夜间", "dark", "moon"] },
  { value: "system", label: "跟随系统外观", keywords: ["系统", "自动", "外观", "system", "auto"] },
];

/**
 * 快捷命令面板（基于 cmdk@1.1.1，由 SiteHeader 按需懒加载）：
 * - 单一模态层（直接使用 Command.Dialog，绝不嵌套项目 Dialog）
 * - 严格从 nav-model 读取权限与功能开关过滤后的导航项
 * - 复用 AppearanceProvider 实现浅色 / 深色 / 跟随系统三态切换，零第二份存储
 * - 仅提供安全跳转与本地外观切换，绝无发布/删除/封禁/外跳一键执行动作
 */
export function CommandPalette({
  open,
  onOpenChange,
  user = null,
  features,
}: CommandPaletteProps) {
  const router = useRouter();
  const { prefs, effectiveTheme, updatePrefs, setModalOpen } = useAppearance();
  const [search, setSearch] = React.useState("");
  const inputRef = React.useRef<HTMLInputElement>(null);

  const links = React.useMemo(
    () => getCommandPaletteLinks(features, user),
    [features, user],
  );

  const groupedLinks = React.useMemo(() => {
    const order: CommandPaletteLinkDef["group"][] = ["create", "browse", "personal", "manage"];
    return order
      .map((group) => ({
        group,
        label: GROUP_LABELS[group],
        items: links.filter((item) => item.group === group),
      }))
      .filter((entry) => entry.items.length > 0);
  }, [links]);

  React.useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const handleDialogOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        setSearch("");
      }
      onOpenChange(nextOpen);
    },
    [onOpenChange],
  );

  const handleNavigate = React.useCallback(
    (href: string) => {
      setSearch("");
      onOpenChange(false, { skipFocusRestore: true });
      router.push(href);
    },
    [onOpenChange, router],
  );

  const handleThemeSelect = React.useCallback(
    (theme: ThemePreference) => {
      updatePrefs({ theme });
      setSearch("");
      onOpenChange(false);
    },
    [onOpenChange, updatePrefs],
  );

  const handleOpenAppearanceModal = React.useCallback(() => {
    setSearch("");
    onOpenChange(false, { skipFocusRestore: true });
    setModalOpen(true);
  }, [onOpenChange, setModalOpen]);

  const itemClassName = cn(
    "flex min-h-[42px] cursor-pointer items-center justify-between gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-[14px] leading-5 text-[var(--text)] outline-none transition-colors duration-100",
    "data-[selected=true]:bg-[var(--soft)] data-[selected=true]:text-[var(--text)]",
    "data-[disabled=true]:cursor-not-allowed data-[disabled=true]:opacity-50",
  );

  return (
    <Command.Dialog
      open={open}
      onOpenChange={handleDialogOpenChange}
      label="快捷操作面板"
      filter={commandPaletteFilter}
      loop
      overlayClassName="of-dialog-backdrop fixed inset-0 z-50 bg-slate-950/45"
      contentClassName={cn(
        "of-dialog-panel fixed top-[12vh] left-1/2 z-50 w-[calc(100%-24px)] max-w-[560px] -translate-x-1/2 overflow-hidden rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-xl outline-none",
      )}
    >
      {/* 中文无障碍标题与说明（sr-only，避免额外视觉噪点） */}
      <span className="sr-only">
        快捷操作面板：搜索导航、创作入口与外观切换，使用上下方向键选择，回车执行，Esc 关闭。
      </span>

      <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-2.5">
        <Search
          className="h-4 w-4 shrink-0 text-[var(--muted)]"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <Command.Input
          ref={inputRef}
          value={search}
          onValueChange={setSearch}
          placeholder="输入命令或页面名称，例如：草稿、搜索、深色…"
          aria-label="筛选快捷操作"
          className="h-8 min-w-0 flex-1 border-0 bg-transparent p-0 text-[15px] text-[var(--text)] placeholder:text-[13px] placeholder:text-[var(--muted)] outline-none focus:outline-none focus-visible:outline-none"
        />
        <kbd
          aria-hidden="true"
          className="of-kbd hidden shrink-0 sm:inline-flex"
        >
          Esc
        </kbd>
      </div>

      <Command.List
        label="快捷操作列表"
        className="max-h-[min(60vh,420px)] overflow-y-auto overscroll-contain p-2"
      >
        <Command.Empty className="px-4 py-8 text-center text-[13px] text-[var(--muted)]">
          未找到匹配的快捷操作，试试搜索“讨论”“收藏”或“深色”。
        </Command.Empty>

        {groupedLinks.map((section, idx) => (
          <React.Fragment key={section.group}>
            {idx > 0 ? (
              <Command.Separator className="my-1.5 h-px bg-[var(--border)]" />
            ) : null}
            <Command.Group
              heading={section.label}
              className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--muted)]"
            >
              {section.items.map((item) => (
                <Command.Item
                  key={item.id}
                  value={item.label}
                  keywords={item.keywords}
                  onSelect={() => handleNavigate(item.href)}
                  className={itemClassName}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {renderCommandIcon(item.iconKey)}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.hint ? (
                    <span className="hidden shrink-0 text-[12px] text-[var(--muted)] sm:inline">
                      {item.hint}
                    </span>
                  ) : null}
                </Command.Item>
              ))}
            </Command.Group>
          </React.Fragment>
        ))}

        <Command.Separator className="my-1.5 h-px bg-[var(--border)]" />

        <Command.Group
          heading="外观切换"
          className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-[var(--muted)]"
        >
          {THEME_ITEMS.map((item) => {
            const active = prefs.theme === item.value;
            return (
              <Command.Item
                key={`theme-${item.value}`}
                value={item.label}
                keywords={item.keywords}
                onSelect={() => handleThemeSelect(item.value)}
                className={itemClassName}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  {item.value === "system" ? (
                    <Monitor className="h-4 w-4 shrink-0 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
                  ) : (
                    <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                      <Sun
                        className={cn(
                          "absolute inset-0 h-4 w-4 text-[var(--muted)] transition-opacity motion-reduce:transition-none",
                          item.value === "light" || effectiveTheme === "light"
                            ? item.value === "light"
                              ? "opacity-100"
                              : "opacity-0"
                            : "opacity-0",
                        )}
                        style={{ transitionDuration: "140ms" }}
                        strokeWidth={1.8}
                      />
                      <Moon
                        className={cn(
                          "absolute inset-0 h-4 w-4 text-[var(--muted)] transition-opacity motion-reduce:transition-none",
                          item.value === "dark" ? "opacity-100" : "opacity-0",
                        )}
                        style={{ transitionDuration: "140ms" }}
                        strokeWidth={1.8}
                      />
                    </span>
                  )}
                  <span className="truncate">{item.label}</span>
                </span>
                {active ? (
                  <span className="shrink-0 text-[12px] font-medium text-[var(--accent)]">
                    当前使用
                  </span>
                ) : null}
              </Command.Item>
            );
          })}
          <Command.Item
            value="打开显示偏好设置"
            keywords={["强调色", "字号", "宽度", "主题", "偏好", "appearance"]}
            onSelect={handleOpenAppearanceModal}
            className={itemClassName}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <SlidersHorizontal
                className="h-4 w-4 shrink-0 text-[var(--muted)]"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              <span className="truncate">打开显示偏好设置</span>
            </span>
            <span className="hidden shrink-0 text-[12px] text-[var(--muted)] sm:inline">
              配色、字号与宽度
            </span>
          </Command.Item>
        </Command.Group>
      </Command.List>

      <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg)]/50 px-3.5 py-2 text-[12px] text-[var(--muted)]">
        <span className="inline-flex items-center gap-1.5">
          <kbd className="of-kbd">↑↓</kbd>
          <span>选择</span>
          <kbd className="of-kbd ml-1">Enter</kbd>
          <span>跳转</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <kbd className="of-kbd">/</kbd>
          <span>搜索正文</span>
        </span>
      </div>
    </Command.Dialog>
  );
}
