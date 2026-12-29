import type { AdminRole } from "./nav";

export const ADMIN_PAGE_SIZE = 25;

export function roleLabel(role: string): string {
  switch (role) {
    case "owner":
      return "所有者";
    case "admin":
      return "管理员";
    case "moderator":
      return "版主";
    default:
      return "普通成员";
  }
}

export function formatAdminDateTime(iso: string | null | undefined, timezone = "Asia/Shanghai"): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    const formatted = new Intl.DateTimeFormat("zh-CN", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
    return `${formatted} (${timezone})`;
  } catch {
    return `${date.toISOString().replace("T", " ").slice(0, 19)} (UTC)`;
  }
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromDatetimeLocalValue(local: string): string {
  if (!local) return new Date().toISOString();
  const parsed = new Date(local);
  if (Number.isNaN(parsed.getTime())) return local;
  return parsed.toISOString();
}

export function roleBadgeTone(role: AdminRole | string): "accent" | "good" | "link" | "neutral" {
  switch (role) {
    case "owner":
      return "accent";
    case "admin":
      return "link";
    case "moderator":
      return "good";
    default:
      return "neutral";
  }
}

export const TRUSTED_ICON_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "MessagesSquare", label: "消息对话" },
  { value: "Hash", label: "话题井号" },
  { value: "Flame", label: "热门火焰" },
  { value: "CircleHelp", label: "问答帮助" },
  { value: "Bookmark", label: "书签收藏" },
  { value: "Bell", label: "铃铛通知" },
  { value: "ShieldCheck", label: "盾牌治理" },
  { value: "Award", label: "勋章奖励" },
  { value: "Trophy", label: "奖杯榜单" },
  { value: "Ticket", label: "票券活动" },
  { value: "Sparkles", label: "星芒精选" },
  { value: "Code2", label: "技术代码" },
  { value: "BookOpen", label: "知识阅读" },
  { value: "Compass", label: "指南探索" },
  { value: "Megaphone", label: "公告喇叭" },
];

export const CASE_STATUS_LABELS: Record<string, string> = {
  open: "待处理",
  claimed: "处理中",
  decided: "已裁决",
  appealed: "申诉中",
  closed: "已结案",
};

export const CASE_KIND_LABELS: Record<string, string> = {
  topic_review: "主题审核",
  comment_review: "回复审核",
  risk_topic: "主题待审核",
  risk_comment: "评论待审核",
  turnstile_topic: "人机复核主题",
  turnstile_comment: "人机复核评论",
  report: "内容举报",
  report_topic: "主题举报",
  report_comment: "评论举报",
  report_user: "用户举报",
  report_giveaway: "抽奖举报",
  spam: "疑似灌水",
  invite_review: "候补邀请审核",
  invite_coordination: "异常邀请",
  topic_request: "楼主管理申请",
  giveaway: "活动审核",
  giveaway_entry: "参与资格争议",
};

export const GIVEAWAY_STATE_LABELS: Record<string, string> = {
  draft: "草稿",
  submitted: "待审核",
  rejected: "已退回",
  scheduled: "待开场",
  open: "进行中",
  paused: "已暂停",
  frozen: "已冻结",
  drawn: "已开奖",
  fulfilling: "履约中",
  closed: "已结束",
  cancelled: "已取消",
};

export const GIVEAWAY_STATE_TONES: Record<string, "neutral" | "accent" | "link" | "good" | "danger" | "warn"> = {
  draft: "neutral",
  submitted: "warn",
  rejected: "danger",
  scheduled: "link",
  open: "good",
  paused: "warn",
  frozen: "warn",
  drawn: "link",
  fulfilling: "link",
  closed: "neutral",
  cancelled: "danger",
};

export const MOD_PERMISSION_LABELS: Record<string, string> = {
  review: "内容审核",
  lock: "锁帖/解锁",
  report: "举报处置",
  move: "分类移动",
  pin: "分区置顶",
  feature: "加精标记",
  resolve: "采纳代处",
  mute: "分区禁言",
};

export const MOD_SCOPE_STATE_LABELS: Record<string, string> = {
  invited: "待接受",
  active: "在任",
  suspended: "已暂停",
  expired: "已到期",
  revoked: "已撤销",
  declined: "已拒绝",
};

export function buildAdminQuery(
  params: Record<string, string | number | undefined | null>,
): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

export function extractArray<T>(data: unknown): { items: T[]; total: number; page: number; pageSize: number; hasMore: boolean } {
  if (data && typeof data === "object" && "items" in data && Array.isArray((data as { items: unknown }).items)) {
    const obj = data as { items: T[]; total?: number; page?: number; pageSize?: number; hasMore?: boolean };
    return {
      items: obj.items,
      total: typeof obj.total === "number" ? obj.total : obj.items.length,
      page: typeof obj.page === "number" ? obj.page : 1,
      pageSize: typeof obj.pageSize === "number" ? obj.pageSize : ADMIN_PAGE_SIZE,
      hasMore: Boolean(obj.hasMore),
    };
  }
  if (Array.isArray(data)) {
    return {
      items: data as T[],
      total: data.length,
      page: 1,
      pageSize: ADMIN_PAGE_SIZE,
      hasMore: false,
    };
  }
  return { items: [], total: 0, page: 1, pageSize: ADMIN_PAGE_SIZE, hasMore: false };
}
