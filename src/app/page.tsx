import type { Metadata } from "next";
import Link from "next/link";
import {
  Bookmark,
  ChevronRight,
  Clock3,
  Megaphone,
  MessageSquareText,
  MessagesSquare,
  PenLine,
  Tags,
  Ticket,
} from "lucide-react";
import {
  listTopicsForBoard,
  normalizeTopicSort,
  parseStrictPageParam,
} from "@/modules/community-read";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { ForumHomeFrame } from "@/ui/layout/AppFrame";
import type { ForumQuickNavItem } from "@/ui/layout/ForumShell";
import { TopicListView } from "@/ui/forum";
import { buttonClasses, ErrorState } from "@/ui/primitives";
import { getMemberGrowthCardData } from "@/modules/growth";
import { MemberGrowthCard } from "@/ui/growth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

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
  const board = await listTopicsForBoard({
    sort: normalizeTopicSort(sp.sort),
    page: pageParsed.page,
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
  const pageParsed = parseStrictPageParam(params.page);
  const user = toHeaderUser(auth);

  const safePage = pageParsed.ok ? pageParsed.page : 1;
  const [board, growthCardData] = await Promise.all([
    listTopicsForBoard({
      sort,
      page: safePage,
      viewerId: auth?.user.id ?? null,
      timezone: brand.timezone,
    }),
    auth?.user.id
      ? getMemberGrowthCardData(auth.user.id).catch(() => null)
      : Promise.resolve(null),
  ]);

  const quickNav: ForumQuickNavItem[] = [
    {
      id: "all",
      label: "全部讨论",
      href: "/",
      icon: <MessagesSquare className="h-[18px] w-[18px]" strokeWidth={1.8} />,
    },
    {
      id: "latest",
      label: "最新发布",
      href: "/?sort=latest",
      icon: <Clock3 className="h-[18px] w-[18px]" strokeWidth={1.8} />,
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
  };

  // 空态时由空态区承接唯一主行动按钮，避免右侧栏同时出现同权重「发布主题」重复主按钮
  const isEmptyBoard =
    pageParsed.ok && board.kind === "ok" && board.items.length === 0;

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
          <div className="mt-3 border-t border-[var(--border)] pt-3">
            <Link
              href="/about"
              className="text-[13px] font-medium text-[var(--link)] hover:underline"
            >
              阅读社区说明 →
            </Link>
          </div>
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

  const brandProps = {
    name: brand.name,
    shortName: brand.shortName,
    logoUrl: brand.logoUrl,
    darkLogoUrl: brand.darkLogoUrl,
    iconUrl: brand.iconUrl,
    brandVersion: brand.brandVersion,
    icp: brand.icp,
    policeRecord: brand.policeRecord,
  };

  if (!pageParsed.ok) {
    return (
      <ForumHomeFrame
        brand={brandProps}
        user={user}
        quickNav={quickNav}
        categories={categories}
        activeKey="all"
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

  if (board.kind === "out_of_range") {
    const lastHref =
      board.totalPages > 1
        ? `/?${new URLSearchParams({
            ...(sort !== "active" ? { sort } : {}),
            page: String(board.totalPages),
          }).toString()}`
        : sort === "active"
          ? "/"
          : `/?sort=${sort}`;

    return (
      <ForumHomeFrame
        brand={brandProps}
        user={user}
        quickNav={quickNav}
        categories={categories}
        activeKey="all"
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

  return (
    <ForumHomeFrame
      brand={brandProps}
      user={user}
      quickNav={quickNav}
      categories={categories}
      activeKey={sort === "latest" ? "latest" : "all"}
      sidebar={sidebar}
      features={publicFeatures}
    >
      <TopicListView
        basePath="/"
        sort={sort}
        page={board.page}
        totalPages={board.totalPages}
        topics={board.items}
      />
    </ForumHomeFrame>
  );
}
