/**
 * 全站唯一导航模型（A1）：
 * - 统一派生顶栏主导航、移动抽屉、头像成员菜单与快捷命令面板入口
 * - 所有可选模块严格按 `=== true` 判定，绝不因未传 features 而意外显示「活动」或「作品」
 * - 本文件保持纯 TypeScript（零 React/服务端依赖），可同时被 RSC 与客户端组件导入
 */

export interface PublicFeatureFlags {
  growth?: boolean;
  checkin?: boolean;
  tasks?: boolean;
  rankings?: boolean;
  giveaways?: boolean;
  works?: boolean;
  workSubmissions?: boolean;
  workRuntime?: boolean;
  workFeatured?: boolean;
  workSampleGallery?: boolean;
  workImageUpload?: boolean;
}

export interface ResolvedNavFeatures {
  growth: boolean;
  checkin: boolean;
  tasks: boolean;
  rankings: boolean;
  giveaways: boolean;
  works: boolean;
  workSubmissions: boolean;
  workRuntime: boolean;
  workFeatured: boolean;
  workSampleGallery: boolean;
  workImageUpload: boolean;
}

export interface NavUserLike {
  id: string;
  username: string;
  displayName: string;
  level?: number;
  role?: "user" | "moderator" | "admin" | "owner";
}

export type NavIconKey =
  | "discussions"
  | "works"
  | "discover"
  | "samples"
  | "recent"
  | "giveaways"
  | "my-prizes"
  | "rankings"
  | "growth"
  | "checkin"
  | "tasks"
  | "bookmarks"
  | "drafts"
  | "compose"
  | "publish-work"
  | "search"
  | "profile"
  | "settings"
  | "mod"
  | "admin"
  | "logout";

export interface PrimaryNavItem {
  id: "discussions" | "works" | "discover" | "giveaways" | "rankings";
  href: string;
  label: string;
  iconKey: NavIconKey;
}

export interface CommunityNavItem {
  id: string;
  href: string;
  label: string;
  iconKey: NavIconKey;
}

export interface UserMenuNavDef {
  id: string;
  label: string;
  href?: string;
  iconKey: NavIconKey;
  dividerBefore?: boolean;
  danger?: boolean;
  action?: "logout";
}

export interface CommandPaletteLinkDef {
  id: string;
  group: "create" | "browse" | "personal" | "manage";
  label: string;
  hint?: string;
  href: string;
  iconKey: NavIconKey;
  keywords: string[];
}

/**
 * 按优先级合并多个功能开关来源（前者覆盖后者），缺失字段一律 fail-closed 为 false。
 */
export function resolveNavFeatures(
  ...sources: ReadonlyArray<Partial<PublicFeatureFlags> | null | undefined>
): ResolvedNavFeatures {
  const pick = (key: keyof PublicFeatureFlags): boolean => {
    for (const source of sources) {
      if (source && typeof source[key] === "boolean") {
        return source[key] === true;
      }
    }
    return false;
  };

  return {
    growth: pick("growth"),
    checkin: pick("checkin"),
    tasks: pick("tasks"),
    rankings: pick("rankings"),
    giveaways: pick("giveaways"),
    works: pick("works"),
    workSubmissions: pick("workSubmissions"),
    workRuntime: pick("workRuntime"),
    workFeatured: pick("workFeatured"),
    workSampleGallery: pick("workSampleGallery"),
    workImageUpload: pick("workImageUpload"),
  };
}

/**
 * 顶栏主导航（顺序严格遵循 10 §1）：
 * 讨论 → 作品（仅 works）→ 发现（仅 works）→ 活动（仅 giveaways）→ 榜单（仅 rankings）
 */
export function getPrimaryNavLinks(
  featuresInput?: Partial<PublicFeatureFlags> | null,
): PrimaryNavItem[] {
  const features = resolveNavFeatures(featuresInput);
  const items: PrimaryNavItem[] = [
    { id: "discussions", href: "/", label: "讨论", iconKey: "discussions" },
  ];
  if (features.works) {
    items.push(
      { id: "works", href: "/works", label: "作品", iconKey: "works" },
      { id: "discover", href: "/discover", label: "发现", iconKey: "discover" },
    );
  }
  if (features.giveaways) {
    items.push({ id: "giveaways", href: "/giveaways", label: "活动", iconKey: "giveaways" });
  }
  if (features.rankings) {
    items.push({ id: "rankings", href: "/rankings", label: "榜单", iconKey: "rankings" });
  }
  return items;
}

/**
 * 移动端抽屉扩展入口（与顶栏主导航和头像菜单严格同源）。
 */
export function getMobileCommunityLinks(
  featuresInput?: Partial<PublicFeatureFlags> | null,
): CommunityNavItem[] {
  const features = resolveNavFeatures(featuresInput);
  const items: CommunityNavItem[] = [];

  if (features.works) {
    items.push(
      { id: "works", href: "/works", label: "作品广场", iconKey: "works" },
      { id: "discover", href: "/discover", label: "发现作品", iconKey: "discover" },
    );
  }
  if (features.growth) {
    items.push({ id: "growth", href: "/growth", label: "成长中心", iconKey: "growth" });
  }
  if (features.checkin) {
    items.push({ id: "checkin", href: "/check-in", label: "每日签到", iconKey: "checkin" });
  }
  if (features.tasks) {
    items.push({ id: "tasks", href: "/tasks", label: "任务中心", iconKey: "tasks" });
  }
  if (features.rankings) {
    items.push({ id: "rankings", href: "/rankings", label: "社区榜单", iconKey: "rankings" });
  }
  if (features.giveaways) {
    items.push(
      { id: "giveaways", href: "/giveaways", label: "活动抽奖", iconKey: "giveaways" },
      { id: "my-prizes", href: "/me/giveaways", label: "我的奖品", iconKey: "my-prizes" },
    );
  }
  return items;
}

/**
 * 头像成员菜单项定义（所有模块严格跟随 resolved features）。
 */
export function getUserMenuDefs(
  user: NavUserLike | null | undefined,
  featuresInput?: Partial<PublicFeatureFlags> | null,
): UserMenuNavDef[] {
  if (!user) return [];
  const features = resolveNavFeatures(featuresInput);
  const items: UserMenuNavDef[] = [
    {
      id: "profile",
      label: "个人主页",
      href: `/u/${encodeURIComponent(user.username)}`,
      iconKey: "profile",
    },
    {
      id: "bookmarks",
      label: "我的收藏",
      href: "/bookmarks",
      iconKey: "bookmarks",
    },
  ];

  if (features.works) {
    items.push({
      id: "works",
      label: "作品广场",
      href: "/works",
      iconKey: "works",
    });
  }
  if (features.growth) {
    items.push({
      id: "growth",
      label: "我的成长",
      href: "/growth",
      iconKey: "growth",
    });
  }
  if (features.checkin) {
    items.push({
      id: "checkins",
      label: "每日签到",
      href: "/check-in",
      iconKey: "checkin",
    });
  }
  if (features.tasks) {
    items.push({
      id: "tasks",
      label: "任务中心",
      href: "/tasks",
      iconKey: "tasks",
    });
  }
  if (features.rankings) {
    items.push({
      id: "rankings",
      label: "社区榜单",
      href: "/rankings",
      iconKey: "rankings",
    });
  }
  if (features.giveaways) {
    items.push(
      {
        id: "giveaways",
        label: "活动抽奖",
        href: "/giveaways",
        iconKey: "giveaways",
      },
      {
        id: "my-prizes",
        label: "我的奖品",
        href: "/me/giveaways",
        iconKey: "my-prizes",
      },
    );
  }

  items.push({
    id: "settings",
    label: "账号设置",
    href: "/settings/profile",
    iconKey: "settings",
    dividerBefore: true,
  });

  if (user.role === "moderator" || user.role === "admin" || user.role === "owner") {
    items.push({
      id: "mod",
      label: "版主工作台",
      href: "/mod",
      iconKey: "mod",
    });
  }
  if (user.role === "admin" || user.role === "owner") {
    items.push({
      id: "admin",
      label: "管理后台",
      href: "/admin",
      iconKey: "admin",
    });
  }

  items.push({
    id: "logout",
    label: "退出登录",
    iconKey: "logout",
    danger: true,
    dividerBefore: true,
    action: "logout",
  });

  return items;
}

/**
 * 快捷命令面板导航与创作入口（严格按 features 与角色过滤）。
 * 安全原则：绝不包含直接发布、删除、封禁或外跳等高危一键执行动作。
 */
export function getCommandPaletteLinks(
  featuresInput: Partial<PublicFeatureFlags> | null | undefined,
  user: NavUserLike | null | undefined,
): CommandPaletteLinkDef[] {
  const features = resolveNavFeatures(featuresInput);
  const items: CommandPaletteLinkDef[] = [
    {
      id: "cmd-compose",
      group: "create",
      label: "写一篇讨论",
      hint: "打开编辑器",
      href: "/new",
      iconKey: "compose",
      keywords: ["发帖", "发布", "新建", "讨论", "主题", "new", "post", "topic"],
    },
    {
      id: "cmd-drafts",
      group: "create",
      label: "继续草稿",
      hint: "恢复未发布内容",
      href: "/drafts",
      iconKey: "drafts",
      keywords: ["草稿", "draft", "继续", "编辑"],
    },
  ];

  if (features.works && features.workSubmissions) {
    items.push({
      id: "cmd-publish-work",
      group: "create",
      label: "发布作品",
      hint: "进入作品提交页",
      href: "/works/new",
      iconKey: "publish-work",
      keywords: ["发布作品", "提交作品", "上传作品", "works", "submit"],
    });
  }

  items.push(
    {
      id: "cmd-discussions",
      group: "browse",
      label: "讨论首页",
      href: "/",
      iconKey: "discussions",
      keywords: ["首页", "讨论", "论坛", "home", "forum"],
    },
    {
      id: "cmd-search",
      group: "browse",
      label: "站内搜索",
      hint: "按关键词、分类或标签检索",
      href: "/search",
      iconKey: "search",
      keywords: ["搜索", "查找", "检索", "search"],
    },
  );

  if (features.works) {
    items.push(
      {
        id: "cmd-discover",
        group: "browse",
        label: "发现作品",
        href: "/discover",
        iconKey: "discover",
        keywords: ["发现", "作品", "探索", "discover", "works"],
      },
      {
        id: "cmd-works",
        group: "browse",
        label: "作品广场",
        href: "/works",
        iconKey: "works",
        keywords: ["作品", "广场", "合集", "works"],
      },
    );
    if (features.workSampleGallery) {
      items.push({
        id: "cmd-samples",
        group: "browse",
        label: "官方示例",
        hint: "浏览示范作品",
        href: "/discover?tab=samples",
        iconKey: "samples",
        keywords: ["示例", "官方", "样板", "模板", "samples", "demo"],
      });
    }
  }

  if (features.giveaways) {
    items.push({
      id: "cmd-giveaways",
      group: "browse",
      label: "活动抽奖",
      href: "/giveaways",
      iconKey: "giveaways",
      keywords: ["活动", "抽奖", "福利", "giveaway"],
    });
  }
  if (features.rankings) {
    items.push({
      id: "cmd-rankings",
      group: "browse",
      label: "社区榜单",
      href: "/rankings",
      iconKey: "rankings",
      keywords: ["榜单", "排行", "rank"],
    });
  }

  items.push({
    id: "cmd-bookmarks",
    group: "personal",
    label: "我的收藏",
    href: "/bookmarks",
    iconKey: "bookmarks",
    keywords: ["收藏", "书签", "bookmark"],
  });

  if (features.works) {
    items.push({
      id: "cmd-recent-works",
      group: "personal",
      label: "最近体验",
      hint: "查看最近浏览或运行的作品",
      href: "/works?tab=recent",
      iconKey: "recent",
      keywords: ["最近", "体验", "历史", "运行", "recent"],
    });
  }

  if (user) {
    if (features.growth) {
      items.push({
        id: "cmd-growth",
        group: "personal",
        label: "我的成长",
        href: "/growth",
        iconKey: "growth",
        keywords: ["成长", "等级", "经验", "growth"],
      });
    }
    if (features.checkin) {
      items.push({
        id: "cmd-checkin",
        group: "personal",
        label: "每日签到",
        href: "/check-in",
        iconKey: "checkin",
        keywords: ["签到", "打卡", "checkin"],
      });
    }
    if (features.tasks) {
      items.push({
        id: "cmd-tasks",
        group: "personal",
        label: "任务中心",
        href: "/tasks",
        iconKey: "tasks",
        keywords: ["任务", "tasks"],
      });
    }
    if (features.giveaways) {
      items.push({
        id: "cmd-my-prizes",
        group: "personal",
        label: "我的奖品",
        href: "/me/giveaways",
        iconKey: "my-prizes",
        keywords: ["奖品", "中奖", "兑奖", "prize"],
      });
    }
    items.push(
      {
        id: "cmd-profile",
        group: "personal",
        label: "个人主页",
        href: `/u/${encodeURIComponent(user.username)}`,
        iconKey: "profile",
        keywords: ["主页", "资料", "profile"],
      },
      {
        id: "cmd-settings",
        group: "personal",
        label: "账号设置",
        href: "/settings/profile",
        iconKey: "settings",
        keywords: ["设置", "安全", "隐私", "settings"],
      },
    );

    if (user.role === "moderator" || user.role === "admin" || user.role === "owner") {
      items.push({
        id: "cmd-mod",
        group: "manage",
        label: "版主工作台",
        href: "/mod",
        iconKey: "mod",
        keywords: ["版主", "审核", "举报", "mod"],
      });
    }
    if (user.role === "admin" || user.role === "owner") {
      items.push({
        id: "cmd-admin",
        group: "manage",
        label: "管理后台",
        href: "/admin",
        iconKey: "admin",
        keywords: ["后台", "管理", "配置", "admin"],
      });
    }
  }

  return items;
}
