import Link from "next/link";
import type { RankingBoard, RankingPeriod } from "@/contracts/growth";
import {
  buildPaginationHref,
  firstSearchParam,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { getMyRank, getPublicRankings } from "@/modules/rankings";
import { GrowthSubNav } from "@/ui/growth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { buttonClasses, DualPagination, EmptyState, LevelBadge } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

const BOARDS: ReadonlyArray<{ key: RankingBoard; label: string; unit: string }> = [
  { key: "level", label: "等级榜", unit: "XP" },
  { key: "checkin", label: "签到榜", unit: "天" },
  { key: "contribution", label: "贡献榜", unit: "净贡献 XP" },
  { key: "activity", label: "活跃榜", unit: "活跃日" },
];

const PERIODS: ReadonlyArray<{ key: RankingPeriod; label: string }> = [
  { key: "week", label: "本周" },
  { key: "month", label: "本月" },
  { key: "all", label: "全部" },
];

export default async function RankingsPage({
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

  if (!features.rankings) {
    return (
      <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/rankings">
        <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
          <div className="space-y-2">
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              社区排行榜
            </h1>
            <GrowthSubNav active="rankings" features={features} />
          </div>
          <div className="of-panel">
            <EmptyState
              title="社区排行榜暂未开放"
              description="站点当前未开启公开排行榜功能，你可以前往成长中心查看个人等级与经验明细。"
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link href="/growth" className={buttonClasses({ variant: "primary", size: "sm" })}>
                    前往成长中心
                  </Link>
                  <Link href="/" className={buttonClasses({ variant: "secondary", size: "sm" })}>
                    返回首页
                  </Link>
                </div>
              }
            />
          </div>
        </main>
      </AppFrame>
    );
  }

  const boardRaw = firstSearchParam(sp.board);
  const board: RankingBoard =
    boardRaw === "checkin" || boardRaw === "contribution" || boardRaw === "activity"
      ? boardRaw
      : "level";

  const periodRaw = firstSearchParam(sp.period);
  const period: RankingPeriod =
    board === "level"
      ? "all"
      : periodRaw === "week" || periodRaw === "month"
        ? periodRaw
        : "all";

  const page = parsePageParam(sp.page, 1);

  const [ranking, myRank] = await Promise.all([
    getPublicRankings({ board, period, page: Math.min(4, page) }),
    auth ? getMyRank({ userId: auth.user.id, board, period }) : Promise.resolve(null),
  ]);

  const boardMeta = BOARDS.find((b) => b.key === board) ?? BOARDS[0]!;
  const pagination = resolvePaginationState({
    page,
    pageSize: ranking.pageSize,
    total: ranking.total,
  });
  const query = { board, period };

  return (
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/rankings">
      <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              社区排行榜
            </h1>
            {!pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
              <DualPagination
                page={pagination.page}
                totalPages={pagination.displayTotalPages}
                basePath="/rankings"
                query={query}
                variant="top"
              />
            ) : null}
          </div>
          <GrowthSubNav active="rankings" features={features} />
        </div>

        <section className="of-panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {BOARDS.map((b) => {
                const active = b.key === board;
                const nextPeriod = b.key === "level" ? "all" : period;
                return (
                  <Link
                    key={b.key}
                    href={`/rankings?board=${b.key}&period=${nextPeriod}`}
                    aria-current={active ? "page" : undefined}
                    className={`of-press inline-flex min-h-[38px] items-center rounded-[var(--radius-control)] border px-3 text-[13px] no-underline ${
                      active
                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on)]"
                        : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] of-hover-surface"
                    }`}
                  >
                    {b.label}
                  </Link>
                );
              })}
            </div>

            {board !== "level" ? (
              <div className="flex items-center gap-1.5">
                {PERIODS.map((p) => {
                  const active = p.key === period;
                  return (
                    <Link
                      key={p.key}
                      href={`/rankings?board=${board}&period=${p.key}`}
                      aria-current={active ? "page" : undefined}
                      className={`of-press inline-flex min-h-[34px] items-center rounded-[var(--radius-control)] border px-2.5 text-[12px] no-underline ${
                        active
                          ? "border-[var(--accent)] bg-[var(--soft)] font-semibold text-[var(--text)]"
                          : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface"
                      }`}
                    >
                      {p.label}
                    </Link>
                  );
                })}
              </div>
            ) : (
              <span className="text-[12px] text-[var(--muted)]">等级榜仅统计全部时间</span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--muted)] of-num">
            <span>
              {period === "all" || ranking.startDay === "1970-01-01"
                ? `统计范围：全部时间（${ranking.timezone}）`
                : `统计起点 ${ranking.startDay}（${ranking.timezone}）`}{" "}
              · 每 {ranking.refreshMinutes} 分钟更新 · 同分同名次（前 100 名）
            </span>
            <span>
              {ranking.updatedAt
                ? `榜单更新于 ${new Date(ranking.updatedAt).toLocaleString("zh-CN", { hour12: false, timeZone: ranking.timezone || "Asia/Shanghai" })}`
                : "等待首次生成快照"}
            </span>
          </div>
        </section>

        {myRank ? (
          <section className="of-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[13px]">
            <div>
              <strong className="text-[var(--text)]">我的成绩：</strong>
              {!myRank.joinRanking ? (
                <span className="text-[var(--muted)]">
                  未加入公开排行榜（不公开展示名次与分数）。
                </span>
              ) : myRank.rank ? (
                <span className="of-num text-[var(--text)]">
                  第 {myRank.rank} 名 · {myRank.score.toLocaleString()} {boardMeta.unit}
                </span>
              ) : (
                <span className="text-[var(--muted)]">暂未进入当前榜单快照。</span>
              )}
            </div>
            <Link href="/growth" className="text-[13px] font-medium text-[var(--link)] hover:underline">
              管理参榜隐私 →
            </Link>
          </section>
        ) : null}

        {pagination.isOutOfRange ? (
          <div className="of-panel">
            <EmptyState
              title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
              description={`你请求的是第 ${pagination.page} 页，当前榜单共有 ${pagination.total} 名上榜成员。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href={buildPaginationHref("/rankings", 1, query)}
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    返回第 1 页
                  </Link>
                  <Link
                    href={buildPaginationHref("/rankings", pagination.totalPages, query)}
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    前往末页（第 {pagination.totalPages} 页）
                  </Link>
                </div>
              }
            />
          </div>
        ) : (
          <>
            <section className="of-panel divide-y divide-[var(--border)]">
              {ranking.items.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="暂无上榜成员"
                    description="成员主动加入排行榜并产生有效记录后，榜单将在周期刷新后显示。"
                  />
                </div>
              ) : (
                ranking.items.map((row) => (
                  <div
                    key={`${row.rank}-${row.profileUrl}`}
                    className="flex items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="of-num w-9 shrink-0 text-center text-[15px] font-semibold text-[var(--text)]">
                        {row.rank}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={row.profileUrl}
                            className="truncate text-[14px] font-semibold text-[var(--text)] no-underline hover:underline"
                          >
                            {row.displayName}
                          </Link>
                          <LevelBadge level={row.level} />
                        </div>
                      </div>
                    </div>
                    <div className="of-num shrink-0 text-right text-[14px] font-semibold text-[var(--text)]">
                      {row.score.toLocaleString()} {boardMeta.unit}
                    </div>
                  </div>
                ))
              )}
            </section>

            {pagination.displayTotalPages > 1 ? (
              <div className="of-panel overflow-hidden">
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath="/rankings"
                  query={query}
                  variant="bottom"
                  className="border-t-0"
                />
              </div>
            ) : null}
          </>
        )}
      </main>
    </AppFrame>
  );
}
