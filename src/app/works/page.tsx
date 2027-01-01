import type { Metadata } from "next";
import Link from "next/link";
import { Compass, Layers, Plus, Sparkles } from "lucide-react";
import { getAppPool } from "@/db/client";
import {
  buildPaginationHref,
  firstSearchParam,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { Badge, buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { cn } from "@/ui/utils/cn";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "作品广场",
};

const PAGE_SIZE = 20;
const DECIMAL_ID_RE = /^[1-9][0-9]*$/;

const KIND_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "全部类型" },
  { value: "tool", label: "小工具" },
  { value: "agent", label: "Agent" },
  { value: "game", label: "小游戏" },
  { value: "simulator", label: "模拟器" },
  { value: "miniprogram", label: "小程序" },
  { value: "app", label: "App" },
];

const DELIVERY_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "全部方式" },
  { value: "local_module", label: "本地互动演示" },
  { value: "interactive_demo", label: "互动演示" },
  { value: "rule_demo", label: "规则演示" },
  { value: "prerecorded", label: "预录示例" },
  { value: "external_web", label: "外部网站" },
  { value: "intro_only", label: "纯文字介绍" },
];

const KIND_LABELS: Record<string, string> = Object.fromEntries(
  KIND_OPTIONS.filter((o) => o.value).map((o) => [o.value, o.label]),
);
const DELIVERY_LABELS: Record<string, string> = Object.fromEntries(
  DELIVERY_OPTIONS.filter((o) => o.value).map((o) => [o.value, o.label]),
);

const VALID_KINDS = new Set(Object.keys(KIND_LABELS));
const VALID_DELIVERIES = new Set(Object.keys(DELIVERY_LABELS));

interface WorkListRow {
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
  reply_count: string;
  updated_at: Date | string | null;
}

export default async function WorksPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [brand, auth, sp] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);

  const features = brand.config.features;
  const worksEnabled = features.works === true;
  const submissionsEnabled = features.workSubmissions === true;
  const samplesEnabled = features.workSampleGallery === true;

  const rawKind = firstSearchParam(sp.kind) ?? "";
  const rawDelivery = firstSearchParam(sp.delivery) ?? "";
  const rawRunnable = firstSearchParam(sp.runnable) ?? "";

  const kind = VALID_KINDS.has(rawKind) ? rawKind : "";
  const delivery = VALID_DELIVERIES.has(rawDelivery) ? rawDelivery : "";
  const runnable = rawRunnable === "1" ? "1" : "";
  const page = parsePageParam(sp.page, 1);

  const hasFilters = Boolean(kind || delivery || runnable);
  const queryObj: Record<string, string | undefined> = {
    kind: kind || undefined,
    delivery: delivery || undefined,
    runnable: runnable || undefined,
  };

  let rows: WorkListRow[] = [];
  let total = 0;
  let dbUnavailable = false;

  if (worksEnabled && process.env.DATABASE_URL?.trim()) {
    try {
      const pool = getAppPool();
      const whereParts: string[] = [
        "w.display_status = 'published'",
        "v.review_state = 'approved'",
        "v.revoked_at IS NULL",
        "t.status = 'published'",
      ];
      const params: Array<string | number> = [];

      if (kind) {
        params.push(kind);
        whereParts.push(`w.kind = $${params.length}`);
      }
      if (delivery) {
        params.push(delivery);
        whereParts.push(`v.delivery = $${params.length}`);
      }
      if (runnable === "1") {
        if (!features.workRuntime) {
          whereParts.push("1 = 0");
        } else {
          whereParts.push(`v.delivery IN ('local_module', 'interactive_demo', 'rule_demo')`);
          whereParts.push(
            `NOT EXISTS (SELECT 1 FROM work_module_controls wmc WHERE wmc.scope = 'module' AND wmc.target_key = v.module_key AND wmc.enabled = false)`,
          );
        }
      }

      const whereSql = whereParts.join(" AND ");
      const countRes = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM works w
         INNER JOIN work_versions v ON v.id = w.current_version_id AND v.work_id = w.id
         INNER JOIN topics t ON t.id = w.topic_id
         WHERE ${whereSql}`,
        params,
      );
      total = Number(countRes.rows[0]?.cnt ?? "0");

      const offset = (page - 1) * PAGE_SIZE;
      const listParams = [...params, PAGE_SIZE, offset];
      const listRes = await pool.query<WorkListRow>(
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
           t.reply_count::text AS reply_count,
           COALESCE(v.published_at, w.updated_at) AS updated_at
         FROM works w
         INNER JOIN work_versions v ON v.id = w.current_version_id AND v.work_id = w.id
         INNER JOIN topics t ON t.id = w.topic_id
         INNER JOIN users u ON u.id = t.author_id
         LEFT JOIN work_media_assets cov ON cov.id = v.cover_asset_id
         WHERE ${whereSql}
         ORDER BY COALESCE(v.published_at, w.updated_at) DESC, w.id DESC
         LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      );
      rows = listRes.rows;
    } catch {
      dbUnavailable = true;
    }
  }

  const pagination = resolvePaginationState({ page, pageSize: PAGE_SIZE, total });
  const isUnfilteredEmpty =
    !dbUnavailable && !pagination.isOutOfRange && !hasFilters && rows.length === 0;
  const showHeaderSamplesLink = samplesEnabled && !isUnfilteredEmpty;

  return (
    <AppFrame
      brand={brand}
      features={features}
      user={toHeaderUser(auth)}
      activePath="/works"
    >
      <main id="main-content" className="of-container py-6">
        {!worksEnabled ? (
          <div className="of-panel">
            <EmptyState
              icon={<Layers className="h-5 w-5" aria-hidden="true" />}
              title="作品广场暂未开放"
              description="当前站点尚未开启互动作品扩展，原有讨论与分类浏览不受影响。"
              action={
                <Link href="/" className={buttonClasses({ variant: "primary", touch: true })}>
                  返回讨论首页
                </Link>
              }
            />
          </div>
        ) : (
          <div className="space-y-4">
            <header className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h1 className="m-0 text-[22px] font-semibold leading-7 text-[var(--text)]">
                  作品广场
                </h1>
                <p className="mt-1 mb-0 text-[14px] text-[var(--muted)]">
                  按类型与体验方式筛选；仅展示已通过审核的公开版本。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/discover"
                  className={buttonClasses({ variant: "secondary", size: "sm", touch: true })}
                >
                  <Compass className="h-4 w-4" aria-hidden="true" />
                  <span>发现</span>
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
                {submissionsEnabled ? (
                  <Link
                    href="/new?type=work"
                    className={buttonClasses({ variant: "primary", size: "sm", touch: true })}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>发布作品</span>
                  </Link>
                ) : null}
              </div>
            </header>

            {/* 筛选栏（移动端横向可滚，保留 URL 查询参数） */}
            <div className="of-panel space-y-2.5 p-3">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <span className="shrink-0 pr-1 text-[12px] text-[var(--muted)]">类型：</span>
                {KIND_OPTIONS.map((opt) => {
                  const active = kind === opt.value;
                  const href = buildPaginationHref("/works", 1, {
                    ...queryObj,
                    kind: opt.value || undefined,
                  });
                  return (
                    <Link
                      key={opt.value || "all"}
                      href={href}
                      aria-current={active ? "true" : undefined}
                      className={cn(
                        "inline-flex min-h-[36px] shrink-0 items-center rounded-[var(--radius-control)] border px-2.5 text-[13px] whitespace-nowrap",
                        active
                          ? "border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--on)]"
                          : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] of-hover-surface",
                      )}
                    >
                      {opt.label}
                    </Link>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2.5">
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  <span className="shrink-0 pr-1 text-[12px] text-[var(--muted)]">方式：</span>
                  {DELIVERY_OPTIONS.map((opt) => {
                    const active = delivery === opt.value;
                    const href = buildPaginationHref("/works", 1, {
                      ...queryObj,
                      delivery: opt.value || undefined,
                    });
                    return (
                      <Link
                        key={opt.value || "all"}
                        href={href}
                        aria-current={active ? "true" : undefined}
                        className={cn(
                          "inline-flex min-h-[36px] shrink-0 items-center rounded-[var(--radius-control)] border px-2.5 text-[13px] whitespace-nowrap",
                          active
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]"
                            : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] of-hover-surface",
                        )}
                      >
                        {opt.label}
                      </Link>
                    );
                  })}
                </div>

                <Link
                  href={buildPaginationHref("/works", 1, {
                    ...queryObj,
                    runnable: runnable === "1" ? undefined : "1",
                  })}
                  className={cn(
                    "inline-flex min-h-[36px] shrink-0 items-center rounded-[var(--radius-control)] border px-3 text-[13px] whitespace-nowrap",
                    runnable === "1"
                      ? "border-[var(--mod-border)] bg-[var(--mod-bg)] font-medium text-[var(--mod-text)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] of-hover-surface",
                  )}
                >
                  {runnable === "1" ? "已筛选：可在站内体验" : "仅看可在站内体验"}
                </Link>
              </div>
            </div>

            {/* 列表主体 */}
            <div className="of-panel overflow-hidden">
              {dbUnavailable ? (
                <EmptyState
                  title="作品列表暂不可用"
                  description="数据库连接暂时不可用，请稍后重试或先返回讨论首页。"
                  action={
                    <Link href="/" className={buttonClasses({ variant: "secondary", touch: true })}>
                      返回讨论首页
                    </Link>
                  }
                />
              ) : pagination.isOutOfRange ? (
                <EmptyState
                  title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
                  description="请求页码不存在，你可以返回第 1 页或前往末页查看。"
                  action={
                    <>
                      <Link
                        href={buildPaginationHref("/works", 1, queryObj)}
                        className={buttonClasses({ variant: "secondary", touch: true })}
                      >
                        返回第 1 页
                      </Link>
                      <Link
                        href={buildPaginationHref("/works", pagination.totalPages, queryObj)}
                        className={buttonClasses({ variant: "primary", touch: true })}
                      >
                        前往末页
                      </Link>
                    </>
                  }
                />
              ) : rows.length === 0 ? (
                <EmptyState
                  icon={<Layers className="h-5 w-5" aria-hidden="true" />}
                  title={hasFilters ? "没有符合筛选条件的作品" : "暂未发布任何作品"}
                  description={
                    hasFilters
                      ? "请尝试切换类型、体验方式或清空筛选条件。"
                      : submissionsEnabled
                        ? "目前还没有通过审核的公开作品，你可以发布首个作品或先查看官方示例。"
                        : "目前还没有通过审核的公开作品。"
                  }
                  action={
                    hasFilters ? (
                      <Link
                        href="/works"
                        className={buttonClasses({ variant: "secondary", touch: true })}
                      >
                        清空筛选
                      </Link>
                    ) : samplesEnabled ? (
                      <Link
                        href="/samples"
                        className={buttonClasses({ variant: "primary", touch: true })}
                      >
                        浏览官方示例
                      </Link>
                    ) : (
                      <Link href="/" className={buttonClasses({ variant: "secondary", touch: true })}>
                        返回讨论首页
                      </Link>
                    )
                  }
                />
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5">
                    <span className="of-num text-[13px] text-[var(--muted)]">
                      共 {total} 件公开作品
                    </span>
                    <DualPagination
                      variant="top"
                      page={pagination.page}
                      totalPages={pagination.displayTotalPages}
                      basePath="/works"
                      query={queryObj}
                    />
                  </div>

                  <ul className="m-0 divide-y divide-[var(--border)] list-none p-0">
                    {rows.map((item) => {
                      const updatedDate = item.updated_at
                        ? new Date(item.updated_at).toISOString().slice(0, 10)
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
                            查看详情
                          </Link>
                        </li>
                      );
                    })}
                  </ul>

                  <DualPagination
                    variant="bottom"
                    page={pagination.page}
                    totalPages={pagination.displayTotalPages}
                    basePath="/works"
                    query={queryObj}
                  />
                </>
              )}
            </div>
          </div>
        )}
      </main>
    </AppFrame>
  );
}
