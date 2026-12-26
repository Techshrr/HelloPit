export type ReactionTargetType = "topic" | "comment";
export type ReactionValue = "like" | "dislike" | "none";

export interface SetReactionInput {
  actorId: string;
  targetType: ReactionTargetType;
  targetId: string;
  value: ReactionValue;
}

export interface SetReactionResult {
  ok: true;
  targetType: ReactionTargetType;
  targetId: string;
  value: ReactionValue;
  likes: number;
  dislikes: number;
}

export interface SetBookmarkInput {
  actorId: string;
  targetType: ReactionTargetType;
  targetId: string;
  enabled: boolean;
}

export interface TipAwardInput {
  actorId: string;
  targetType: ReactionTargetType;
  targetId: string;
  idempotencyKey: string;
  timezone?: string;
}

export interface TipAwardResult {
  id: string;
  version: number;
  status: "completed";
  replayed: boolean;
}

export interface WalletBalanceSnapshot {
  walletId: string;
  balance: string;
  frozen: string;
  available: string;
  dailyTipsUsed: number;
  dailyTipsLimit: number;
  sandboxRestricted: boolean;
}

export interface BookmarkListItem {
  id: string;
  targetType: ReactionTargetType;
  targetId: string;
  createdAt: string;
  available: boolean;
  title: string;
  excerpt: string;
  link: string;
  authorName: string | null;
  authorUsername: string | null;
  categoryName: string | null;
  categorySlug: string | null;
  categoryColor: string | null;
  floor: number | null;
}

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}
