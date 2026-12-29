import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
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
import { Badge, buttonClasses, EmptyState } from "@/ui/primitives";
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

  const tabRaw = typeof sp.tab === "string" ? sp.tab : "entered";
  const tab: "entered" | "hosted" | "awards" =
    tabRaw === "hosted" || tabRaw === "awards" ? tabRaw : "entered";

  const data = await listAccountGiveaways({
    actor: { id: auth.user.id, role: auth.user.role, status: auth.user.status },
    tab,
    page: 1,
    pageSize: 30,
  });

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
          <Link
            href="/giveaways/new"
            className={buttonClasses({ variant: "primary", size: "sm" })}
          >
            发起抽奖
          </Link>
        </div>

        <nav aria-label="我的活动分类" className="mb-4 flex flex-wrap gap-2">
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

        {data.items.length === 0 ? (
          <EmptyState
            title="暂无记录"
            description="前往抽奖活动页看看正在进行的社区活动。"
          />
        ) : (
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
        )}
      </main>
    </AppFrame>
  );
}
