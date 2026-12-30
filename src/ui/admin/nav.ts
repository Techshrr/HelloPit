export type AdminRole = "moderator" | "admin" | "owner";

export type AdminNavGroupKey = "workspace" | "content" | "community" | "site" | "system";

export type AdminIconName =
  | "layout-dashboard"
  | "shield-check"
  | "flag"
  | "scale"
  | "users"
  | "user-cog"
  | "folder-tree"
  | "tags"
  | "award"
  | "megaphone"
  | "ticket"
  | "trending-up"
  | "list-checks"
  | "trophy"
  | "gift"
  | "settings"
  | "palette"
  | "mail"
  | "key-round"
  | "send"
  | "hard-drive"
  | "file-text"
  | "cpu"
  | "external-link"
  | "book-open"
  | "user-check"
  | "arrow-up-circle";

export interface AdminNavEntry {
  id: string;
  label: string;
  href: string;
  icon: AdminIconName;
  group: AdminNavGroupKey;
  /** 最低可见角色：moderator < admin < owner */
  minRole: AdminRole;
  /** 用于匹配子路由的前缀（如 /admin/users/[id] 匹配 /admin/users） */
  matchPrefixes?: ReadonlyArray<string>;
}

export const ADMIN_NAV_GROUPS: ReadonlyArray<{
  key: AdminNavGroupKey;
  label: string;
}> = [
  { key: "workspace", label: "工作台" },
  { key: "content", label: "用户与内容" },
  { key: "community", label: "社区运营" },
  { key: "site", label: "站点与邮件" },
  { key: "system", label: "系统与安全" },
];

/**
 * 后台全量导航清单（单一事实源，所有 /admin 页面均在此可达，严禁挂接不存在的死链）。
 * - 版主仅见：概览、审核、举报、作品与模块
 * - 管理员另见：申诉、用户、分类、标签、徽章、公告、邀请、成长、任务、榜单、活动、设置、外观、邮件、审计、任务队列（只读）
 * - 所有者另见：版主任命、认证、SMTP、存储（以及任务队列重放）
 */
export const ADMIN_NAV_ITEMS: ReadonlyArray<AdminNavEntry> = [
  // 工作台（版主及以上）
  {
    id: "overview",
    label: "概览",
    href: "/admin",
    icon: "layout-dashboard",
    group: "workspace",
    minRole: "moderator",
  },
  {
    id: "moderation",
    label: "内容审核",
    href: "/admin/moderation",
    icon: "shield-check",
    group: "workspace",
    minRole: "moderator",
  },
  {
    id: "reports",
    label: "举报队列",
    href: "/admin/reports",
    icon: "flag",
    group: "workspace",
    minRole: "moderator",
  },
  {
    id: "appeals",
    label: "申诉复核",
    href: "/admin/appeals",
    icon: "scale",
    group: "workspace",
    minRole: "admin",
  },

  // 用户与内容（管理员及以上，版主任命仅所有者）
  {
    id: "users",
    label: "用户管理",
    href: "/admin/users",
    icon: "users",
    group: "content",
    minRole: "admin",
    matchPrefixes: ["/admin/users/"],
  },
  {
    id: "moderators",
    label: "版主任命",
    href: "/admin/moderators",
    icon: "user-cog",
    group: "system",
    minRole: "owner",
  },
  {
    id: "categories",
    label: "分类管理",
    href: "/admin/categories",
    icon: "folder-tree",
    group: "content",
    minRole: "admin",
  },
  {
    id: "tags",
    label: "标签管理",
    href: "/admin/tags",
    icon: "tags",
    group: "content",
    minRole: "admin",
  },
  {
    id: "badges",
    label: "徽章管理",
    href: "/admin/badges",
    icon: "award",
    group: "content",
    minRole: "admin",
  },
  {
    id: "announcements",
    label: "公告管理",
    href: "/admin/announcements",
    icon: "megaphone",
    group: "content",
    minRole: "admin",
  },
  {
    id: "invites",
    label: "邀请与候补",
    href: "/admin/invites",
    icon: "ticket",
    group: "content",
    minRole: "admin",
  },

  // 社区运营（管理员及以上）
  {
    id: "growth",
    label: "成长规则",
    href: "/admin/growth",
    icon: "trending-up",
    group: "community",
    minRole: "admin",
  },
  {
    id: "tasks",
    label: "任务运营",
    href: "/admin/tasks",
    icon: "list-checks",
    group: "community",
    minRole: "admin",
  },
  {
    id: "rankings",
    label: "榜单设置",
    href: "/admin/rankings",
    icon: "trophy",
    group: "community",
    minRole: "admin",
  },
  {
    id: "giveaways",
    label: "抽奖活动",
    href: "/admin/giveaways",
    icon: "gift",
    group: "community",
    minRole: "admin",
    matchPrefixes: ["/admin/giveaways/"],
  },
  {
    id: "works",
    label: "作品与模块",
    href: "/admin/works",
    icon: "cpu",
    group: "community",
    minRole: "moderator",
  },

  // 站点与邮件（管理员及以上）
  {
    id: "settings",
    label: "站点设置",
    href: "/admin/settings",
    icon: "settings",
    group: "site",
    minRole: "admin",
  },
  {
    id: "appearance",
    label: "外观品牌",
    href: "/admin/appearance",
    icon: "palette",
    group: "site",
    minRole: "admin",
  },
  {
    id: "mail",
    label: "邮件模板与日志",
    href: "/admin/mail",
    icon: "mail",
    group: "site",
    minRole: "admin",
  },
  {
    id: "links",
    label: "外链与域名",
    href: "/admin/links",
    icon: "external-link",
    group: "site",
    minRole: "admin",
  },
  {
    id: "legal",
    label: "法律文档",
    href: "/admin/legal",
    icon: "book-open",
    group: "site",
    minRole: "admin",
  },

  // 系统与安全（审计管理员只读；认证/SMTP/存储/任务队列所有者）
  {
    id: "audit",
    label: "审计日志",
    href: "/admin/audit",
    icon: "file-text",
    group: "system",
    minRole: "admin",
  },
  {
    id: "privacy",
    label: "隐私工单",
    href: "/admin/privacy",
    icon: "user-check",
    group: "system",
    minRole: "admin",
  },
  {
    id: "auth",
    label: "登录与认证",
    href: "/admin/auth",
    icon: "key-round",
    group: "system",
    minRole: "owner",
  },
  {
    id: "smtp",
    label: "SMTP 邮件服务",
    href: "/admin/smtp",
    icon: "send",
    group: "system",
    minRole: "owner",
  },
  {
    id: "storage",
    label: "存储与检索",
    href: "/admin/storage",
    icon: "hard-drive",
    group: "system",
    minRole: "owner",
  },
  {
    id: "jobs",
    label: "后台任务队列",
    href: "/admin/jobs",
    icon: "cpu",
    group: "system",
    minRole: "admin",
  },
  {
    id: "upgrade",
    label: "系统升级",
    href: "/admin/upgrade",
    icon: "arrow-up-circle",
    group: "system",
    minRole: "owner",
  },
];

const ROLE_WEIGHT: Record<AdminRole, number> = {
  moderator: 1,
  admin: 2,
  owner: 3,
};

export function hasAdminRole(role: AdminRole, minRole: AdminRole): boolean {
  return ROLE_WEIGHT[role] >= ROLE_WEIGHT[minRole];
}

export function getNavItemsForRole(role: AdminRole): AdminNavEntry[] {
  return ADMIN_NAV_ITEMS.filter((item) => hasAdminRole(role, item.minRole));
}

export function resolveActiveNavId(pathname: string, role: AdminRole): string {
  const items = getNavItemsForRole(role);
  const exact = items.find((item) => item.href === pathname);
  if (exact) return exact.id;
  const prefixed = items.find(
    (item) =>
      item.href !== "/admin" &&
      (pathname.startsWith(`${item.href}/`) ||
        item.matchPrefixes?.some((prefix) => pathname.startsWith(prefix))),
  );
  return prefixed?.id ?? "overview";
}
