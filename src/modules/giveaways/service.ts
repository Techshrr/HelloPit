import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertIfMatch } from "@/lib/http/security";
import type { AuthActor } from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import { renderMarkdown } from "@/modules/community/render";
import {
  getEffectiveRuntimeSection,
  readPublishedFeaturesInTx,
} from "@/modules/community/runtime-settings";
import { enqueueDomainMailJob } from "@/modules/notifications/mail-bridge";
import {
  ActivityFieldsSchema,
  type ActivityFields,
  type EntryPolicy,
  type GiveawayDto,
  type GiveawayState,
} from "@/contracts/giveaways";
import {
  buildEntryPolicyPreviews,
  validateEntryPolicyStrict,
  type EntryPolicyPreviewExample,
} from "./entry-policy";

export const ACTIVE_GIVEAWAY_STATES: readonly GiveawayState[] = [
  "submitted",
  "scheduled",
  "open",
  "paused",
  "frozen",
];
export const UNFINISHED_HOST_STATES: readonly GiveawayState[] = [
  "draft",
  "submitted",
  "scheduled",
  "open",
  "paused",
  "frozen",
  "drawn",
  "fulfilling",
];

const ONE_HOUR_MS = 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export interface HostEligibilityResult {
  eligible: boolean;
  missing: string[];
  level: number;
  accountDays: number;
  verifiedEmail: boolean;
  sandboxExited: boolean;
  hasRestriction: boolean;
  activeHostedCount: number;
}

export interface GiveawayRulesSnapshot {
  title: string;
  description: string;
  topicId: string | null;
  official: boolean;
  startsAt: string;
  closesAt: string;
  drawAt: string;
  limit: number;
  minimum: number;
  eligibility: ActivityFields["eligibility"];
  prizes: ActivityFields["prizes"];
  contact: string;
  rulesText: string;
  entryPolicy: EntryPolicy;
  timezone: string;
}

export interface PublicGiveawayDetail extends GiveawayDto {
  rulesText: string;
  rulesHtml: string;
  contact: string;
  eligibility: ActivityFields["eligibility"];
  timezone: string;
  organizer: {
    id: string;
    username: string;
    displayName: string;
  };
  topic: {
    id: string;
    title: string;
    authorId: string;
    categorySlug: string;
    status: string;
  } | null;
  topicPermission: {
    required: boolean;
    decision: "none" | "pending" | "accepted" | "rejected";
    rulesRevision: number;
  };
  policyPreviews: EntryPolicyPreviewExample[];
  allowOp: boolean;
  resultVisibility: "masked" | "public_floor";
}

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}

function getSiteTimezone(): string {
  return process.env.SITE_TIMEZONE?.trim() || "Asia/Shanghai";
}

/**
 * 强校验抽奖功能开关（事务内直读已发布 settings.features，绝不走缓存）：
 * - features.giveaways !== true 一律拒绝（默认关闭 / 灾备对账冻结保护）
 * - 非官方活动额外强制校验 features.memberGiveaways === true
 */
export async function assertGiveawaysFeatureEnabled(
  client: DbQueryable,
  options: { official?: boolean; actionLabel?: string } = {},
): Promise<void> {
  const features = await readPublishedFeaturesInTx(client);
  if (features.giveaways !== true) {
    throw new AppError("FORBIDDEN", {
      message: `站点当前未开放抽奖活动功能（${options.actionLabel ?? "操作已暂停"}）`,
      details: { feature: "giveaways" },
    });
  }
  if (options.official === false && features.memberGiveaways !== true) {
    throw new AppError("FORBIDDEN", {
      message: "站点当前未开放普通会员发起抽奖活动",
      details: { feature: "memberGiveaways" },
    });
  }
}

/**
 * 校验实物奖品开关与角色约束（docs/18）：
 * 仅官方活动在启用 features.physicalPrizes 后允许配置 physical 奖品。
 */
async function assertPhysicalPrizesAllowed(
  client: DbQueryable,
  prizes: ReadonlyArray<{ kind: string }>,
  official: boolean,
): Promise<void> {
  const hasPhysical = prizes.some((p) => p.kind === "physical");
  if (!hasPhysical) return;

  if (!official) {
    throw new AppError("FORBIDDEN", {
      message: "实物奖品仅限官方活动在启用隐私履约配置后开放",
      details: { field: "prizes" },
    });
  }

  const features = await readPublishedFeaturesInTx(client);
  if (features.physicalPrizes !== true) {
    throw new AppError("FORBIDDEN", {
      message: "站点尚未启用实物奖品履约配置（features.physicalPrizes），暂仅允许徽章与数字兑换码",
      details: { field: "prizes" },
    });
  }
}

export function parseRulesSnapshot(raw: unknown): GiveawayRulesSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!obj.entryPolicy || !Array.isArray(obj.prizes)) return null;
  return obj as unknown as GiveawayRulesSnapshot;
}

/**
 * 校验活动时间窗口（docs/18）：
 * start < close <= draw，持续 1 小时至 30 日，开奖在截止后 24 小时内。
 */
export function validateGiveawaySchedule(startsAtIso: string, closesAtIso: string, drawAtIso: string): void {
  const start = Date.parse(startsAtIso);
  const close = Date.parse(closesAtIso);
  const draw = Date.parse(drawAtIso);
  if (!Number.isFinite(start) || !Number.isFinite(close) || !Number.isFinite(draw)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "活动时间格式无效",
    });
  }
  if (!(start < close && close <= draw)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "活动时间须满足 startsAt < closesAt <= drawAt",
    });
  }
  const duration = close - start;
  if (duration < ONE_HOUR_MS || duration > THIRTY_DAYS_MS) {
    throw new AppError("VALIDATION_ERROR", {
      message: "活动持续时长须为 1 小时至 30 日之间",
      details: { minHours: 1, maxDays: 30 },
    });
  }
  const drawDelay = draw - close;
  if (drawDelay > TWENTY_FOUR_HOURS_MS) {
    throw new AppError("VALIDATION_ERROR", {
      message: "开奖时间须在截止后 24 小时内",
      details: { maxDrawDelayHours: 24 },
    });
  }
}

/**
 * 检查用户发起抽奖活动的准入资格（docs/18，X014）：
 * 普通会员：Lv.3+、注册满 30 天、已验邮、退出沙盒、无生效限制、最多同时 1 场未结活动。
 */
export async function checkHostEligibility(
  client: DbQueryable,
  userId: string,
  options: { official?: boolean; excludeGiveawayId?: string; now?: Date } = {},
): Promise<HostEligibilityResult> {
  const now = options.now ?? new Date();
  const userRes = await client.query<{
    role: string;
    status: string;
    verified_at: Date | null;
    sandbox_until: Date;
    created_at: Date;
    mfa_enabled: boolean;
    level: number | null;
  }>(
    `SELECT
       u."role",
       u."status",
       u."verified_at",
       u."sandbox_until",
       u."created_at",
       EXISTS (
         SELECT 1 FROM "mfa_factors" m
         WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
       ) AS mfa_enabled,
       ga."level"
     FROM "users" u
     LEFT JOIN "growth_accounts" ga ON ga."user_id" = u."id"
     WHERE u."id" = $1`,
    [userId],
  );
  const u = userRes.rows[0];
  if (!u) {
    return {
      eligible: false,
      missing: ["账号不存在"],
      level: 1,
      accountDays: 0,
      verifiedEmail: false,
      sandboxExited: false,
      hasRestriction: false,
      activeHostedCount: 0,
    };
  }

  const level = u.level ?? 1;
  const accountDays = Math.floor((now.getTime() - u.created_at.getTime()) / (24 * 60 * 60 * 1000));
  const verifiedEmail = u.verified_at !== null;
  const sandboxExited = u.sandbox_until.getTime() <= now.getTime();

  const restrictRes = await client.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "restrictions"
     WHERE "user_id" = $1
       AND "revoked_at" IS NULL
       AND "starts_at" <= $2
       AND ("ends_at" IS NULL OR "ends_at" > $2)`,
    [userId, now],
  );
  const hasRestriction = u.status !== "active" || Number(restrictRes.rows[0]?.cnt ?? 0) > 0;

  if (options.official) {
    const missing: string[] = [];
    if (u.role !== "admin" && u.role !== "owner") {
      missing.push("仅管理员或站点所有者可发起官方活动");
    }
    if (!u.mfa_enabled) {
      missing.push("官方活动发起人必须先启用二步验证");
    }
    if (hasRestriction) {
      missing.push("当前账号存在生效限制");
    }
    return {
      eligible: missing.length === 0,
      missing,
      level,
      accountDays,
      verifiedEmail,
      sandboxExited,
      hasRestriction,
      activeHostedCount: 0,
    };
  }

  const hostedParams: unknown[] = [userId, [...UNFINISHED_HOST_STATES]];
  let excludeClause = "";
  if (options.excludeGiveawayId) {
    hostedParams.push(options.excludeGiveawayId);
    excludeClause = ` AND "id" <> $${hostedParams.length}`;
  }
  const hostedRes = await client.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "giveaways"
     WHERE "owner_id" = $1
       AND "official" = false
       AND "state" = ANY($2::text[])${excludeClause}`,
    hostedParams,
  );
  const activeHostedCount = Number(hostedRes.rows[0]?.cnt ?? 0);

  const giveawayCfg = await getEffectiveRuntimeSection("giveaways");
  const minHostLevel = giveawayCfg.minHostLevel ?? 3;
  const minHostDays = giveawayCfg.minHostDays ?? 30;

  const missing: string[] = [];
  if (level < minHostLevel) {
    missing.push(`成长等级需达到 Lv.${minHostLevel}（当前 Lv.${level}）`);
  }
  if (accountDays < minHostDays) {
    missing.push(`注册需满 ${minHostDays} 日（当前已注册 ${Math.max(0, accountDays)} 日，还差 ${Math.max(1, minHostDays - accountDays)} 日）`);
  }
  if (!verifiedEmail) {
    missing.push("须完成邮箱验证");
  }
  if (!sandboxExited) {
    missing.push("须先退出新手沙盒期");
  }
  if (hasRestriction) {
    missing.push("存在生效中的账号限制或封禁");
  }
  if (activeHostedCount >= 1) {
    missing.push("同时最多只能发起 1 场未结束的会员活动");
  }

  return {
    eligible: missing.length === 0,
    missing,
    level,
    accountDays,
    verifiedEmail,
    sandboxExited,
    hasRestriction,
    activeHostedCount,
  };
}

function validateAndNormalizeFields(rawFields: unknown): ActivityFields {
  const fields = ActivityFieldsSchema.parse(rawFields);
  const entryPolicy = validateEntryPolicyStrict(fields.entryPolicy);
  validateGiveawaySchedule(fields.startsAt, fields.closesAt, fields.drawAt);
  return {
    ...fields,
    entryPolicy,
  };
}

function buildSnapshot(fields: ActivityFields, official: boolean): GiveawayRulesSnapshot {
  return {
    title: fields.title,
    description: fields.description,
    topicId: fields.topicId ?? null,
    official,
    startsAt: fields.startsAt,
    closesAt: fields.closesAt,
    drawAt: fields.drawAt,
    limit: fields.limit,
    minimum: fields.minimum,
    eligibility: fields.eligibility,
    prizes: fields.prizes,
    contact: fields.contact,
    rulesText: fields.rulesText,
    entryPolicy: fields.entryPolicy,
    timezone: getSiteTimezone(),
  };
}

/**
 * 创建活动草稿（M4-14 / M4-17，X014, R008–R011）。
 */
export async function createGiveawayDraft(params: {
  actor: AuthActor;
  fields: unknown;
  official?: boolean;
  requestId: string;
  now?: Date;
}): Promise<GiveawayDto> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const official = Boolean(params.official);
  const fields = validateAndNormalizeFields(params.fields);

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    // 强制校验抽奖功能开关（默认关闭 / 灾备对账冻结保护）
    await assertGiveawaysFeatureEnabled(client, {
      official,
      actionLabel: "发起活动",
    });

    // 校验动态活动名额与奖品上限
    const giveawayCfg = await getEffectiveRuntimeSection("giveaways");
    const maxEntriesLimit = giveawayCfg.maxEntries ?? 10_000;
    const maxUnitsLimit = giveawayCfg.maxUnits ?? 100;
    const totalPrizeUnits = fields.prizes.reduce((sum, p) => sum + p.quantity, 0);
    if (fields.limit > maxEntriesLimit) {
      throw new AppError("VALIDATION_ERROR", {
        message: `参与名额上限不能超过 ${maxEntriesLimit}`,
        details: { field: "limit", maxEntries: maxEntriesLimit },
      });
    }
    if (totalPrizeUnits > maxUnitsLimit) {
      throw new AppError("VALIDATION_ERROR", {
        message: `奖品总数量不能超过 ${maxUnitsLimit}`,
        details: { field: "prizes", maxUnits: maxUnitsLimit },
      });
    }

    // 锁顺序：若有主题先锁主题，再核用户与活动
    let topicRow: { id: string; author_id: string; status: string; locked: boolean } | null = null;
    if (fields.topicId) {
      const tRes = await client.query<{
        id: string;
        author_id: string;
        status: string;
        locked: boolean;
      }>(
        `SELECT "id"::text, "author_id"::text, "status", "locked"
         FROM "topics"
         WHERE "id" = $1
         FOR UPDATE`,
        [fields.topicId],
      );
      topicRow = tRes.rows[0] ?? null;
      if (!topicRow || topicRow.status !== "published" || topicRow.locked) {
        throw new AppError("VALIDATION_ERROR", {
          message: "关联主题不存在、未公开或已锁定，无法绑定抽奖活动",
          details: { field: "topicId" },
        });
      }
    }

    const hostCheck = await checkHostEligibility(client, params.actor.id, { official, now });
    if (!hostCheck.eligible) {
      throw new AppError(
        hostCheck.level < 3 && !official ? "LEVEL_REQUIRED" : "ENTRY_INELIGIBLE",
        {
          message: `不满足发起活动条件：${hostCheck.missing.join("；")}`,
          details: {
            missing: hostCheck.missing,
            level: hostCheck.level,
            accountDays: hostCheck.accountDays,
          },
        },
      );
    }

    // 关联主题归属校验
    if (topicRow && !official && topicRow.author_id !== params.actor.id) {
      throw new AppError("FORBIDDEN", {
        message: "普通会员仅可关联本人发布的主题发起抽奖",
      });
    }

    // 实物奖品仅官方且站点启用 features.physicalPrizes 时开放（docs/18）
    await assertPhysicalPrizesAllowed(client, fields.prizes, official);

    // 楼主参与开关严格校验（R008）
    if (fields.entryPolicy.allowOp) {
      if (!official) {
        throw new AppError("OP_NOT_ALLOWED", {
          message: "仅官方活动且楼主与主办人分离时才允许楼主参与抽奖",
        });
      }
      if (!topicRow) {
        throw new AppError("VALIDATION_ERROR", {
          message: "开启 allowOp 必须关联目标主题",
          details: { field: "topicId" },
        });
      }
      if (topicRow.author_id === params.actor.id) {
        throw new AppError("OP_NOT_ALLOWED", {
          message: "本人主办的活动禁止设置允许楼主参与（主办人不可参抽）",
        });
      }
    }

    // 若为评论模式且同主题已有活跃评论活动，提前给出明确业务错误（DB 部分唯一兜底，R011）
    if (topicRow && fields.entryPolicy.mode !== "button") {
      const conflictRes = await client.query<{ id: string }>(
        `SELECT "id"::text
         FROM "giveaways"
         WHERE "topic_id" = $1
           AND "entry_mode" IN ('comment', 'phrase', 'keyword')
           AND "state" = ANY($2::text[])
         LIMIT 1`,
        [topicRow.id, [...ACTIVE_GIVEAWAY_STATES]],
      );
      if (conflictRes.rows[0]) {
        throw new AppError("TOPIC_ACTIVITY_CONFLICT", {
          message: "该主题已绑定一场活跃的评论抽奖活动，同一主题同时仅允许 1 场",
          details: { existingGiveawayId: conflictRes.rows[0].id },
        });
      }
    }

    const snapshot = buildSnapshot(fields, official);
    const inserted = await client.query<{
      id: string;
      version: string;
      state: GiveawayState;
      rules_revision: string;
    }>(
      `INSERT INTO "giveaways"
         ("owner_id", "reviewer_id", "topic_id", "official", "entry_mode", "allow_op",
          "result_visibility", "title", "description", "starts_at", "closes_at", "draw_at",
          "rules_revision", "rules_snapshot", "max_entries", "minimum", "state",
          "created_at", "updated_at")
       VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, $12::jsonb, $13, $14, 'draft', $15, $15)
       RETURNING "id"::text, "version"::text, "state", "rules_revision"::text`,
      [
        params.actor.id,
        fields.topicId ?? null,
        official,
        fields.entryPolicy.mode,
        fields.entryPolicy.allowOp,
        fields.entryPolicy.resultVisibility,
        fields.title,
        fields.description,
        new Date(fields.startsAt),
        new Date(fields.closesAt),
        new Date(fields.drawAt),
        JSON.stringify(snapshot),
        fields.limit,
        fields.minimum,
        now,
      ],
    );

    const row = inserted.rows[0]!;
    const giveawayId = row.id;

    // 若为官方关联他人主题，预先创建一条 pending 授权请求记录（R009）
    if (official && topicRow && topicRow.author_id !== params.actor.id) {
      await client.query(
        `INSERT INTO "topic_permissions"
           ("giveaway_id", "topic_id", "author_id", "rules_revision", "decision", "created_at", "updated_at")
         VALUES ($1, $2, $3, 1, 'pending', $4, $4)
         ON CONFLICT ("giveaway_id", "rules_revision") DO NOTHING`,
        [giveawayId, topicRow.id, topicRow.author_id, now],
      );
      await client.query(
        `INSERT INTO "outbox"
           ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
         VALUES ($1, 'giveaway.topic_permission_requested', $2, 1, $3::jsonb, 'pending', 0, $4)`,
        [
          `giveaway.topic_permission_requested:${giveawayId}:r1`,
          giveawayId,
          JSON.stringify({
            giveawayId,
            topicId: topicRow.id,
            authorId: topicRow.author_id,
            rulesRevision: 1,
          }),
          now,
        ],
      );
      await enqueueDomainMailJob({
        client,
        userId: topicRow.author_id,
        template: "topic_permission",
        eventKey: `mail:topic_permission:${giveawayId}:r1`,
      });
    }

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'giveaway.draft.create', $2, '创建抽奖草稿', $3::jsonb, $4, 'ok')`,
      [
        params.actor.id,
        `giveaway:${giveawayId}`,
        JSON.stringify({
          official,
          entryMode: fields.entryPolicy.mode,
          topicId: fields.topicId ?? null,
          allowOp: fields.entryPolicy.allowOp,
        }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");

    return {
      id: giveawayId,
      state: row.state,
      title: fields.title,
      description: fields.description,
      official,
      topicId: fields.topicId ?? null,
      startsAt: fields.startsAt,
      closesAt: fields.closesAt,
      drawAt: fields.drawAt,
      rulesRevision: Number(row.rules_revision),
      entryCount: 0,
      limit: fields.limit,
      minimum: fields.minimum,
      entryPolicy: fields.entryPolicy,
      prizes: fields.prizes.map((p) => ({
        kind: p.kind,
        label: p.label,
        quantity: p.quantity,
        ...(p.description ? { description: p.description } : {}),
        ...(p.badgeSlug ? { badgeSlug: p.badgeSlug } : {}),
      })),
      version: Number(row.version),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 更新活动草稿（PATCH，需完整 fields + If-Match，修改后递增 rules_revision 使旧楼主授权失效）。
 */
export async function updateGiveawayDraft(params: {
  actor: AuthActor;
  giveawayId: string;
  fields: unknown;
  ifMatchHeader: string | null | undefined;
  requestId: string;
  now?: Date;
}): Promise<GiveawayDto> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const fields = validateAndNormalizeFields(params.fields);

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    // 锁顺序：主题（若传入）→ 活动
    let topicRow: { id: string; author_id: string; status: string; locked: boolean } | null = null;
    if (fields.topicId) {
      const tRes = await client.query<{
        id: string;
        author_id: string;
        status: string;
        locked: boolean;
      }>(
        `SELECT "id"::text, "author_id"::text, "status", "locked"
         FROM "topics"
         WHERE "id" = $1
         FOR UPDATE`,
        [fields.topicId],
      );
      topicRow = tRes.rows[0] ?? null;
      if (!topicRow || topicRow.status !== "published" || topicRow.locked) {
        throw new AppError("VALIDATION_ERROR", {
          message: "关联主题不存在、未公开或已锁定",
          details: { field: "topicId" },
        });
      }
    }

    const gaRes = await client.query<{
      id: string;
      owner_id: string;
      official: boolean;
      state: GiveawayState;
      version: string;
      rules_revision: string;
    }>(
      `SELECT "id"::text, "owner_id"::text, "official", "state", "version"::text, "rules_revision"::text
       FROM "giveaways"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.giveawayId],
    );
    const ga = gaRes.rows[0];
    if (!ga) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }
    if (ga.owner_id !== params.actor.id) {
      throw new AppError("FORBIDDEN", { message: "仅活动发起人可编辑草稿" });
    }
    if (ga.state !== "draft" && ga.state !== "rejected") {
      throw new AppError("VERSION_CONFLICT", {
        message: "仅草稿或被退回的活动可修改规则",
        details: { state: ga.state },
      });
    }

    assertIfMatch(params.ifMatchHeader, Number(ga.version));

    // 强制校验抽奖开关（默认关闭 / 灾备冻结）
    await assertGiveawaysFeatureEnabled(client, {
      official: ga.official,
      actionLabel: "编辑草稿",
    });

    const giveawayCfg = await getEffectiveRuntimeSection("giveaways");
    const maxEntriesLimit = giveawayCfg.maxEntries ?? 10_000;
    const maxUnitsLimit = giveawayCfg.maxUnits ?? 100;
    const totalPrizeUnits = fields.prizes.reduce((sum, p) => sum + p.quantity, 0);
    if (fields.limit > maxEntriesLimit) {
      throw new AppError("VALIDATION_ERROR", {
        message: `参与名额上限不能超过 ${maxEntriesLimit}`,
        details: { field: "limit", maxEntries: maxEntriesLimit },
      });
    }
    if (totalPrizeUnits > maxUnitsLimit) {
      throw new AppError("VALIDATION_ERROR", {
        message: `奖品总数量不能超过 ${maxUnitsLimit}`,
        details: { field: "prizes", maxUnits: maxUnitsLimit },
      });
    }

    if (topicRow && !ga.official && topicRow.author_id !== params.actor.id) {
      throw new AppError("FORBIDDEN", {
        message: "普通会员仅可关联本人发布的主题",
      });
    }

    await assertPhysicalPrizesAllowed(client, fields.prizes, ga.official);

    if (fields.entryPolicy.allowOp) {
      if (!ga.official || !topicRow || topicRow.author_id === params.actor.id) {
        throw new AppError("OP_NOT_ALLOWED", {
          message: "本人主办的活动或非官方活动禁止允许楼主参抽",
        });
      }
    }

    const nextRevision = Number(ga.rules_revision) + 1;
    const snapshot = buildSnapshot(fields, ga.official);

    const updated = await client.query<{ version: string }>(
      `UPDATE "giveaways"
       SET "topic_id" = $2,
           "entry_mode" = $3,
           "allow_op" = $4,
           "result_visibility" = $5,
           "title" = $6,
           "description" = $7,
           "starts_at" = $8,
           "closes_at" = $9,
           "draw_at" = $10,
           "rules_revision" = $11,
           "rules_snapshot" = $12::jsonb,
           "max_entries" = $13,
           "minimum" = $14,
           "version" = "version" + 1,
           "updated_at" = $15
       WHERE "id" = $1
       RETURNING "version"::text`,
      [
        ga.id,
        fields.topicId ?? null,
        fields.entryPolicy.mode,
        fields.entryPolicy.allowOp,
        fields.entryPolicy.resultVisibility,
        fields.title,
        fields.description,
        new Date(fields.startsAt),
        new Date(fields.closesAt),
        new Date(fields.drawAt),
        String(nextRevision),
        JSON.stringify(snapshot),
        fields.limit,
        fields.minimum,
        now,
      ],
    );

    // 若为官方关联他人主题，为新 rules_revision 创建新的 pending 授权请求（旧版本授权失效，R010）
    if (ga.official && topicRow && topicRow.author_id !== params.actor.id) {
      await client.query(
        `INSERT INTO "topic_permissions"
           ("giveaway_id", "topic_id", "author_id", "rules_revision", "decision", "created_at", "updated_at")
         VALUES ($1, $2, $3, $4, 'pending', $5, $5)
         ON CONFLICT ("giveaway_id", "rules_revision") DO NOTHING`,
        [ga.id, topicRow.id, topicRow.author_id, String(nextRevision), now],
      );
      await enqueueDomainMailJob({
        client,
        userId: topicRow.author_id,
        template: "topic_permission",
        eventKey: `mail:topic_permission:${ga.id}:r${nextRevision}`,
      });
    }

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'giveaway.draft.update', $2, '更新抽奖草稿规则', $3::jsonb, $4, 'ok')`,
      [
        params.actor.id,
        `giveaway:${ga.id}`,
        JSON.stringify({ rulesRevision: nextRevision, entryMode: fields.entryPolicy.mode }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");

    return {
      id: ga.id,
      state: ga.state,
      title: fields.title,
      description: fields.description,
      official: ga.official,
      topicId: fields.topicId ?? null,
      startsAt: fields.startsAt,
      closesAt: fields.closesAt,
      drawAt: fields.drawAt,
      rulesRevision: nextRevision,
      entryCount: 0,
      limit: fields.limit,
      minimum: fields.minimum,
      entryPolicy: fields.entryPolicy,
      prizes: fields.prizes.map((p) => ({
        kind: p.kind,
        label: p.label,
        quantity: p.quantity,
        ...(p.description ? { description: p.description } : {}),
        ...(p.badgeSlug ? { badgeSlug: p.badgeSlug } : {}),
      })),
      version: Number(updated.rows[0]!.version),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 提审活动（draft/rejected -> submitted）：
 * - 再次核验主办准入与 allowOp 约束（R008）
 * - 官方关联他人主题必须已取得当前 rules_revision 的楼主明确同意（R009–R010）
 * - 同主题活跃评论活动冲突返回 409 TOPIC_ACTIVITY_CONFLICT（R011）
 */
export async function submitGiveaway(params: {
  actor: AuthActor;
  giveawayId: string;
  ifMatchHeader: string | null | undefined;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; version: number; status: "submitted"; rulesRevision: number }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    // 先预读 topic_id 以便遵循 主题 → 活动 锁序
    const metaRes = await client.query<{ topic_id: string | null }>(
      `SELECT "topic_id"::text FROM "giveaways" WHERE "id" = $1`,
      [params.giveawayId],
    );
    if (!metaRes.rows[0]) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }
    let topicRow: { id: string; author_id: string; status: string; locked: boolean } | null = null;
    if (metaRes.rows[0].topic_id) {
      const tRes = await client.query<{
        id: string;
        author_id: string;
        status: string;
        locked: boolean;
      }>(
        `SELECT "id"::text, "author_id"::text, "status", "locked"
         FROM "topics"
         WHERE "id" = $1
         FOR UPDATE`,
        [metaRes.rows[0].topic_id],
      );
      topicRow = tRes.rows[0] ?? null;
    }

    const gaRes = await client.query<{
      id: string;
      owner_id: string;
      topic_id: string | null;
      official: boolean;
      entry_mode: EntryPolicy["mode"];
      allow_op: boolean;
      state: GiveawayState;
      version: string;
      rules_revision: string;
      rules_snapshot: unknown;
    }>(
      `SELECT
         "id"::text, "owner_id"::text, "topic_id"::text, "official",
         "entry_mode", "allow_op", "state", "version"::text, "rules_revision"::text, "rules_snapshot"
       FROM "giveaways"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.giveawayId],
    );
    const ga = gaRes.rows[0];
    if (!ga) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }
    if (ga.owner_id !== params.actor.id) {
      throw new AppError("FORBIDDEN", { message: "仅活动发起人可提交审核" });
    }
    if (ga.state !== "draft" && ga.state !== "rejected") {
      throw new AppError("VERSION_CONFLICT", {
        message: "当前状态不支持提交审核",
        details: { state: ga.state },
      });
    }
    assertIfMatch(params.ifMatchHeader, Number(ga.version));

    // 强制校验抽奖开关（默认关闭 / 灾备冻结）
    await assertGiveawaysFeatureEnabled(client, {
      official: ga.official,
      actionLabel: "提交审核",
    });

    const snap = parseRulesSnapshot(ga.rules_snapshot);
    await assertPhysicalPrizesAllowed(client, snap?.prizes ?? [], ga.official);

    const hostCheck = await checkHostEligibility(client, params.actor.id, {
      official: ga.official,
      excludeGiveawayId: ga.id,
      now,
    });
    if (!hostCheck.eligible) {
      throw new AppError(
        hostCheck.level < 3 && !ga.official ? "LEVEL_REQUIRED" : "ENTRY_INELIGIBLE",
        {
          message: `不满足提审条件：${hostCheck.missing.join("；")}`,
          details: { missing: hostCheck.missing },
        },
      );
    }

    if (ga.entry_mode !== "button" && (!topicRow || topicRow.status !== "published" || topicRow.locked)) {
      throw new AppError("VALIDATION_ERROR", {
        message: "评论类活动必须关联公开且未锁定的主题",
      });
    }

    if (ga.allow_op && (!ga.official || !topicRow || topicRow.author_id === ga.owner_id)) {
      throw new AppError("OP_NOT_ALLOWED", {
        message: "本人主办的活动禁止允许楼主参与",
      });
    }

    // 官方关联他人主题必须有当前 rules_revision 的楼主明确授权（R009–R010）
    const rulesRevision = Number(ga.rules_revision);
    if (ga.official && topicRow && topicRow.author_id !== ga.owner_id) {
      const permRes = await client.query<{ decision: string }>(
        `SELECT "decision"
         FROM "topic_permissions"
         WHERE "giveaway_id" = $1
           AND "topic_id" = $2
           AND "author_id" = $3
           AND "rules_revision" = $4`,
        [ga.id, topicRow.id, topicRow.author_id, String(rulesRevision)],
      );
      if (permRes.rows[0]?.decision !== "accepted") {
        throw new AppError("RULES_CHANGED", {
          message: "官方活动关联他人主题前，须先由楼主针对当前规则版本明确授权同意",
          details: { rulesRevision, decision: permRes.rows[0]?.decision ?? "none" },
        });
      }
    }

    let updated: { rows: Array<{ version: string }> };
    try {
      updated = await client.query<{ version: string }>(
        `UPDATE "giveaways"
         SET "state" = 'submitted',
             "version" = "version" + 1,
             "updated_at" = $2
         WHERE "id" = $1
         RETURNING "version"::text`,
        [ga.id, now],
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError("TOPIC_ACTIVITY_CONFLICT", {
          message: "该主题已绑定其他活跃的评论抽奖活动",
        });
      }
      throw err;
    }

    const nextVersion = Number(updated.rows[0]!.version);

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'giveaway.submit', $2, '提交抽奖审核', $3::jsonb, $4, 'ok')`,
      [
        params.actor.id,
        `giveaway:${ga.id}`,
        JSON.stringify({ rulesRevision, entryMode: ga.entry_mode, topicId: ga.topic_id }),
        params.requestId,
      ],
    );

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'giveaway.submitted', $2, $3, $4::jsonb, 'pending', 0, $5)`,
      [
        `giveaway.submitted:${ga.id}:v${nextVersion}`,
        ga.id,
        String(nextVersion),
        JSON.stringify({ giveawayId: ga.id, ownerId: ga.owner_id, rulesRevision }),
        now,
      ],
    );

    await client.query("COMMIT");
    return {
      id: ga.id,
      version: nextVersion,
      status: "submitted",
      rulesRevision,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 楼主回应官方活动的主题关联授权请求（R009–R010）：
 * 必须按同一 rules_revision 授权，改版后旧授权自动失效。
 */
export async function respondTopicPermission(params: {
  actor: AuthActor;
  giveawayId: string;
  rulesRevision: number;
  accept: boolean;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; decision: "accepted" | "rejected"; rulesRevision: number }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const metaRes = await client.query<{ topic_id: string | null }>(
      `SELECT "topic_id"::text FROM "giveaways" WHERE "id" = $1`,
      [params.giveawayId],
    );
    const topicId = metaRes.rows[0]?.topic_id;
    if (!topicId) {
      throw new AppError("NOT_FOUND", { message: "未找到关联主题的活动" });
    }

    const topicRes = await client.query<{ id: string; author_id: string }>(
      `SELECT "id"::text, "author_id"::text FROM "topics" WHERE "id" = $1 FOR UPDATE`,
      [topicId],
    );
    const topic = topicRes.rows[0];
    if (!topic) {
      throw new AppError("NOT_FOUND", { message: "关联主题不存在" });
    }
    if (topic.author_id !== params.actor.id) {
      throw new AppError("FORBIDDEN", { message: "仅关联主题的楼主本人可回应授权请求" });
    }

    const gaRes = await client.query<{
      id: string;
      owner_id: string;
      rules_revision: string;
      state: GiveawayState;
    }>(
      `SELECT "id"::text, "owner_id"::text, "rules_revision"::text, "state"
       FROM "giveaways"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.giveawayId],
    );
    const ga = gaRes.rows[0];
    if (!ga) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }

    const currentRevision = Number(ga.rules_revision);
    if (params.rulesRevision !== currentRevision) {
      throw new AppError("RULES_CHANGED", {
        message: "活动规则已更新，请查看最新版本后再确认授权",
        details: { currentRevision, submittedRevision: params.rulesRevision },
      });
    }

    const decision = params.accept ? "accepted" : "rejected";
    const upserted = await client.query<{ id: string }>(
      `INSERT INTO "topic_permissions"
         ("giveaway_id", "topic_id", "author_id", "rules_revision", "decision", "responded_at", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, $6, $6)
       ON CONFLICT ("giveaway_id", "rules_revision")
       DO UPDATE SET
         "decision" = EXCLUDED."decision",
         "responded_at" = EXCLUDED."responded_at",
         "updated_at" = EXCLUDED."updated_at"
       RETURNING "id"::text`,
      [ga.id, topic.id, topic.author_id, String(currentRevision), decision, now],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'giveaway.topic_permission.respond', $2, $3, $4::jsonb, $5, 'ok')`,
      [
        params.actor.id,
        `giveaway:${ga.id}`,
        params.accept ? "楼主同意关联主题" : "楼主拒绝关联主题",
        JSON.stringify({ topicId: topic.id, rulesRevision: currentRevision, decision }),
        params.requestId,
      ],
    );

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'giveaway.topic_permission_responded', $2, $3, $4::jsonb, 'pending', 0, $5)`,
      [
        `giveaway.topic_permission_responded:${ga.id}:r${currentRevision}:${decision}`,
        ga.id,
        String(currentRevision),
        JSON.stringify({ giveawayId: ga.id, topicId: topic.id, decision, rulesRevision: currentRevision }),
        now,
      ],
    );

    await client.query("COMMIT");
    return {
      id: upserted.rows[0]!.id,
      decision,
      rulesRevision: currentRevision,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 公开活动列表（严禁返回密文、兑换码、内部库存或私有票号）。
 */
export async function listPublicGiveaways(params: {
  state?: GiveawayState;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: GiveawayDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  const db = getAppPool();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  const publicStates: GiveawayState[] = ["scheduled", "open", "paused", "frozen", "drawn", "fulfilling", "closed"];
  const targetStates = params.state && publicStates.includes(params.state) ? [params.state] : publicStates;

  const countRes = await db.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "giveaways" g
     LEFT JOIN "topics" t ON t."id" = g."topic_id"
     WHERE g."state" = ANY($1::text[])
       AND (g."topic_id" IS NULL OR t."status" = 'published')`,
    [targetStates],
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const res = await db.query<{
    id: string;
    state: GiveawayState;
    title: string;
    description: string;
    official: boolean;
    topic_id: string | null;
    starts_at: Date;
    closes_at: Date;
    draw_at: Date;
    rules_revision: string;
    rules_snapshot: unknown;
    max_entries: number;
    minimum: number;
    version: string;
    entry_count: string;
  }>(
    `SELECT
       g."id"::text,
       g."state",
       g."title",
       g."description",
       g."official",
       g."topic_id"::text,
       g."starts_at",
       g."closes_at",
       g."draw_at",
       g."rules_revision"::text,
       g."rules_snapshot",
       g."max_entries",
       g."minimum",
       g."version"::text,
       (
         SELECT count(*)::text
         FROM "giveaway_entries" ge
         WHERE ge."giveaway_id" = g."id" AND ge."state" = 'entered' AND ge."eligible" = true
       ) AS entry_count
     FROM "giveaways" g
     LEFT JOIN "topics" t ON t."id" = g."topic_id"
     WHERE g."state" = ANY($1::text[])
       AND (g."topic_id" IS NULL OR t."status" = 'published')
     ORDER BY
       CASE g."state"
         WHEN 'open' THEN 1
         WHEN 'scheduled' THEN 2
         WHEN 'frozen' THEN 3
         WHEN 'paused' THEN 4
         WHEN 'drawn' THEN 5
         WHEN 'fulfilling' THEN 6
         ELSE 7
       END ASC,
       g."closes_at" ASC,
       g."id" DESC
     LIMIT $2 OFFSET $3`,
    [targetStates, pageSize, offset],
  );

  const items: GiveawayDto[] = res.rows.map((r) => {
    const snap = parseRulesSnapshot(r.rules_snapshot);
    return {
      id: r.id,
      state: r.state,
      title: r.title,
      description: r.description.slice(0, 300),
      official: r.official,
      topicId: r.topic_id,
      startsAt: r.starts_at.toISOString(),
      closesAt: r.closes_at.toISOString(),
      drawAt: r.draw_at.toISOString(),
      rulesRevision: Number(r.rules_revision),
      entryCount: Number(r.entry_count),
      limit: r.max_entries,
      minimum: r.minimum,
      ...(snap?.entryPolicy ? { entryPolicy: snap.entryPolicy } : {}),
      ...(snap?.prizes
        ? {
            prizes: snap.prizes.map((p) => ({
              kind: p.kind,
              label: p.label,
              quantity: p.quantity,
              ...(p.description ? { description: p.description } : {}),
              ...(p.badgeSlug ? { badgeSlug: p.badgeSlug } : {}),
            })),
          }
        : {}),
      version: Number(r.version),
    };
  });

  return {
    items,
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}

/**
 * 公开活动详情（跟随关联主题可见性；草稿/审核中仅主办人/楼主/管理员可见）。
 */
export async function getPublicGiveawayDetail(params: {
  giveawayId: string;
  viewer?: AuthActor | null;
  appUrl?: string;
}): Promise<PublicGiveawayDetail> {
  const db = getAppPool();
  const res = await db.query<{
    id: string;
    owner_id: string;
    owner_username: string;
    owner_display_name: string;
    topic_id: string | null;
    topic_title: string | null;
    topic_author_id: string | null;
    topic_status: string | null;
    topic_category_slug: string | null;
    official: boolean;
    entry_mode: EntryPolicy["mode"];
    allow_op: boolean;
    result_visibility: "masked" | "public_floor";
    title: string;
    description: string;
    starts_at: Date;
    closes_at: Date;
    draw_at: Date;
    rules_revision: string;
    rules_snapshot: unknown;
    max_entries: number;
    minimum: number;
    state: GiveawayState;
    version: string;
    entry_count: string;
  }>(
    `SELECT
       g."id"::text,
       g."owner_id"::text,
       u."username" AS owner_username,
       u."display_name" AS owner_display_name,
       g."topic_id"::text,
       t."title" AS topic_title,
       t."author_id"::text AS topic_author_id,
       t."status" AS topic_status,
       c."slug" AS topic_category_slug,
       g."official",
       g."entry_mode",
       g."allow_op",
       g."result_visibility",
       g."title",
       g."description",
       g."starts_at",
       g."closes_at",
       g."draw_at",
       g."rules_revision"::text,
       g."rules_snapshot",
       g."max_entries",
       g."minimum",
       g."state",
       g."version"::text,
       (
         SELECT count(*)::text
         FROM "giveaway_entries" ge
         WHERE ge."giveaway_id" = g."id" AND ge."state" = 'entered' AND ge."eligible" = true
       ) AS entry_count
     FROM "giveaways" g
     INNER JOIN "users" u ON u."id" = g."owner_id"
     LEFT JOIN "topics" t ON t."id" = g."topic_id"
     LEFT JOIN "categories" c ON c."id" = t."category_id"
     WHERE g."id" = $1`,
    [params.giveawayId],
  );
  const r = res.rows[0];
  if (!r) {
    throw new AppError("NOT_FOUND", { message: "活动不存在" });
  }

  const viewerId = params.viewer?.id ?? null;
  const isOwner = viewerId === r.owner_id;
  const isTopicAuthor = Boolean(r.topic_author_id && viewerId === r.topic_author_id);
  const isAdmin = params.viewer?.role === "admin" || params.viewer?.role === "owner";

  // 私有状态可见性控制
  const privateStates: GiveawayState[] = ["draft", "submitted", "rejected", "cancelled"];
  if (privateStates.includes(r.state) && !isOwner && !isTopicAuthor && !isAdmin) {
    throw new AppError("NOT_FOUND", { message: "活动不存在或尚未公开" });
  }
  if (r.topic_id && r.topic_status && r.topic_status !== "published" && !isOwner && !isTopicAuthor && !isAdmin) {
    throw new AppError("NOT_FOUND", { message: "关联主题不可见，活动暂不可访问" });
  }

  const snap = parseRulesSnapshot(r.rules_snapshot);
  const entryPolicy: EntryPolicy =
    snap?.entryPolicy ?? {
      mode: "button",
      allowOp: r.allow_op,
      resultVisibility: r.result_visibility,
    };
  const rulesText = snap?.rulesText ?? "";
  const renderedRules = await renderMarkdown(rulesText, {
    appUrl: params.appUrl,
    isPreview: true,
  });

  const rulesRevision = Number(r.rules_revision);
  let permDecision: "none" | "pending" | "accepted" | "rejected" = "none";
  const permRequired = Boolean(r.official && r.topic_id && r.topic_author_id && r.topic_author_id !== r.owner_id);
  if (permRequired) {
    const pRes = await db.query<{ decision: string }>(
      `SELECT "decision" FROM "topic_permissions" WHERE "giveaway_id" = $1 AND "rules_revision" = $2`,
      [r.id, String(rulesRevision)],
    );
    const dec = pRes.rows[0]?.decision;
    if (dec === "pending" || dec === "accepted" || dec === "rejected") {
      permDecision = dec;
    }
  }

  return {
    id: r.id,
    state: r.state,
    title: r.title,
    description: r.description,
    official: r.official,
    topicId: r.topic_id,
    startsAt: r.starts_at.toISOString(),
    closesAt: r.closes_at.toISOString(),
    drawAt: r.draw_at.toISOString(),
    rulesRevision,
    entryCount: Number(r.entry_count),
    limit: r.max_entries,
    minimum: r.minimum,
    entryPolicy,
    prizes: (snap?.prizes ?? []).map((p) => ({
      kind: p.kind,
      label: p.label,
      quantity: p.quantity,
      ...(p.description ? { description: p.description } : {}),
      ...(p.badgeSlug ? { badgeSlug: p.badgeSlug } : {}),
    })),
    version: Number(r.version),
    rulesText,
    rulesHtml: renderedRules.html,
    contact: snap?.contact ?? "",
    eligibility: snap?.eligibility ?? { minLevel: 1, minAccountDays: 0 },
    timezone: snap?.timezone ?? getSiteTimezone(),
    organizer: {
      id: r.owner_id,
      username: r.owner_username,
      displayName: r.owner_display_name,
    },
    topic: r.topic_id && r.topic_title && r.topic_author_id && r.topic_category_slug && r.topic_status
      ? {
          id: r.topic_id,
          title: r.topic_title,
          authorId: r.topic_author_id,
          categorySlug: r.topic_category_slug,
          status: r.topic_status,
        }
      : null,
    topicPermission: {
      required: permRequired,
      decision: permDecision,
      rulesRevision,
    },
    policyPreviews: buildEntryPolicyPreviews(entryPolicy),
    allowOp: r.allow_op,
    resultVisibility: r.result_visibility,
  };
}

/**
 * 查询某主题当前活跃的抽奖活动摘要（供主题详情页 GiveawayEntryCard 使用）。
 */
export async function getActiveTopicGiveaway(
  topicId: string,
  client?: DbQueryable,
): Promise<GiveawayDto | null> {
  const db = client ?? getAppPool();
  const res = await db.query<{
    id: string;
    state: GiveawayState;
    title: string;
    description: string;
    official: boolean;
    topic_id: string | null;
    starts_at: Date;
    closes_at: Date;
    draw_at: Date;
    rules_revision: string;
    rules_snapshot: unknown;
    max_entries: number;
    minimum: number;
    version: string;
    entry_count: string;
  }>(
    `SELECT
       g."id"::text,
       g."state",
       g."title",
       g."description",
       g."official",
       g."topic_id"::text,
       g."starts_at",
       g."closes_at",
       g."draw_at",
       g."rules_revision"::text,
       g."rules_snapshot",
       g."max_entries",
       g."minimum",
       g."version"::text,
       (
         SELECT count(*)::text
         FROM "giveaway_entries" ge
         WHERE ge."giveaway_id" = g."id" AND ge."state" = 'entered' AND ge."eligible" = true
       ) AS entry_count
     FROM "giveaways" g
     WHERE g."topic_id" = $1
       AND g."state" = ANY($2::text[])
     ORDER BY g."id" DESC
     LIMIT 1`,
    [topicId, ["scheduled", "open", "paused", "frozen", "drawn", "fulfilling"]],
  );
  const r = res.rows[0];
  if (!r) return null;
  const snap = parseRulesSnapshot(r.rules_snapshot);
  return {
    id: r.id,
    state: r.state,
    title: r.title,
    description: r.description.slice(0, 300),
    official: r.official,
    topicId: r.topic_id,
    startsAt: r.starts_at.toISOString(),
    closesAt: r.closes_at.toISOString(),
    drawAt: r.draw_at.toISOString(),
    rulesRevision: Number(r.rules_revision),
    entryCount: Number(r.entry_count),
    limit: r.max_entries,
    minimum: r.minimum,
    ...(snap?.entryPolicy ? { entryPolicy: snap.entryPolicy } : {}),
    ...(snap?.prizes
      ? {
          prizes: snap.prizes.map((p) => ({
            kind: p.kind,
            label: p.label,
            quantity: p.quantity,
            ...(p.description ? { description: p.description } : {}),
            ...(p.badgeSlug ? { badgeSlug: p.badgeSlug } : {}),
          })),
        }
      : {}),
    version: Number(r.version),
  };
}
