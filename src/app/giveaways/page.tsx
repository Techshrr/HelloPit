import type { Metadata } from "next";
import Link from "next/link";
import { Gift, Plus } from "lucide-react";
import type { GiveawayState } from "@/contracts/giveaways";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { listPublicGiveaways } from "@/modules/giveaways";
import { AppFrame } from "@/ui/layout/AppFrame";
import { Badge, buttonClasses, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "抽奖活动",
};

const STATE_LABELS: Record<string, { label: string; tone: "good" | "link" | "warn" | "neutral" }> = {
  scheduled: { label: "即将开始", tone: "link" },
  open: { label: "进行中", tone: "good" },
  paused: { label: "已暂停", tone: "warn" },
  frozen: { label: "待开奖", tone: "warn" },
  drawn: { label: "已开奖", tone: "neutral" },
  fulfilling: { label: "领奖中", tone: "link" },
  closed: { label: "已结束", tone: "neutral" },
};

const MODE_LABELS: Record<string, string> = {
  button: "点击报名",
  comment: "有效评论",
  phrase: "指定口令",
  keyword: "关键词评论",
};

const FILTERS: ReadonlyArray<{ label: string; state?: GiveawayState }> = [
  { label: "全部" },
  { label: "进行中", state: "open" },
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

  const rawState = typeof sp.state === "string" ? sp.state : undefined;
  const activeState = FILTERS.find((f) => f.state === rawState)?.state;
  const list = await listPublicGiveaways({ state: activeState, page: 1, pageSize: 24 });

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
            <Link
              href="/giveaways/new"
              className={buttonClasses({ variant: "primary", size: "sm" })}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              发起抽奖
            </Link>
          </div>
        </div>

        <nav aria-label="活动状态筛选" className="mb-4 flex flex-wrap gap-2">
          {FILTERS.map((f) => {
            const isActive = activeState === f.state;
            const href = f.state ? `/giveaways?state=${f.state}` : "/giveaways";
            return (
              <Link
                key={f.label}
                href={href}
                className={`rounded-[6px] border px-3 py-1.5 text-[13px] ${
                  isActive
                    ? "border-[var(--link)] bg-[var(--soft)] font-semibold text-[var(--link)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                }`}
              >
                {f.label}
              </Link>
            );
          })}
        </nav>

        {list.items.length === 0 ? (
          <EmptyState
            title="暂无符合条件的活动"
            description="符合条件的 Lv.3 会员或管理员可发起免费社区抽奖。"
          />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {list.items.map((item) => {
              const badgeMeta = STATE_LABELS[item.state] ?? {
                label: item.state,
                tone: "neutral" as const,
              };
              const modeLabel = item.entryPolicy ? MODE_LABELS[item.entryPolicy.mode] : "点击报名";
              return (
                <article key={item.id} className="of-panel flex flex-col justify-between p-4">
                  <div>
                    <div className="mb-2 flex flex-wrap items-center gap-1.5">
                      <Badge tone={badgeMeta.tone}>{badgeMeta.label}</Badge>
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
        )}
      </main>
    </AppFrame>
  );
}
