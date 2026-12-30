import Link from "next/link";
import { redirect } from "next/navigation";
import {
  buildPaginationHref,
  firstSearchParam,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { getGrowthHistory } from "@/modules/growth";
import { GrowthSubNav } from "@/ui/growth";
import { AppFrame } from "@/ui/layout/AppFrame";
import {
  Badge,
  buttonClasses,
  DualPagination,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

const KIND_LABELS: Record<string, string> = {
  checkin: "每日签到",
  checkin_streak: "连续实签奖励",
  topic: "有效主题",
  like: "有效获赞",
  accepted: "答案采纳",
  task: "任务奖金",
  reversal: "奖励冲正",
  adjustment: "人工调整",
};

export default async function GrowthHistoryPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [brand, auth, sp] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);
  if (!auth) {
    redirect("/login?returnTo=/growth/history");
  }

  const kindRaw = firstSearchParam(sp.kind);
  const kindFilter =
    kindRaw === "reward" || kindRaw === "reversal" || kindRaw === "adjustment"
      ? kindRaw
      : undefined;
  const page = parsePageParam(sp.page, 1);

  const history = await getGrowthHistory(auth.user.id, { page, pageSize: 25, kind: kindFilter });
  const pagination = resolvePaginationState({
    page,
    pageSize: history.pageSize,
    total: history.total,
  });
  const query = kindFilter ? { kind: kindFilter } : undefined;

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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/growth/history">
      <main id="main-content" className="of-container max-w-[960px] py-6 space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              经验账本明细
            </h1>
            {!pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
              <DualPagination
                page={pagination.page}
                totalPages={pagination.displayTotalPages}
                basePath="/growth/history"
                query={query}
                variant="top"
              />
            ) : null}
          </div>
          <GrowthSubNav active="history" features={brand.config.features} />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {[
            { label: "全部记录", value: undefined },
            { label: "奖励", value: "reward" },
            { label: "冲正", value: "reversal" },
            { label: "人工调整", value: "adjustment" },
          ].map((tab) => {
            const active = kindFilter === tab.value;
            const href = tab.value ? `/growth/history?kind=${tab.value}` : "/growth/history";
            return (
              <Link
                key={tab.label}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`of-press inline-flex min-h-[36px] items-center rounded-[var(--radius-control)] border px-3 text-[13px] no-underline ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] of-hover-surface"
                }`}
              >
                {tab.label}
              </Link>
            );
          })}
        </div>

        {pagination.isOutOfRange ? (
          <div className="of-panel">
            <EmptyState
              title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
              description={`你请求的是第 ${pagination.page} 页，当前筛选条件下共有 ${pagination.total} 条经验记录。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href={buildPaginationHref("/growth/history", 1, query)}
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    返回第 1 页
                  </Link>
                  <Link
                    href={buildPaginationHref("/growth/history", pagination.totalPages, query)}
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
            <section className="of-panel overflow-hidden">
              {history.items.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="暂无经验记录"
                    description="完成签到、任务或发布有效内容后，经验变动将在此按时间不可变记录。"
                  />
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>记账日</TableHead>
                      <TableHead>来源类型</TableHead>
                      <TableHead>说明</TableHead>
                      <TableHead className="text-right">经验变动</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {history.items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell className="of-num whitespace-nowrap text-[var(--muted)]">
                          {item.day}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge
                            tone={
                              item.category === "reversal"
                                ? "danger"
                                : item.category === "adjustment"
                                  ? "warn"
                                  : "good"
                            }
                          >
                            {KIND_LABELS[item.kind] ?? item.kind}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-[13px] text-[var(--text)]">
                          <div>{item.reason}</div>
                          {item.previousId ? (
                            <div className="mt-0.5 text-[12px] text-[var(--muted)]">
                              关联原账目 #{item.previousId}
                            </div>
                          ) : null}
                          {item.caseId ? (
                            <div className="mt-0.5 text-[12px] text-[var(--muted)]">
                              关联案件 #{item.caseId}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell
                          className={`of-num text-right font-semibold whitespace-nowrap ${
                            item.delta > 0
                              ? "text-[var(--good)]"
                              : item.delta < 0
                                ? "text-[var(--danger)]"
                                : "text-[var(--muted)]"
                          }`}
                        >
                          {item.delta > 0 ? `+${item.delta}` : item.delta} XP
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>

            {pagination.displayTotalPages > 1 ? (
              <div className="of-panel overflow-hidden">
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath="/growth/history"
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
