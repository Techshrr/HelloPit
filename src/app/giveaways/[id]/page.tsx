import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import {
  getMyGiveawayParticipation,
  getPublicGiveawayDetail,
  listPublicGiveawayResults,
} from "@/modules/giveaways";
import { AppFrame } from "@/ui/layout/AppFrame";
import { GiveawayDetailClient } from "@/ui/giveaways";
import { Badge } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { isAppError } from "@/lib/http/errors";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  if (!/^[1-9][0-9]*$/.test(id)) return { title: "活动详情" };
  try {
    const detail = await getPublicGiveawayDetail({ giveawayId: id });
    return { title: detail.title };
  } catch {
    return { title: "活动详情", robots: { index: false, follow: false } };
  }
}

export default async function GiveawayDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, brand, auth] = await Promise.all([
    params,
    getPublicSiteBrand(),
    getServerSession(),
  ]);

  if (!/^[1-9][0-9]*$/.test(id)) notFound();

  const viewer = auth
    ? {
        id: auth.user.id,
        role: auth.user.role,
        status: auth.user.status,
        mfaEnabled: auth.user.mfaEnabled,
      }
    : null;

  let detail;
  try {
    detail = await getPublicGiveawayDetail({ giveawayId: id, viewer });
  } catch (err) {
    if (isAppError(err) && err.code === "NOT_FOUND") {
      notFound();
    }
    throw err;
  }

  const [participation, results] = await Promise.all([
    auth ? getMyGiveawayParticipation({ actor: viewer!, giveawayId: id }) : Promise.resolve(null),
    detail.state === "drawn" || detail.state === "fulfilling" || detail.state === "closed"
      ? listPublicGiveawayResults(id)
      : Promise.resolve([]),
  ]);

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/giveaways">
      <main id="main-content" className="mx-auto max-w-[880px] px-4 py-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <Link href="/giveaways" className="text-[var(--link)] hover:underline">
            ← 返回抽奖列表
          </Link>
          <span className="text-[var(--muted)]">规则版本 v{detail.rulesRevision}</span>
        </div>

        <GiveawayDetailClient
          detail={detail}
          initialParticipation={participation}
          currentUserId={auth?.user.id ?? null}
          results={results}
          giveawaysEnabled={brand.config.features.giveaways}
        />

        <section className="of-panel p-5">
          <h2 className="mt-0 mb-3 text-[16px] font-semibold">奖品清单</h2>
          <ul className="m-0 list-none divide-y divide-[var(--border)] p-0">
            {(detail.prizes ?? []).map((p, idx) => (
              <li key={idx} className="flex items-center justify-between py-2 text-[14px]">
                <span>
                  {p.label}
                  {p.description ? (
                    <span className="ml-2 text-[12px] text-[var(--muted)]">{p.description}</span>
                  ) : null}
                </span>
                <Badge tone="neutral">× {p.quantity}</Badge>
              </li>
            ))}
          </ul>
        </section>

        <section className="of-panel p-5">
          <h2 className="mt-0 mb-3 text-[16px] font-semibold">活动说明与规则</h2>
          <p className="mt-0 whitespace-pre-wrap text-[14px]">{detail.description}</p>
          <div
            className="mt-4 border-t border-[var(--border)] pt-4 text-[14px]"
            dangerouslySetInnerHTML={{ __html: detail.rulesHtml }}
          />
          <p className="mt-4 mb-0 text-[12px] text-[var(--muted)]">
            参与要求：Lv.{detail.eligibility.minLevel}+ · 入站满 {detail.eligibility.minAccountDays} 日 · 单人最多中奖一次，不承诺中奖。联系渠道：{detail.contact}
          </p>
        </section>
      </main>
    </AppFrame>
  );
}
