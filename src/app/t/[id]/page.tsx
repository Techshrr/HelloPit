import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Flame,
  Lock,
  PenLine,
  Pin,
  Sparkles,
} from "lucide-react";
import { getAppPool } from "@/db/client";
import { redirect } from "next/navigation";
import { parseCodeCiteToken } from "@/lib/code-cite";
import { buildWorkVersionHref } from "@/lib/work-version-link";
import { ensureHtmlAnchorScope } from "@/modules/community/render";
import {
  getTopicDetailView,
  hydrateCodeCitationsBatch,
  locateCommentPage,
  parseStrictPageParam,
} from "@/modules/community-read";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { DetailShell } from "@/ui/layout/DetailShell";
import { HoverUserCard } from "@/ui/layout/HoverUserCard";
import {
  AcceptAnswerButton,
  FloorPreviewLink,
  FollowToggleButton,
  JumpToLatestReplyButton,
  MobileTocButton,
  NewRepliesBanner,
  ProseWithCopy,
  ReactionActionBar,
  ReadingReturnBar,
  TopicReadTracker,
  TopicSourceToggle,
} from "@/ui/forum";
import {
  Badge,
  buttonClasses,
  DualPagination,
  EmptyState,
  ErrorState,
  LevelBadge,
  RoleTag,
} from "@/ui/primitives";
import { getActiveTopicGiveaway } from "@/modules/giveaways/service";
import { getMyGiveawayParticipation } from "@/modules/giveaways/participation";
import { getTopicActions, listTopicUpdates } from "@/modules/topic-roles/service";
import { GiveawayEntryCard, TopicAuthorToolbar } from "@/ui/giveaways";
import {
  FeedbackTimeline,
  WorkDetailPanel,
  type CommentFeedbackData,
  type WorkDetailData,
} from "@/ui/works";
import {
  getWorkDetail,
  listExperiencesForComments,
  listWorkFeedbackTimelines,
} from "@/modules/works";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import {
  buildCanonicalUrl,
  resolveSiteOrigin,
  shouldNoIndexView,
} from "@/modules/seo";
import { ReplyComposerClient, ReplyFloorButton } from "./ReplyComposerClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const [{ id }, sp] = await Promise.all([
    params,
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);
  const pageParsed = parseStrictPageParam(sp.page);
  if (!pageParsed.ok) {
    return { title: "页码无效", robots: { index: false, follow: false } };
  }
  const onlyOp = (Array.isArray(sp.only_op) ? sp.only_op[0] : sp.only_op) === "1";
  const result = await getTopicDetailView({
    topicId: id,
    page: pageParsed.page,
    onlyOp,
  });
  if (result.kind !== "ok") {
    return { title: "页面不存在", robots: { index: false, follow: false } };
  }
  return {
    title: result.data.title,
    alternates: {
      canonical: buildCanonicalUrl(
        resolveSiteOrigin(),
        `/t/${encodeURIComponent(id)}`,
        { page: pageParsed.page },
      ),
    },
    robots: shouldNoIndexView({ onlyOp }) ? { index: false, follow: true } : undefined,
    openGraph: {
      title: result.data.title,
      images: [
        {
          url: `/api/og/topic/${encodeURIComponent(id)}`,
          width: 1200,
          height: 630,
        },
      ],
    },
  };
}

export default async function TopicDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, brand, auth, sp] = await Promise.all([
    params,
    getPublicSiteBrand(),
    getServerSession(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);

  const pageParsed = parseStrictPageParam(sp.page);
  const onlyOpRaw = Array.isArray(sp.only_op) ? sp.only_op[0] : sp.only_op;
  const onlyOp = onlyOpRaw === "1";
  const citeRaw = Array.isArray(sp.cite) ? sp.cite[0] : sp.cite;
  const citeParam = typeof citeRaw === "string" && citeRaw.trim() ? citeRaw.trim().slice(0, 160) : null;
  const parsedCite = parseCodeCiteToken(citeParam);
  let citeUnavailableNotice: string | null = null;

  if (parsedCite && parsedCite.kind === "c") {
    const located = await locateCommentPage({
      topicId: id,
      commentId: parsedCite.contentId,
      onlyOp,
      viewerId: auth?.user.id ?? null,
      viewerRole: auth?.user.role ?? null,
    });
    if (located.status === "unavailable") {
      citeUnavailableNotice = "所引用的回复已删除、隐藏、被屏蔽或你无权查看，无法定位或展示原文。";
    } else if (pageParsed.ok && located.page !== pageParsed.page) {
      const targetSp = new URLSearchParams();
      if (located.page > 1) targetSp.set("page", String(located.page));
      if (onlyOp) targetSp.set("only_op", "1");
      if (citeParam) targetSp.set("cite", citeParam);
      redirect(`/t/${encodeURIComponent(id)}?${targetSp.toString()}#code-${citeParam}`);
    }
  } else if (parsedCite && parsedCite.kind === "t" && parsedCite.contentId !== id) {
    citeUnavailableNotice = "该代码引用指向其他主题，未在当前页面自动定位。";
  } else if (citeParam && !parsedCite) {
    citeUnavailableNotice = "该代码引用链接格式无效或缺少来源标识，无法可靠确认归属原楼。";
  }

  if (!pageParsed.ok) {
    return (
      <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/">
        <div className="of-container py-8">
          <div className="of-panel">
            <ErrorState
              title="页码参数无效（400）"
              reason="页码必须是大于等于 1 的整数。"
              action={
                <Link href={`/t/${encodeURIComponent(id)}`} className={buttonClasses({ variant: "primary" })}>
                  返回主题第 1 页
                </Link>
              }
            />
          </div>
        </div>
      </AppFrame>
    );
  }

  const result = await getTopicDetailView({
    topicId: id,
    page: pageParsed.page,
    onlyOp,
    viewerId: auth?.user.id ?? null,
    viewerRole: auth?.user.role ?? null,
    timezone: brand.timezone,
  });

  if (result.kind === "not_found") {
    notFound();
  }

  if (result.kind === "out_of_range") {
    const targetHref =
      result.lastPage > 1
        ? `/t/${encodeURIComponent(id)}?page=${result.lastPage}${onlyOp ? "&only_op=1" : ""}`
        : `/t/${encodeURIComponent(id)}${onlyOp ? "?only_op=1" : ""}`;

    return (
      <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/">
        <div className="of-container py-8">
          <div className="of-panel">
            <ErrorState
              title="页码超出范围（404）"
              reason={`主题「${result.topicTitle}」共 ${result.lastPage} 页，第 ${pageParsed.page} 页不存在。`}
              action={
                <Link href={targetHref} className={buttonClasses({ variant: "primary" })}>
                  前往末页（第 {result.lastPage} 页）
                </Link>
              }
            />
          </div>
        </div>
      </AppFrame>
    );
  }

  const topic = result.data;
  const basePath = `/t/${encodeURIComponent(topic.id)}`;
  const paginationQuery = onlyOp ? { only_op: "1" } : undefined;
  const actualFloorRange =
    topic.floors.length > 0
      ? (() => {
          const actualStart = topic.floors[0]!.floor;
          const actualEnd = topic.floors[topic.floors.length - 1]!.floor;
          return actualStart === actualEnd
            ? `#${actualStart}`
            : `#${actualStart}–#${actualEnd}`;
        })()
      : null;

  const latestVisibleFloor = topic.lastVisibleFloor;
  const latestReplyPage =
    latestVisibleFloor && latestVisibleFloor > 0
      ? Math.max(1, Math.ceil(latestVisibleFloor / topic.pageSize))
      : 1;
  const latestReplyHref = latestVisibleFloor
    ? `${basePath}${latestReplyPage > 1 ? `?page=${latestReplyPage}` : ""}#floor-${latestVisibleFloor}`
    : `${basePath}#replies`;
  const visibleFloorNumbers = topic.floors
    .filter((entry) => entry.available)
    .map((entry) => entry.floor);

  const actorForRoles = auth
    ? {
        id: auth.user.id,
        role: auth.user.role,
        status: auth.user.status,
        mfaEnabled: auth.user.mfaEnabled,
        recentlyElevated: auth.recentlyElevated,
      }
    : null;

  const worksEnabled = Boolean(brand.config.features.works);
  const workRuntimeEnabled = worksEnabled && Boolean(brand.config.features.workRuntime);
  const requestedVersionId = Array.isArray(sp.versionId) ? sp.versionId[0] : sp.versionId;
  const requestedVersionLabel = Array.isArray(sp.version) ? sp.version[0] : sp.version;
  const visibleCommentIds = topic.floors
    .filter((entry) => entry.available)
    .map((entry) => entry.id);

  const [topicUpdatesRaw, activeGiveaway, viewerActions, workDetailRaw, experienceMap] =
    await Promise.all([
      listTopicUpdates(topic.id).catch(() => []),
      getActiveTopicGiveaway(topic.id).catch(() => null),
      actorForRoles
        ? getTopicActions({ topicId: topic.id, actor: actorForRoles }).catch(() => null)
        : Promise.resolve(null),
      getWorkDetail({
        topicId: topic.id,
        actor: actorForRoles ?? { id: null, role: "guest" as const },
      }).catch(() => null),
      listExperiencesForComments(visibleCommentIds).catch(() => new Map()),
    ]);

  const hydratedUpdateHtmls =
    topicUpdatesRaw.length > 0
      ? await hydrateCodeCitationsBatch(
          topicUpdatesRaw.map((u) => u.bodyHtml),
          {
            topicId: topic.id,
            viewerId: auth?.user.id ?? null,
            viewerRole: auth?.user.role ?? null,
          },
        ).catch(() => topicUpdatesRaw.map((u) => u.bodyHtml))
      : [];
  const topicUpdates = topicUpdatesRaw.map((u, idx) => ({
    ...u,
    bodyHtml: hydratedUpdateHtmls[idx] ?? u.bodyHtml,
  }));

  if (parsedCite && parsedCite.kind === "u" && !topicUpdates.some((u) => u.id === parsedCite.contentId)) {
    citeUnavailableNotice = "所引用的楼主追加说明不存在、已删除或不可见，无法定位原文。";
  }

  const feedbackByCommentId = new Map<string, CommentFeedbackData>();
  if (workDetailRaw) {
    const versionLabelMap = new Map(workDetailRaw.versions.map((v) => [v.id, v.label]));
    const timelines = await listWorkFeedbackTimelines(workDetailRaw.id).catch(() => []);
    for (const fb of timelines) {
      feedbackByCommentId.set(fb.commentId, {
        id: fb.id,
        commentId: fb.commentId,
        workId: workDetailRaw.id,
        originVersionId: fb.originVersionId,
        originVersionLabel: fb.originVersionId
          ? (versionLabelMap.get(fb.originVersionId) ?? null)
          : null,
        authorState: fb.authorState,
        authorNote: fb.authorNote,
        releases: fb.releases.map((rel) => ({
          id: `${fb.id}-${rel.workVersionId}`,
          workVersionId: rel.workVersionId,
          versionLabel: rel.versionLabel,
          releaseNote: rel.releaseNote,
          reviewerResult: rel.reviewerResult,
          reviewerNote: rel.reviewerNote,
          reviewedAt: rel.reviewedAt,
          versionHref: buildWorkVersionHref(topic.id, { versionId: rel.workVersionId }),
        })),
      });
    }
  }

  const workPanelData: WorkDetailData | null = workDetailRaw
    ? {
        id: workDetailRaw.id,
        topicId: workDetailRaw.topicId,
        kind: workDetailRaw.kind,
        displayStatus: workDetailRaw.displayStatus,
        currentVersionId: workDetailRaw.currentVersionId,
        disabledReason: workDetailRaw.disabledReason,
        allowedActions: {
          canRun: workDetailRaw.allowedActions.canRun,
          canOpenExternal: workDetailRaw.allowedActions.canOpenExternal,
          canCreateVersion: workDetailRaw.allowedActions.canCreateVersion,
          canSubmitVersion: workDetailRaw.allowedActions.canSubmitVersion,
        },
        moduleControl: workDetailRaw.moduleControl,
        badges: workDetailRaw.badges,
        versions: workDetailRaw.versions.map((v) => ({
          id: v.id,
          label: v.label,
          tagline: v.tagline,
          changeNote: v.changeNote,
          ask: v.ask,
          privacyNote: v.privacyNote,
          runtimeNote: v.runtimeNote,
          delivery: v.delivery,
          moduleKey: v.moduleKey,
          externalUrl: v.externalUrl,
          externalJumpRef: v.externalJumpRef ?? null,
          externalHostAscii: v.externalHostAscii,
          externalRequiresLogin: v.externalRequiresLogin,
          externalVerifiedAt: v.externalVerifiedAt,
          externalReputationStatus: v.externalReputationStatus,
          externalGuard: v.externalGuard
            ? {
                allowed: v.externalGuard.allowed,
                reasonCode: v.externalGuard.reasonCode,
                reason: v.externalGuard.reason,
                reputationLabel: v.externalGuard.reputationLabel,
              }
            : null,
          manifest: v.manifest,
          coverAssetId: v.coverAssetId,
          coverUrl: v.coverUrl,
          coverAlt: v.coverAlt,
          mediaAssetIds: v.mediaAssetIds,
          reviewState: v.reviewState,
          reviewReason: v.reviewReason ?? null,
          version: v.version ?? 1,
          revokedAt: v.revokedAt,
          revokedReason: v.revokedReason,
          publishedAt: v.publishedAt,
        })),
      }
    : null;

  let adoptedFeedbackOptions: Array<{
    id: string;
    commentId: string;
    authorState: "adopted" | "planned" | "deferred";
    authorNote?: string;
    excerpt: string;
    authorName?: string;
    floor?: number | null;
    originVersionLabel?: string | null;
  }> = [];
  if (workDetailRaw && feedbackByCommentId.size > 0) {
    const fbEntries = [...feedbackByCommentId.values()].filter(
      (fb) => fb.authorState === "adopted" || fb.authorState === "planned",
    );
    const fbCommentIds = fbEntries.map((fb) => fb.commentId);
    const fbMetaByComment = new Map<string, { floor: number | null; authorName: string; excerpt: string }>();
    if (fbCommentIds.length > 0 && process.env.DATABASE_URL?.trim()) {
      try {
        const cmRes = await getAppPool().query<{
          id: string;
          floor: string | null;
          author_name: string;
          body_md: string;
        }>(
          `SELECT c."id"::text, c."floor"::text, u."display_name" AS author_name, c."body_md"
           FROM "comments" c
           INNER JOIN "users" u ON u."id" = c."author_id"
           WHERE c."id" = ANY($1::bigint[]) AND c."status" = 'published'`,
          [fbCommentIds],
        );
        for (const r of cmRes.rows) {
          fbMetaByComment.set(r.id, {
            floor: r.floor ? Number(r.floor) : null,
            authorName: r.author_name,
            excerpt: r.body_md.replace(/\s+/g, " ").trim().slice(0, 96),
          });
        }
      } catch {
        // 回退使用本页可见楼层摘要
      }
    }
    adoptedFeedbackOptions = fbEntries.map((fb) => {
      const meta = fbMetaByComment.get(fb.commentId);
      const matchedFloor = topic.floors.find((f) => f.available && f.id === fb.commentId);
      return {
        id: fb.id,
        commentId: fb.commentId,
        floor: meta?.floor ?? (matchedFloor?.available ? matchedFloor.floor : null),
        authorName: meta?.authorName ?? (matchedFloor?.available ? matchedFloor.author.displayName : undefined),
        authorState: fb.authorState,
        authorNote: fb.authorNote || undefined,
        originVersionLabel: fb.originVersionLabel,
        excerpt:
          meta?.excerpt ||
          (matchedFloor?.available ? matchedFloor.bodyMd.replace(/\s+/g, " ").trim().slice(0, 96) : "") ||
          fb.authorNote ||
          `反馈 #${fb.id}`,
      };
    });
  }
  const workImageUploadEnabled =
    worksEnabled && Boolean(brand.config.features.workSubmissions) && Boolean(brand.config.features.workImageUpload);

  const myParticipation =
    activeGiveaway && actorForRoles
      ? await getMyGiveawayParticipation({
          actor: actorForRoles,
          giveawayId: activeGiveaway.id,
        }).catch(() => null)
      : null;

  const toggleOnlyOpHref = onlyOp
    ? pageParsed.page > 1
      ? `${basePath}?page=${pageParsed.page}`
      : basePath
    : `${basePath}?${new URLSearchParams({
        ...(pageParsed.page > 1 ? { page: String(pageParsed.page) } : {}),
        only_op: "1",
      }).toString()}`;

  const asideExtra = (
    <section aria-label="主题信息" className="of-panel p-4 space-y-3 text-[13px]">
      <h2 className="m-0 text-[13px] font-semibold text-[var(--text)]">主题信息</h2>
      <dl className="m-0 space-y-2 text-[var(--muted)]">
        <div className="flex items-center justify-between gap-2">
          <dt>分类</dt>
          <dd className="m-0">
            <Link
              href={`/c/${encodeURIComponent(topic.category.slug)}`}
              className="inline-flex items-center gap-1.5 text-[var(--text)] of-hover-link"
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: topic.category.color }}
              />
              <span>{topic.category.name}</span>
            </Link>
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt>回复数</dt>
          <dd className="of-num m-0 font-medium text-[var(--text)]">{topic.replyCount}</dd>
        </div>
        {actualFloorRange ? (
          <div className="flex items-center justify-between gap-2">
            <dt>当前楼层区间</dt>
            <dd className="of-num m-0 text-[var(--text)]">{actualFloorRange}</dd>
          </div>
        ) : null}
      </dl>

      <div className="flex flex-col gap-2 border-t border-[var(--border)] pt-3">
        <FollowToggleButton
          targetType="topic"
          targetId={topic.id}
          initialFollowing={topic.viewerFollowing}
          labelFollow="订阅回复"
          labelFollowing="已订阅"
          isAuthenticated={Boolean(auth)}
        />
        {latestVisibleFloor ? <JumpToLatestReplyButton href={latestReplyHref} /> : null}
        {topic.viewerCanEdit ? (
          <Link
            href={`${basePath}/edit`}
            className={buttonClasses({ variant: "secondary", size: "sm", fullWidth: true })}
          >
            <PenLine className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span>编辑主题</span>
          </Link>
        ) : null}
      </div>
    </section>
  );

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/">
      <DetailShell toc={topic.toc} asideExtra={asideExtra}>
        {/* 待审提示（仅作者可见） */}
        {topic.status === "pending_review" ? (
          <div className="rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[14px] text-[var(--warn-text)]">
            当前主题处于审核中，仅你本人可见，审核通过后将对全站公开。
          </div>
        ) : null}

        {citeUnavailableNotice ? (
          <div
            role="status"
            className="rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[14px] text-[var(--warn-text)]"
          >
            {citeUnavailableNotice}
          </div>
        ) : null}

        {auth &&
        typeof topic.viewerLastReadFloor === "number" &&
        topic.viewerLastReadFloor > 0 &&
        topic.floors.length > 0 &&
        topic.viewerLastReadFloor > (topic.floors[topic.floors.length - 1]?.floor ?? 0) ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-panel)] border border-[var(--op-border)] bg-[var(--op-bg)] px-4 py-2.5 text-[13px] text-[var(--op-text)]">
            <span>上次看到 #{topic.viewerLastReadFloor} 楼</span>
            <Link
              href={`${basePath}${Math.max(1, Math.ceil(topic.viewerLastReadFloor / topic.pageSize)) > 1 ? `?page=${Math.max(1, Math.ceil(topic.viewerLastReadFloor / topic.pageSize))}` : ""}#floor-${topic.viewerLastReadFloor}`}
              className="font-medium text-[var(--link)] hover:underline"
            >
              继续阅读 →
            </Link>
          </div>
        ) : null}

        {/* 主楼卡片 */}
        <article className="of-panel p-5 sm:p-6">
          <nav aria-label="面包屑" className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--muted)]">
            <div className="flex flex-wrap items-center gap-1.5">
              <Link href="/" className="of-hover-link">首页</Link>
              <span aria-hidden="true">/</span>
              <Link
                href={`/c/${encodeURIComponent(topic.category.slug)}`}
                className="inline-flex items-center gap-1 of-hover-link"
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: topic.category.color }}
                />
                <span>{topic.category.name}</span>
              </Link>
            </div>
            <MobileTocButton toc={topic.toc} />
          </nav>

          <h1 className="m-0 text-[22px] font-[650] leading-[32px] text-[var(--text)] sm:text-[26px] sm:leading-[36px] [overflow-wrap:anywhere]">
            {topic.title}
          </h1>

          <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-[var(--muted)]">
            {topic.pinned ? (
              <Badge tone="neutral">
                <Pin className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                <span>置顶</span>
              </Badge>
            ) : null}
            {topic.featured ? (
              <Badge tone="warn">
                <Sparkles className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                <span>精华</span>
              </Badge>
            ) : null}
            {topic.locked ? (
              <Badge tone="neutral">
                <Lock className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                <span>已锁定</span>
              </Badge>
            ) : null}
            {topic.acceptedId ? (
              <Badge tone="good">
                <CheckCircle2 className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                <span>已解决</span>
              </Badge>
            ) : null}
            {topic.aiAssisted ? <Badge tone="neutral">AI 辅助披露</Badge> : null}

            <HoverUserCard
              user={{
                username: topic.author.username,
                displayName: topic.author.displayName,
                bio: topic.author.bio,
                level: topic.author.showLevel ? topic.author.level : undefined,
                isOp: true,
                isMod: topic.author.isMod,
                modScopeLabel: topic.author.modScopeLabel ?? undefined,
                joinedLabel: `加入于 ${topic.author.joinedAt}`,
              }}
            >
              <span className="font-medium text-[var(--text)] hover:underline">
                {topic.author.displayName}
              </span>
            </HoverUserCard>
            <RoleTag
              isOp
              isMod={topic.author.isMod}
              modScopeLabel={topic.author.modScopeLabel ?? undefined}
            />
            {topic.author.showLevel ? <LevelBadge level={topic.author.level} /> : null}

            <span aria-hidden="true">·</span>
            <time dateTime={topic.createdAtIso} title={topic.createdAtAbs}>
              {topic.createdAtLabel}
            </time>
            {topic.edited ? (
              <span title={`最后编辑于 ${topic.updatedAtAbs}`} className="text-[12px]">
                （已编辑 · r{topic.version}）
              </span>
            ) : null}
          </div>

          {topic.tags.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {topic.tags.map((tg) => (
                <Link
                  key={tg.id}
                  href={`/tag/${encodeURIComponent(tg.slug)}`}
                  className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[12px] text-[var(--muted)] of-hover-link"
                >
                  #{tg.name}
                </Link>
              ))}
            </div>
          ) : null}

          <div className="mt-5 border-t border-[var(--border)] pt-4">
            <TopicSourceToggle
              topicId={topic.id}
              revision={topic.version}
              html={topic.bodyHtml}
              markdown={topic.bodyMd}
              citeParam={citeParam}
            />
          </div>

          {topicUpdates.length > 0 ? (
            <section
              aria-label="楼主追加说明"
              className="mt-5 space-y-3 border-t border-[var(--border)] pt-4"
            >
              <h2 className="m-0 text-[13px] font-semibold text-[var(--muted)]">
                楼主追加说明（{topicUpdates.length}）
              </h2>
              {topicUpdates.map((upd) => (
                <div
                  key={upd.id}
                  className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3.5 text-[14px]"
                >
                  <div className="mb-1 text-[12px] text-[var(--muted)]">
                    追加于 <time dateTime={upd.createdAt}>{upd.createdAt.slice(0, 16).replace("T", " ")}</time>
                  </div>
                  <ProseWithCopy
                    html={ensureHtmlAnchorScope(upd.bodyHtml, `u-${upd.id}`)}
                    topicId={topic.id}
                    sourceKind="u"
                    sourceId={upd.id}
                    revision={upd.version}
                    enableLineCite
                    citeParam={citeParam}
                  />
                </div>
              ))}
            </section>
          ) : null}

          {viewerActions ? (
            <div className="mt-4">
              <TopicAuthorToolbar
                topicId={topic.id}
                topicVersion={topic.version}
                initialActions={viewerActions}
              />
            </div>
          ) : null}

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
            <ReactionActionBar
              targetType="topic"
              targetId={topic.id}
              initialLikes={topic.likes}
              initialDislikes={topic.dislikes}
              initialAwards={topic.awards}
              initialVote={topic.viewerVote}
              initialBookmarked={topic.viewerBookmarked}
              initialTipped={topic.viewerTipped}
              isSelf={topic.viewerIsOp}
              isAuthenticated={Boolean(auth)}
            />
            <div className="flex flex-wrap items-center gap-2">
              {latestVisibleFloor ? <JumpToLatestReplyButton href={latestReplyHref} /> : null}
              <Link
                href={toggleOnlyOpHref}
                className={buttonClasses({
                  variant: onlyOp ? "primary" : "secondary",
                  size: "sm",
                })}
              >
                {onlyOp ? "查看全部回复" : "只看楼主"}
              </Link>
            </div>
          </div>
        </article>

        {workPanelData ? (
          worksEnabled ? (
            <WorkDetailPanel
              work={workPanelData}
              initialVersionId={
                typeof requestedVersionId === "string" ? requestedVersionId : null
              }
              initialVersionParam={
                typeof requestedVersionLabel === "string" ? requestedVersionLabel : null
              }
              initialVersionLabel={
                typeof requestedVersionLabel === "string" ? requestedVersionLabel : null
              }
              workRuntimeEnabled={workRuntimeEnabled}
              viewerId={auth?.user.id ?? null}
              isAuthenticated={Boolean(auth)}
              workTitle={topic.title}
              adoptedFeedbacks={adoptedFeedbackOptions}
              workImageUploadEnabled={workImageUploadEnabled}
            />
          ) : (
            <div className="rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--soft)] px-4 py-3 text-[13px] text-[var(--muted)]">
              互动作品扩展当前已暂停，下方讨论与历史记录仍保持可读。
            </div>
          )
        ) : null}

        {activeGiveaway ? (
          <GiveawayEntryCard
            giveaway={activeGiveaway}
            topicId={topic.id}
            initialParticipation={myParticipation}
            isAuthenticated={Boolean(auth)}
            timezone={brand.timezone}
          />
        ) : null}

        {/* 第 1 页前置摘要（仅非 only_op 时显示）：已采纳 -> 楼主推荐 -> 热评(>=5)；严禁重复 id="floor-..." 和投票控件 */}
        {topic.page === 1 && !topic.onlyOp && topic.summaries.length > 0 ? (
          <section
            aria-label="精选摘要"
            className="of-panel divide-y divide-[var(--border)] overflow-hidden"
          >
            {topic.summaries.map((sum) => {
              const targetHref = `${basePath}${sum.targetPage > 1 ? `?page=${sum.targetPage}` : ""}#floor-${sum.floor}`;
              const kindBadge =
                sum.kind === "accepted" ? (
                  <Badge tone="good">
                    <CheckCircle2 className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                    <span>已采纳回答</span>
                  </Badge>
                ) : sum.kind === "recommended" ? (
                  <Badge tone="link">
                    <Award className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                    <span>楼主推荐</span>
                  </Badge>
                ) : (
                  <Badge tone="warn">
                    <Flame className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                    <span>热评</span>
                  </Badge>
                );

              return (
                <div
                  key={`summary-${sum.kind}-${sum.commentId}`}
                  data-summary-kind={sum.kind}
                  className="px-4 py-3.5 sm:px-5"
                >
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--muted)]">
                    <div className="flex flex-wrap items-center gap-2">
                      {kindBadge}
                      <span className="font-medium text-[var(--text)]">{sum.authorName}</span>
                      <RoleTag isOp={sum.isOp} isMod={sum.isMod} />
                    </div>
                    <Link
                      href={targetHref}
                      className="of-num font-medium text-[var(--link)] hover:underline"
                    >
                      跳至 #{sum.floor} →
                    </Link>
                  </div>
                  <p className="m-0 text-[14px] leading-6 text-[var(--text)] [overflow-wrap:anywhere]">
                    {sum.excerpt}
                  </p>
                </div>
              );
            })}
          </section>
        ) : null}

        {/* 回复列表 */}
        <section id="replies" aria-label="全部回复" className="of-panel overflow-hidden">
          {!onlyOp ? (
            <NewRepliesBanner
              topicId={topic.id}
              initialTotalFloor={topic.lastFloor}
              pageSize={topic.pageSize}
            />
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3 sm:px-5">
            <h2 className="of-num m-0 text-[15px] font-semibold text-[var(--text)]">
              {onlyOp ? "只看楼主回复" : `全部回复（${topic.replyCount}）`}
              {actualFloorRange ? (
                <span className="ml-2 text-[12px] font-normal text-[var(--muted)]">
                  第 {topic.page} 页 · 楼层 {actualFloorRange}
                </span>
              ) : null}
            </h2>
            <DualPagination
              page={topic.page}
              totalPages={topic.totalPages}
              basePath={basePath}
              query={paginationQuery}
              variant="top"
            />
          </div>

          {topic.floors.length === 0 ? (
            onlyOp ? (
              <EmptyState
                title={`当前第 ${topic.page} 页区间 #${topic.floorStart}–#${topic.floorEnd} 内楼主没有发言`}
                description="为保持固定楼号与原页码，空白页不重排楼层。"
                action={
                  <>
                    {topic.prevOpPage ? (
                      <Link
                        href={`${basePath}${topic.prevOpPage > 1 ? `?page=${topic.prevOpPage}&only_op=1` : "?only_op=1"}`}
                        className={buttonClasses({ variant: "secondary", size: "sm" })}
                      >
                        <ChevronLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                        <span>上一有楼主页（第 {topic.prevOpPage} 页）</span>
                      </Link>
                    ) : null}
                    {topic.nextOpPage ? (
                      <Link
                        href={`${basePath}?page=${topic.nextOpPage}&only_op=1`}
                        className={buttonClasses({ variant: "secondary", size: "sm" })}
                      >
                        <span>下一有楼主页（第 {topic.nextOpPage} 页）</span>
                        <ChevronRight className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                      </Link>
                    ) : null}
                    <Link
                      href={pageParsed.page > 1 ? `${basePath}?page=${pageParsed.page}` : basePath}
                      className={buttonClasses({ variant: "primary", size: "sm" })}
                    >
                      查看全部回复
                    </Link>
                  </>
                }
              />
            ) : (
              <EmptyState
                title="还没有回复"
                description={topic.locked ? "此主题已锁定。" : "欢迎在下方发表第一条回复。"}
              />
            )
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {topic.floors.map((entry) => {
                if (!entry.available) {
                  return (
                    <article
                      key={`floor-${entry.floor}`}
                      id={`floor-${entry.floor}`}
                      className="of-scroll-anchor flex items-center justify-between gap-3 px-4 py-4 text-[14px] text-[var(--muted)] sm:px-5"
                    >
                      <span>此回复已移除</span>
                      <span className="of-num text-[12px]">#{entry.floor}</span>
                    </article>
                  );
                }

                const isSelfReply = Boolean(auth && auth.user.id === entry.author.id);

                return (
                  <article
                    key={`floor-${entry.floor}`}
                    id={`floor-${entry.floor}`}
                    className="of-scroll-anchor px-4 py-4 sm:px-5"
                  >
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[13px] text-[var(--muted)]">
                      <div className="flex flex-wrap items-center gap-2">
                        <HoverUserCard
                          user={{
                            username: entry.author.username,
                            displayName: entry.author.displayName,
                            bio: entry.author.bio,
                            level: entry.author.showLevel ? entry.author.level : undefined,
                            isOp: entry.author.isOp,
                            isMod: entry.author.isMod,
                            modScopeLabel: entry.author.modScopeLabel ?? undefined,
                            joinedLabel: `加入于 ${entry.author.joinedAt}`,
                            anchorFloorHref: `#floor-${entry.floor}`,
                            anchorFloorLabel: `定位到 #${entry.floor}`,
                          }}
                        >
                          <span className="font-medium text-[var(--text)] hover:underline">
                            {entry.author.displayName}
                          </span>
                        </HoverUserCard>
                        <RoleTag
                          isOp={entry.author.isOp}
                          isMod={entry.author.isMod}
                          modScopeLabel={entry.author.modScopeLabel ?? undefined}
                        />
                        {entry.author.showLevel ? <LevelBadge level={entry.author.level} /> : null}
                        {entry.isAccepted ? <Badge tone="good">已采纳</Badge> : null}
                        {entry.isRecommended ? <Badge tone="link">楼主推荐</Badge> : null}
                        {entry.aiAssisted ? <Badge tone="neutral">AI 辅助</Badge> : null}
                        {entry.parentId && entry.parentFloor ? (
                          <span className="inline-flex items-center gap-1 text-[12px]">
                            <span>回复</span>
                            <FloorPreviewLink
                              topicId={topic.id}
                              commentId={entry.parentId}
                              floor={entry.parentFloor}
                            />
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-2">
                        <time dateTime={entry.createdAtIso} title={entry.createdAtAbs}>
                          {entry.createdAtLabel}
                        </time>
                        <a
                          href={`#floor-${entry.floor}`}
                          className="of-num rounded-[4px] bg-[var(--soft)] px-1.5 py-0.5 text-[12px] text-[var(--muted)] of-hover-link"
                        >
                          #{entry.floor}
                        </a>
                      </div>
                    </div>

                    {(() => {
                      const exp = experienceMap.get(entry.id);
                      if (!exp) return null;
                      return (
                        <div className="mb-2.5 flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] text-[var(--muted)]">
                          <Badge tone="neutral">用户自报</Badge>
                          <span className="of-num font-medium text-[var(--text)]">
                            {exp.versionLabel}
                          </span>
                          <span className="of-num [overflow-wrap:anywhere]">{exp.summaryText}</span>
                        </div>
                      );
                    })()}

                    <ProseWithCopy
                      html={ensureHtmlAnchorScope(entry.bodyHtml, `c-${entry.id}`)}
                      topicId={topic.id}
                      sourceKind="c"
                      sourceId={entry.id}
                      floor={entry.floor}
                      revision={entry.version}
                      enableLineCite
                      citeParam={citeParam}
                    />

                    {workPanelData && worksEnabled ? (
                      <FeedbackTimeline
                        className="mt-2.5"
                        commentId={entry.id}
                        topicId={topic.id}
                        feedback={feedbackByCommentId.get(entry.id) ?? null}
                        canDecide={topic.viewerIsOp && !topic.locked}
                        canRetest={isSelfReply && Boolean(feedbackByCommentId.get(entry.id))}
                      />
                    ) : null}

                    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
                      <ReactionActionBar
                        targetType="comment"
                        targetId={entry.id}
                        initialLikes={entry.likes}
                        initialDislikes={entry.dislikes}
                        initialAwards={entry.awards}
                        initialVote={entry.viewerVote}
                        initialBookmarked={entry.viewerBookmarked}
                        initialTipped={entry.viewerTipped}
                        isSelf={isSelfReply}
                        isAuthenticated={Boolean(auth)}
                        compact
                      />

                      <div className="flex items-center gap-2">
                        {!topic.locked ? (
                          <ReplyFloorButton
                            topicId={topic.id}
                            commentId={entry.id}
                            floor={entry.floor}
                          />
                        ) : null}
                        {topic.viewerCanResolveQa && entry.author.id !== topic.author.id ? (
                          <AcceptAnswerButton
                            topicId={topic.id}
                            topicVersion={topic.version}
                            commentId={entry.id}
                            isAccepted={entry.isAccepted}
                            isOp={topic.viewerIsOp}
                          />
                        ) : null}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {topic.totalPages > 1 ? (
            <DualPagination
              page={topic.page}
              totalPages={topic.totalPages}
              basePath={basePath}
              query={paginationQuery}
              variant="bottom"
            />
          ) : null}
        </section>

        {/* 底部回复编辑器 */}
        <ReplyComposerClient
          topicId={topic.id}
          isAuthenticated={Boolean(auth)}
          viewerId={auth?.user.id ?? null}
          locked={topic.locked}
          registrationAvailable={brand.registrationAvailable}
        />

        {/* 返回原阅读位置 + 跨设备阅读进度追踪 */}
        <ReadingReturnBar currentRevision={topic.version} topicId={topic.id} />
        <TopicReadTracker
          topicId={topic.id}
          viewerId={auth?.user.id ?? null}
          isAuthenticated={Boolean(auth)}
          initialLastReadFloor={topic.viewerLastReadFloor ?? 0}
          visibleFloors={visibleFloorNumbers}
        />
      </DetailShell>
    </AppFrame>
  );
}
