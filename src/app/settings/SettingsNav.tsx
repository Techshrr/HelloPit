import Link from "next/link";
import { Bell, Lock, Shield, ShieldCheck, Ticket, User } from "lucide-react";
import { cn } from "@/ui/utils/cn";

export type SettingsTab =
  | "profile"
  | "security"
  | "notifications"
  | "privacy"
  | "invites"
  | "moderation";

const ITEMS: ReadonlyArray<{
  key: SettingsTab;
  href: string;
  label: string;
  icon: typeof User;
}> = [
  { key: "profile", href: "/settings/profile", label: "个人资料", icon: User },
  { key: "security", href: "/settings/security", label: "账号安全", icon: Shield },
  { key: "notifications", href: "/settings/notifications", label: "邮件与通知", icon: Bell },
  { key: "privacy", href: "/settings/privacy", label: "隐私与数据", icon: Lock },
  { key: "invites", href: "/settings/invites", label: "我的邀请码", icon: Ticket },
  { key: "moderation", href: "/settings/moderation", label: "版主辖区", icon: ShieldCheck },
];

export function SettingsNav({ active }: { active: SettingsTab }) {
  return (
    <nav aria-label="设置菜单" className="flex flex-wrap gap-1 md:w-52 md:flex-col md:gap-1">
      {ITEMS.map((item) => {
        const Icon = item.icon;
        const isActive = item.key === active;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "of-press inline-flex items-center gap-2 rounded-[var(--radius-control)] px-3 py-2 text-[14px] whitespace-nowrap",
              isActive
                ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent-text)]"
                : "text-[var(--muted)] of-hover-surface hover:text-[var(--text)]",
            )}
          >
            <Icon className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
