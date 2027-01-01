import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import type {
  ControlledModuleKey,
  WorkDelivery,
  WorkKind,
  WorkReviewState,
} from "@/contracts/works";
import { getAppPool } from "@/db/client";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import type { WorkVersionFeedbackOption } from "@/ui/works";
import { MyWorksClient, type MyWorkSummaryItem } from "./MyWorksClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "我的作品" };

function stripPlainExcerpt(raw: string, maxLen = 120): string {
  const plain = raw
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " [图片] ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_~-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if ([...plain].length <= maxLen) return plain;
  return `${[...plain].slice(0, maxLen).join("")}…`;
}

async function loadMyWorks(
  userId: string,
): Promise<{ items: MyWorkSummaryItem[]; loadError: string | null }> {
  try {
    const pool = getAppPool();
    const res = await pool.query<{
      work_id: string;
      topic_id: string;
      topic_title: string;
      kind: WorkKind;
      display_status: string;
      current_version_id: string | null;
      featured: boolean;
      disabled_reason: string | null;
      updated_at: Date;
      latest_version_id: string | null;
      latest_label: string | null;
      latest_tagline: string | null;
      latest_change_note: string | null;
      latest_ask: string | null;
      latest_privacy_note: string | null;
      latest_runtime_note: string | null;
      latest_delivery: WorkDelivery | null;
      latest_module_key: ControlledModuleKey | null;
      latest_external_url: string | null;
      latest_external_requires_login: boolean | null;
      latest_manifest: Record<string, unknown> | null;
      latest_cover_asset_id: string | null;
      latest_cover_alt: string | null;
      latest_media_asset_ids: unknown;
      latest_review_state: WorkReviewState | null;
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
         lv."change_note" AS latest_change_note,
         lv."ask" AS latest_ask,
         lv."privacy_note" AS latest_privacy_note,
         lv."runtime_note" AS latest_runtime_note,
         lv."delivery" AS latest_delivery,
         lv."module_key" AS latest_module_key,
         lv."external_url" AS latest_external_url,
         lv."external_requires_login" AS latest_external_requires_login,
         lv."manifest" AS latest_manifest,
         lv."cover_asset_id"::text AS latest_cover_asset_id,
         lv."cover_alt" AS latest_cover_alt,
         lv."media_asset_ids" AS latest_media_asset_ids,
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
           wv."change_note",
           wv."ask",
           wv."privacy_note",
           wv."runtime_note",
           wv."delivery",
           wv."module_key",
           wv."external_url",
           wv."external_requires_login",
           wv."manifest",
           wv."cover_asset_id",
           wv."cover_alt",
           wv."media_asset_ids",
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

    const workIds = res.rows.map((r) => r.work_id);
    const labelsByWork = new Map<string, string[]>();
    const feedbacksByWork = new Map<string, WorkVersionFeedbackOption[]>();

    if (workIds.length > 0) {
      const [labelsRes, fbListRes] = await Promise.all([
        pool.query<{ work_id: string; label: string }>(
          `SELECT "work_id"::text, "label"
           FROM "work_versions"
           WHERE "work_id" = ANY($1::bigint[])
           ORDER BY "created_at" ASC, "id" ASC`,
          [workIds],
        ),
        pool.query<{
          id: string;
          work_id: string;
          comment_id: string;
          author_state: "adopted" | "planned" | "deferred";
          author_note: string;
          comment_body: string;
          comment_floor: string | null;
          author_name: string;
          origin_label: string | null;
        }>(
          `SELECT
             wf."id"::text,
             wf."work_id"::text,
             wf."comment_id"::text,
             wf."author_state",
             wf."author_note",
             c."body_md" AS comment_body,
             c."floor"::text AS comment_floor,
             u."display_name" AS author_name,
             ov."label" AS origin_label
           FROM "work_feedbacks" wf
           INNER JOIN "comments" c ON c."id" = wf."comment_id"
           INNER JOIN "users" u ON u."id" = c."author_id"
           LEFT JOIN "work_versions" ov ON ov."id" = wf."origin_version_id"
           WHERE wf."work_id" = ANY($1::bigint[])
             AND wf."author_state" IN ('adopted', 'planned')
             AND c."status" = 'published'
           ORDER BY
             CASE wf."author_state" WHEN 'adopted' THEN 0 ELSE 1 END,
             wf."updated_at" DESC,
             wf."id" DESC`,
          [workIds],
        ),
      ]);

      for (const lr of labelsRes.rows) {
        const list = labelsByWork.get(lr.work_id) ?? [];
        list.push(lr.label);
        labelsByWork.set(lr.work_id, list);
      }

      for (const f of fbListRes.rows) {
        const list = feedbacksByWork.get(f.work_id) ?? [];
        list.push({
          id: f.id,
          commentId: f.comment_id,
          authorState: f.author_state,
          authorNote: f.author_note || undefined,
          excerpt: stripPlainExcerpt(f.comment_body, 120) || "（查看原评论）",
          authorName: f.author_name,
          floor: f.comment_floor ? Number(f.comment_floor) : null,
          originVersionLabel: f.origin_label,
        });
        feedbacksByWork.set(f.work_id, list);
      }
    }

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
      existingLabels: labelsByWork.get(r.work_id) ?? [],
      adoptedFeedbacks: feedbacksByWork.get(r.work_id) ?? [],
      latestVersion: r.latest_version_id
        ? {
            id: r.latest_version_id,
            label: r.latest_label ?? "v1.0",
            tagline: r.latest_tagline ?? "",
            changeNote: r.latest_change_note ?? "",
            ask: r.latest_ask ?? "",
            privacyNote: r.latest_privacy_note ?? "",
            runtimeNote: r.latest_runtime_note ?? "",
            delivery: r.latest_delivery ?? "intro_only",
            moduleKey: r.latest_module_key,
            externalUrl: r.latest_external_url,
            externalRequiresLogin: Boolean(r.latest_external_requires_login),
            manifest:
              r.latest_manifest && typeof r.latest_manifest === "object"
                ? r.latest_manifest
                : {},
            coverAssetId: r.latest_cover_asset_id,
            coverAlt: r.latest_cover_alt ?? "",
            mediaAssetIds: Array.isArray(r.latest_media_asset_ids)
              ? r.latest_media_asset_ids.filter((id): id is string => typeof id === "string")
              : [],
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
  const imageUploadEnabled =
    worksEnabled && submissionsEnabled && brand.config.features.workImageUpload === true;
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
              管理你的互动作品版本、创建新版或修订驳回版，并关联社区采纳反馈。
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
          imageUploadEnabled={imageUploadEnabled}
          loadError={loadError}
        />
      </main>
    </AppFrame>
  );
}
