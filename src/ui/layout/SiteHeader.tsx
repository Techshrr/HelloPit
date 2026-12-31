"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Award,
  Bookmark,
  CalendarCheck,
  ChartNoAxesColumn,
  Command as CommandIcon,
  Compass,
  Gift,
  Layers,
  ListChecks,
  LogOut,
  Menu,
  Moon,
  PenLine,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Ticket,
  User,
} from "lucide-react";
import { SiteBrand, type SiteBrandProps } from "@/ui/brand/SiteBrand";
import { clearCsrfCache } from "@/ui/forum/api-client";
import { buttonClasses, Dropdown, LevelBadge, type DropdownItem } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
import { useAppearance } from "./AppearanceProvider";
import { AppearanceModal } from "./AppearanceModal";
import {
  getPrimaryNavLinks,
  getUserMenuDefs,
  resolveNavFeatures,
  type NavIconKey,
  type NavUserLike,
  type PublicFeatureFlags,
} from "./nav-model";

export type { PublicFeatureFlags };

export interface HeaderUser extends NavUserLike {
  id: string;
  username: string;
  displayName: string;
  level?: number;
  role?: "user" | "moderator" | "admin" | "owner";
}

export interface SearchSuggestion {
  id: string;
  label: string;
  href: string;
  hint?: string;
}

export interface SiteHeaderProps {
  brand: Pick<
    SiteBrandProps,
    "name" | "shortName" | "logoUrl" | "darkLogoUrl" | "iconUrl" | "brandVersion"
  > & {
    /** 可选传入公开站点配置，确保未显式传 features 时仍能从 brand.config.features 派生 */
    config?: { features?: Partial<PublicFeatureFlags> };
    registrationAvailable?: boolean;
    aboutPublished?: boolean;
  };
  user?: HeaderUser | null;
  searchSuggestions?: ReadonlyArray<SearchSuggestion>;
  activePath?: string;
  onOpenMobileNav?: () => void;
  showComposeButton?: boolean;
  /** 公开站点功能开关：与 brand.config.features 合并，未开启字段严格按 false 处理 */
  features?: PublicFeatureFlags;
  /** 注册可用性覆盖（缺省取 brand.registrationAvailable，仍未知时 fail-closed 为 false） */
  registrationAvailable?: boolean;
  className?: string;
}

// 仅在用户首次打开快捷面板时懒加载 CommandPalette 与 cmdk，确保首屏未打开前 0 KB 加载
const LazyCommandPalette = React.lazy(() =>
  import("./CommandPalette").then((mod) => ({ default: mod.CommandPalette })),
);

function renderMenuIcon(iconKey: NavIconKey) {
  const cls = "h-4 w-4";
  switch (iconKey) {
    case "profile":
      return <User className={cls} strokeWidth={1.8} />;
    case "bookmarks":
      return <Bookmark className={cls} strokeWidth={1.8} />;
    case "works":
      return <Layers className={cls} strokeWidth={1.8} />;
    case "discover":
      return <Compass className={cls} strokeWidth={1.8} />;
    case "growth":
      return <Award className={cls} strokeWidth={1.8} />;
    case "checkin":
      return <CalendarCheck className={cls} strokeWidth={1.8} />;
    case "tasks":
      return <ListChecks className={cls} strokeWidth={1.8} />;
    case "rankings":
      return <ChartNoAxesColumn className={cls} strokeWidth={1.8} />;
    case "giveaways":
      return <Ticket className={cls} strokeWidth={1.8} />;
    case "my-prizes":
      return <Gift className={cls} strokeWidth={1.8} />;
    case "settings":
      return <Settings className={cls} strokeWidth={1.8} />;
    case "mod":
      return <ShieldCheck className={cls} strokeWidth={1.8} />;
    case "admin":
      return <Settings className={cls} strokeWidth={1.8} />;
    case "logout":
      return <LogOut className={cls} strokeWidth={1.8} />;
    default:
      return null;
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  // 保护富文本/Markdown 编辑器（如编辑器内 Ctrl+K 插入链接），绝不抢键
  if (
    target.closest(
      '[contenteditable="true"], [contenteditable=""], [role="textbox"], .ProseMirror, .CodeMirror, .cm-editor, [data-editor], [data-composer]',
    )
  ) {
    return true;
  }
  return false;
}

function hasOtherOpenDialog(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]'),
  );
}

/**
 * 全站顶栏：桌面 64px / 手机 52px。
 * - `/` 快捷键聚焦搜索框（输入态与对话框内不劫持），`Esc` 收起建议并失焦
 * - `Ctrl+K` / `⌘K` 与顶栏 `⌘` 按钮按需懒加载快捷命令面板（打开时派发 openforum:pause-runtime）
 * - 主导航与头像菜单统一由 nav-model.ts 派生
 * - 注册关闭时仅显示「登录」主按钮，不推广「注册」
 */
export function SiteHeader({
  brand,
  user = null,
  searchSuggestions = [],
  activePath = "/",
  onOpenMobileNav,
  showComposeButton = true,
  features,
  registrationAvailable,
  className,
}: SiteHeaderProps) {
  const router = useRouter();
  const { effectiveTheme, toggleQuickTheme, setModalOpen } = useAppearance();
  const searchRef = React.useRef<HTMLInputElement>(null);
  const searchWrapRef = React.useRef<HTMLDivElement>(null);
  const paletteTriggerRef = React.useRef<HTMLElement | null>(null);
  const [query, setQuery] = React.useState("");
  const [suggestOpen, setSuggestOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const [paletteEverOpened, setPaletteEverOpened] = React.useState(false);
  const [paletteOpen, setPaletteOpen] = React.useState(false);

  const resolvedFeatures = React.useMemo(
    () => resolveNavFeatures(features, brand.config?.features),
    [features, brand.config?.features],
  );
  const canRegister = registrationAvailable ?? brand.registrationAvailable ?? false;

  const openCommandPalette = React.useCallback(() => {
    if (typeof document !== "undefined") {
      paletteTriggerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    if (typeof window !== "undefined") {
      // 通知运行中作品暂停，关闭面板后不自动续玩
      window.dispatchEvent(new CustomEvent("openforum:pause-runtime"));
    }
    setSuggestOpen(false);
    setActiveIndex(-1);
    setPaletteEverOpened(true);
    setPaletteOpen(true);
  }, []);

  const handlePaletteOpenChange = React.useCallback(
    (nextOpen: boolean, options?: { skipFocusRestore?: boolean }) => {
      if (nextOpen) {
        openCommandPalette();
        return;
      }
      setPaletteOpen(false);
      if (!options?.skipFocusRestore && typeof window !== "undefined") {
        const target = paletteTriggerRef.current;
        window.requestAnimationFrame(() => {
          if (target && document.contains(target)) {
            target.focus();
          }
        });
      }
    },
    [openCommandPalette],
  );

  const filteredSuggestions = React.useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return searchSuggestions.slice(0, 6);
    return searchSuggestions
      .filter(
        (item) =>
          item.label.toLowerCase().includes(trimmed) ||
          (item.hint && item.hint.toLowerCase().includes(trimmed)),
      )
      .slice(0, 6);
  }, [query, searchSuggestions]);

  React.useEffect(() => {
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      // IME 组合输入期间绝不拦截
      if (event.isComposing || event.keyCode === 229) return;

      const isModK =
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k";

      if (isModK) {
        if (isEditableElement(event.target)) return;
        if (paletteOpen) {
          event.preventDefault();
          handlePaletteOpenChange(false);
          return;
        }
        if (hasOtherOpenDialog()) return;
        event.preventDefault();
        openCommandPalette();
        return;
      }

      if (
        event.key === "/" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isEditableElement(event.target) &&
        !paletteOpen &&
        !hasOtherOpenDialog()
      ) {
        if (searchRef.current && searchRef.current.offsetParent !== null) {
          event.preventDefault();
          searchRef.current.focus();
          searchRef.current.select();
        }
      }
    };
    document.addEventListener("keydown", onGlobalKeyDown);
    return () => document.removeEventListener("keydown", onGlobalKeyDown);
  }, [handlePaletteOpenChange, openCommandPalette, paletteOpen]);

  React.useEffect(() => {
    if (!suggestOpen) return;
    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (searchWrapRef.current && target && !searchWrapRef.current.contains(target)) {
        setSuggestOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown, { passive: true });
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
    };
  }, [suggestOpen]);

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setSuggestOpen(false);
      setActiveIndex(-1);
      searchRef.current?.blur();
      return;
    }
    if (!suggestOpen || filteredSuggestions.length === 0) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filteredSuggestions.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex(
        (prev) => (prev - 1 + filteredSuggestions.length) % filteredSuggestions.length,
      );
    } else if (event.key === "Enter" && activeIndex >= 0) {
      const target = filteredSuggestions[activeIndex];
      if (target) {
        event.preventDefault();
        setSuggestOpen(false);
        setActiveIndex(-1);
        router.push(target.href);
      }
    }
  };

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = query.trim();
    setSuggestOpen(false);
    setActiveIndex(-1);
    router.push(trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : "/search");
  };

  const handleLogout = React.useCallback(async () => {
    try {
      const ctxRes = await fetch("/api/auth/context", {
        credentials: "same-origin",
        cache: "no-store",
      });
      const ctxJson = (await ctxRes.json().catch(() => null)) as {
        ok?: boolean;
        data?: { csrf?: string };
      } | null;
      const csrf = ctxJson?.data?.csrf ?? "";
      const res = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: "{}",
      });
      if (res.ok) {
        clearCsrfCache();
        router.push("/");
        router.refresh();
      }
    } catch {
      // 网络失败保持当前页面
    }
  }, [router]);

  const visiblePrimaryLinks = React.useMemo(
    () => getPrimaryNavLinks(resolvedFeatures),
    [resolvedFeatures],
  );

  const userMenuItems = React.useMemo<DropdownItem[]>(() => {
    const defs = getUserMenuDefs(user, resolvedFeatures);
    return defs.map((def) => ({
      id: def.id,
      label: def.label,
      href: def.href,
      danger: def.danger,
      dividerBefore: def.dividerBefore,
      icon: renderMenuIcon(def.iconKey),
      onSelect: def.action === "logout" ? () => void handleLogout() : undefined,
    }));
  }, [user, resolvedFeatures, handleLogout]);

  const avatarInitial = React.useMemo(() => {
    const trimmed = user?.displayName.trim() ?? "";
    if (!trimmed) return "?";
    try {
      const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(trimmed);
      const first = seg[Symbol.iterator]().next();
      return first.done ? "?" : first.value.segment;
    } catch {
      return Array.from(trimmed)[0] ?? "?";
    }
  }, [user?.displayName]);

  return (
    <>
      <header
        className={cn(
          "sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]",
          className,
        )}
      >
        <div className="of-container of-header-inner flex items-center gap-1.5 sm:gap-4">
          {onOpenMobileNav ? (
            <button
              type="button"
              onClick={onOpenMobileNav}
              aria-label="打开分区导航"
              title="分区导航"
              className="of-press inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--text)] of-hover-surface cursor-pointer sm:h-10 sm:w-10 min-[850px]:hidden"
            >
              <Menu className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
            </button>
          ) : null}

          <SiteBrand
            name={brand.name}
            shortName={brand.shortName}
            logoUrl={brand.logoUrl}
            darkLogoUrl={brand.darkLogoUrl}
            iconUrl={brand.iconUrl}
            brandVersion={brand.brandVersion}
            effectiveTheme={effectiveTheme}
            className="shrink"
          />

          <nav
            aria-label="主导航"
            className="ml-2 hidden items-center gap-1 lg:flex"
          >
            {visiblePrimaryLinks.map((link) => {
              const isCurrent =
                link.href === "/"
                  ? activePath === "/"
                  : activePath.startsWith(link.href);
              return (
                <Link
                  key={link.id}
                  href={link.href}
                  aria-current={isCurrent ? "page" : undefined}
                  className={cn(
                    "of-press rounded-[var(--radius-control)] px-3 py-1.5 text-[14px] whitespace-nowrap",
                    isCurrent
                      ? "bg-[var(--soft)] font-semibold text-[var(--text)]"
                      : "text-[var(--muted)] of-hover-surface hover:text-[var(--text)]",
                  )}
                >
                  {link.label}
                </Link>
              );
            })}
          </nav>

          <div className="min-w-0 flex-1" />

          {/* 桌面搜索框 */}
          <div
            ref={searchWrapRef}
            className="relative hidden w-[220px] shrink-0 min-[850px]:block lg:w-[272px]"
          >
            <form role="search" onSubmit={handleSearchSubmit}>
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-[var(--muted)]"
                strokeWidth={1.8}
                aria-hidden="true"
              />
              <input
                ref={searchRef}
                type="search"
                name="q"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSuggestOpen(true);
                  setActiveIndex(-1);
                }}
                onFocus={() => setSuggestOpen(true)}
                onKeyDown={handleSearchKeyDown}
                placeholder="搜索主题、标签或作者"
                aria-label="搜索主题、标签或作者"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={suggestOpen && filteredSuggestions.length > 0}
                aria-controls="of-header-search-suggestions"
                aria-activedescendant={
                  suggestOpen && activeIndex >= 0 && filteredSuggestions[activeIndex]
                    ? `of-search-opt-${filteredSuggestions[activeIndex].id}`
                    : undefined
                }
                autoComplete="off"
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] pr-8 pl-8 text-[16px] text-[var(--text)] placeholder:text-[13px] placeholder:text-[var(--muted)] transition-[border-color,background-color] duration-150 focus:border-[var(--accent)] focus:bg-[var(--surface)]"
              />
              {!query && !suggestOpen ? (
                <kbd
                  aria-hidden="true"
                  className="of-kbd pointer-events-none absolute top-1/2 right-2 -translate-y-1/2"
                >
                  /
                </kbd>
              ) : null}
            </form>

            {suggestOpen && filteredSuggestions.length > 0 ? (
              <ul
                id="of-header-search-suggestions"
                role="listbox"
                aria-label="搜索建议"
                style={{ ["--transform-origin" as string]: "top center" }}
                className="of-popover m-0 list-none absolute top-[calc(100%+6px)] right-0 left-0 z-40 overflow-hidden rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] py-1 shadow-md"
              >
                {filteredSuggestions.map((item, idx) => (
                  <li
                    key={item.id}
                    id={`of-search-opt-${item.id}`}
                    role="option"
                    aria-selected={idx === activeIndex}
                  >
                    <Link
                      href={item.href}
                      onClick={() => {
                        setSuggestOpen(false);
                        setActiveIndex(-1);
                      }}
                      className={cn(
                        "flex items-center justify-between gap-2 px-3 py-2 text-[14px] text-[var(--text)]",
                        idx === activeIndex
                          ? "bg-[var(--soft)] font-medium"
                          : "of-hover-surface",
                      )}
                    >
                      <span className="truncate">{item.label}</span>
                      {item.hint ? (
                        <span className="shrink-0 text-[12px] text-[var(--muted)]">
                          {item.hint}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1.5">
            {/* 快捷操作按钮：手机端显示 ⌘ 按钮，桌面端显示紧凑 Ctrl+K / ⌘ 入口 */}
            <button
              type="button"
              onClick={openCommandPalette}
              aria-label="快捷操作"
              title="快捷操作（Ctrl+K / ⌘K）"
              aria-haspopup="dialog"
              aria-expanded={paletteOpen}
              className="of-press inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--muted)] of-hover-surface cursor-pointer min-[850px]:w-auto min-[850px]:gap-1 min-[850px]:border min-[850px]:border-[var(--border)] min-[850px]:px-2"
            >
              <CommandIcon className="h-[17px] w-[17px]" strokeWidth={1.8} aria-hidden="true" />
              <span className="hidden text-[12px] font-medium min-[850px]:inline">K</span>
            </button>

            {/* 移动端搜索入口（<480px 优先保完整品牌名与登录/注册，搜索在抽屉顶部直达） */}
            <Link
              href="/search"
              aria-label="搜索"
              title="搜索"
              className="of-press hidden h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--muted)] of-hover-surface min-[480px]:inline-flex min-[850px]:hidden"
            >
              <Search className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />
            </Link>

            {/* 移动端顶栏发布入口 */}
            {showComposeButton ? (
              <Link
                href="/new"
                aria-label="发布主题"
                title="发布主题"
                className="of-press hidden h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--text)] of-hover-surface min-[420px]:inline-flex min-[850px]:hidden"
              >
                <PenLine className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />
              </Link>
            ) : null}

            {/* 明暗快速切换（太阳/月亮 140ms 柔和淡入淡出） */}
            <button
              type="button"
              onClick={toggleQuickTheme}
              aria-label={effectiveTheme === "dark" ? "切换为浅色主题" : "切换为深色主题"}
              title={effectiveTheme === "dark" ? "切换为浅色" : "切换为深色"}
              className="of-press relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--muted)] of-hover-surface cursor-pointer"
            >
              <Sun
                className={cn(
                  "absolute h-[18px] w-[18px] transition-opacity motion-reduce:transition-none",
                  effectiveTheme === "dark" ? "opacity-100" : "opacity-0",
                )}
                style={{ transitionDuration: "140ms" }}
                strokeWidth={1.8}
                aria-hidden="true"
              />
              <Moon
                className={cn(
                  "absolute h-[18px] w-[18px] transition-opacity motion-reduce:transition-none",
                  effectiveTheme === "dark" ? "opacity-0" : "opacity-100",
                )}
                style={{ transitionDuration: "140ms" }}
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>

            {/* 显示偏好设置（<520px 收进移动抽屉，确保 320px/390px 站名完整显示） */}
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              aria-label="打开显示偏好设置"
              title="显示偏好"
              className="of-press hidden h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--muted)] of-hover-surface cursor-pointer min-[520px]:inline-flex"
            >
              <SlidersHorizontal
                className="h-[18px] w-[18px]"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>

            {user ? (
              <Dropdown
                ariaLabel="成员菜单"
                align="end"
                items={userMenuItems}
                header={
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="m-0 truncate text-[14px] font-semibold text-[var(--text)]">
                        {user.displayName}
                      </p>
                      <p className="m-0 truncate text-[12px] text-[var(--muted)]">
                        @{user.username}
                      </p>
                    </div>
                    {user.level ? <LevelBadge level={user.level} /> : null}
                  </div>
                }
                trigger={(triggerProps) => (
                  <button
                    type="button"
                    aria-label={`${user.displayName} 的成员菜单`}
                    title="成员菜单"
                    className="of-press of-num inline-flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--soft)] text-[14px] font-semibold text-[var(--text)] select-none cursor-pointer"
                    {...triggerProps}
                  >
                    {avatarInitial}
                  </button>
                )}
              />
            ) : (
              <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
                <Link
                  href="/login"
                  className={buttonClasses({
                    variant: canRegister ? "ghost" : "primary",
                    size: "sm",
                    className: cn(
                      "min-h-[36px] px-2.5 whitespace-nowrap sm:min-h-0",
                      canRegister ? "text-[var(--text)] sm:px-2.5" : "sm:px-3",
                    ),
                  })}
                >
                  登录
                </Link>
                {canRegister ? (
                  <Link
                    href="/register"
                    className={buttonClasses({
                      variant: "primary",
                      size: "sm",
                      className: "min-h-[36px] px-2.5 whitespace-nowrap sm:min-h-0 sm:px-3",
                    })}
                  >
                    注册
                  </Link>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </header>

      <AppearanceModal />

      {paletteEverOpened ? (
        <React.Suspense fallback={null}>
          <LazyCommandPalette
            open={paletteOpen}
            onOpenChange={handlePaletteOpenChange}
            user={user}
            features={resolvedFeatures}
          />
        </React.Suspense>
      ) : null}
    </>
  );
}
