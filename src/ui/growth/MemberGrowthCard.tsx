import Link from "next/link";
import { Award, CalendarCheck, ChartNoAxesColumn, ListChecks } from "lucide-react";
import type { PublicFeatureFlags } from "@/ui/layout/SiteHeader";
import { LevelBadge } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export interface MemberGrowthCardProps {
  /** 登录用户实时成长摘要；null 表示游客 */
  summary: {
    displayName: string;
    level: number;
    levelName: string;
    xp: number;
    nextLevelXp: number | null;
    progressPercent: number;
    isMaxLevel: boolean;
    checkedInToday: boolean;
    displayStreak: number;
    claimableTasks: number;
  } | null;
  /** 公开站点功能开关：按站点配置动态隐藏已关闭模块入口 */
  features?: PublicFeatureFlags;
  className?: string;
}

/**
 * 首页右侧统一成长与签到卡片：
 * - 统一承接成长、签到、任务与榜单入口，避免右侧栏多处重复堆叠
 * - 按 publicConfig.features 动态隐藏已关闭模块
 * - 绝不自动触发签到，必须由本人进入或点击
 */
export function MemberGrowthCard({ summary, features, className }: MemberGrowthCardProps) {
  const showGrowth = features?.growth !== false;
  const showCheckin = features?.checkin !== false;
  const showTasks = features?.tasks !== false;
  const showRankings = features?.rankings !== false;

  if (!showGrowth && !showCheckin && !showTasks && !showRankings) {
    return null;
  }

  if (!summary) {
    const guestSubLinks = [
      showGrowth ? { href: "/growth", label: "成长体系" } : null,
      showTasks ? { href: "/tasks", label: "任务中心" } : null,
    ].filter((x): x is { href: string; label: string } => x !== null);

    return (
      <section className={cn("of-panel flex flex-col gap-3 p-4", className)} aria-label="成员成长">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text)]">
          <Award className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
          <span>加入讨论与成长</span>
        </div>
        <p className="m-0 text-[13px] leading-5 text-[var(--muted)]">
          {showCheckin
            ? "登录后可记录每日签到、完成社区任务并积累成长等级。"
            : "登录后可参与讨论、查看任务进度与社区成长等级。"}
        </p>
        <div className="flex flex-wrap gap-2">
          <Link
            href={showCheckin ? "/login?returnTo=/check-in" : "/login"}
            className="of-press inline-flex min-h-[40px] flex-1 items-center justify-center rounded-[var(--radius-control)] bg-[var(--accent)] px-3 text-[13px] font-medium text-[var(--on)] no-underline sm:min-h-[38px]"
          >
            {showCheckin ? "登录签到" : "登录加入"}
          </Link>
          {showRankings ? (
            <Link
              href="/rankings?board=level&period=all"
              className="of-press of-hover-surface inline-flex min-h-[40px] items-center justify-center rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] font-medium text-[var(--text)] no-underline sm:min-h-[38px]"
            >
              榜单
            </Link>
          ) : null}
        </div>
        {guestSubLinks.length > 0 ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border)] pt-2.5 text-[12px] text-[var(--muted)]">
            {guestSubLinks.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="of-hover-link inline-flex min-h-[28px] items-center no-underline"
              >
                {item.label}
              </Link>
            ))}
          </div>
        ) : null}
      </section>
    );
  }

  const quickEntries = [
    showGrowth
      ? {
          href: "/growth",
          label: "成长",
          badge: null as number | null,
          Icon: Award,
        }
      : null,
    showTasks
      ? {
          href: "/tasks",
          label: "任务",
          badge: summary.claimableTasks > 0 ? summary.claimableTasks : null,
          Icon: ListChecks,
        }
      : null,
    showRankings
      ? {
          href: "/rankings?board=level&period=all",
          label: "榜单",
          badge: null as number | null,
          Icon: ChartNoAxesColumn,
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  const gridColsClass =
    quickEntries.length === 1
      ? "grid-cols-1"
      : quickEntries.length === 2
        ? "grid-cols-2"
        : "grid-cols-3";

  return (
    <section className={cn("of-panel flex flex-col gap-3 p-4", className)} aria-label="我的成长">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="m-0 truncate text-[14px] font-semibold text-[var(--text)]">
            {summary.displayName}
          </p>
          <p className="mt-0.5 mb-0 text-[12px] text-[var(--muted)]">
            {summary.levelName}
          </p>
        </div>
        <LevelBadge level={summary.level} label={summary.levelName} />
      </div>

      {showGrowth ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--muted)] of-num">
            <span>{summary.xp.toLocaleString()} 成长值</span>
            <span className="truncate">
              {summary.isMaxLevel
                ? "已达当前最高等级"
                : `距升级差 ${Math.max(0, (summary.nextLevelXp ?? 0) - summary.xp)}`}
            </span>
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--soft)]"
            role="progressbar"
            aria-valuenow={summary.progressPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="等级进度"
          >
            <div
              className="h-full rounded-full bg-[var(--accent)]"
              style={{ width: `${summary.progressPercent}%` }}
            />
          </div>
        </div>
      ) : null}

      {showCheckin ? (
        <Link
          href="/check-in"
          className={cn(
            "of-press flex min-h-[42px] w-full items-center justify-between rounded-[var(--radius-control)] border px-3 text-[13px] font-medium no-underline sm:min-h-[40px]",
            summary.checkedInToday
              ? "border-[var(--mod-border)] bg-[var(--mod-bg)] text-[var(--mod-text)]"
              : "border-transparent bg-[var(--accent)] text-[var(--on)]",
          )}
        >
          <span className="inline-flex items-center gap-1.5">
            <CalendarCheck className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
            <span>{summary.checkedInToday ? "今日已签到" : "今日签到"}</span>
          </span>
          <span className="of-num text-[12px]">
            连签 {summary.displayStreak} 天
          </span>
        </Link>
      ) : null}

      {quickEntries.length > 0 ? (
        <div
          className={cn(
            "grid gap-1.5 border-t border-[var(--border)] pt-2.5 text-[12px]",
            gridColsClass,
          )}
        >
          {quickEntries.map(({ href, label, badge, Icon }) => (
            <Link
              key={href}
              href={href}
              className="of-press of-hover-surface flex min-h-[44px] flex-col items-center justify-center gap-1 rounded-[var(--radius-control)] py-1.5 text-[var(--text)] no-underline"
            >
              <Icon className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
              <span className="of-num">
                {label}
                {badge !== null ? ` (${badge})` : ""}
              </span>
            </Link>
          ))}
        </div>
      ) : null}
    </section>
  );
}
