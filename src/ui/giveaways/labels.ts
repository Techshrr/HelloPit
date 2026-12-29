import type { GiveawayState } from "@/contracts/giveaways";

export type GiveawayBadgeTone = "good" | "link" | "warn" | "danger" | "neutral" | "accent";

export const GIVEAWAY_STATE_LABELS: Record<GiveawayState | string, string> = {
  draft: "草稿",
  submitted: "待审核",
  scheduled: "即将开始",
  open: "报名中",
  paused: "已暂停",
  frozen: "已截止待开奖",
  drawn: "已开奖",
  fulfilling: "领奖履约中",
  closed: "已结束",
  rejected: "已驳回",
  cancelled: "已取消",
};

export const GIVEAWAY_STATE_TONES: Record<GiveawayState | string, GiveawayBadgeTone> = {
  draft: "neutral",
  submitted: "warn",
  scheduled: "link",
  open: "good",
  paused: "warn",
  frozen: "warn",
  drawn: "neutral",
  fulfilling: "link",
  closed: "neutral",
  rejected: "danger",
  cancelled: "neutral",
};

export const ENTRY_MODE_LABELS: Record<string, string> = {
  button: "点击报名",
  comment: "任意有效评论",
  phrase: "指定口令评论",
  keyword: "包含关键词评论",
};

export const PARTICIPATION_STATE_LABELS: Record<string, string> = {
  entered: "已参与",
  pending: "评论待审（暂未入池）",
  withdrawn: "已退出",
  disqualified: "资格无效",
  not_selected: "未中奖",
  won: "已中奖",
  waitlisted: "候补中",
  review: "资格复核中",
  frozen: "已锁定待开奖",
  ineligible: "不符合资格",
};

export const AWARD_STATUS_LABELS: Record<string, string> = {
  offered: "待领奖",
  claimed: "已领奖",
  delivered: "已交付",
  fulfilled: "已履约",
  declined: "已放弃",
  expired: "已过期",
  forfeited: "已放弃",
  unclaimed: "无人领取已关闭",
  replaced: "已递补",
  pending: "待处理",
};

export function getGiveawayStateLabel(state: string): string {
  return GIVEAWAY_STATE_LABELS[state] ?? state;
}

export function getGiveawayStateTone(state: string): GiveawayBadgeTone {
  return GIVEAWAY_STATE_TONES[state] ?? "neutral";
}

export function getEntryModeLabel(mode: string): string {
  return ENTRY_MODE_LABELS[mode] ?? mode;
}

export function getAwardStatusLabel(status: string): string {
  return AWARD_STATUS_LABELS[status] ?? status;
}

export function getParticipationStateLabel(state: string): string {
  return PARTICIPATION_STATE_LABELS[state] ?? state;
}
