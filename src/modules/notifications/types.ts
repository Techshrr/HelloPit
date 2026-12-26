export type NotificationKind =
  | "mention"
  | "reply"
  | "subscribed"
  | "accepted"
  | "featured"
  | "award"
  | "moderation"
  | "system"
  | "giveaway"
  | "growth";

export interface NotificationTargetMeta {
  topicId?: string;
  commentId?: string;
  floor?: number;
  actorId?: string;
  actorName?: string;
  actorUsername?: string;
  title?: string;
  excerpt?: string;
  link?: string;
}

export interface EnqueueNotificationInput {
  recipientId: string;
  actorId?: string | null;
  eventKey: string;
  kind: NotificationKind;
  target: NotificationTargetMeta;
}

export interface NotificationViewItem {
  id: string;
  kind: NotificationKind;
  title: string;
  excerpt: string;
  link: string;
  available: boolean;
  readAt: string | null;
  createdAt: string;
  actorName: string | null;
  actorUsername: string | null;
}

export interface NotificationsListResult {
  items: NotificationViewItem[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
  unreadCount: number;
  latestId: string | null;
}

export type FollowTargetType = "topic" | "comment" | "category" | "tag";

export interface FollowingListItem {
  id: string;
  targetType: FollowTargetType;
  targetId: string;
  createdAt: string;
  available: boolean;
  title: string;
  link: string;
  color: string | null;
}

export interface BlockedUserItem {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  createdAt: string;
}

export type MyPostStatusFilter =
  | "published"
  | "pending_review"
  | "rejected"
  | "hidden"
  | "withdrawn"
  | "pending_requests"
  | "solved";

export interface MyPostListItem {
  id: string;
  title: string;
  status: string;
  categoryName: string;
  categorySlug: string;
  categoryColor: string;
  replyCount: number;
  acceptedId: string | null;
  createdAt: string;
  updatedAt: string;
  link: string;
  canEdit: boolean;
  canWithdraw: boolean;
  reviewReason: string | null;
}
