import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  buildPaginationHref,
  firstSearchParam,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { listAccountGiveaways } from "@/modules/giveaways";
import { AppFrame } from "@/ui/layout/AppFrame";
import {
  getAwardStatusLabel,
  getEntryModeLabel,
  getGiveawayStateLabel,
  getGiveawayStateTone,
  getParticipationStateLabel,
} from "@/ui/giveaways/labels";
import { Badge, buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "我的抽奖活动",
  robots: { index: false, follow: false },
};

const TABS: ReadonlyArray<{ key: "entered" | "hosted" | "awards"; label: string }> = [
  { key: "entered", label: "我参与" },
  { key: "hosted", label: "我发起" },
  { key: "awards", label: "待领取" },
];

const TAB_STATE_FILTERS: Record<
  "entered" | "hosted" | "awards",
  ReadonlyArray<{ label: string; value?: string }>
> = {
  entered: [
    { label: "全部" },
    { label: "已报名", value: "entered" },
    { label: "待审未报名", value: "pending" },
    { label: "已退出", value: "withdrawn" },
  ],
  hosted: [
    { label: "全部" },
    { label: "草稿", value: "draft" },
    { label: "待审核", value: "submitted" },
    { label: "报名中", value: "open" },
    { label: "已结束", value: "closed" },
  ],
  awards: [
    { label: "全部" },
    { label: "待领取", value: "offered" },
    { label: "已领取", value: "claimed" },
    { label: "已发放", value: "delivered" },
    { label: "已过期", value: "expired" },
  ],
};

export default async function MyGiveawaysPage({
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
    redirect("/login?returnTo=/me/giveaways");
  }

  const tabRaw = firstSearchParam(sp.tab) ?? "entered";
  const tab: "entered" | "hosted" | "awards" =
    tabRaw === "hosted" || tabRaw === "awards"
      ? tabRaw
      : "entered";

  const stateFilters = TAB_STATE_FILTERS[tab];
  const rawState = firstSearchParam(sp.state);
  const activeState = stateFilters.find((f) => f.value === rawState)?.value;
  const page = parsePageParam(sp.page, 1);

  const data = await listAccountGiveaways({
    actor: { id: auth.user.id, role: auth.user.role, status: auth.user.status },
    tab,
    state: activeState,
    page,
    pageSize: 20,
  });

  const pagination = resolvePaginationState({
    page,
    pageSize: data.pageSize,
    total: data.total,
  });

  const features = brand.config.features;
  const canCreateOfficial =
    (auth.user.role === "admin" || auth.user.role === "owner") && auth.user.mfaEnabled;
  const showCreateButton =
    features.giveaways && (features.memberGiveaways || canCreateOfficial);

  const query: Record<string, string | undefined> = {
    tab,
    ...(activeState ? { state: activeState } : {}),
  };

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/me/giveaways">
      <main id="main-content" className="mx-auto max-w-[920px] px-4 py-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="m-0 text-[22px] font-bold">我的抽奖活动</h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              私有票号与原楼状态仅本人可见。
            </p>
          </div>
          {showCreateButton ? (
            <Link
              href="/giveaways/new"
              className={buttonClasses({ variant: "primary", size: "sm" })}
            >
              发起抽奖
            </Link>
          ) : null}
        </div>

        {!features.giveaways ? (
          <div
            role="status"
            className="mb-4 rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)]"
          >
            当前暂停发起新的抽奖活动，你的历史参与记录与中奖领奖权益不受影响。
          </div>
        ) : null}

        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="我的活动分类" className="flex flex-wrap gap-2">
            {TABS.map((t) => {
              const active = tab === t.key;
              return (
                <Link
                  key={t.key}
                  href={`/me/giveaways?tab=${t.key}`}
                  aria-current={active ? "page" : undefined}
                  className={`of-press rounded-[var(--radius-control)] border px-3.5 py-1.5 text-[14px] no-underline ${
                    active
                      ? "border-[var(--accent)] bg-[var(--soft)] font-semibold text-[var(--text)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]"
                  }`}
                >
                  {t.label}
                </Link>
              );
            })}
          </nav>

          {!pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
            <DualPagination
              page={pagination.page}
              totalPages={pagination.displayTotalPages}
              basePath="/me/giveaways"
              query={query}
              variant="top"
            />
          ) : null}
        </div>

        <nav aria-label="状态筛选" className="mb-4 flex flex-wrap gap-1.5">
          {stateFilters.map((f) => {
            const active = activeState === f.value;
            const href = buildPaginationHref("/me/giveaways", 1, {
              tab,
              ...(f.value ? { state: f.value } : {}),
            });
            return (
              <Link
                key={f.label}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`of-press rounded-[var(--radius-control)] border px-2.5 py-1 text-[12px] no-underline ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]"
                }`}
              >
                {f.label}
              </Link>
            );
          })}
        </nav>

        {pagination.isOutOfRange ? (
          <div className="of-panel">
            <EmptyState
              title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
              description={`你请求的是第 ${pagination.page} 页，当前分类下共有 ${pagination.total} 条记录。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href={buildPaginationHref("/me/giveaways", 1, query)}
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    返回第 1 页
                  </Link>
                  <Link
                    href={buildPaginationHref("/me/giveaways", pagination.totalPages, query)}
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    前往末页（第 {pagination.totalPages} 页）
                  </Link>
                </div>
              }
            />
          </div>
        ) : data.items.length === 0 ? (
          <EmptyState
            title="暂无记录"
            description={
              activeState
                ? "当前筛选状态下暂无匹配记录，可切换状态查看全部。"
                : "前往抽奖活动页看看正在进行的社区活动。"
            }
          />
        ) : (
          <>
            <div className="space-y-3">
              {tab === "entered"
                ? (data.items as Array<{
                    giveawayId: string;
                    title: string;
                    giveawayState: string;
                    state: string;
                    ticket: string | null;
                    sourceFloor: number | null;
                    sourceUrl: string | null;
                    reason: string | null;
                  }>).map((item) => (
                    <article key={item.giveawayId} className="of-panel flex flex-wrap items-center justify-between gap-3 p-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/giveaways/${encodeURIComponent(item.giveawayId)}`}
                            className="font-semibold text-[var(--text)] hover:text-[var(--link)] hover:underline"
                          >
                            {item.title}
                          </Link>
                          <Badge tone={item.state === "entered" ? "good" : item.state === "pending" ? "warn" : "neutral"}>
                            {item.state === "pending" ? "待审未报名" : getParticipationStateLabel(item.state)}
                          </Badge>
                        </div>
                        <p className="of-num mt-1 mb-0 text-[13px] text-[var(--muted)]">
                          {item.ticket ? `私有票号：${item.ticket}` : "暂无票号"}
                          {item.sourceFloor ? ` · 来源第 ${item.sourceFloor} 楼` : ""}
                          {item.reason ? ` · ${item.reason}` : ""}
                        </p>
                      </div>
                      {item.sourceUrl ? (
                        <Link href={item.sourceUrl} className="text-[13px] text-[var(--link)] hover:underline">
                          查看原回复 →
                        </Link>
                      ) : null}
                    </article>
                  ))
                : tab === "hosted"
                  ? (data.items as Array<{
                      id: string;
                      title: string;
                      state: string;
                      entryMode: string;
                      entryCount: number;
                      rulesRevision: number;
                    }>).map((item) => (
                      <article key={item.id} className="of-panel flex flex-wrap items-center justify-between gap-3 p-4">
                        <div>
                          <div className="flex items-center gap-2">
                            <Link
                              href={`/giveaways/${encodeURIComponent(item.id)}`}
                              className="font-semibold text-[var(--text)] hover:text-[var(--link)] hover:underline"
                            >
                              {item.title}
                            </Link>
                            <Badge tone={getGiveawayStateTone(item.state)}>{getGiveawayStateLabel(item.state)}</Badge>
                            <Badge tone="link">{getEntryModeLabel(item.entryMode)}</Badge>
                          </div>
                          <p className="of-num mt-1 mb-0 text-[13px] text-[var(--muted)]">
                            规则 v{item.rulesRevision} · 当前有效参与 {item.entryCount} 人
                          </p>
                        </div>
                        <Link
                          href={`/giveaways/${encodeURIComponent(item.id)}`}
                          className="text-[13px] text-[var(--link)] hover:underline"
                        >
                          管理 / 查看 →
                        </Link>
                      </article>
                    ))
                  : (data.items as Array<{
                      id: string;
                      giveawayId: string;
                      giveawayTitle: string;
                      status: string;
                      round: number;
                      label: string;
                      expiresAt: string;
                    }>).map((item) => (
                      <article key={item.id} className="of-panel flex flex-wrap items-center justify-between gap-3 p-4">
                        <div>
                          <div className="flex items-center gap-2">
                            <strong>{item.label}</strong>
                            <Badge tone={item.status === "offered" ? "warn" : item.status === "expired" ? "danger" : "good"}>
                              {getAwardStatusLabel(item.status)}
                            </Badge>
                          </div>
                          <p className="of-num mt-1 mb-0 text-[13px] text-[var(--muted)]">
                            {item.giveawayTitle} · 第 {item.round} 轮
                          </p>
                        </div>
                        <Link
                          href={`/me/giveaways/${encodeURIComponent(item.giveawayId)}/claim`}
                          className="text-[13px] font-medium text-[var(--link)] hover:underline"
                        >
                          前往领奖 →
                        </Link>
                      </article>
                    ))}
            </div>

            {pagination.displayTotalPages > 1 ? (
              <div className="mt-5 of-panel overflow-hidden">
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath="/me/giveaways"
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
