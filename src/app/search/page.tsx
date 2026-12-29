import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Lock, Search, Sparkles, X } from "lucide-react";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import {
  getCategoriesAndPopularTags,
  parseStrictPageParam,
} from "@/modules/community-read";
import {
  SEARCH_QUERY_MAX_LEN,
  searchTopics,
  type SearchTopicsResult,
} from "@/modules/search";
import { AppFrame } from "@/ui/layout/AppFrame";
import { Badge, buttonClasses, EmptyState, ErrorState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "搜索",
  robots: {
    index: false,
    follow: true,
  },
};

function firstParam(raw: string | string[] | undefined): string {
  if (raw === undefined) return "";
  const val = Array.isArray(raw) ? raw[0] : raw;
  return (val ?? "").trim();
}

function buildSearchHref(params: {
  q?: string;
  category?: string;
  tag?: string;
  author?: string;
  page?: number;
}): string {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.category) qs.set("category", params.category);
  if (params.tag) qs.set("tag", params.tag);
  if (params.author) qs.set("author", params.author);
  if (params.page && params.page > 1) qs.set("page", String(params.page));
  const str = qs.toString();
  return str ? `/search?${str}` : "/search";
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [brand, auth, sp, taxonomy] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
    getCategoriesAndPopularTags().catch(() => ({ categories: [], popularTags: [] })),
  ]);

  const rawQ = firstParam(sp.q);
  const category = firstParam(sp.category);
  const tag = firstParam(sp.tag);
  const author = firstParam(sp.author);
  const pageParsed = parseStrictPageParam(sp.page);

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

  const hasFilters = Boolean(category || tag || author);
  const qLen = [...rawQ].length;
  const queryTooLong = qLen > SEARCH_QUERY_MAX_LEN;

  let searchResult: SearchTopicsResult | null = null;
  let searchError: string | null = null;

  if (!pageParsed.ok) {
    searchError = "页码参数无效，请输入大于等于 1 的整数。";
  } else if (queryTooLong) {
    searchError = `搜索关键词最多 ${SEARCH_QUERY_MAX_LEN} 个字符，请精简后重试。`;
  } else if (rawQ.length > 0) {
    try {
      searchResult = await searchTopics({
        q: rawQ,
        category: category || undefined,
        tag: tag || undefined,
        author: author || undefined,
        page: pageParsed.page,
      });
    } catch {
      searchError = "检索服务暂时繁忙，请稍后重试。";
    }
  }

  return (
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/search">
      <main id="main-content" className="of-container py-6 space-y-5">
        <section className="of-panel p-5 sm:p-6">
          <h1 className="m-0 flex items-center gap-2 text-[22px] font-semibold text-[var(--text)]">
            <Search className="h-5 w-5 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
            <span>站内搜索</span>
          </h1>
          <p className="mt-1 mb-4 text-[13px] text-[var(--muted)]">
            输入 1–{SEARCH_QUERY_MAX_LEN} 字关键词，支持按分类、标签与作者筛选公开主题。
          </p>

          <form
            action="/search"
            method="GET"
            role="search"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12"
          >
            <div className="lg:col-span-5">
              <label htmlFor="search-q" className="mb-1 block text-[12px] font-medium text-[var(--muted)]">
                关键词
              </label>
              <input
                id="search-q"
                name="q"
                type="search"
                defaultValue={rawQ}
                maxLength={SEARCH_QUERY_MAX_LEN}
                placeholder="搜索标题、正文、标签或作者…"
                className="h-10 w-full rounded-[var(--radius-control)] border border-[var(--control)] bg-[var(--surface)] px-3 text-[16px] text-[var(--text)] placeholder:text-[13px] placeholder:text-[var(--muted)] focus:border-[var(--accent)]"
              />
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="search-category" className="mb-1 block text-[12px] font-medium text-[var(--muted)]">
                分类
              </label>
              <select
                id="search-category"
                name="category"
                defaultValue={category}
                className="h-10 w-full rounded-[var(--radius-control)] border border-[var(--control)] bg-[var(--surface)] px-2.5 text-[16px] text-[var(--text)] focus:border-[var(--accent)]"
              >
                <option value="">全部分类</option>
                {taxonomy.categories.map((cat) => (
                  <option key={cat.id} value={cat.slug}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="search-tag" className="mb-1 block text-[12px] font-medium text-[var(--muted)]">
                标签 slug
              </label>
              <input
                id="search-tag"
                name="tag"
                type="text"
                defaultValue={tag}
                placeholder="例如 nextjs"
                className="h-10 w-full rounded-[var(--radius-control)] border border-[var(--control)] bg-[var(--surface)] px-3 text-[16px] text-[var(--text)] placeholder:text-[13px] placeholder:text-[var(--muted)] focus:border-[var(--accent)]"
              />
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="search-author" className="mb-1 block text-[12px] font-medium text-[var(--muted)]">
                作者用户名
              </label>
              <input
                id="search-author"
                name="author"
                type="text"
                defaultValue={author}
                placeholder="例如 alice"
                className="h-10 w-full rounded-[var(--radius-control)] border border-[var(--control)] bg-[var(--surface)] px-3 text-[16px] text-[var(--text)] placeholder:text-[13px] placeholder:text-[var(--muted)] focus:border-[var(--accent)]"
              />
            </div>

            <div className="flex items-end gap-2 lg:col-span-1">
              <button
                type="submit"
                className={buttonClasses({ variant: "primary", size: "md", fullWidth: true })}
              >
                搜索
              </button>
            </div>
          </form>

          {(rawQ || hasFilters) ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
              <span className="text-[var(--muted)]">当前条件：</span>
              {rawQ ? <Badge tone="neutral">词：{rawQ}</Badge> : null}
              {category ? <Badge tone="neutral">分类：{category}</Badge> : null}
              {tag ? <Badge tone="neutral">标签：{tag}</Badge> : null}
              {author ? <Badge tone="neutral">作者：@{author}</Badge> : null}
              <Link
                href="/search"
                className="inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[var(--link)] hover:underline"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                <span>清除筛选</span>
              </Link>
            </div>
          ) : null}
        </section>

        {searchResult?.degraded ? (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
            <span>
              搜索引擎当前处于降级模式，已自动切换为数据库模糊检索；结果仍按实时公开权限严格过滤。
            </span>
          </div>
        ) : null}

        {searchError ? (
          <div className="of-panel">
            <ErrorState
              title="无法完成搜索"
              reason={searchError}
              action={
                <Link href="/search" className={buttonClasses({ variant: "secondary" })}>
                  重置搜索条件
                </Link>
              }
            />
          </div>
        ) : !rawQ ? (
          <section className="of-panel">
            <EmptyState
              title="输入关键词开始检索"
              description="支持检索公开主题标题、正文、标签与作者名；已隐藏或待审内容不会出现在搜索结果中。"
              action={
                taxonomy.popularTags.length > 0 ? (
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {taxonomy.popularTags.slice(0, 8).map((tg) => (
                      <Link
                        key={tg.id}
                        href={buildSearchHref({ q: tg.name, tag: tg.slug })}
                        className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px] text-[var(--text)] of-hover-link"
                      >
                        #{tg.name}
                      </Link>
                    ))}
                  </div>
                ) : undefined
              }
            />
          </section>
        ) : searchResult && searchResult.items.length === 0 ? (
          <section className="of-panel">
            <EmptyState
              title="没有找到匹配的公开主题"
              description="你可以尝试更换关键词或清除分类、标签、作者筛选条件。"
              action={
                <Link href="/search" className={buttonClasses({ variant: "secondary" })}>
                  清除筛选
                </Link>
              }
            />
          </section>
        ) : searchResult ? (
          <section aria-label="搜索结果" className="of-panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-3 text-[13px] text-[var(--muted)]">
              <span>
                第 <strong className="of-num text-[var(--text)]">{searchResult.page}</strong> 页 · 本页{" "}
                <strong className="of-num text-[var(--text)]">{searchResult.items.length}</strong> 条
                {searchResult.total !== null ? (
                  <>
                    {" "}
                    / 共 <strong className="of-num text-[var(--text)]">{searchResult.total}</strong> 条
                  </>
                ) : null}
              </span>
              <span className="text-[12px]">每页最多 {searchResult.pageSize} 条</span>
            </div>

            <ul className="m-0 list-none divide-y divide-[var(--border)] p-0">
              {searchResult.items.map((item) => (
                <li key={item.id} className="of-hover-row px-4 py-4 sm:px-5">
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
                    <Link
                      href={`/c/${encodeURIComponent(item.category.slug)}`}
                      className="inline-flex items-center gap-1.5 text-[var(--text)] of-hover-link"
                    >
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: item.category.color }}
                      />
                      <span>{item.category.name}</span>
                    </Link>
                    {item.featured ? (
                      <Badge tone="warn">
                        <Sparkles className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                        <span>精华</span>
                      </Badge>
                    ) : null}
                    {item.locked ? (
                      <Badge tone="neutral">
                        <Lock className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                        <span>已锁定</span>
                      </Badge>
                    ) : null}
                    {item.solved ? (
                      <Badge tone="good">
                        <CheckCircle2 className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                        <span>已解决</span>
                      </Badge>
                    ) : null}
                  </div>

                  <h2 className="mt-1.5 mb-1 text-[16px] font-semibold leading-6 [overflow-wrap:anywhere]">
                    <Link
                      href={`/t/${encodeURIComponent(item.id)}`}
                      className="text-[var(--text)] of-hover-link"
                    >
                      {item.title}
                    </Link>
                  </h2>

                  {item.snippet ? (
                    <p className="m-0 text-[13px] leading-5 text-[var(--muted)] [overflow-wrap:anywhere]">
                      {item.snippet}
                    </p>
                  ) : null}

                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
                    <Link
                      href={`/u/${encodeURIComponent(item.author.username)}`}
                      className="text-[var(--text)] hover:underline"
                    >
                      {item.author.displayName}
                    </Link>
                    <span aria-hidden="true">·</span>
                    <span className="of-num">{item.replyCount} 回复</span>
                    <span aria-hidden="true">·</span>
                    <time dateTime={item.publishedAt}>
                      {item.publishedAt.slice(0, 10)}
                    </time>
                    {item.tags.map((tg) => (
                      <Link
                        key={tg.id}
                        href={buildSearchHref({ q: rawQ, category: category || undefined, tag: tg.slug, author: author || undefined })}
                        className="rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-[11px] text-[var(--muted)] of-hover-link"
                      >
                        #{tg.name}
                      </Link>
                    ))}
                  </div>
                </li>
              ))}
            </ul>

            {(searchResult.page > 1 || searchResult.hasMore) ? (
              <nav
                aria-label="搜索结果分页"
                className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-5 py-3"
              >
                {searchResult.page > 1 ? (
                  <Link
                    href={buildSearchHref({
                      q: rawQ,
                      category: category || undefined,
                      tag: tag || undefined,
                      author: author || undefined,
                      page: searchResult.page - 1,
                    })}
                    rel="prev"
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    上一页
                  </Link>
                ) : (
                  <span />
                )}
                <span className="of-num text-[13px] text-[var(--muted)]">
                  第 {searchResult.page} 页
                </span>
                {searchResult.hasMore ? (
                  <Link
                    href={buildSearchHref({
                      q: rawQ,
                      category: category || undefined,
                      tag: tag || undefined,
                      author: author || undefined,
                      page: searchResult.page + 1,
                    })}
                    rel="next"
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    下一页
                  </Link>
                ) : (
                  <span />
                )}
              </nav>
            ) : null}
          </section>
        ) : null}
      </main>
    </AppFrame>
  );
}
