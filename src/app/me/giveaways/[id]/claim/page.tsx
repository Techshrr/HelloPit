import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { IdParamSchema } from "@/contracts/common";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { getAccountGiveawayDetail } from "@/modules/giveaway-ops";
import { AwardClaimClient } from "@/ui/giveaway-ops";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "我的奖品领取",
  robots: { index: false, follow: false },
};

export default async function GiveawayClaimPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: rawId } = await params;
  const parsed = IdParamSchema.safeParse({ id: rawId });
  if (!parsed.success) {
    redirect("/me/giveaways?tab=awards");
  }
  const giveawayId = parsed.data.id;

  const [brand, auth] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
  ]);

  if (!auth) {
    redirect(`/login?returnTo=${encodeURIComponent(`/me/giveaways/${giveawayId}/claim`)}`);
  }

  const detail = await getAccountGiveawayDetail({
    actor: {
      id: auth.user.id,
      role: auth.user.role,
      status: auth.user.status,
    },
    giveawayId,
  });

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/me/giveaways">
      <main id="main-content" className="mx-auto max-w-[780px] px-4 py-6">
        <nav aria-label="成长与抽奖导航" className="mb-4 flex flex-wrap gap-2 text-[14px]">
          <Link href="/me/giveaways" className="rounded-[5px] px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--soft)]">
            我的活动
          </Link>
          <Link href="/me/giveaways?tab=awards" className="rounded-[5px] px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--soft)]">
            待领取
          </Link>
          <span className="rounded-[5px] bg-[var(--soft)] px-2.5 py-1 font-semibold text-[var(--text)]">
            领奖
          </span>
        </nav>

        <AwardClaimClient
          initialData={{
            giveaway: {
              id: detail.giveaway.id,
              title: detail.giveaway.title,
              state: detail.giveaway.state,
            },
            entry: detail.entry
              ? {
                  ticketTail: detail.entry.ticketTail,
                  state: detail.entry.state,
                  sourceFloor: detail.entry.sourceFloor,
                  sourceUrl: detail.entry.sourceUrl,
                }
              : null,
            award: detail.award,
          }}
        />
      </main>
    </AppFrame>
  );
}
