import Link from "next/link";
import type { RankingBoard, RankingPeriod } from "@/contracts/growth";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { getMyRank, getPublicRankings } from "@/modules/rankings";
import { GrowthSubNav } from "@/ui/growth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { DualPagination, EmptyState, LevelBadge } from "@/ui/primitives";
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

  const boardRaw = Array.isArray(sp.board) ? sp.board[0] : sp.board;
  const board: RankingBoard =
    boardRaw === "checkin" || boardRaw === "contribution" || boardRaw === "activity"
      ? boardRaw
      : "level";

  const periodRaw = Array.isArray(sp.period) ? sp.period[0] : sp.period;
  const period: RankingPeriod =
    board === "level"
      ? "all"
      : periodRaw === "week" || periodRaw === "month"
        ? periodRaw
        : "all";

  const pageRaw = Number(Array.isArray(sp.page) ? sp.page[0] : sp.page);
  const page = Number.isInteger(pageRaw) && pageRaw >= 1 ? Math.min(4, pageRaw) : 1;

  const [ranking, myRank] = await Promise.all([
    getPublicRankings({ board, period, page }),
    auth ? getMyRank({ userId: auth.user.id, board, period }) : Promise.resolve(null),
  ]);

  const boardMeta = BOARDS.find((b) => b.key === board) ?? BOARDS[0]!;
  const totalPages = Math.max(1, Math.ceil(ranking.total / ranking.pageSize));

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

  return (
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/rankings">
      <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
        <div className="space-y-2">
          <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
            社区排行榜
          </h1>
          <GrowthSubNav active="rankings" />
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

        {totalPages > 1 ? (
          <DualPagination
            page={page}
            totalPages={totalPages}
            basePath="/rankings"
            query={{ board, period }}
            variant="bottom"
          />
        ) : null}
      </main>
    </AppFrame>
  );
}
