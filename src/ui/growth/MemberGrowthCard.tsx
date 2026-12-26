import Link from "next/link";
import { Award, CalendarCheck, ChartNoAxesColumn, ListChecks } from "lucide-react";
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
  className?: string;
}

/**
 * 首页右侧轻量成长与签到卡片（游客展示登录入口，会员展示等级进度、今日签到与任务/榜单入口）。
 * 注意：绝不自动触发签到，必须由本人进入或点击。
 */
export function MemberGrowthCard({ summary, className }: MemberGrowthCardProps) {
  if (!summary) {
    return (
      <section className={cn("of-panel p-4 space-y-3", className)} aria-label="成员成长">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text)]">
          <Award className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
          <span>加入讨论与成长</span>
        </div>
        <p className="m-0 text-[13px] leading-5 text-[var(--muted)]">
          登录后可记录每日签到、查看任务进度与社区等级权益。
        </p>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/login?returnTo=/check-in"
            className="of-press inline-flex min-h-[38px] flex-1 items-center justify-center rounded-[var(--radius-control)] bg-[var(--accent)] px-3 text-[13px] font-medium text-[var(--on)] no-underline"
          >
            登录签到
          </Link>
          <Link
            href="/rankings?board=level&period=all"
            className="of-press of-hover-surface inline-flex min-h-[38px] items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 text-[13px] font-medium text-[var(--text)] no-underline"
          >
            榜单
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className={cn("of-panel p-4 space-y-3", className)} aria-label="我的成长">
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

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[12px] text-[var(--muted)] of-num">
          <span>{summary.xp.toLocaleString()} XP</span>
          <span>
            {summary.isMaxLevel
              ? "已达当前最高等级"
              : `距升级还差 ${Math.max(0, (summary.nextLevelXp ?? 0) - summary.xp)}`}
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

      <Link
        href="/check-in"
        className={cn(
          "of-press flex min-h-[40px] w-full items-center justify-between rounded-[var(--radius-control)] border px-3 text-[13px] font-medium no-underline",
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

      <div className="grid grid-cols-3 gap-1.5 border-t border-[var(--border)] pt-2.5 text-[12px]">
        <Link
          href="/growth"
          className="of-hover-surface flex flex-col items-center gap-1 rounded-[var(--radius-control)] py-1.5 text-[var(--text)] no-underline"
        >
          <Award className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
          <span>成长</span>
        </Link>
        <Link
          href="/tasks"
          className="of-hover-surface relative flex flex-col items-center gap-1 rounded-[var(--radius-control)] py-1.5 text-[var(--text)] no-underline"
        >
          <ListChecks className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
          <span>
            任务{summary.claimableTasks > 0 ? ` (${summary.claimableTasks})` : ""}
          </span>
        </Link>
        <Link
          href="/rankings?board=level&period=all"
          className="of-hover-surface flex flex-col items-center gap-1 rounded-[var(--radius-control)] py-1.5 text-[var(--text)] no-underline"
        >
          <ChartNoAxesColumn className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
          <span>榜单</span>
        </Link>
      </div>
    </section>
  );
}
