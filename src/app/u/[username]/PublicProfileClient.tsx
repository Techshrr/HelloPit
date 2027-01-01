"use client";

import * as React from "react";
import Link from "next/link";
import { Calendar, MessageSquare, ShieldCheck, Award } from "lucide-react";
import { buildPaginationHref, resolvePaginationState } from "@/lib/pagination";
import type { PublicUserProfileResult } from "@/modules/account/profile";
import { Badge, buttonClasses, DualPagination, EmptyState, LevelBadge, RoleTag } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

const WORK_KIND_LABELS: Record<string, string> = {
  tool: "工具",
  agent: "Agent",
  game: "游戏",
  simulator: "模拟器",
  miniprogram: "小程序",
  app: "应用",
};

const WORK_DELIVERY_LABELS: Record<string, string> = {
  local_module: "站内受控模块",
  interactive_demo: "本地互动演示",
  prerecorded: "预录演示",
  rule_demo: "规则示例",
  external_web: "外部网站",
  intro_only: "图文介绍",
};

export function PublicProfileClient({
  profile,
  isSelf,
  worksEnabled = false,
}: {
  profile: PublicUserProfileResult;
  isSelf: boolean;
  worksEnabled?: boolean;
}) {
  const joinedDate = profile.joinedAt.slice(0, 10);
  const basePath = `/u/${encodeURIComponent(profile.username)}`;
  const isPaginatedTab =
    profile.tab === "topics" || profile.tab === "comments" || profile.tab === "works";
  const pagination = resolvePaginationState({
    page: profile.page,
    pageSize: profile.pageSize,
    total: profile.total,
  });
  const tabs: ReadonlyArray<{ key: PublicUserProfileResult["tab"]; label: string }> = [
    { key: "topics", label: "公开主题" },
    { key: "comments", label: "公开回复" },
    ...(worksEnabled ? [{ key: "works" as const, label: "作品" }] : []),
    { key: "badges", label: "徽章" },
  ];

  return (
    <div className="mx-auto w-full max-w-[920px] px-4 py-8 md:px-6">
      {/* 头部资料卡片：严格不展示邮箱、IP、邀请人、设备 */}
      <section className="of-panel p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-4">
            {profile.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={profile.avatarUrl}
                alt={`${profile.displayName} 的头像`}
                className="h-16 w-16 shrink-0 rounded-full border border-[var(--border)] object-cover"
              />
            ) : (
              <div
                aria-hidden="true"
                className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--accent-soft)] text-[22px] font-semibold text-[var(--accent-text)]"
              >
                {profile.displayName.slice(0, 1).toUpperCase()}
              </div>
            )}

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="m-0 text-[22px] font-semibold leading-7 text-[var(--text)] break-words">
                  {profile.displayName}
                </h1>
                {profile.role === "owner" || profile.role === "admin" ? (
                  <Badge tone="accent">管理员</Badge>
                ) : null}
                {profile.moderatedCategories.length > 0 ? (
                  <RoleTag isMod modScopeLabel={profile.moderatedCategories[0]?.categoryName} />
                ) : null}
                {profile.growth ? (
                  <LevelBadge level={profile.growth.level} label={profile.growth.levelName} />
                ) : null}
              </div>
              <p className="m-0 mt-0.5 text-[14px] text-[var(--muted)]">@{profile.username}</p>

              {profile.bio ? (
                <p className="m-0 mt-3 max-w-[60ch] text-[14px] leading-6 text-[var(--text)] whitespace-pre-wrap break-words">
                  {profile.bio}
                </p>
              ) : null}

              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-[var(--muted)] tabular-nums">
                <span className="inline-flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                  加入于 {joinedDate}
                </span>
                {profile.moderatedCategories.length > 0 ? (
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--mod-text)]" aria-hidden="true" />
                    版主：
                    {profile.moderatedCategories.map((c, idx) => (
                      <React.Fragment key={c.categoryId}>
                        {idx > 0 ? "、" : null}
                        <Link
                          href={`/c/${c.categorySlug}`}
                          className="text-[var(--text)] underline-offset-2 hover:underline"
                        >
                          {c.categoryName}
                        </Link>
                      </React.Fragment>
                    ))}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          {isSelf ? (
            <Link
              href="/settings/profile"
              className="inline-flex h-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[14px] font-medium text-[var(--text)] of-hover-surface"
            >
              编辑资料
            </Link>
          ) : null}
        </div>
      </section>

      {/* 标签导航 */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)]">
        <div
          role="tablist"
          aria-label="用户公开内容"
          className="flex items-center gap-1"
        >
          {tabs.map((item) => {
            const active = profile.tab === item.key;
            return (
              <Link
                key={item.key}
                role="tab"
                aria-selected={active}
                href={`${basePath}?tab=${item.key}`}
                className={cn(
                  "-mb-px inline-flex h-10 items-center border-b-2 px-3.5 text-[14px] whitespace-nowrap",
                  active
                    ? "border-[var(--accent)] font-medium text-[var(--text)]"
                    : "border-transparent text-[var(--muted)] hover:text-[var(--text)]",
                )}
              >
                {item.label}
              </Link>
            );
          })}
        </div>

        {isPaginatedTab && !pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
          <DualPagination
            page={pagination.page}
            totalPages={pagination.displayTotalPages}
            basePath={basePath}
            query={{ tab: profile.tab }}
            variant="top"
            className="pb-1"
          />
        ) : null}
      </div>

      {/* 内容列表 */}
      <div className="mt-4 space-y-4">
        {isPaginatedTab && pagination.isOutOfRange ? (
          <div className="of-panel">
            <EmptyState
              title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
              description={`你请求的是第 ${pagination.page} 页，当前分类共有 ${pagination.total} 条公开记录。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href={buildPaginationHref(basePath, 1, { tab: profile.tab })}
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    返回第 1 页
                  </Link>
                  <Link
                    href={buildPaginationHref(basePath, pagination.totalPages, { tab: profile.tab })}
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    前往末页（第 {pagination.totalPages} 页）
                  </Link>
                </div>
              }
            />
          </div>
        ) : profile.tab === "topics" ? (
          profile.topics.length === 0 ? (
            <EmptyState
              title="暂无公开主题"
              description="该用户还没有公开发布的主题。"
            />
          ) : (
            <div className="of-panel overflow-hidden">
              <ul className="m-0 list-none divide-y divide-[var(--border)] p-0">
                {profile.topics.map((topic) => (
                  <li key={topic.id} className="of-hover-row flex items-center justify-between gap-3 px-4 py-3.5">
                    <div className="min-w-0 flex-1 space-y-1">
                      <Link
                        href={`/t/${topic.id}`}
                        className="block text-[15px] font-medium leading-6 text-[var(--text)] of-hover-link [overflow-wrap:anywhere]"
                      >
                        {topic.title}
                      </Link>
                      <div className="of-num flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[13px] text-[var(--muted)]">
                        <Link href={`/c/${topic.categorySlug}`} className="of-hover-link">
                          {topic.categoryName}
                        </Link>
                        <span aria-hidden="true">·</span>
                        <span>赞 {topic.likes}</span>
                        {topic.publishedAt ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{topic.publishedAt.slice(0, 10)}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                    <Link
                      href={`/t/${topic.id}#replies`}
                      aria-label={`${topic.replyCount} 条回复`}
                      className="of-num inline-flex min-w-[36px] shrink-0 items-center justify-center rounded-[6px] bg-[var(--soft)] px-2 py-0.5 text-[13px] font-medium text-[var(--text)] of-hover-link"
                    >
                      {topic.replyCount}
                    </Link>
                  </li>
                ))}
              </ul>
              {pagination.displayTotalPages > 1 ? (
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath={basePath}
                  query={{ tab: profile.tab }}
                  variant="bottom"
                />
              ) : null}
            </div>
          )
        ) : profile.tab === "comments" ? (
          profile.comments.length === 0 ? (
            <EmptyState
              title="暂无公开回复"
              description="该用户还没有公开发表的回复。"
            />
          ) : (
            <div className="of-panel overflow-hidden">
              <ul className="m-0 list-none divide-y divide-[var(--border)] p-0">
                {profile.comments.map((cm) => (
                  <li key={cm.id} className="of-hover-row flex flex-col gap-1.5 px-4 py-3.5">
                    <div className="flex items-center gap-2 text-[13px] text-[var(--muted)]">
                      <MessageSquare className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                      <Link
                        href={`/t/${cm.topicId}${cm.floor ? `#floor-${cm.floor}` : ""}`}
                        className="font-medium text-[var(--text)] of-hover-link [overflow-wrap:anywhere]"
                      >
                        {cm.topicTitle}
                      </Link>
                      {cm.floor ? <span className="of-num">#{cm.floor}</span> : null}
                    </div>
                    <p className="m-0 text-[14px] leading-6 text-[var(--muted)] [overflow-wrap:anywhere]">
                      {cm.excerpt}
                    </p>
                  </li>
                ))}
              </ul>
              {pagination.displayTotalPages > 1 ? (
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath={basePath}
                  query={{ tab: profile.tab }}
                  variant="bottom"
                />
              ) : null}
            </div>
          )
        ) : profile.tab === "works" ? (
          (profile.works ?? []).length === 0 ? (
            <EmptyState
              title="暂无公开作品"
              description="该用户还没有已发布且可见的作品。"
            />
          ) : (
            <div className="of-panel overflow-hidden">
              <ul className="m-0 list-none divide-y divide-[var(--border)] p-0">
                {(profile.works ?? []).map((work) => (
                  <li key={work.id} className="of-hover-row flex items-center justify-between gap-3 px-4 py-3.5">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/t/${work.topicId}`}
                          className="text-[15px] font-medium leading-6 text-[var(--text)] of-hover-link [overflow-wrap:anywhere]"
                        >
                          {work.title}
                        </Link>
                        <Badge tone="neutral">{work.versionLabel}</Badge>
                        <Badge tone="link">{WORK_KIND_LABELS[work.kind] ?? work.kind}</Badge>
                        <Badge tone={work.delivery === "external_web" ? "warn" : "neutral"}>
                          {WORK_DELIVERY_LABELS[work.delivery] ?? work.delivery}
                        </Badge>
                      </div>
                      <p className="m-0 text-[13px] leading-5 text-[var(--muted)] [overflow-wrap:anywhere]">
                        {work.tagline}
                      </p>
                      <div className="of-num flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[13px] text-[var(--muted)]">
                        <span>赞 {work.likes}</span>
                        {work.publishedAt ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{work.publishedAt.slice(0, 10)}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                    <Link
                      href={`/t/${work.topicId}#replies`}
                      aria-label={`${work.replyCount} 条回复`}
                      className="of-num inline-flex min-w-[36px] shrink-0 items-center justify-center rounded-[6px] bg-[var(--soft)] px-2 py-0.5 text-[13px] font-medium text-[var(--text)] of-hover-link"
                    >
                      {work.replyCount}
                    </Link>
                  </li>
                ))}
              </ul>
              {pagination.displayTotalPages > 1 ? (
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath={basePath}
                  query={{ tab: profile.tab }}
                  variant="bottom"
                />
              ) : null}
            </div>
          )
        ) : (
          <div className="of-panel p-5">
            {profile.badges.length === 0 ? (
              <EmptyState
                title="暂无公开徽章"
                description="获得社区徽章后会在这里展示。"
              />
            ) : (
              <div className="flex flex-wrap gap-2.5">
                {profile.badges.map((b) => (
                  <Badge key={b.slug} tone="neutral" className="gap-1.5 px-3 py-1.5 text-[13px]">
                    <Award className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{b.name}</span>
                  </Badge>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
