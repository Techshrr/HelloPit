"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Award,
  CalendarCheck,
  ChartNoAxesColumn,
  Gift,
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
import { buttonClasses, Dropdown, LevelBadge, type DropdownItem } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
import { useAppearance } from "./AppearanceProvider";
import { AppearanceModal } from "./AppearanceModal";

export interface HeaderUser {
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

export interface PublicFeatureFlags {
  growth?: boolean;
  checkin?: boolean;
  tasks?: boolean;
  rankings?: boolean;
  giveaways?: boolean;
}

export interface SiteHeaderProps {
  brand: Pick<
    SiteBrandProps,
    "name" | "shortName" | "logoUrl" | "darkLogoUrl" | "iconUrl" | "brandVersion"
  >;
  user?: HeaderUser | null;
  searchSuggestions?: ReadonlyArray<SearchSuggestion>;
  activePath?: string;
  onOpenMobileNav?: () => void;
  showComposeButton?: boolean;
  /** 公开站点功能开关：未传入或字段为 undefined 时默认启用 */
  features?: PublicFeatureFlags;
  className?: string;
}

const PRIMARY_LINKS = [
  { href: "/", label: "讨论", feature: null },
  { href: "/giveaways", label: "活动", feature: "giveaways" as const },
  { href: "/rankings", label: "榜单", feature: "rankings" as const },
] as const;

function isTypingElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return false;
}

/**
 * 全站顶栏：桌面 64px / 手机 52px。
 * - `/` 快捷键聚焦搜索框（输入态不劫持），`Esc` 收起建议并失焦
 * - 搜索建议支持上下键与回车选择
 * - 明暗快速切换 + 访客可用的外观设置按钮
 * - 登录/注册入口或已登录头像菜单（直达成长/签到/任务/榜单/抽奖/设置/版主工作台）
 */
export function SiteHeader({
  brand,
  user = null,
  searchSuggestions = [],
  activePath = "/",
  onOpenMobileNav,
  showComposeButton = true,
  features,
  className,
}: SiteHeaderProps) {
  const router = useRouter();
  const { effectiveTheme, toggleQuickTheme, setModalOpen } = useAppearance();
  const searchRef = React.useRef<HTMLInputElement>(null);
  const searchWrapRef = React.useRef<HTMLDivElement>(null);
  const [query, setQuery] = React.useState("");
  const [suggestOpen, setSuggestOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);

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
      if (
        event.key === "/" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isTypingElement(event.target)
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
  }, []);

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
        router.push("/");
        router.refresh();
      }
    } catch {
      // 网络失败保持当前页面
    }
  }, [router]);

  const visiblePrimaryLinks = React.useMemo(
    () =>
      PRIMARY_LINKS.filter((link) => {
        if (!link.feature) return true;
        return features?.[link.feature] !== false;
      }),
    [features],
  );

  const userMenuItems = React.useMemo<DropdownItem[]>(() => {
    if (!user) return [];
    const items: DropdownItem[] = [
      {
        id: "profile",
        label: "个人主页",
        href: `/u/${encodeURIComponent(user.username)}`,
        icon: <User className="h-4 w-4" strokeWidth={1.8} />,
      },
    ];
    if (features?.growth !== false) {
      items.push({
        id: "growth",
        label: "我的成长",
        href: "/growth",
        icon: <Award className="h-4 w-4" strokeWidth={1.8} />,
      });
    }
    if (features?.checkin !== false) {
      items.push({
        id: "checkins",
        label: "每日签到",
        href: "/check-in",
        icon: <CalendarCheck className="h-4 w-4" strokeWidth={1.8} />,
      });
    }
    if (features?.tasks !== false) {
      items.push({
        id: "tasks",
        label: "任务中心",
        href: "/tasks",
        icon: <ListChecks className="h-4 w-4" strokeWidth={1.8} />,
      });
    }
    if (features?.rankings !== false) {
      items.push({
        id: "rankings",
        label: "社区榜单",
        href: "/rankings",
        icon: <ChartNoAxesColumn className="h-4 w-4" strokeWidth={1.8} />,
      });
    }
    if (features?.giveaways !== false) {
      items.push(
        {
          id: "giveaways",
          label: "活动抽奖",
          href: "/giveaways",
          icon: <Ticket className="h-4 w-4" strokeWidth={1.8} />,
        },
        {
          id: "my-prizes",
          label: "我的奖品",
          href: "/me/giveaways",
          icon: <Gift className="h-4 w-4" strokeWidth={1.8} />,
        },
      );
    }
    items.push({
      id: "settings",
      label: "账号设置",
      href: "/settings/profile",
      dividerBefore: true,
      icon: <Settings className="h-4 w-4" strokeWidth={1.8} />,
    });

    if (user.role === "moderator" || user.role === "admin" || user.role === "owner") {
      items.push({
        id: "mod",
        label: "版主工作台",
        href: "/mod",
        icon: <ShieldCheck className="h-4 w-4" strokeWidth={1.8} />,
      });
    }
    if (user.role === "admin" || user.role === "owner") {
      items.push({
        id: "admin",
        label: "管理后台",
        href: "/admin",
        icon: <Settings className="h-4 w-4" strokeWidth={1.8} />,
      });
    }
    items.push({
      id: "logout",
      label: "退出登录",
      danger: true,
      dividerBefore: true,
      icon: <LogOut className="h-4 w-4" strokeWidth={1.8} />,
      onSelect: () => void handleLogout(),
    });
    return items;
  }, [user, features, handleLogout]);

  const avatarInitial = user?.displayName.trim().slice(0, 1) || "?";

  return (
    <>
      <header
        className={cn(
          "sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]",
          className,
        )}
      >
        <div className="of-container of-header-inner flex items-center gap-2 sm:gap-4">
          {onOpenMobileNav ? (
            <button
              type="button"
              onClick={onOpenMobileNav}
              aria-label="打开分区导航"
              title="分区导航"
              className="of-press inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--text)] of-hover-surface cursor-pointer min-[850px]:hidden"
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
            className="hidden items-center gap-1 lg:flex ml-2"
          >
            {visiblePrimaryLinks.map((link) => {
              const isCurrent =
                link.href === "/"
                  ? activePath === "/"
                  : activePath.startsWith(link.href);
              return (
                <Link
                  key={link.href}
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

          <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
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

            {/* 明暗快速切换 */}
            <button
              type="button"
              onClick={toggleQuickTheme}
              aria-label={effectiveTheme === "dark" ? "切换为浅色主题" : "切换为深色主题"}
              title={effectiveTheme === "dark" ? "切换为浅色" : "切换为深色"}
              className="of-press inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--muted)] of-hover-surface cursor-pointer sm:h-9 sm:w-9"
            >
              {effectiveTheme === "dark" ? (
                <Sun className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />
              ) : (
                <Moon className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />
              )}
            </button>

            {/* 显示偏好设置（<520px 收进移动抽屉，确保 320px/390px 站名完整显示） */}
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              aria-label="打开显示偏好设置"
              title="显示偏好"
              className="of-press hidden h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--muted)] of-hover-surface cursor-pointer min-[520px]:inline-flex sm:h-9 sm:w-9"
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
                    className="of-press of-num inline-flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--soft)] text-[14px] font-semibold text-[var(--text)] select-none cursor-pointer sm:h-9 sm:w-9"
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
                    variant: "ghost",
                    size: "sm",
                    className: "min-h-[40px] px-2 text-[var(--text)] whitespace-nowrap sm:min-h-0 sm:px-2.5",
                  })}
                >
                  登录
                </Link>
                <Link
                  href="/register"
                  className={buttonClasses({
                    variant: "primary",
                    size: "sm",
                    className: "min-h-[40px] px-2.5 whitespace-nowrap sm:min-h-0 sm:px-3",
                  })}
                >
                  注册
                </Link>
              </div>
            )}
          </div>
        </div>
      </header>

      <AppearanceModal />
    </>
  );
}
