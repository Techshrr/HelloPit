import type { BadgeTone } from "@/ui/primitives";
import type { AdminRole } from "./nav";

export const ADMIN_PAGE_SIZE = 25;

export type AdminBadgeTone = BadgeTone;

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
  report_work_version: "作品版本风险",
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

export const USER_STATUS_LABELS: Record<string, string> = {
  active: "正常",
  pending: "待验证",
  restricted: "受限",
  banned: "封禁",
  closing: "注销冷静期",
  deleted: "已注销",
  erased: "已注销",
};

export function userStatusLabel(status: string | null | undefined): string {
  if (!status) return "未知";
  return USER_STATUS_LABELS[status] ?? status;
}

export function userStatusTone(status: string | null | undefined): AdminBadgeTone {
  switch (status) {
    case "active":
      return "good";
    case "pending":
    case "restricted":
    case "closing":
      return "warn";
    case "banned":
      return "danger";
    case "deleted":
    case "erased":
    default:
      return "neutral";
  }
}

export const SETTINGS_STATE_LABELS: Record<string, string> = {
  default: "默认",
  draft: "草稿",
  published: "已发布",
  archived: "已归档",
};

export function settingsStateLabel(state: string | null | undefined): string {
  if (!state) return "未知";
  return SETTINGS_STATE_LABELS[state] ?? state;
}

export function settingsStateTone(state: string | null | undefined): AdminBadgeTone {
  switch (state) {
    case "published":
      return "good";
    case "draft":
      return "warn";
    case "archived":
    case "default":
    default:
      return "neutral";
  }
}

export function giveawayStateLabel(state: string | null | undefined): string {
  if (!state) return "未知";
  return GIVEAWAY_STATE_LABELS[state] ?? state;
}

export function giveawayStateTone(state: string | null | undefined): AdminBadgeTone {
  if (!state) return "neutral";
  return GIVEAWAY_STATE_TONES[state] ?? "neutral";
}

export const GIVEAWAY_ENTRY_MODE_LABELS: Record<string, string> = {
  button: "按钮报名",
  comment: "评论报名",
  phrase: "口令报名",
  keyword: "关键词报名",
};

export function giveawayEntryModeLabel(mode: string | null | undefined): string {
  if (!mode) return "未知";
  return GIVEAWAY_ENTRY_MODE_LABELS[mode] ?? mode;
}

export const AWARD_STATUS_LABELS: Record<string, string> = {
  pending: "待发放",
  offered: "待领奖",
  claimed: "已领奖",
  confirmed: "已确认",
  shipped: "已发货",
  fulfilled: "已履约",
  delivered: "已送达",
  unclaimed: "未领取",
  declined: "已放弃",
  expired: "已过期",
  forfeited: "已放弃",
  replaced: "已递补",
  cancelled: "已取消",
  revoked: "已撤销",
};

export function awardStatusLabel(status: string | null | undefined): string {
  if (!status) return "未知";
  return AWARD_STATUS_LABELS[status] ?? status;
}

export function awardStatusTone(status: string | null | undefined): AdminBadgeTone {
  switch (status) {
    case "claimed":
    case "confirmed":
    case "shipped":
    case "fulfilled":
    case "delivered":
      return "good";
    case "offered":
    case "pending":
    case "unclaimed":
      return "warn";
    case "replaced":
      return "link";
    case "cancelled":
    case "revoked":
      return "danger";
    case "declined":
    case "expired":
    case "forfeited":
    default:
      return "neutral";
  }
}

export function caseStatusLabel(status: string | null | undefined): string {
  if (!status) return "未知";
  const extra: Record<string, string> = {
    pending_review: "待审核",
    resolved: "已处理",
    dismissed: "已驳回",
  };
  return CASE_STATUS_LABELS[status] ?? extra[status] ?? status;
}

export function caseStatusTone(status: string | null | undefined): AdminBadgeTone {
  switch (status) {
    case "open":
    case "pending_review":
      return "warn";
    case "claimed":
      return "link";
    case "decided":
    case "resolved":
      return "good";
    case "appealed":
      return "accent";
    case "dismissed":
    case "closed":
    default:
      return "neutral";
  }
}

export const APPEAL_STATUS_LABELS: Record<string, string> = {
  open: "待复核",
  pending: "待复核",
  submitted: "待复核",
  claimed: "复核中",
  reviewing: "复核中",
  uphold: "维持原判",
  upheld: "维持原判",
  rejected: "已驳回",
  overturn: "已改判",
  overturned: "已改判",
  approved: "已通过",
  withdrawn: "已撤回",
  resolved: "已结案",
  closed: "已结案",
};

export function appealStatusLabel(status: string | null | undefined): string {
  if (!status) return "未知";
  return APPEAL_STATUS_LABELS[status] ?? status;
}

export function appealStatusTone(status: string | null | undefined): AdminBadgeTone {
  switch (status) {
    case "open":
    case "pending":
    case "submitted":
      return "warn";
    case "claimed":
    case "reviewing":
      return "link";
    case "overturn":
    case "overturned":
    case "approved":
      return "good";
    case "rejected":
      return "danger";
    case "uphold":
    case "upheld":
    case "withdrawn":
    case "resolved":
    case "closed":
    default:
      return "neutral";
  }
}

export const JOB_STATUS_LABELS: Record<string, string> = {
  queued: "排队中",
  pending: "待执行",
  leased: "执行中",
  running: "执行中",
  processing: "处理中",
  succeeded: "已完成",
  completed: "已完成",
  done: "已完成",
  retry: "等待重试",
  retry_wait: "等待重试",
  retrying: "重试中",
  failed: "失败",
  dead: "死信",
  dead_letter: "死信",
  paused: "已暂停",
  cancelled: "已取消",
  canceled: "已取消",
};

export function jobStatusLabel(status: string | null | undefined): string {
  if (!status) return "未知";
  return JOB_STATUS_LABELS[status] ?? status;
}

export function jobStatusTone(status: string | null | undefined): AdminBadgeTone {
  switch (status) {
    case "succeeded":
    case "completed":
    case "done":
      return "good";
    case "leased":
    case "running":
    case "processing":
      return "link";
    case "retry":
    case "retry_wait":
    case "retrying":
    case "paused":
      return "warn";
    case "failed":
    case "dead":
    case "dead_letter":
      return "danger";
    case "queued":
    case "pending":
    case "cancelled":
    case "canceled":
    default:
      return "neutral";
  }
}

export const PRIVACY_STATUS_LABELS: Record<string, string> = {
  pending: "待处理",
  requested: "已申请",
  processing: "处理中",
  running: "处理中",
  cooling: "冷静期",
  grace: "冷静期",
  scheduled: "已排期",
  ready: "已就绪",
  completed: "已完成",
  done: "已完成",
  expired: "已过期",
  cancelled: "已取消",
  canceled: "已取消",
  failed: "失败",
};

export function privacyStatusLabel(status: string | null | undefined): string {
  if (!status) return "未知";
  return PRIVACY_STATUS_LABELS[status] ?? status;
}

export function privacyStatusTone(status: string | null | undefined): AdminBadgeTone {
  switch (status) {
    case "ready":
    case "completed":
    case "done":
      return "good";
    case "processing":
    case "running":
      return "link";
    case "pending":
    case "requested":
    case "cooling":
    case "grace":
    case "scheduled":
      return "warn";
    case "failed":
      return "danger";
    case "expired":
    case "cancelled":
    case "canceled":
    default:
      return "neutral";
  }
}

export const PRIVACY_KIND_LABELS: Record<string, string> = {
  export: "数据导出",
  data_export: "数据导出",
  delete: "账号注销",
  deletion: "账号注销",
  account_deletion: "账号注销",
  closure: "账号注销",
  rectification: "信息更正",
  consent: "隐私同意",
};

export function privacyKindLabel(kind: string | null | undefined): string {
  if (!kind) return "未知";
  return PRIVACY_KIND_LABELS[kind] ?? kind;
}

export const INVITE_STATUS_LABELS: Record<string, string> = {
  unused: "可用",
  active: "可用",
  available: "可用",
  used: "已使用",
  redeemed: "已使用",
  expired: "已过期",
  revoked: "已作废",
  pending: "待审核",
  verified: "已验证",
  approved: "已通过",
  declined: "已拒绝",
  rejected: "已拒绝",
};

export function inviteStatusLabel(status: string | null | undefined): string {
  if (!status) return "未知";
  return INVITE_STATUS_LABELS[status] ?? status;
}

export function inviteStatusTone(status: string | null | undefined): AdminBadgeTone {
  switch (status) {
    case "unused":
    case "active":
    case "available":
    case "approved":
      return "good";
    case "verified":
      return "link";
    case "pending":
      return "warn";
    case "revoked":
    case "declined":
    case "rejected":
      return "danger";
    case "used":
    case "redeemed":
    case "expired":
    default:
      return "neutral";
  }
}

export const TASK_EVENT_LABELS: Record<string, string> = {
  profile: "完善个人资料",
  first_topic: "发布首个主题",
  check_today: "完成每日签到",
  save_today: "收藏社区内容",
  useful_answers: "获得有用回答",
  days_30: "累计活跃 30 天",
};

export function taskEventLabel(event: string | null | undefined): string {
  if (!event) return "未知";
  return TASK_EVENT_LABELS[event] ?? event;
}

export const TASK_PERIOD_LABELS: Record<string, string> = {
  once: "一次性",
  day: "每日",
  lifetime: "终身成就",
};

export function taskPeriodLabel(period: string | null | undefined): string {
  if (!period) return "未知";
  return TASK_PERIOD_LABELS[period] ?? period;
}

export const UPGRADE_STATE_LABELS: Record<string, string> = {
  pending: "待预检",
  checking: "预检中",
  checked: "预检通过",
  check_failed: "预检失败",
  backing_up: "备份中",
  migrating: "迁移中",
  switching: "切换中",
  verifying: "探针校验中",
  succeeded: "升级成功",
  failed: "升级失败",
  rolling_back: "回滚中",
  rolled_back: "已回滚",
  maintenance: "维护态",
};

export function upgradeStateLabel(state: string | null | undefined): string {
  if (!state) return "未知";
  return UPGRADE_STATE_LABELS[state] ?? state;
}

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
