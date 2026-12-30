import type { Metadata } from "next";
import Link from "next/link";
import { Gift, Plus } from "lucide-react";
import type { GiveawayState } from "@/contracts/giveaways";
import {
  buildPaginationHref,
  firstSearchParam,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { listPublicGiveaways } from "@/modules/giveaways";
import { AppFrame } from "@/ui/layout/AppFrame";
import {
  getEntryModeLabel,
  getGiveawayStateLabel,
  getGiveawayStateTone,
} from "@/ui/giveaways/labels";
import { Badge, buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "抽奖活动",
};

const FILTERS: ReadonlyArray<{ label: string; state?: GiveawayState }> = [
  { label: "全部" },
  { label: "报名中", state: "open" },
  { label: "即将开始", state: "scheduled" },
  { label: "待开奖", state: "frozen" },
  { label: "已结束", state: "closed" },
];

export default async function GiveawaysListPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [brand, auth, sp] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);

  const rawState = firstSearchParam(sp.state);
  const activeState = FILTERS.find((f) => f.state === rawState)?.state;
  const page = parsePageParam(sp.page, 1);
  const list = await listPublicGiveaways({ state: activeState, page, pageSize: 24 });
  const pagination = resolvePaginationState({
    page,
    pageSize: list.pageSize,
    total: list.total,
  });

  const features = brand.config.features;
  const canCreateOfficial = Boolean(
    auth && (auth.user.role === "admin" || auth.user.role === "owner") && auth.user.mfaEnabled,
  );
  const showCreateButton =
    features.giveaways && (features.memberGiveaways || canCreateOfficial);

  const query = activeState ? { state: activeState } : undefined;

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/giveaways">
      <main id="main-content" className="mx-auto max-w-[1040px] px-4 py-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="m-0 flex items-center gap-2 text-[22px] font-bold">
              <Gift className="h-5 w-5 text-[var(--link)]" aria-hidden="true" />
              社区抽奖活动
            </h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              免费参与 · 每人一份机会 · 禁止购票与裂变加权 · 系统安全随机抽样
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/me/giveaways"
              className={buttonClasses({ variant: "secondary", size: "sm" })}
            >
              我的活动
            </Link>
            {showCreateButton ? (
              <Link
                href="/giveaways/new"
                className={buttonClasses({ variant: "primary", size: "sm" })}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                发起抽奖
              </Link>
            ) : null}
          </div>
        </div>

        {!features.giveaways ? (
          <div
            role="status"
            className="mb-4 rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)]"
          >
            当前暂停发起新的抽奖活动，历史开奖公示与已中奖用户的领奖权益不受影响。
          </div>
        ) : null}

        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="活动状态筛选" className="flex flex-wrap gap-2">
            {FILTERS.map((f) => {
              const isActive = activeState === f.state;
              const href = f.state ? `/giveaways?state=${f.state}` : "/giveaways";
              return (
                <Link
                  key={f.label}
                  href={href}
                  aria-current={isActive ? "page" : undefined}
                  className={`of-press rounded-[var(--radius-control)] border px-3 py-1.5 text-[13px] no-underline ${
                    isActive
                      ? "border-[var(--accent)] bg-[var(--soft)] font-semibold text-[var(--text)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]"
                  }`}
                >
                  {f.label}
                </Link>
              );
            })}
          </nav>

          {!pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
            <DualPagination
              page={pagination.page}
              totalPages={pagination.displayTotalPages}
              basePath="/giveaways"
              query={query}
              variant="top"
            />
          ) : null}
        </div>

        {pagination.isOutOfRange ? (
          <div className="of-panel">
            <EmptyState
              title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
              description={`你请求的是第 ${pagination.page} 页，当前筛选条件下共有 ${pagination.total} 条活动记录。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href={buildPaginationHref("/giveaways", 1, query)}
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    返回第 1 页
                  </Link>
                  <Link
                    href={buildPaginationHref("/giveaways", pagination.totalPages, query)}
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    前往末页（第 {pagination.totalPages} 页）
                  </Link>
                </div>
              }
            />
          </div>
        ) : list.items.length === 0 ? (
          <EmptyState
            title="暂无符合条件的活动"
            description={
              features.giveaways
                ? features.memberGiveaways
                  ? "符合条件的 Lv.3 会员或管理员可发起免费社区抽奖。"
                  : "当前仅开放官方抽奖活动，敬请期待后续活动发布。"
                : "当前暂停发起新的抽奖活动，历史开奖记录仍可随时查看。"
            }
          />
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              {list.items.map((item) => {
                const modeLabel = item.entryPolicy ? getEntryModeLabel(item.entryPolicy.mode) : "点击报名";
                return (
                  <article key={item.id} className="of-panel flex flex-col justify-between p-4">
                    <div>
                      <div className="mb-2 flex flex-wrap items-center gap-1.5">
                        <Badge tone={getGiveawayStateTone(item.state)}>{getGiveawayStateLabel(item.state)}</Badge>
                        <Badge tone={item.official ? "accent" : "neutral"}>
                          {item.official ? "官方" : "会员"}
                        </Badge>
                        <Badge tone="neutral">{modeLabel}</Badge>
                      </div>
                      <h2 className="m-0 text-[16px] font-semibold">
                        <Link
                          href={`/giveaways/${encodeURIComponent(item.id)}`}
                          className="text-[var(--text)] hover:text-[var(--link)] hover:underline"
                        >
                          {item.title}
                        </Link>
                      </h2>
                      {item.prizes && item.prizes.length > 0 ? (
                        <p className="mt-1.5 mb-0 text-[13px] text-[var(--muted)]">
                          奖品：{item.prizes.map((p) => `${p.label} × ${p.quantity}`).join("、")}
                        </p>
                      ) : null}
                    </div>
                    <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-[12px] text-[var(--muted)]">
                      <span>
                        参与 {item.entryCount ?? 0} / {item.limit ?? 0}
                      </span>
                      <Link
                        href={`/giveaways/${encodeURIComponent(item.id)}`}
                        className="font-medium text-[var(--link)] hover:underline"
                      >
                        查看详情 →
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>

            {pagination.displayTotalPages > 1 ? (
              <div className="mt-5 of-panel overflow-hidden">
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath="/giveaways"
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
