"use client";

import * as React from "react";
import Link from "next/link";
import { BellOff, ChevronLeft, ChevronRight, ShieldBan } from "lucide-react";
import { buildPaginationHref, resolvePaginationState } from "@/lib/pagination";
import type { BlockedUserItem, FollowingListItem } from "@/modules/notifications";
import { apiRequest } from "@/ui/forum";
import { Badge, Button, buttonClasses, DualPagination, EmptyState, useToast } from "@/ui/primitives";

function followKindLabel(kind: FollowingListItem["targetType"]): string {
  switch (kind) {
    case "topic":
      return "主题";
    case "category":
      return "分区";
    case "tag":
      return "标签";
    case "comment":
      return "回复";
  }
}

export function FollowingClient({
  initialFollowing,
  followingPagination,
  initialBlocks,
  blocksPagination,
}: {
  initialFollowing: FollowingListItem[];
  followingPagination: { page: number; pageSize: number; total: number };
  initialBlocks: BlockedUserItem[];
  blocksPagination: { page: number; pageSize: number; total: number };
}) {
  const { push } = useToast();
  const [following, setFollowing] = React.useState(initialFollowing);
  const [followingTotal, setFollowingTotal] = React.useState(followingPagination.total);
  const [blocks, setBlocks] = React.useState(initialBlocks);
  const [blocksTotal, setBlocksTotal] = React.useState(blocksPagination.total);
  const [busyKey, setBusyKey] = React.useState<string | null>(null);

  const fState = resolvePaginationState({
    page: followingPagination.page,
    pageSize: followingPagination.pageSize,
    total: followingTotal,
  });
  const bState = resolvePaginationState({
    page: blocksPagination.page,
    pageSize: blocksPagination.pageSize,
    total: blocksTotal,
  });

  const followingQuery = blocksPagination.page > 1 ? { blocksPage: blocksPagination.page } : undefined;
  const blocksBaseQuery = followingPagination.page > 1 ? { page: followingPagination.page } : undefined;

  const unfollow = async (item: FollowingListItem) => {
    setBusyKey(`f:${item.id}`);
    const res = await apiRequest<{ ok: boolean }>("/api/account/following", {
      method: "PUT",
      body: {
        targetType: item.targetType,
        targetId: item.targetId,
        enabled: false,
      },
    });
    setBusyKey(null);
    if (!res.ok) {
      push({ tone: "danger", title: "取消关注失败", description: res.message });
      return;
    }
    setFollowing((prev) => prev.filter((x) => x.id !== item.id));
    setFollowingTotal((prev) => Math.max(0, prev - 1));
    push({ tone: "success", title: "已取消关注" });
  };

  const unblock = async (item: BlockedUserItem) => {
    setBusyKey(`b:${item.id}`);
    const res = await apiRequest<{ ok: boolean }>("/api/account/blocks", {
      method: "PUT",
      body: { userId: item.userId, enabled: false },
    });
    setBusyKey(null);
    if (!res.ok) {
      push({ tone: "danger", title: "解除屏蔽失败", description: res.message });
      return;
    }
    setBlocks((prev) => prev.filter((x) => x.id !== item.id));
    setBlocksTotal((prev) => Math.max(0, prev - 1));
    push({ tone: "success", title: `已解除屏蔽 ${item.displayName}` });
  };

  return (
    <div className="space-y-6">
      <section aria-label="我的关注" className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3 sm:px-5">
          <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">
            已关注的主题、分区与标签（{followingTotal}）
          </h2>
          {!fState.isOutOfRange && fState.displayTotalPages > 1 ? (
            <DualPagination
              page={fState.page}
              totalPages={fState.displayTotalPages}
              basePath="/following"
              query={followingQuery}
              variant="top"
            />
          ) : null}
        </div>

        {fState.isOutOfRange ? (
          <EmptyState
            title={`当前页超出范围（共 ${fState.totalPages} 页）`}
            description={`你请求的是关注列表第 ${fState.page} 页，共有 ${fState.total} 条关注记录。`}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Link
                  href={buildPaginationHref("/following", 1, followingQuery)}
                  className={buttonClasses({ variant: "primary", size: "sm" })}
                >
                  返回第 1 页
                </Link>
                <Link
                  href={buildPaginationHref("/following", fState.totalPages, followingQuery)}
                  className={buttonClasses({ variant: "secondary", size: "sm" })}
                >
                  前往末页（第 {fState.totalPages} 页）
                </Link>
              </div>
            }
          />
        ) : following.length === 0 ? (
          <EmptyState
            title="还没有关注对象"
            description="在分区、标签或主题页点击关注，即可订阅更新。"
            action={
              <Link href="/" className={buttonClasses({ variant: "primary", size: "sm" })}>
                浏览社区
              </Link>
            }
          />
        ) : (
          <>
            <div className="divide-y divide-[var(--border)]">
              {following.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <Badge tone="neutral">{followKindLabel(item.targetType)}</Badge>
                    {item.color ? (
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: item.color }}
                      />
                    ) : null}
                    {item.available ? (
                      <Link
                        href={item.link}
                        className="truncate text-[14px] font-medium text-[var(--text)] of-hover-link"
                      >
                        {item.title}
                      </Link>
                    ) : (
                      <span className="text-[14px] text-[var(--muted)]">{item.title}</span>
                    )}
                  </div>

                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    loading={busyKey === `f:${item.id}`}
                    onClick={() => void unfollow(item)}
                  >
                    <BellOff className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                    <span>取消关注</span>
                  </Button>
                </div>
              ))}
            </div>
            {fState.displayTotalPages > 1 ? (
              <DualPagination
                page={fState.page}
                totalPages={fState.displayTotalPages}
                basePath="/following"
                query={followingQuery}
                variant="bottom"
              />
            ) : null}
          </>
        )}
      </section>

      <section aria-label="屏蔽列表" className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3 sm:px-5">
          <div>
            <h2 className="m-0 flex items-center gap-1.5 text-[15px] font-semibold text-[var(--text)]">
              <ShieldBan className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
              <span>已屏蔽的成员（{blocksTotal}）</span>
            </h2>
            <p className="mt-0.5 mb-0 text-[12px] text-[var(--muted)]">
              屏蔽仅作个人折叠，必要的安全与治理通知不受影响。
            </p>
          </div>
          {!bState.isOutOfRange && bState.displayTotalPages > 1 ? (
            <span className="of-num text-[13px] text-[var(--muted)]">
              {bState.page} / {bState.displayTotalPages}
            </span>
          ) : null}
        </div>

        {bState.isOutOfRange ? (
          <EmptyState
            title={`当前页超出范围（共 ${bState.totalPages} 页）`}
            description={`你请求的是屏蔽名单第 ${bState.page} 页，共有 ${bState.total} 名已屏蔽成员。`}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Link
                  href={buildPaginationHref("/following", 1, blocksBaseQuery, "blocksPage")}
                  className={buttonClasses({ variant: "primary", size: "sm" })}
                >
                  返回第 1 页
                </Link>
                <Link
                  href={buildPaginationHref("/following", bState.totalPages, blocksBaseQuery, "blocksPage")}
                  className={buttonClasses({ variant: "secondary", size: "sm" })}
                >
                  前往末页（第 {bState.totalPages} 页）
                </Link>
              </div>
            }
          />
        ) : blocks.length === 0 ? (
          <div className="px-5 py-8 text-center text-[14px] text-[var(--muted)]">
            当前没有屏蔽任何成员。
          </div>
        ) : (
          <>
            <div className="divide-y divide-[var(--border)]">
              {blocks.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/u/${encodeURIComponent(item.username)}`}
                      className="text-[14px] font-medium text-[var(--text)] of-hover-link"
                    >
                      {item.displayName}
                    </Link>
                    <span className="ml-2 text-[12px] text-[var(--muted)]">@{item.username}</span>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={busyKey === `b:${item.id}`}
                    onClick={() => void unblock(item)}
                  >
                    解除屏蔽
                  </Button>
                </div>
              ))}
            </div>
            {bState.displayTotalPages > 1 ? (
              <nav
                aria-label="屏蔽名单分页"
                className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3 text-[13px]"
              >
                {bState.page > 1 ? (
                  <Link
                    href={buildPaginationHref("/following", bState.page - 1, blocksBaseQuery, "blocksPage")}
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    <span>上一页</span>
                  </Link>
                ) : (
                  <span />
                )}
                <span className="of-num text-[var(--muted)]">
                  第 {bState.page} / {bState.displayTotalPages} 页
                </span>
                {bState.page < bState.displayTotalPages ? (
                  <Link
                    href={buildPaginationHref("/following", bState.page + 1, blocksBaseQuery, "blocksPage")}
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    <span>下一页</span>
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                ) : (
                  <span />
                )}
              </nav>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
