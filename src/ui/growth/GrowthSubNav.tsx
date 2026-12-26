import Link from "next/link";
import { cn } from "@/ui/utils/cn";

export type GrowthNavKey = "growth" | "history" | "check-in" | "tasks" | "rankings";

const NAV_ITEMS: ReadonlyArray<{ key: GrowthNavKey; label: string; href: string }> = [
  { key: "growth", label: "成长中心", href: "/growth" },
  { key: "history", label: "经验明细", href: "/growth/history" },
  { key: "check-in", label: "每日签到", href: "/check-in" },
  { key: "tasks", label: "任务中心", href: "/tasks" },
  { key: "rankings", label: "社区榜单", href: "/rankings?board=level&period=all" },
];

export function GrowthSubNav({ active }: { active: GrowthNavKey }) {
  return (
    <nav
      aria-label="成长导航"
      className="flex items-center gap-1.5 overflow-x-auto pb-1"
    >
      {NAV_ITEMS.map((item) => {
        const isActive = item.key === active;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "of-press inline-flex min-h-[38px] shrink-0 items-center rounded-[var(--radius-control)] border px-3 text-[13px] whitespace-nowrap no-underline",
              isActive
                ? "border-[var(--accent)] bg-[var(--surface)] font-semibold text-[var(--text)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
