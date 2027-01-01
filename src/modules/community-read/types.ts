export type TopicSort = "active" | "latest" | "hot" | "featured";

export interface CategoryItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  position: number;
  isQa: boolean;
  status: string;
}

export interface TagItem {
  id: string;
  slug: string;
  name: string;
  usage: number;
  status: string;
}

export interface ModeratorDirectoryEntry {
  userId: string;
  username: string;
  displayName: string;
  endsAt: string;
  publicNote: string | null;
}

export interface AuthorBadgeInfo {
  id: string;
  username: string;
  displayName: string;
  bio: string | null;
  level: number;
  levelName: string | null;
  showLevel: boolean;
  joinedAt: string;
  isOp: boolean;
  isMod: boolean;
  modScopeLabel: string | null;
}

export interface TopicRowItem {
  id: string;
  title: string;
  categoryId: string;
  categoryName: string;
  categorySlug: string;
  categoryColor: string;
  authorId: string;
  authorName: string;
  authorUsername: string;
  authorLevel: number | null;
  replyCount: number;
  lastVisibleFloor: number | null;
  lastReadFloor?: number;
  hasUnread?: boolean;
  lastActivityIso: string;
  lastActivityLabel: string;
  lastActivityAbs: string;
  pinned: boolean;
  pinScope: "global" | "category" | null;
  featured: boolean;
  locked: boolean;
  aiAssisted: boolean;
  isQa: boolean;
  solved: boolean;
  tags: Array<{ slug: string; name: string }>;
}

export interface AnnouncementBanner {
  id: string;
  title: string;
  bodyMd: string;
  startsAt: string;
  endsAt: string;
}

export type PageParseResult =
  | { ok: true; page: number }
  | { ok: false; reason: "invalid" };

export interface TopicBoardResult {
  kind: "ok" | "invalid_page" | "out_of_range" | "not_found" | "redirect";
  redirectSlug?: string;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  sort: TopicSort;
  items: TopicRowItem[];
  categories: CategoryItem[];
  popularTags: TagItem[];
  announcement: AnnouncementBanner | null;
  activeCategory?: CategoryItem | null;
  categoryModerators?: ModeratorDirectoryEntry[];
  activeTag?: TagItem | null;
  viewerFollowing?: boolean;
  unanswered?: boolean;
  participated?: boolean;
}

export interface TocHeading {
  id: string;
  label: string;
  level: 2 | 3;
}

export interface FloorSummaryCard {
  kind: "accepted" | "recommended" | "hot";
  commentId: string;
  floor: number;
  targetPage: number;
  authorName: string;
  authorUsername: string;
  isOp: boolean;
  isMod: boolean;
  excerpt: string;
  likes: number;
  awards: number;
  hotScore: number;
}

export interface FloorCommentItem {
  available: true;
  id: string;
  version: number;
  floor: number;
  parentId: string | null;
  parentFloor: number | null;
  bodyHtml: string;
  bodyMd: string;
  author: AuthorBadgeInfo;
  createdAtIso: string;
  createdAtLabel: string;
  createdAtAbs: string;
  aiAssisted: boolean;
  activityPhrase: boolean;
  collapsed: boolean;
  demoted: boolean;
  likes: number;
  dislikes: number;
  awards: number;
  hotScore: number;
  isAccepted: boolean;
  isRecommended: boolean;
  viewerVote: "like" | "dislike" | "none";
  viewerBookmarked: boolean;
  viewerTipped: boolean;
}

export interface FloorPlaceholderItem {
  available: false;
  floor: number;
  status: string;
  placeholder: string;
}

export type FloorEntry = FloorCommentItem | FloorPlaceholderItem;

export interface TopicDetailViewModel {
  id: string;
  title: string;
  bodyHtml: string;
  bodyMd: string;
  toc: TocHeading[];
  kind: string;
  status: string;
  version: number;
  category: CategoryItem;
  tags: Array<{ id: string; slug: string; name: string }>;
  author: AuthorBadgeInfo;
  createdAtIso: string;
  createdAtLabel: string;
  createdAtAbs: string;
  updatedAtIso: string;
  updatedAtAbs: string;
  edited: boolean;
  locked: boolean;
  featured: boolean;
  pinned: boolean;
  aiAssisted: boolean;
  acceptedId: string | null;
  recommendedId: string | null;
  replyCount: number;
  lastFloor: number;
  lastVisibleFloor: number | null;
  likes: number;
  dislikes: number;
  awards: number;
  viewerVote: "like" | "dislike" | "none";
  viewerBookmarked: boolean;
  viewerFollowing: boolean;
  viewerTipped: boolean;
  viewerIsOp: boolean;
  viewerIsMod: boolean;
  viewerCanResolveQa: boolean;
  viewerCanEdit: boolean;
  viewerCanWithdraw: boolean;
  viewerLastReadFloor?: number;
  page: number;
  pageSize: number;
  totalPages: number;
  onlyOp: boolean;
  prevOpPage: number | null;
  nextOpPage: number | null;
  floorStart: number;
  floorEnd: number;
  summaries: FloorSummaryCard[];
  floors: FloorEntry[];
}

export type LocateCommentPageResult =
  | { status: "ok"; page: number; floor: number; version: number }
  | { status: "unavailable" };

export interface DraftListItem {
  id: string;
  context: string;
  version: number;
  title: string;
  excerpt: string;
  categoryId: string | null;
  updatedAtIso: string;
  expiresAtIso: string;
}
