import { redirect } from "next/navigation";
import { getAppPool } from "@/db/client";
import { parsePageParam } from "@/lib/pagination";
import { listFollowing, type BlockedUserItem } from "@/modules/notifications";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { FollowingClient } from "./FollowingClient";

export const dynamic = "force-dynamic";

const FOLLOWING_PAGE_SIZE = 20;
const BLOCKS_PAGE_SIZE = 20;

export default async function FollowingPage({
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
    redirect("/login?returnTo=/following");
  }

  const page = parsePageParam(sp.page, 1);
  const blocksPage = parsePageParam(sp.blocksPage, 1);
  const blocksOffset = (blocksPage - 1) * BLOCKS_PAGE_SIZE;
  const pool = getAppPool();

  const [followingData, blocksCountRes, blocksRowsRes] = await Promise.all([
    listFollowing(auth.user.id, page, FOLLOWING_PAGE_SIZE),
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM "blocks" b
       INNER JOIN "users" u ON u."id" = b."blocked_id"
       WHERE b."user_id" = $1`,
      [auth.user.id],
    ),
    pool.query<{
      id: string;
      blocked_id: string;
      username: string;
      display_name: string;
      created_at: Date;
    }>(
      `SELECT
         b."id"::text,
         b."blocked_id"::text,
         u."username",
         u."display_name",
         b."created_at"
       FROM "blocks" b
       INNER JOIN "users" u ON u."id" = b."blocked_id"
       WHERE b."user_id" = $1
       ORDER BY b."created_at" DESC, b."id" DESC
       LIMIT $2 OFFSET $3`,
      [auth.user.id, BLOCKS_PAGE_SIZE, blocksOffset],
    ),
  ]);

  const blocksTotal = Number(blocksCountRes.rows[0]?.count ?? "0");
  const blocks: BlockedUserItem[] = blocksRowsRes.rows.map((r) => ({
    id: r.id,
    userId: r.blocked_id,
    username: r.username,
    displayName: r.display_name,
    createdAt: r.created_at.toISOString(),
  }));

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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/following">
      <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
        <div>
          <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
            关注与屏蔽管理
          </h1>
          <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
            管理你订阅的主题、分类、标签，以及个人屏蔽名单。
          </p>
        </div>

        <FollowingClient
          key={`${page}:${blocksPage}`}
          initialFollowing={followingData.items}
          followingPagination={{
            page,
            pageSize: followingData.pageSize,
            total: followingData.total,
          }}
          initialBlocks={blocks}
          blocksPagination={{
            page: blocksPage,
            pageSize: BLOCKS_PAGE_SIZE,
            total: blocksTotal,
          }}
        />
      </main>
    </AppFrame>
  );
}
