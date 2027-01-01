import Link from "next/link";
import { cn } from "@/ui/utils/cn";

export type GrowthNavKey = "growth" | "history" | "check-in" | "tasks" | "rankings";

export interface GrowthSubNavFeatures {
  checkin?: boolean;
  tasks?: boolean;
  rankings?: boolean;
}

const NAV_ITEMS: ReadonlyArray<{ key: GrowthNavKey; label: string; href: string }> = [
  { key: "growth", label: "成长中心", href: "/growth" },
  { key: "history", label: "经验明细", href: "/growth/history" },
  { key: "check-in", label: "每日签到", href: "/check-in" },
  { key: "tasks", label: "任务中心", href: "/tasks" },
  { key: "rankings", label: "社区榜单", href: "/rankings?board=level&period=all" },
];

export function GrowthSubNav({
  active,
  features,
}: {
  active: GrowthNavKey;
  features?: GrowthSubNavFeatures;
}) {
  const visibleItems = NAV_ITEMS.filter((item) => {
    // 排行榜关闭且不在榜单页时隐藏导航入口，避免误点空页
    if (item.key === "rankings" && features?.rankings === false && active !== "rankings") {
      return false;
    }
    return true;
  });

  return (
    <nav
      aria-label="成长导航"
      className="flex items-center gap-1.5 overflow-x-auto pb-1"
    >
      {visibleItems.map((item) => {
        const isActive = item.key === active;
        const isPaused =
          (item.key === "check-in" && features?.checkin === false) ||
          (item.key === "tasks" && features?.tasks === false) ||
          (item.key === "rankings" && features?.rankings === false);

        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "of-press inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-3 text-[13px] whitespace-nowrap no-underline",
              isActive
                ? "border-[var(--accent)] bg-[var(--surface)] font-semibold text-[var(--text)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
              isPaused && !isActive && "opacity-75",
            )}
          >
            <span>{item.label}</span>
            {isPaused ? (
              <span className="rounded-[4px] bg-[var(--soft)] px-1.5 py-0.5 text-[11px] font-normal text-[var(--muted)]">
                {item.key === "rankings" ? "未开放" : "已暂停"}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
