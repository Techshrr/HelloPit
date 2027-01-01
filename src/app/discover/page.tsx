import type { Metadata } from "next";
import Link from "next/link";
import { Compass, MessageSquare, Sparkles } from "lucide-react";
import { getAppPool } from "@/db/client";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { Badge, buttonClasses, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "发现作品",
};

const KIND_LABELS: Record<string, string> = {
  tool: "小工具",
  agent: "Agent",
  game: "小游戏",
  simulator: "模拟器",
  miniprogram: "小程序",
  app: "App",
};

const DELIVERY_LABELS: Record<string, string> = {
  local_module: "本地互动演示",
  interactive_demo: "互动演示",
  rule_demo: "规则演示 · 本地运行",
  prerecorded: "预录示例",
  external_web: "外部网站",
  intro_only: "纯文字介绍",
};

interface DiscoverWorkRow {
  work_id: string;
  topic_id: string;
  title: string;
  kind: string;
  version_label: string;
  tagline: string;
  delivery: string;
  cover_asset_id: string | null;
  cover_alt: string;
  author_name: string;
  author_username: string;
  reply_count: string;
  published_at: Date | string | null;
  featured: boolean;
  featured_note: string | null;
}

const DECIMAL_ID_RE = /^[1-9][0-9]*$/;

function actionLabelForDelivery(delivery: string): string {
  switch (delivery) {
    case "local_module":
      return "立即体验";
    case "interactive_demo":
    case "rule_demo":
      return "试用示例";
    case "external_web":
      return "查看外部入口";
    default:
      return "查看详情";
  }
}

export default async function DiscoverPage() {
  const [brand, auth] = await Promise.all([getPublicSiteBrand(), getServerSession()]);
  const features = brand.config.features;
  const worksEnabled = features.works === true;
  const featuredEnabled = features.workFeatured === true;
  const samplesEnabled = features.workSampleGallery === true;

  let featuredWork: DiscoverWorkRow | null = null;
  let recentWorks: DiscoverWorkRow[] = [];
  let dbUnavailable = false;

  if (worksEnabled && process.env.DATABASE_URL?.trim()) {
    try {
      const pool = getAppPool();
      if (featuredEnabled) {
        const featuredRes = await pool.query<DiscoverWorkRow>(
          `SELECT
             w.id::text AS work_id,
             w.topic_id::text AS topic_id,
             t.title,
             w.kind,
             v.label AS version_label,
             v.tagline,
             v.delivery,
             CASE
               WHEN cov.status = 'ready' AND cov.review_state = 'approved' AND cov.blocked_digest = false
               THEN cov.id::text
               ELSE NULL
             END AS cover_asset_id,
             v.cover_alt,
             u.display_name AS author_name,
             u.username AS author_username,
             t.reply_count::text AS reply_count,
             COALESCE(v.published_at, w.updated_at) AS published_at,
             w.featured,
             w.featured_note
           FROM works w
           INNER JOIN work_versions v ON v.id = w.current_version_id AND v.work_id = w.id
           INNER JOIN topics t ON t.id = w.topic_id
           INNER JOIN users u ON u.id = t.author_id
           LEFT JOIN work_media_assets cov ON cov.id = v.cover_asset_id
           WHERE w.display_status = 'published'
             AND w.featured = true
             AND (w.featured_until IS NULL OR w.featured_until > NOW())
             AND v.review_state = 'approved'
             AND v.revoked_at IS NULL
             AND t.status = 'published'
           ORDER BY COALESCE(v.published_at, w.updated_at) DESC, w.id DESC
           LIMIT 1`,
        );
        featuredWork = featuredRes.rows[0] ?? null;
      }

      const excludeId = featuredWork?.work_id ?? null;
      const listRes = await pool.query<DiscoverWorkRow>(
        `SELECT
           w.id::text AS work_id,
           w.topic_id::text AS topic_id,
           t.title,
           w.kind,
           v.label AS version_label,
           v.tagline,
           v.delivery,
           CASE
             WHEN cov.status = 'ready' AND cov.review_state = 'approved' AND cov.blocked_digest = false
             THEN cov.id::text
             ELSE NULL
           END AS cover_asset_id,
           v.cover_alt,
           u.display_name AS author_name,
           u.username AS author_username,
           t.reply_count::text AS reply_count,
           COALESCE(v.published_at, w.updated_at) AS published_at,
           w.featured,
           w.featured_note
         FROM works w
         INNER JOIN work_versions v ON v.id = w.current_version_id AND v.work_id = w.id
         INNER JOIN topics t ON t.id = w.topic_id
         INNER JOIN users u ON u.id = t.author_id
         LEFT JOIN work_media_assets cov ON cov.id = v.cover_asset_id
         WHERE w.display_status = 'published'
           AND v.review_state = 'approved'
           AND v.revoked_at IS NULL
           AND t.status = 'published'
           AND ($1::bigint IS NULL OR w.id <> $1::bigint)
         ORDER BY COALESCE(v.published_at, w.updated_at) DESC, w.id DESC
         LIMIT 12`,
        [excludeId],
      );
      recentWorks = listRes.rows;
    } catch {
      dbUnavailable = true;
    }
  }

  const isDiscoverEmpty = !dbUnavailable && !featuredWork && recentWorks.length === 0;
  const showHeaderSamplesLink = samplesEnabled && !isDiscoverEmpty;

  return (
    <AppFrame
      brand={brand}
      features={features}
      user={toHeaderUser(auth)}
      activePath="/discover"
    >
      <main id="main-content" className="of-container py-6">
        {!worksEnabled ? (
          <div className="of-panel">
            <EmptyState
              icon={<Compass className="h-5 w-5" aria-hidden="true" />}
              title="发现功能暂未开放"
              description="当前站点尚未开启互动作品发现页，你可以先返回讨论首页浏览最新技术主题。"
              action={
                <Link href="/" className={buttonClasses({ variant: "primary", touch: true })}>
                  返回讨论首页
                </Link>
              }
            />
          </div>
        ) : (
          <div className="space-y-6">
            {/* 紧凑页头 */}
            <header className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h1 className="m-0 text-[22px] font-semibold leading-7 text-[var(--text)]">
                  发现
                </h1>
                <p className="mt-1 mb-0 text-[14px] text-[var(--muted)]">
                  先看大家在做什么，点进去按需启动体验并留下具体反馈。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/"
                  className={buttonClasses({ variant: "secondary", size: "sm", touch: true })}
                >
                  <MessageSquare className="h-4 w-4" aria-hidden="true" />
                  <span>返回讨论</span>
                </Link>
                <Link
                  href="/works"
                  className={buttonClasses({ variant: "secondary", size: "sm", touch: true })}
                >
                  全部作品
                </Link>
                {showHeaderSamplesLink ? (
                  <Link
                    href="/samples"
                    className={buttonClasses({ variant: "secondary", size: "sm", touch: true })}
                  >
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    <span>官方示例</span>
                  </Link>
                ) : null}
              </div>
            </header>

            {/* 最多一个精选位；没有有效精选时完全不渲染占位横幅 */}
            {featuredWork ? (
              <section
                aria-label="编辑精选作品"
                className="of-panel grid gap-4 p-5 sm:grid-cols-[minmax(0,1fr)_280px] sm:items-center"
              >
                <div className="min-w-0 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="accent">编辑精选</Badge>
                    <Badge tone="neutral">
                      {KIND_LABELS[featuredWork.kind] ?? featuredWork.kind}
                    </Badge>
                    <Badge tone="link">
                      {DELIVERY_LABELS[featuredWork.delivery] ?? featuredWork.delivery}
                    </Badge>
                    <Badge tone="neutral" className="of-num">
                      {featuredWork.version_label}
                    </Badge>
                  </div>
                  <h2 className="m-0 text-[20px] font-semibold leading-7 text-[var(--text)]">
                    <Link
                      href={`/t/${encodeURIComponent(featuredWork.topic_id)}`}
                      className="of-hover-link"
                    >
                      {featuredWork.title}
                    </Link>
                  </h2>
                  <p className="m-0 text-[14px] leading-6 text-[var(--muted)]">
                    {featuredWork.tagline}
                  </p>
                  {featuredWork.featured_note ? (
                    <p className="m-0 text-[12px] text-[var(--muted)]">
                      推荐理由：{featuredWork.featured_note}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <Link
                      href={`/t/${encodeURIComponent(featuredWork.topic_id)}`}
                      className={buttonClasses({ variant: "primary", touch: true })}
                    >
                      {actionLabelForDelivery(featuredWork.delivery)}
                    </Link>
                    <span className="text-[13px] text-[var(--muted)]">
                      作者：{featuredWork.author_name}
                    </span>
                  </div>
                </div>

                {featuredWork.cover_asset_id && DECIMAL_ID_RE.test(featuredWork.cover_asset_id) ? (
                  <div className="overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/work-media/${encodeURIComponent(featuredWork.cover_asset_id)}`}
                      alt={featuredWork.cover_alt || `${featuredWork.title} 精选封面`}
                      className="aspect-[16/10] w-full object-cover"
                    />
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* 近期更新作品流 */}
            {dbUnavailable ? (
              <div className="of-panel">
                <EmptyState
                  title="作品数据暂不可用"
                  description="数据库连接暂时不可用，你可以先返回讨论页或前往官方示例查看受控模块。"
                  action={
                    <Link href="/" className={buttonClasses({ variant: "secondary", touch: true })}>
                      返回讨论首页
                    </Link>
                  }
                />
              </div>
            ) : recentWorks.length === 0 && !featuredWork ? (
              <div className="of-panel">
                <EmptyState
                  icon={<Compass className="h-5 w-5" aria-hidden="true" />}
                  title="还没有已公开的作品"
                  description={
                    samplesEnabled
                      ? "可以先打开官方示例体验受控模块，或返回讨论首页参与技术交流。"
                      : "返回讨论首页浏览最新话题，或等待作者发布首个通过审核的作品。"
                  }
                  action={
                    samplesEnabled ? (
                      <Link
                        href="/samples"
                        className={buttonClasses({ variant: "primary", touch: true })}
                      >
                        浏览官方示例
                      </Link>
                    ) : (
                      <Link href="/" className={buttonClasses({ variant: "primary", touch: true })}>
                        返回讨论首页
                      </Link>
                    )
                  }
                />
              </div>
            ) : recentWorks.length > 0 ? (
              <section aria-label="近期更新作品" className="of-panel overflow-hidden">
                <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
                  <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">近期更新</h2>
                  <Link href="/works" className="of-hover-link text-[13px] text-[var(--link)]">
                    查看全部 →
                  </Link>
                </div>
                <ul className="m-0 divide-y divide-[var(--border)] list-none p-0">
                  {recentWorks.map((item) => {
                    const updatedDate = item.published_at
                      ? new Date(item.published_at).toISOString().slice(0, 10)
                      : "";
                    return (
                      <li
                        key={item.work_id}
                        className="of-hover-row flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-3">
                          {item.cover_asset_id && DECIMAL_ID_RE.test(item.cover_asset_id) ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              src={`/api/work-media/${encodeURIComponent(item.cover_asset_id)}`}
                              alt={item.cover_alt || `${item.title} 封面`}
                              className="h-14 w-20 shrink-0 rounded-[var(--radius-control)] border border-[var(--border)] object-cover"
                            />
                          ) : null}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Link
                                href={`/t/${encodeURIComponent(item.topic_id)}`}
                                className="of-hover-link text-[15px] font-medium text-[var(--text)]"
                              >
                                {item.title}
                              </Link>
                              <Badge tone="neutral">{KIND_LABELS[item.kind] ?? item.kind}</Badge>
                              <Badge tone="link">
                                {DELIVERY_LABELS[item.delivery] ?? item.delivery}
                              </Badge>
                              <Badge tone="neutral" className="of-num">
                                {item.version_label}
                              </Badge>
                            </div>
                            <p className="m-0 line-clamp-2 text-[13px] leading-5 text-[var(--muted)]">
                              {item.tagline}
                            </p>
                            <div className="of-num flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
                              <span>{item.author_name}</span>
                              {updatedDate ? <span>· {updatedDate}</span> : null}
                              <span>· {item.reply_count} 回复</span>
                            </div>
                          </div>
                        </div>

                        <Link
                          href={`/t/${encodeURIComponent(item.topic_id)}`}
                          className={buttonClasses({
                            variant: "secondary",
                            size: "sm",
                            touch: true,
                            className: "shrink-0 self-start sm:self-center",
                          })}
                        >
                          {actionLabelForDelivery(item.delivery)}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}
          </div>
        )}
      </main>
    </AppFrame>
  );
}
