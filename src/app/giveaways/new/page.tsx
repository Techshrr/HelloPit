import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getAppPool } from "@/db/client";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { checkHostEligibility } from "@/modules/giveaways";
import { AppFrame } from "@/ui/layout/AppFrame";
import { GiveawayNewClient } from "@/ui/giveaways";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "发起抽奖活动",
  robots: { index: false, follow: false },
};

export default async function GiveawayNewPage({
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
    redirect("/login?returnTo=/giveaways/new");
  }

  const db = getAppPool();
  const [hostEligibility, topicsRes] = await Promise.all([
    checkHostEligibility(db, auth.user.id, { official: false }),
    db.query<{ id: string; title: string; category_name: string }>(
      `SELECT t."id"::text, t."title", c."name" AS category_name
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE t."author_id" = $1 AND t."status" = 'published' AND NOT t."locked"
       ORDER BY t."created_at" DESC
       LIMIT 30`,
      [auth.user.id],
    ),
  ]);

  const defaultTopicId = typeof sp.topicId === "string" && /^[1-9][0-9]*$/.test(sp.topicId)
    ? sp.topicId
    : "";

  const canCreateOfficial =
    (auth.user.role === "admin" || auth.user.role === "owner") && auth.user.mfaEnabled;

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/giveaways/new">
      <main id="main-content" className="mx-auto max-w-[820px] px-4 py-6">
        <div className="mb-5 flex items-center justify-between gap-2">
          <div>
            <h1 className="m-0 text-[22px] font-bold">发起免费抽奖</h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              先选择参加方式，再配置规则并预览服务端 AST 规范化效果。
            </p>
          </div>
          <Link href="/giveaways" className="text-[13px] text-[var(--link)] hover:underline">
            ← 返回活动列表
          </Link>
        </div>

        <GiveawayNewClient
          defaultTopicId={defaultTopicId}
          myTopics={topicsRes.rows.map((r) => ({
            id: r.id,
            title: r.title,
            categoryName: r.category_name,
          }))}
          canCreateOfficial={canCreateOfficial}
          hostEligibility={{
            eligible: hostEligibility.eligible,
            missing: hostEligibility.missing,
            level: hostEligibility.level,
            accountDays: hostEligibility.accountDays,
          }}
        />
      </main>
    </AppFrame>
  );
}
