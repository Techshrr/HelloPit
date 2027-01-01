import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getAppPool } from "@/db/client";
import { firstSearchParam } from "@/lib/pagination";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { checkHostEligibility } from "@/modules/giveaways";
import { AppFrame } from "@/ui/layout/AppFrame";
import { GiveawayNewClient } from "@/ui/giveaways";
import { buttonClasses, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "发起抽奖活动",
  robots: { index: false, follow: false },
};

const INITIAL_TOPIC_PAGE_SIZE = 20;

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

  const features = brand.config.features;
  const canCreateOfficial =
    (auth.user.role === "admin" || auth.user.role === "owner") && auth.user.mfaEnabled;

  // 功能开关门禁：关闭抽奖或仅允许官方抽奖时给出明确中文说明而非可提交表单
  if (!features.giveaways) {
    return (
      <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/giveaways/new">
        <main id="main-content" className="mx-auto max-w-[820px] px-4 py-6">
          <div className="of-panel">
            <EmptyState
              title="当前暂停发起新的抽奖活动"
              description="站点已暂停新抽奖活动发起入口，历史开奖公示与已中奖用户的领奖权益不受影响。"
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link href="/giveaways" className={buttonClasses({ variant: "secondary", size: "sm" })}>
                    返回抽奖列表
                  </Link>
                  <Link href="/me/giveaways?tab=awards" className={buttonClasses({ variant: "primary", size: "sm" })}>
                    查看我的领奖
                  </Link>
                </div>
              }
            />
          </div>
        </main>
      </AppFrame>
    );
  }

  if (!features.memberGiveaways && !canCreateOfficial) {
    return (
      <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/giveaways/new">
        <main id="main-content" className="mx-auto max-w-[820px] px-4 py-6">
          <div className="of-panel">
            <EmptyState
              title="当前仅开放官方抽奖活动"
              description="站点当前仅允许已开启二步验证的管理员或站长发起官方抽奖活动，普通会员暂不可发起新活动。"
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link href="/giveaways" className={buttonClasses({ variant: "primary", size: "sm" })}>
                    查看活动列表
                  </Link>
                  <Link href="/me/giveaways" className={buttonClasses({ variant: "secondary", size: "sm" })}>
                    我的抽奖活动
                  </Link>
                </div>
              }
            />
          </div>
        </main>
      </AppFrame>
    );
  }

  const defaultTopicIdRaw = firstSearchParam(sp.topicId) ?? "";
  const defaultTopicId = /^[1-9][0-9]*$/.test(defaultTopicIdRaw) ? defaultTopicIdRaw : "";
  const topicKeyword = (firstSearchParam(sp.topicQ) ?? "").slice(0, 60);

  const db = getAppPool();
  const topicWhereParts = [
    `t."author_id" = $1`,
    `t."status" = 'published'`,
    `NOT t."locked"`,
  ];
  const topicParams: unknown[] = [auth.user.id];
  if (topicKeyword) {
    topicParams.push(topicKeyword, `%${topicKeyword}%`);
    topicWhereParts.push(`(t."id"::text = $${topicParams.length - 1} OR t."title" ILIKE $${topicParams.length})`);
  }
  const topicWhereSql = topicWhereParts.join(" AND ");

  const [hostEligibility, topicCountRes, topicsRes, defaultTopicRes] = await Promise.all([
    checkHostEligibility(db, auth.user.id, { official: !features.memberGiveaways }),
    db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM "topics" t
       WHERE ${topicWhereSql}`,
      topicParams,
    ),
    db.query<{ id: string; title: string; category_name: string }>(
      `SELECT t."id"::text, t."title", c."name" AS category_name
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE ${topicWhereSql}
       ORDER BY t."created_at" DESC, t."id" DESC
       LIMIT $${topicParams.length + 1}`,
      [...topicParams, INITIAL_TOPIC_PAGE_SIZE],
    ),
    defaultTopicId
      ? db.query<{ id: string; title: string; category_name: string }>(
          `SELECT t."id"::text, t."title", c."name" AS category_name
           FROM "topics" t
           INNER JOIN "categories" c ON c."id" = t."category_id"
           WHERE t."id" = $1 AND t."author_id" = $2 AND t."status" = 'published' AND NOT t."locked"
           LIMIT 1`,
          [defaultTopicId, auth.user.id],
        )
      : Promise.resolve({ rows: [] as Array<{ id: string; title: string; category_name: string }> }),
  ]);

  const totalTopicsCount = Number(topicCountRes.rows[0]?.cnt ?? "0");
  const topicMap = new Map<string, { id: string; title: string; categoryName: string }>();
  for (const r of defaultTopicRes.rows) {
    topicMap.set(r.id, { id: r.id, title: r.title, categoryName: r.category_name });
  }
  for (const r of topicsRes.rows) {
    if (!topicMap.has(r.id)) {
      topicMap.set(r.id, { id: r.id, title: r.title, categoryName: r.category_name });
    }
  }
  const initialTopics = Array.from(topicMap.values());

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
          myTopics={initialTopics}
          totalMyTopics={totalTopicsCount}
          canCreateOfficial={canCreateOfficial}
          officialOnly={!features.memberGiveaways}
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
