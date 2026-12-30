import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getAppPool } from "@/db/client";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { MyWorksClient, type MyWorkSummaryItem } from "./MyWorksClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "我的作品" };

async function loadMyWorks(userId: string): Promise<{ items: MyWorkSummaryItem[]; loadError: string | null }> {
  try {
    const pool = getAppPool();
    const res = await pool.query<{
      work_id: string;
      topic_id: string;
      topic_title: string;
      kind: string;
      display_status: string;
      current_version_id: string | null;
      featured: boolean;
      disabled_reason: string | null;
      updated_at: Date;
      latest_version_id: string | null;
      latest_label: string | null;
      latest_tagline: string | null;
      latest_delivery: string | null;
      latest_module_key: string | null;
      latest_review_state: string | null;
      latest_review_reason: string | null;
      latest_published_at: Date | null;
      latest_version: string | null;
      adopted_count: string;
      planned_count: string;
      deferred_count: string;
    }>(
      `SELECT
         w."id"::text AS work_id,
         w."topic_id"::text AS topic_id,
         t."title" AS topic_title,
         w."kind",
         w."display_status",
         w."current_version_id"::text AS current_version_id,
         w."featured",
         w."disabled_reason",
         w."updated_at",
         lv."id"::text AS latest_version_id,
         lv."label" AS latest_label,
         lv."tagline" AS latest_tagline,
         lv."delivery" AS latest_delivery,
         lv."module_key" AS latest_module_key,
         lv."review_state" AS latest_review_state,
         lv."review_reason" AS latest_review_reason,
         lv."published_at" AS latest_published_at,
         lv."version"::text AS latest_version,
         COALESCE(fb."adopted_count", 0)::text AS adopted_count,
         COALESCE(fb."planned_count", 0)::text AS planned_count,
         COALESCE(fb."deferred_count", 0)::text AS deferred_count
       FROM "works" w
       INNER JOIN "topics" t ON t."id" = w."topic_id"
       LEFT JOIN LATERAL (
         SELECT
           wv."id",
           wv."label",
           wv."tagline",
           wv."delivery",
           wv."module_key",
           wv."review_state",
           wv."review_reason",
           wv."published_at",
           wv."version"
         FROM "work_versions" wv
         WHERE wv."work_id" = w."id"
         ORDER BY wv."created_at" DESC, wv."id" DESC
         LIMIT 1
       ) lv ON TRUE
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*) FILTER (WHERE wf."author_state" = 'adopted') AS adopted_count,
           COUNT(*) FILTER (WHERE wf."author_state" = 'planned') AS planned_count,
           COUNT(*) FILTER (WHERE wf."author_state" = 'deferred') AS deferred_count
         FROM "work_feedbacks" wf
         WHERE wf."work_id" = w."id"
       ) fb ON TRUE
       WHERE t."author_id" = $1
       ORDER BY w."updated_at" DESC, w."id" DESC
       LIMIT 100`,
      [userId],
    );

    const items: MyWorkSummaryItem[] = res.rows.map((r) => ({
      workId: r.work_id,
      topicId: r.topic_id,
      topicTitle: r.topic_title,
      kind: r.kind,
      displayStatus: r.display_status,
      hasPublishedVersion: Boolean(r.current_version_id),
      featured: Boolean(r.featured),
      disabledReason: r.disabled_reason,
      updatedAt: r.updated_at.toISOString(),
      latestVersion: r.latest_version_id
        ? {
            id: r.latest_version_id,
            label: r.latest_label ?? "v1.0",
            tagline: r.latest_tagline ?? "",
            delivery: r.latest_delivery ?? "intro_only",
            moduleKey: r.latest_module_key,
            reviewState: r.latest_review_state ?? "draft",
            reviewReason: r.latest_review_reason,
            publishedAt: r.latest_published_at ? r.latest_published_at.toISOString() : null,
            version: Number(r.latest_version ?? "1"),
          }
        : null,
      feedbackCounts: {
        adopted: Number(r.adopted_count),
        planned: Number(r.planned_count),
        deferred: Number(r.deferred_count),
      },
    }));

    return { items, loadError: null };
  } catch {
    return { items: [], loadError: "暂时无法读取作品记录，请稍后刷新重试。" };
  }
}

export default async function MyWorksPage() {
  const [brand, auth] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
  ]);

  if (!auth) {
    redirect("/login?returnTo=/me/works");
  }

  const worksEnabled = brand.config.features.works === true;
  const submissionsEnabled = brand.config.features.workSubmissions === true;
  const { items, loadError } = await loadMyWorks(auth.user.id);

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/me/works">
      <main id="main-content" className="of-container max-w-[960px] py-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              我的作品
            </h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              管理你的互动作品版本、查看审核进度与收到的反馈采纳统计。
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Link href="/me/posts" className="text-[13px] font-medium text-[var(--link)] hover:underline">
              我的稿件 →
            </Link>
          </div>
        </div>

        <MyWorksClient
          initialItems={items}
          worksEnabled={worksEnabled}
          submissionsEnabled={submissionsEnabled}
          loadError={loadError}
        />
      </main>
    </AppFrame>
  );
}
