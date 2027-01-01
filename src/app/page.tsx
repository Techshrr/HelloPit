import type { Metadata } from "next";
import Link from "next/link";
import {
  Bookmark,
  ChevronRight,
  Compass,
  Megaphone,
  MessageCircleQuestion,
  MessageSquareText,
  MessagesSquare,
  PenLine,
  Tags,
  Ticket,
  UserCheck,
} from "lucide-react";
import { getAppPool } from "@/db/client";
import {
  listTopicsForBoard,
  normalizeTopicSort,
  parseStrictPageParam,
} from "@/modules/community-read";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { ForumHomeFrame } from "@/ui/layout/AppFrame";
import type { ForumQuickNavItem } from "@/ui/layout/ForumShell";
import { TopicListView } from "@/ui/forum";
import { buttonClasses, EmptyState, ErrorState } from "@/ui/primitives";
import { getMemberGrowthCardData } from "@/modules/growth";
import { MemberGrowthCard } from "@/ui/growth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

async function checkHasFeaturedWorks(): Promise<boolean> {
  if (!process.env.DATABASE_URL?.trim()) return false;
  try {
    const pool = getAppPool();
    const res = await pool.query(
      `SELECT 1 FROM "works"
       WHERE "display_status" = 'published'
         AND "featured" = true
         AND ("featured_until" IS NULL OR "featured_until" > now())
       LIMIT 1`,
    );
    return res.rows.length > 0;
  } catch {
    return false;
  }
}

function resolveFilterParam(
  sp: Record<string, string | string[] | undefined>,
): "unanswered" | "participated" | null {
  const filterRaw = Array.isArray(sp.filter) ? sp.filter[0] : sp.filter;
  if (filterRaw === "unanswered") return "unanswered";
  if (filterRaw === "participated") return "participated";
  const unansweredRaw = Array.isArray(sp.unanswered) ? sp.unanswered[0] : sp.unanswered;
  if (unansweredRaw === "1" || unansweredRaw === "true") return "unanswered";
  const participatedRaw = Array.isArray(sp.participated) ? sp.participated[0] : sp.participated;
  if (participatedRaw === "1" || participatedRaw === "true") return "participated";
  return null;
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const sp = await (searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}));
  const pageParsed = parseStrictPageParam(sp.page);
  if (!pageParsed.ok) {
    return { title: "页码无效", robots: { index: false, follow: false } };
  }
  const filter = resolveFilterParam(sp);
  const board = await listTopicsForBoard({
    sort: normalizeTopicSort(sp.sort),
    page: pageParsed.page,
    unanswered: filter === "unanswered",
    participated: filter === "participated",
  });
  if (board.kind !== "ok") {
    return { title: "页码超出范围", robots: { index: false, follow: false } };
  }
  return {};
}

export default async function HomePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [brand, auth, params] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);

  const sort = normalizeTopicSort(params.sort);
  const filter = resolveFilterParam(params);
  const pageParsed = parseStrictPageParam(params.page);
  const user = toHeaderUser(auth);

  const safePage = pageParsed.ok ? pageParsed.page : 1;
  const worksEnabled = Boolean(brand.config.features.works);

  const [board, growthCardData, hasFeaturedWorks] = await Promise.all([
    listTopicsForBoard({
      sort,
      page: safePage,
      unanswered: filter === "unanswered",
      participated: filter === "participated",
      viewerId: auth?.user.id ?? null,
      timezone: brand.timezone,
    }),
    auth?.user.id
      ? getMemberGrowthCardData(auth.user.id).catch(() => null)
      : Promise.resolve(null),
    worksEnabled ? checkHasFeaturedWorks() : Promise.resolve(false),
  ]);
  const aboutPublished = brand.aboutPublished;

  // A6：合并左栏重复项，移除与排序栏重复的「最新发布」（保留 /?sort=latest 深链兼容）
  const quickNav: ForumQuickNavItem[] = [
    {
      id: "all",
      label: "全部讨论",
      href: "/",
      icon: <MessagesSquare className="h-[18px] w-[18px]" strokeWidth={1.8} />,
    },
    {
      id: "participated",
      label: "我参与的",
      href: auth
        ? "/?filter=participated"
        : `/login?returnTo=${encodeURIComponent("/?filter=participated")}`,
      icon: <UserCheck className="h-[18px] w-[18px]" strokeWidth={1.8} />,
    },
    {
      id: "unanswered",
      label: "暂未回复",
      href: "/?filter=unanswered",
      icon: <MessageCircleQuestion className="h-[18px] w-[18px]" strokeWidth={1.8} />,
    },
    {
      id: "bookmarks",
      label: "我的收藏",
      href: "/bookmarks",
      icon: <Bookmark className="h-[18px] w-[18px]" strokeWidth={1.8} />,
    },
  ];

  const categories = board.categories.map((cat) => ({
    slug: cat.slug,
    name: cat.name,
    color: cat.color,
    href: `/c/${encodeURIComponent(cat.slug)}`,
  }));

  const publicFeatures = {
    growth: brand.config.features.growth,
    checkin: brand.config.features.checkin,
    tasks: brand.config.features.tasks,
    rankings: brand.config.features.rankings,
    giveaways: brand.config.features.giveaways,
    works: brand.config.features.works,
  };

  // 空态时由空态区承接唯一主行动按钮，避免右侧栏同时出现重复主按钮
  const isEmptyBoard =
    pageParsed.ok && board.kind === "ok" && board.items.length === 0;

  const activeKey =
    filter === "participated"
      ? "participated"
      : filter === "unanswered"
        ? "unanswered"
        : "all";

  const sidebar = (
    <>
      {!isEmptyBoard ? (
        <Link
          href="/new"
          className={buttonClasses({
            variant: "primary",
            size: "lg",
            fullWidth: true,
            className: "hidden min-[850px]:inline-flex",
          })}
        >
          <PenLine className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />
          <span>发布主题</span>
        </Link>
      ) : null}

      <MemberGrowthCard
        features={publicFeatures}
        summary={
          auth && growthCardData
            ? {
                displayName: auth.user.displayName,
                ...growthCardData,
              }
            : null
        }
      />

      {/* 当 features.works 开启且存在精选作品时，右栏最多呈现 1 个次要入口 */}
      {worksEnabled && hasFeaturedWorks ? (
        <section aria-label="精选作品" className="of-panel p-1.5">
          <Link
            href="/discover"
            className="of-press of-hover-surface flex min-h-[48px] items-center justify-between gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-[var(--text)] no-underline"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <span
                aria-hidden="true"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] text-[var(--muted)]"
              >
                <Compass className="h-4 w-4" strokeWidth={1.8} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-semibold leading-5 text-[var(--text)]">
                  精选作品
                </span>
                <span className="block truncate text-[12px] leading-4 text-[var(--muted)]">
                  发现成员分享的互动内容
                </span>
              </span>
            </span>
            <ChevronRight
              className="h-4 w-4 shrink-0 text-[var(--muted)]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </Link>
        </section>
      ) : null}

      {publicFeatures.giveaways ? (
        <section aria-label="活动抽奖" className="of-panel p-1.5">
          <Link
            href="/giveaways"
            className="of-press of-hover-surface flex min-h-[48px] items-center justify-between gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-[var(--text)] no-underline"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <span
                aria-hidden="true"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] text-[var(--muted)]"
              >
                <Ticket className="h-4 w-4" strokeWidth={1.8} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-semibold leading-5 text-[var(--text)]">
                  活动抽奖
                </span>
                <span className="block truncate text-[12px] leading-4 text-[var(--muted)]">
                  社区福利与开奖公示
                </span>
              </span>
            </span>
            <ChevronRight
              className="h-4 w-4 shrink-0 text-[var(--muted)]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </Link>
        </section>
      ) : null}

      {board.announcement ? (
        <section aria-label="社区公告" className="of-panel p-5">
          <h2 className="mt-0 mb-2 flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
            <Megaphone className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
            <span>{board.announcement.title}</span>
          </h2>
          <p className="m-0 text-[14px] leading-6 text-[var(--text)] [overflow-wrap:anywhere]">
            {board.announcement.bodyMd}
          </p>
        </section>
      ) : (
        <section aria-label="社区指南" className="of-panel p-5">
          <h2 className="mt-0 mb-2 flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
            <MessageSquareText
              className="h-4 w-4 text-[var(--muted)]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span>社区简介</span>
          </h2>
          <p className="m-0 text-[14px] leading-6 text-[var(--muted)] [overflow-wrap:anywhere]">
            {brand.description}
          </p>
          {/* A5：仅在中文 about 文档已发布时才渲染「阅读社区说明」链接 */}
          {aboutPublished ? (
            <div className="mt-3 border-t border-[var(--border)] pt-3">
              <Link
                href="/about"
                className="text-[13px] font-medium text-[var(--link)] hover:underline"
              >
                阅读社区说明 →
              </Link>
            </div>
          ) : null}
        </section>
      )}

      {board.popularTags.length > 0 ? (
        <section aria-label="常用标签" className="of-panel p-4">
          <h2 className="mt-0 mb-2.5 flex items-center gap-2 px-1 text-[14px] font-semibold text-[var(--text)]">
            <Tags className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
            <span>常用标签</span>
          </h2>
          <div className="flex flex-wrap gap-1.5 px-1">
            {board.popularTags.map((tg) => (
              <Link
                key={tg.id}
                href={`/tag/${encodeURIComponent(tg.slug)}`}
                className="of-num rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[12px] text-[var(--text)] of-hover-link"
              >
                #{tg.name}
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );

  if (!pageParsed.ok) {
    return (
      <ForumHomeFrame
        brand={brand}
        user={user}
        quickNav={quickNav}
        categories={categories}
        activeKey={activeKey}
        sidebar={sidebar}
        features={publicFeatures}
      >
        <div className="of-panel">
          <ErrorState
            title="页码参数无效"
            reason="页码必须是大于等于 1 的整数。"
            action={
              <Link
                href={sort === "active" ? "/" : `/?sort=${sort}`}
                className={buttonClasses({ variant: "primary", size: "md" })}
              >
                返回第 1 页
              </Link>
            }
          />
        </div>
      </ForumHomeFrame>
    );
  }

  if (filter === "participated" && !auth) {
    return (
      <ForumHomeFrame
        brand={brand}
        user={user}
        quickNav={quickNav}
        categories={categories}
        activeKey="participated"
        sidebar={sidebar}
        features={publicFeatures}
      >
        <div className="of-panel">
          <EmptyState
            title="登录后查看我参与的讨论"
            description="这里将汇总你发起的主题以及发表过可见回复的讨论。"
            action={
              <Link
                href={`/login?returnTo=${encodeURIComponent("/?filter=participated")}`}
                className={buttonClasses({ variant: "primary", size: "md" })}
              >
                立即登录
              </Link>
            }
          />
        </div>
      </ForumHomeFrame>
    );
  }

  if (board.kind === "out_of_range") {
    const lastHref =
      board.totalPages > 1
        ? `/?${new URLSearchParams({
            ...(sort !== "active" ? { sort } : {}),
            ...(filter ? { filter } : {}),
            page: String(board.totalPages),
          }).toString()}`
        : sort === "active" && !filter
          ? "/"
          : `/?${new URLSearchParams({
              ...(sort !== "active" ? { sort } : {}),
              ...(filter ? { filter } : {}),
            }).toString()}`;

    return (
      <ForumHomeFrame
        brand={brand}
        user={user}
        quickNav={quickNav}
        categories={categories}
        activeKey={activeKey}
        sidebar={sidebar}
        features={publicFeatures}
      >
        <div className="of-panel">
          <ErrorState
            title="页码超出范围"
            reason={`当前列表共 ${board.totalPages} 页，你访问的第 ${board.page} 页不存在。`}
            action={
              <Link
                href={lastHref}
                className={buttonClasses({ variant: "primary", size: "md" })}
              >
                前往末页（第 {board.totalPages} 页）
              </Link>
            }
          />
        </div>
      </ForumHomeFrame>
    );
  }

  const filterBanner = filter ? (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg)]/60 px-4 py-2.5 text-[13px] sm:px-5">
      <span className="font-medium text-[var(--text)]">
        当前筛选：{filter === "unanswered" ? "暂未回复（0 回复）" : "我参与的讨论"}
      </span>
      <Link href="/" className="text-[var(--link)] hover:underline">
        查看全部讨论
      </Link>
    </div>
  ) : undefined;

  return (
    <ForumHomeFrame
      brand={brand}
      user={user}
      quickNav={quickNav}
      categories={categories}
      activeKey={activeKey}
      sidebar={sidebar}
      features={publicFeatures}
    >
      <TopicListView
        basePath="/"
        sort={sort}
        page={board.page}
        totalPages={board.totalPages}
        topics={board.items}
        extraQuery={filter ? { filter } : undefined}
        showAboutLink={aboutPublished}
        headerSlot={filterBanner}
        emptyTitle={
          filter === "unanswered"
            ? "当前没有等待回复的主题"
            : filter === "participated"
              ? "你还没有参与过公开讨论"
              : undefined
        }
        emptyDescription={
          filter === "unanswered"
            ? "所有公开讨论都已有成员回应。"
            : filter === "participated"
              ? "发布第一篇主题或回复他人讨论后，这里会自动归档。"
              : undefined
        }
      />
    </ForumHomeFrame>
  );
}
