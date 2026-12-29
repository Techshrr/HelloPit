"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowUpCircle,
  Award,
  BookOpen,
  Cpu,
  ExternalLink,
  FileText,
  Flag,
  FolderTree,
  Gift,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Mail,
  Megaphone,
  Palette,
  Scale,
  Send,
  Settings,
  ShieldCheck,
  Tags,
  Ticket,
  TrendingUp,
  Trophy,
  UserCheck,
  UserCog,
  Users,
} from "lucide-react";
import { AdminShell, type AdminNavGroup } from "@/ui/layout/AdminShell";
import { SiteHeader, type HeaderUser } from "@/ui/layout/SiteHeader";
import { SiteFooter } from "@/ui/layout/SiteFooter";
import { Badge } from "@/ui/primitives";
import type { SiteBrandProps } from "@/ui/brand/SiteBrand";
import {
  ADMIN_NAV_GROUPS,
  getNavItemsForRole,
  resolveActiveNavId,
  type AdminIconName,
  type AdminRole,
} from "./nav";
import { roleBadgeTone, roleLabel } from "./format";

function renderNavIcon(icon: AdminIconName): React.ReactNode {
  const props = { className: "h-4 w-4", strokeWidth: 1.8, "aria-hidden": true as const };
  switch (icon) {
    case "layout-dashboard":
      return <LayoutDashboard {...props} />;
    case "shield-check":
      return <ShieldCheck {...props} />;
    case "flag":
      return <Flag {...props} />;
    case "scale":
      return <Scale {...props} />;
    case "users":
      return <Users {...props} />;
    case "user-cog":
      return <UserCog {...props} />;
    case "folder-tree":
      return <FolderTree {...props} />;
    case "tags":
      return <Tags {...props} />;
    case "award":
      return <Award {...props} />;
    case "megaphone":
      return <Megaphone {...props} />;
    case "ticket":
      return <Ticket {...props} />;
    case "trending-up":
      return <TrendingUp {...props} />;
    case "list-checks":
      return <ListChecks {...props} />;
    case "trophy":
      return <Trophy {...props} />;
    case "gift":
      return <Gift {...props} />;
    case "settings":
      return <Settings {...props} />;
    case "palette":
      return <Palette {...props} />;
    case "mail":
      return <Mail {...props} />;
    case "key-round":
      return <KeyRound {...props} />;
    case "send":
      return <Send {...props} />;
    case "hard-drive":
      return <HardDrive {...props} />;
    case "file-text":
      return <FileText {...props} />;
    case "cpu":
      return <Cpu {...props} />;
    case "external-link":
      return <ExternalLink {...props} />;
    case "book-open":
      return <BookOpen {...props} />;
    case "user-check":
      return <UserCheck {...props} />;
    case "arrow-up-circle":
      return <ArrowUpCircle {...props} />;
  }
}

export interface AdminLayoutShellProps {
  brand: Pick<
    SiteBrandProps,
    "name" | "shortName" | "logoUrl" | "darkLogoUrl" | "iconUrl" | "brandVersion"
  > & {
    icp?: string | null;
    policeRecord?: string | null;
  };
  user: HeaderUser;
  role: AdminRole;
  children: React.ReactNode;
}

export function AdminLayoutShell({ brand, user, role, children }: AdminLayoutShellProps) {
  const pathname = usePathname() || "/admin";
  const activeId = resolveActiveNavId(pathname, role);
  const entries = React.useMemo(() => getNavItemsForRole(role), [role]);
  const activeEntry = React.useMemo(
    () => entries.find((item) => item.id === activeId),
    [entries, activeId],
  );

  const navGroups = React.useMemo<AdminNavGroup[]>(
    () =>
      ADMIN_NAV_GROUPS.map((group) => ({
        key: group.key,
        label: group.label,
        items: entries
          .filter((entry) => entry.group === group.key)
          .map((entry) => ({
            id: entry.id,
            label: entry.label,
            href: entry.href,
            icon: renderNavIcon(entry.icon),
          })),
      })).filter((g) => g.items.length > 0),
    [entries],
  );

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-[6px] focus:bg-[var(--accent)] focus:px-3 focus:py-2 focus:text-[14px] focus:text-[var(--on)]"
      >
        跳到主要内容
      </a>

      <SiteHeader brand={brand} user={user} activePath="/admin" />

      <div className="border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="of-container flex flex-wrap items-center justify-between gap-2 py-2.5 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/admin"
              className="font-semibold text-[var(--text)] hover:underline"
            >
              管理后台
            </Link>
            {activeEntry && activeEntry.id !== "overview" ? (
              <>
                <span aria-hidden="true" className="text-[var(--muted)]">/</span>
                <span className="font-medium text-[var(--text)]">{activeEntry.label}</span>
              </>
            ) : null}
            <Badge tone={roleBadgeTone(role)}>{roleLabel(role)}</Badge>
            <span className="text-[var(--muted)]">
              当前操作身份：{user.displayName}（@{user.username}）
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[var(--muted)]">
            <Link href="/mod" className="hover:text-[var(--text)] hover:underline">
              版主工作台
            </Link>
            <Link href="/settings/security" className="hover:text-[var(--text)] hover:underline">
              安全与二步
            </Link>
            <Link href="/" className="hover:text-[var(--text)] hover:underline">
              返回社区
            </Link>
          </div>
        </div>
      </div>

      <div className="flex-1">
        <AdminShell
          title="管理后台"
          navGroups={navGroups}
          activeId={activeId}
        >
          {children}
        </AdminShell>
      </div>

      <SiteFooter
        siteName={brand.name}
        icp={brand.icp}
        policeRecord={brand.policeRecord}
      />
    </div>
  );
}
