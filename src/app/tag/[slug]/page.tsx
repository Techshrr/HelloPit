import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { Bookmark, Clock3, Hash, MessagesSquare, PenLine } from "lucide-react";
import {
  listTopicsForBoard,
  normalizeTopicSort,
  parseStrictPageParam,
} from "@/modules/community-read";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { ForumHomeFrame } from "@/ui/layout/AppFrame";
import type { ForumQuickNavItem } from "@/ui/layout/ForumShell";
import { FollowToggleButton, TopicListView } from "@/ui/forum";
import { buttonClasses, ErrorState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const [{ slug }, sp] = await Promise.all([
    params,
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);
  const pageParsed = parseStrictPageParam(sp.page);
  if (!pageParsed.ok) {
    return { title: "页码无效", robots: { index: false, follow: false } };
  }
  const board = await listTopicsForBoard({
    tagSlug: slug,
    sort: normalizeTopicSort(sp.sort),
    page: pageParsed.page,
  });
  if (board.kind !== "ok") {
    return { title: "标签页面", robots: { index: false, follow: false } };
  }
  return { title: board.activeTag ? `#${board.activeTag.name}` : `#${slug}` };
}

export default async function TagBoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ slug }, brand, auth, sp] = await Promise.all([
    params,
    getPublicSiteBrand(),
    getServerSession(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);

  const sort = normalizeTopicSort(sp.sort);
  const pageParsed = parseStrictPageParam(sp.page);
  const board = await listTopicsForBoard({
    tagSlug: slug,
    sort,
    page: pageParsed.ok ? pageParsed.page : 1,
    viewerId: auth?.user.id ?? null,
    timezone: brand.timezone,
  });

  if (board.kind === "redirect" && board.redirectSlug) {
    permanentRedirect(`/tag/${encodeURIComponent(board.redirectSlug)}`);
  }
  if (board.kind === "not_found" || !board.activeTag) {
    notFound();
  }

  const tag = board.activeTag;
  const basePath = `/tag/${encodeURIComponent(tag.slug)}`;
  const categories = board.categories.map((c) => ({
    slug: c.slug,
    name: c.name,
    color: c.color,
    href: `/c/${encodeURIComponent(c.slug)}`,
  }));
  const quickNav: ForumQuickNavItem[] = [
    { id: "all", label: "全部讨论", href: "/", icon: <MessagesSquare className="h-[18px] w-[18px]" strokeWidth={1.8} /> },
    { id: "latest", label: "最新发布", href: "/?sort=latest", icon: <Clock3 className="h-[18px] w-[18px]" strokeWidth={1.8} /> },
    { id: "bookmarks", label: "我的收藏", href: "/bookmarks", icon: <Bookmark className="h-[18px] w-[18px]" strokeWidth={1.8} /> },
  ];

  const headerSlot = (
    <div className="border-b border-[var(--border)] px-4 py-4 sm:px-5">
      <nav aria-label="面包屑" className="mb-2 flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
        <Link href="/" className="of-hover-link">首页</Link>
        <span aria-hidden="true">/</span>
        <span>标签</span>
        <span aria-hidden="true">/</span>
        <span className="text-[var(--text)]">#{tag.name}</span>
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="m-0 flex items-center gap-1.5 text-[22px] font-semibold leading-8 text-[var(--text)]">
            <Hash className="h-5 w-5 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
            <span>{tag.name}</span>
          </h1>
          <p className="of-num mt-1 mb-0 text-[13px] text-[var(--muted)]">
            当前关联 {board.total} 篇公开主题
          </p>
        </div>
        <FollowToggleButton
          targetType="tag"
          targetId={tag.id}
          initialFollowing={Boolean(board.viewerFollowing)}
          labelFollow="关注标签"
          labelFollowing="已关注"
          isAuthenticated={Boolean(auth)}
        />
      </div>
    </div>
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

  const sidebar = (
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
  );

  if (!pageParsed.ok) {
    return (
      <ForumHomeFrame
        brand={brandProps}
        user={toHeaderUser(auth)}
        quickNav={quickNav}
        categories={categories}
        activeKey="all"
        sidebar={sidebar}
      >
        <div className="of-panel">
          {headerSlot}
          <ErrorState
            title="页码参数无效（400）"
            reason="页码必须是大于等于 1 的整数。"
            action={<Link href={basePath} className={buttonClasses({ variant: "primary" })}>返回第 1 页</Link>}
          />
        </div>
      </ForumHomeFrame>
    );
  }

  if (board.kind === "out_of_range") {
    return (
      <ForumHomeFrame
        brand={brandProps}
        user={toHeaderUser(auth)}
        quickNav={quickNav}
        categories={categories}
        activeKey="all"
        sidebar={sidebar}
      >
        <div className="of-panel">
          {headerSlot}
          <ErrorState
            title="页码超出范围（404）"
            reason={`当前标签共 ${board.totalPages} 页，第 ${board.page} 页不存在。`}
            action={
              <Link
                href={board.totalPages > 1 ? `${basePath}?page=${board.totalPages}` : basePath}
                className={buttonClasses({ variant: "primary" })}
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
      user={toHeaderUser(auth)}
      quickNav={quickNav}
      categories={categories}
      activeKey="all"
      sidebar={sidebar}
    >
      <TopicListView
        basePath={basePath}
        sort={sort}
        page={board.page}
        totalPages={board.totalPages}
        topics={board.items}
        headerSlot={headerSlot}
        emptyTitle="该标签下暂无主题"
        emptyDescription="发布讨论时可选择此标签。"
      />
    </ForumHomeFrame>
  );
}
