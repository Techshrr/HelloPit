import type { PoolClient } from "pg";
import { AppError } from "@/lib/http/errors";
import { getPendingMandatoryConsents } from "@/modules/privacy/legal-admin";
import {
  assertNotMutedInCategory,
  assertPostingRateLimit,
  type SandboxPolicy,
} from "@/modules/moderation/sandbox";
import {
  extractNaturalText,
  scoreContentRiskV1,
  type RiskScoringResult,
} from "@/modules/moderation/scoring";
import {
  sanitizeEditorSignals,
  shouldRequireTurnstile,
  verifyReadToken,
  verifyTurnstileToken,
} from "@/modules/moderation/turnstile";
import { enqueueDomainMailJob } from "@/modules/notifications/mail-bridge";
import { enqueueNotification } from "@/modules/notifications/service";
import { getEffectiveRuntimeSection } from "./runtime-settings";

const MENTION_RE = /(?:^|[^\p{L}\p{N}_])@([a-zA-Z0-9][a-zA-Z0-9_-]{2,29})/gu;

/**
 * 强校验用户已签署全部已发布的强制重签法律条款（docs/11，RC1-F010）。
 * 重大变更仅阻断写入，绝不阻断阅读、导出、申诉、退出与注销。
 */
export async function assertMandatoryConsentsAccepted(userId: string): Promise<void> {
  const pending = await getPendingMandatoryConsents(userId);
  if (pending.length > 0) {
    throw new AppError("POLICY_CHANGED", {
      message: "社区条款有重大更新，请先确认同意后再发帖或回复",
      details: {
        reasonCode: "LEGAL_CONSENT_REQUIRED",
        pending,
      },
    });
  }
}

export interface ContentRiskPipelineParams {
  client: PoolClient;
  userId: string;
  categoryId: string;
  kind: "topic" | "comment";
  bodyMd: string;
  topicId?: string;
  isActivityPhrase?: boolean;
  signals?: unknown;
  turnstileToken?: string | null;
  appUrl?: string;
  remoteIp?: string | null;
  now: Date;
}

export interface ContentRiskPipelineOutput {
  inSandbox: boolean;
  risk: RiskScoringResult;
  effectiveStatus: "published" | "pending_review";
  demoted: boolean;
  turnstileManualQueue: boolean;
}

function resolveHostnameFromAppUrl(appUrl?: string): string {
  const raw = appUrl?.trim() || process.env.APP_URL?.trim() || "http://localhost:3000";
  try {
    return new URL(raw).hostname;
  } catch {
    return "localhost";
  }
}

/**
 * 发帖与回复主链路统一前置风控管线（RC1-F004 + RC1-F005 + RC1-F016）：
 * 1. 分区禁言拦截（assertNotMutedInCategory，R026）
 * 2. 沙盒与限频检查（assertPostingRateLimit，Q033）
 * 3. 可选编辑遥测白名单过滤（sanitizeEditorSignals）+ 阅读凭证核验（verifyReadToken）
 * 4. Turnstile 人机验证（仅 features.turnstile=true 且沙盒长文/外链时触发；服务异常降级人工队列）
 * 5. 四维反垃圾评分（scoreContentRiskV1，阈值来自 settings.moderation）
 */
export async function runContentRiskPipeline(
  params: ContentRiskPipelineParams & {
    preloadedModeration?: Awaited<ReturnType<typeof getEffectiveRuntimeSection<"moderation">>>;
    preloadedFeatures?: Awaited<ReturnType<typeof getEffectiveRuntimeSection<"features">>>;
  },
): Promise<ContentRiskPipelineOutput> {
  const moderationCfg =
    params.preloadedModeration ?? (await getEffectiveRuntimeSection("moderation"));
  const featuresCfg =
    params.preloadedFeatures ?? (await getEffectiveRuntimeSection("features"));

  const sandboxPolicy: SandboxPolicy = {
    sandboxDays: moderationCfg.sandboxDays,
    requiredLikes: moderationCfg.requiredLikes,
    sandboxTopicCooldownSeconds: moderationCfg.topicCooldownSeconds,
    sandboxReplyCooldownSeconds: moderationCfg.replyCooldownSeconds,
    sandboxDailyReplies: moderationCfg.dailyReplies,
    normalTopicCooldownSeconds: 60,
    normalReplyCooldownSeconds: 15,
  };

  // 1. 分区禁言强拦截（R026）
  await assertNotMutedInCategory({
    client: params.client,
    userId: params.userId,
    categoryId: params.categoryId,
    now: params.now,
  });

  // 2. 沙盒双条件与限频强拦截（Q033）
  const sandboxStatus = await assertPostingRateLimit({
    client: params.client,
    userId: params.userId,
    kind: params.kind,
    now: params.now,
    policy: sandboxPolicy,
  });

  // 3. 可选遥测白名单过滤（绝不收原文/键击/剪贴板）
  const sanitizedSignals = sanitizeEditorSignals(params.signals, {
    telemetryEnabled: featuresCfg.editorTelemetry === true,
  });

  let readTiming: { topicChars: number; dwellSeconds: number } | null = null;
  if (sanitizedSignals.readToken && params.topicId) {
    readTiming = verifyReadToken(
      sanitizedSignals.readToken,
      { userId: params.userId, topicId: params.topicId },
      { nowMs: params.now.getTime() },
    );
  }

  // 4. Turnstile 人机核验（社区侧）
  let turnstileManualQueue = false;
  if (
    shouldRequireTurnstile({
      inSandbox: sandboxStatus.inSandbox,
      body: params.bodyMd,
      turnstileEnabled: featuresCfg.turnstile === true,
    })
  ) {
    const verifyRes = await verifyTurnstileToken({
      token: params.turnstileToken,
      expectedHostname: resolveHostnameFromAppUrl(params.appUrl),
      expectedAction: params.kind === "topic" ? "topic_create" : "comment_create",
      remoteIp: params.remoteIp ?? null,
    });
    if (verifyRes.outcome === "rejected") {
      throw new AppError("FORBIDDEN", {
        message: "人机验证未通过，请重新验证后提交（已保留草稿）",
        details: { reason: verifyRes.reason ?? "TURNSTILE_REJECTED" },
      });
    }
    if (verifyRes.outcome === "manual_queue") {
      turnstileManualQueue = true;
    }
  }

  // 5. 查询 24h 内指纹、近 30 日确认灌水记录与 5 分钟跨分区长回复
  const since24h = new Date(params.now.getTime() - 24 * 60 * 60 * 1000);
  const since30d = new Date(params.now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const since5m = new Date(params.now.getTime() - 5 * 60 * 1000);

  // 避免同一 PoolClient 并发 query 触发 pg 弃用告警（RC2-OPS-06）
  const fpRes = await params.client.query<{
    fingerprint: string;
    resource_id: string;
    author_id: string | null;
  }>(
    `SELECT rs."fingerprint", rs."resource_id"::text,
            CASE
              WHEN rs."kind" = 'topic' THEN t."author_id"::text
              WHEN rs."kind" = 'comment' THEN cm."author_id"::text
              ELSE NULL
            END AS author_id
     FROM "risk_signals" rs
     LEFT JOIN "topics" t ON rs."kind" = 'topic' AND t."id" = rs."resource_id"
     LEFT JOIN "comments" cm ON rs."kind" = 'comment' AND cm."id" = rs."resource_id"
     WHERE rs."fingerprint" IS NOT NULL
       AND rs."created_at" >= $1
     ORDER BY rs."created_at" DESC
     LIMIT 200`,
    [since24h],
  );
  const spamRes = await params.client.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "cases" cs
     LEFT JOIN "topics" t ON cs."kind" IN ('report_topic', 'risk_topic', 'turnstile_topic') AND t."id" = cs."resource_id"
     LEFT JOIN "comments" cm ON cs."kind" IN ('report_comment', 'risk_comment', 'turnstile_comment') AND cm."id" = cs."resource_id"
     WHERE cs."decision" = 'confirm'
       AND cs."decided_at" >= $1
       AND (
         (cs."kind" IN ('report_topic', 'risk_topic', 'turnstile_topic') AND t."author_id" = $2)
         OR (cs."kind" IN ('report_comment', 'risk_comment', 'turnstile_comment') AND cm."author_id" = $2)
       )`,
    [since30d, params.userId],
  );
  const burstRes =
    params.kind === "comment"
      ? await params.client.query<{ cnt: string }>(
          `SELECT count(DISTINCT t."category_id")::text AS cnt
           FROM "comments" cm
           INNER JOIN "topics" t ON t."id" = cm."topic_id"
           WHERE cm."author_id" = $1
             AND cm."created_at" >= $2
             AND length(cm."body_md") >= 100`,
          [params.userId, since5m],
        )
      : { rows: [{ cnt: "0" }] };

  const recentFingerprints = fpRes.rows
    .filter((r): r is { fingerprint: string; resource_id: string; author_id: string } =>
      Boolean(r.fingerprint && r.author_id),
    )
    .map((r) => ({
      fingerprint: r.fingerprint,
      authorId: r.author_id,
      resourceId: r.resource_id,
    }));

  const risk = scoreContentRiskV1({
    body: params.bodyMd,
    inSandbox: sandboxStatus.inSandbox,
    recentConfirmedSpam: Number(spamRes.rows[0]?.cnt ?? 0) > 0,
    isActivityPhrase: Boolean(params.isActivityPhrase),
    crossCategoryLongReplies5m: Number(burstRes.rows[0]?.cnt ?? 0),
    readTiming,
    pasteRatio: sanitizedSignals.pasteRatio ?? null,
    editCount: sanitizedSignals.editCount ?? null,
    recentFingerprints,
    authorId: params.userId,
    inspectFrom: moderationCfg.inspectFrom,
    reviewAbove: moderationCfg.reviewAbove,
  });

  const effectiveStatus: "published" | "pending_review" =
    turnstileManualQueue || risk.decision === "pending_review"
      ? "pending_review"
      : "published";
  const demoted = effectiveStatus === "published" && risk.decision === "demote";

  return {
    inSandbox: sandboxStatus.inSandbox,
    risk,
    effectiveStatus,
    demoted,
    turnstileManualQueue,
  };
}

/**
 * 为风控待审或人机验证降级的内容同步创建待审案件（防重）。
 */
export async function createRiskReviewCase(
  client: PoolClient,
  params: {
    contentKind: "topic" | "comment";
    resourceId: string;
    categoryId: string;
    turnstileManualQueue: boolean;
    priority?: number;
    now: Date;
  },
): Promise<void> {
  const caseKind = params.turnstileManualQueue
    ? params.contentKind === "topic"
      ? "turnstile_topic"
      : "turnstile_comment"
    : params.contentKind === "topic"
      ? "risk_topic"
      : "risk_comment";

  const existing = await client.query<{ id: string }>(
    `SELECT "id"::text
     FROM "cases"
     WHERE "kind" = $1
       AND "resource_id" = $2
       AND "status" IN ('open', 'claimed', 'appealed')
     LIMIT 1`,
    [caseKind, params.resourceId],
  );
  if (existing.rows[0]) return;

  await client.query(
    `INSERT INTO "cases"
       ("kind", "resource_id", "category_id", "status", "priority", "created_at", "updated_at")
     VALUES ($1, $2, $3, 'open', $4, $5, $5)`,
    [
      caseKind,
      params.resourceId,
      params.categoryId,
      params.priority ?? (params.turnstileManualQueue ? 60 : 50),
      params.now,
    ],
  );
}

/**
 * 提取正文中去重后的 @username 提及列表（跳过代码块与引用行）。
 */
export function extractMentionedUsernames(markdown: string): string[] {
  const natural = extractNaturalText(markdown);
  const found = new Set<string>();
  for (const match of natural.matchAll(MENTION_RE)) {
    const u = match[1]?.trim();
    if (u) found.add(u.toLowerCase());
  }
  return [...found].slice(0, 20);
}

/**
 * 评论公开发布后的站内通知与可选邮件联动（RC1-F011 + RC1-F007）：
 * 利用 enqueueNotification 的 (recipient_id, event_key) 与 mention > reply > subscribed 优先级去重。
 */
export async function dispatchCommentNotifications(
  client: PoolClient,
  params: {
    topicId: string;
    topicTitle: string;
    topicAuthorId: string;
    commentId: string;
    commentAuthorId: string;
    commentAuthorName: string;
    parentAuthorId: string | null;
    bodyMd: string;
    floor: number;
    page: number;
    appUrl?: string;
  },
): Promise<void> {
  const eventKey = `comment:${params.commentId}`;
  const link = params.page > 1
    ? `/t/${params.topicId}?page=${params.page}#floor-${params.floor}`
    : `/t/${params.topicId}#floor-${params.floor}`;
  const excerpt = extractNaturalText(params.bodyMd).replace(/\s+/g, " ").slice(0, 120);

  // 记录已投递邮件的收件人，避免同一条评论向同一人重复发多种可选邮件
  const mailedUsers = new Set<string>();

  // 1. @提及（最高优先级）
  const mentionedUsernames = extractMentionedUsernames(params.bodyMd);
  if (mentionedUsernames.length > 0) {
    const mRes = await client.query<{ id: string }>(
      `SELECT "id"::text
       FROM "users"
       WHERE lower("username") = ANY($1::text[])
         AND "status" IN ('active', 'restricted')`,
      [mentionedUsernames],
    );
    for (const row of mRes.rows) {
      if (row.id === params.commentAuthorId) continue;
      await enqueueNotification(
        {
          recipientId: row.id,
          actorId: params.commentAuthorId,
          eventKey,
          kind: "mention",
          target: {
            topicId: params.topicId,
            commentId: params.commentId,
            floor: params.floor,
            actorId: params.commentAuthorId,
            actorName: params.commentAuthorName,
            title: params.topicTitle,
            excerpt,
            link,
          },
        },
        client,
      );
      if (!mailedUsers.has(row.id)) {
        mailedUsers.add(row.id);
        await enqueueDomainMailJob({
          client,
          userId: row.id,
          template: "notification_mention",
          eventKey: `mail:notification_mention:${params.commentId}:${row.id}`,
          variables: {
            actor: params.commentAuthorName,
            id: params.topicId,
            title: params.topicTitle,
          },
          appUrl: params.appUrl,
        });
      }
    }
  }

  // 2. 直接回复对象（引用楼层作者 + 楼主）
  const replyTargets = new Set<string>();
  if (params.parentAuthorId && params.parentAuthorId !== params.commentAuthorId) {
    replyTargets.add(params.parentAuthorId);
  }
  if (params.topicAuthorId && params.topicAuthorId !== params.commentAuthorId) {
    replyTargets.add(params.topicAuthorId);
  }
  for (const recipientId of replyTargets) {
    await enqueueNotification(
      {
        recipientId,
        actorId: params.commentAuthorId,
        eventKey,
        kind: "reply",
        target: {
          topicId: params.topicId,
          commentId: params.commentId,
          floor: params.floor,
          actorId: params.commentAuthorId,
          actorName: params.commentAuthorName,
          title: params.topicTitle,
          excerpt,
          link,
        },
      },
      client,
    );
    if (!mailedUsers.has(recipientId)) {
      mailedUsers.add(recipientId);
      await enqueueDomainMailJob({
        client,
        userId: recipientId,
        template: "notification_reply",
        eventKey: `mail:notification_reply:${params.commentId}:${recipientId}`,
        variables: {
          actor: params.commentAuthorName,
          id: params.topicId,
          title: params.topicTitle,
          page: params.page,
          floor: params.floor,
        },
        appUrl: params.appUrl,
      });
    }
  }

  // 3. 关注主题的订阅者（最低优先级，不覆盖已有 mention/reply）
  const followersRes = await client.query<{ user_id: string }>(
    `SELECT "user_id"::text
     FROM "follows"
     WHERE "kind" = 'topic' AND "resource_id" = $1`,
    [params.topicId],
  );
  for (const row of followersRes.rows) {
    if (row.user_id === params.commentAuthorId) continue;
    await enqueueNotification(
      {
        recipientId: row.user_id,
        actorId: params.commentAuthorId,
        eventKey,
        kind: "subscribed",
        target: {
          topicId: params.topicId,
          commentId: params.commentId,
          floor: params.floor,
          actorId: params.commentAuthorId,
          actorName: params.commentAuthorName,
          title: params.topicTitle,
          excerpt,
          link,
        },
      },
      client,
    );
    if (!mailedUsers.has(row.user_id)) {
      mailedUsers.add(row.user_id);
      await enqueueDomainMailJob({
        client,
        userId: row.user_id,
        template: "notification_subscribed",
        eventKey: `mail:notification_subscribed:${params.commentId}:${row.user_id}`,
        variables: {
          id: params.topicId,
          title: params.topicTitle,
        },
        appUrl: params.appUrl,
      });
    }
  }
}
