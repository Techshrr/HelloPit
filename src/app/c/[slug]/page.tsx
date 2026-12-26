import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { Bookmark, Clock3, MessagesSquare, PenLine, ShieldCheck } from "lucide-react";
import {
  listTopicsForBoard,
  normalizeTopicSort,
  parseStrictPageParam,
} from "@/modules/community-read";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { ForumHomeFrame } from "@/ui/layout/AppFrame";
import type { ForumQuickNavItem } from "@/ui/layout/ForumShell";
import { FollowToggleButton, TopicListView } from "@/ui/forum";
import { Badge, buttonClasses, ErrorState } from "@/ui/primitives";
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
    categorySlug: slug,
    sort: normalizeTopicSort(sp.sort),
    page: pageParsed.page,
  });
  if (board.kind !== "ok") {
    return { title: "分类页面", robots: { index: false, follow: false } };
  }
  return { title: board.activeCategory?.name ?? slug };
}

export default async function CategoryBoardPage({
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
    categorySlug: slug,
    sort,
    page: pageParsed.ok ? pageParsed.page : 1,
    viewerId: auth?.user.id ?? null,
    timezone: brand.timezone,
  });

  if (board.kind === "redirect" && board.redirectSlug) {
    permanentRedirect(`/c/${encodeURIComponent(board.redirectSlug)}`);
  }
  if (board.kind === "not_found" || !board.activeCategory) {
    notFound();
  }

  const cat = board.activeCategory;
  const basePath = `/c/${encodeURIComponent(cat.slug)}`;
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

  const sidebar = (
    <>
      <Link
        href={`/new?category=${encodeURIComponent(cat.slug)}`}
        className={buttonClasses({
          variant: "primary",
          size: "lg",
          fullWidth: true,
          className: "hidden min-[850px]:inline-flex",
        })}
      >
        <PenLine className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />
        <span>在此分类发帖</span>
      </Link>

      {board.categoryModerators && board.categoryModerators.length > 0 ? (
        <section aria-label="本区版主名录" className="of-panel p-4">
          <h2 className="mt-0 mb-2.5 flex items-center gap-1.5 text-[14px] font-semibold text-[var(--text)]">
            <ShieldCheck className="h-4 w-4 text-[var(--mod-text)]" strokeWidth={1.8} aria-hidden="true" />
            <span>分区版主</span>
          </h2>
          <ul className="m-0 list-none space-y-2 p-0">
            {board.categoryModerators.map((mod) => (
              <li key={mod.userId} className="text-[13px]">
                <Link
                  href={`/u/${encodeURIComponent(mod.username)}`}
                  className="font-medium text-[var(--text)] of-hover-link"
                >
                  {mod.displayName}
                </Link>
                {mod.publicNote ? (
                  <p className="m-0 text-[12px] text-[var(--muted)]">{mod.publicNote}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );

  const headerSlot = (
    <div className="border-b border-[var(--border)] px-4 py-4 sm:px-5">
      <nav aria-label="面包屑" className="mb-2 flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
        <Link href="/" className="of-hover-link">首页</Link>
        <span aria-hidden="true">/</span>
        <span className="text-[var(--text)]">{cat.name}</span>
      </nav>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="m-0 flex items-center gap-2 text-[22px] font-semibold leading-8 text-[var(--text)]">
            <span
              aria-hidden="true"
              className="h-3 w-3 shrink-0 rounded-full"
              style={{ backgroundColor: cat.color }}
            />
            <span>{cat.name}</span>
            {cat.isQa ? <Badge tone="link">问答区</Badge> : null}
            {cat.status !== "active" ? <Badge tone="warn">已停用 · 只读</Badge> : null}
          </h1>
          {cat.description ? (
            <p className="mt-1 mb-0 text-[14px] leading-6 text-[var(--muted)]">
              {cat.description}
            </p>
          ) : null}
        </div>
        <FollowToggleButton
          targetType="category"
          targetId={cat.id}
          initialFollowing={Boolean(board.viewerFollowing)}
          labelFollow="关注分区"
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

  if (!pageParsed.ok) {
    return (
      <ForumHomeFrame
        brand={brandProps}
        user={toHeaderUser(auth)}
        quickNav={quickNav}
        categories={categories}
        activeKey={cat.slug}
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
        activeKey={cat.slug}
        sidebar={sidebar}
      >
        <div className="of-panel">
          {headerSlot}
          <ErrorState
            title="页码超出范围（404）"
            reason={`当前分区共 ${board.totalPages} 页，第 ${board.page} 页不存在。`}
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
      activeKey={cat.slug}
      sidebar={sidebar}
    >
      <TopicListView
        basePath={basePath}
        sort={sort}
        page={board.page}
        totalPages={board.totalPages}
        topics={board.items}
        showCategory={false}
        headerSlot={headerSlot}
        emptyTitle="该分区还没有主题"
        emptyDescription="欢迎在此分区发布第一篇讨论。"
      />
    </ForumHomeFrame>
  );
}
