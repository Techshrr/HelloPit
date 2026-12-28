import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { getEffectiveRuntimeSection } from "@/modules/community/runtime-settings";
import { parseRulesSnapshot } from "@/modules/giveaways/service";
import type { AuthActor } from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import {
  normalizeDigitalCode,
  sealGiveawayCode,
} from "./crypto-keys";

const MAX_STOCK_BATCH_SIZE = 100;

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}

export interface GiveawayStockSummary {
  totalUnits: number;
  requiredUnits: number;
  requiredCodeUnits: number;
  stockedCodeUnits: number;
  byState: {
    stock: number;
    reserved: number;
    claimed: number;
    delivered: number;
    returned: number;
  };
  byKind: {
    badge: number;
    code: number;
    physical: number;
  };
}

/**
 * 批量录入数字兑换码库存（M5-11）：
 * - 仅活动发起人本人可操作
 * - 仅 draft / rejected（审核前或退回后）状态可录入；审核通过后库存锁定
 * - 强制要求近期二步认证（recentlyElevated）
 * - 单批 1–100 项；独立 AAD giveaway_code:${giveawayId} AES-256-GCM 加密存 sealed_code
 * - digital_digest 全站 SHA-256 唯一去重；日志与审计零明文
 */
export async function addGiveawayStock(params: {
  actor: AuthActor;
  giveawayId: string;
  codes: readonly string[];
  requestId: string;
  now?: Date;
}): Promise<{ ok: true; added: number; summary: GiveawayStockSummary }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (!params.actor.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "录入数字兑换码库存需要完成近期身份再认证",
    });
  }
  if (!Array.isArray(params.codes) || params.codes.length === 0) {
    throw new AppError("VALIDATION_ERROR", {
      message: "兑换码列表不能为空",
    });
  }
  const giveawayCfg = await getEffectiveRuntimeSection("giveaways");
  const maxBatchSize = giveawayCfg.maxUnits ?? MAX_STOCK_BATCH_SIZE;
  if (params.codes.length > maxBatchSize) {
    throw new AppError("VALIDATION_ERROR", {
      message: `单批最多录入 ${maxBatchSize} 个兑换码`,
    });
  }

  // 规范化并校验批内重复
  const normalizedCodes = params.codes.map((c) => normalizeDigitalCode(c));
  const seenInBatch = new Set<string>();
  const sealedBatch = normalizedCodes.map((code) => {
    const sealed = sealGiveawayCode(params.giveawayId, code);
    if (seenInBatch.has(sealed.digest)) {
      throw new AppError("VALIDATION_ERROR", {
        message: "本批次内存在重复兑换码，请去重后重新提交",
      });
    }
    seenInBatch.add(sealed.digest);
    return sealed;
  });

  const now = params.now ?? new Date();
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const gaRes = await client.query<{
      id: string;
      owner_id: string;
      state: string;
      rules_snapshot: unknown;
    }>(
      `SELECT "id"::text, "owner_id"::text, "state", "rules_snapshot"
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
      throw new AppError("FORBIDDEN", { message: "仅活动发起人本人可录入兑换码库存" });
    }
    if (ga.state !== "draft" && ga.state !== "rejected") {
      throw new AppError("VERSION_CONFLICT", {
        message: "活动已提交或审核锁定，不可修改兑换码库存",
        details: { state: ga.state },
      });
    }

    const snap = parseRulesSnapshot(ga.rules_snapshot);
    const prizes = snap?.prizes ?? [];
    const codePrizes = prizes.filter((p) => p.kind === "code");
    const requiredCodeUnits = codePrizes.reduce((acc, p) => acc + p.quantity, 0);
    if (requiredCodeUnits <= 0) {
      throw new AppError("VALIDATION_ERROR", {
        message: "当前活动未配置数字兑换码奖品",
      });
    }

    // 构造按规则顺序的数字码奖品标签列表
    const codeSlots: Array<{ ordinal: number; label: string }> = [];
    let runningOrdinal = 1;
    for (const p of prizes) {
      for (let i = 0; i < p.quantity; i += 1) {
        if (p.kind === "code") {
          codeSlots.push({ ordinal: runningOrdinal, label: p.label });
        }
        runningOrdinal += 1;
      }
    }

    // 查当前已入库的数字码单位
    const existingRes = await client.query<{
      id: string;
      ordinal: number;
      sealed_code: string | null;
      digital_digest: string | null;
    }>(
      `SELECT "id"::text, "ordinal", "sealed_code", "digital_digest"
       FROM "prize_units"
       WHERE "giveaway_id" = $1 AND "kind" = 'code'
       ORDER BY "ordinal" ASC
       FOR UPDATE`,
      [ga.id],
    );
    const existingByOrdinal = new Map(existingRes.rows.map((r) => [r.ordinal, r]));
    const filledCount = existingRes.rows.filter((r) => r.sealed_code && r.digital_digest).length;

    if (filledCount + sealedBatch.length > requiredCodeUnits) {
      throw new AppError("VALIDATION_ERROR", {
        message: `兑换码数量超出活动所需上限（已录入 ${filledCount} / 需 ${requiredCodeUnits}）`,
        details: { filledCount, requiredCodeUnits, batchSize: sealedBatch.length },
      });
    }

    // 全站摘要预查重（避免抛出未包装的 23505，且不泄漏冲突归属）
    const digests = sealedBatch.map((s) => s.digest);
    const dupRes = await client.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM "prize_units"
       WHERE "digital_digest" = ANY($1::text[])`,
      [digests],
    );
    if (Number(dupRes.rows[0]?.cnt ?? 0) > 0) {
      throw new AppError("VERSION_CONFLICT", {
        message: "提交的兑换码中存在全站已使用或已入库的重复码，请核对后重试",
      });
    }

    // 按序填入空缺数字码槽位
    const openSlots = codeSlots.filter((slot) => {
      const ex = existingByOrdinal.get(slot.ordinal);
      return !ex || !ex.sealed_code || !ex.digital_digest;
    });

    try {
      for (let i = 0; i < sealedBatch.length; i += 1) {
        const slot = openSlots[i]!;
        const sealed = sealedBatch[i]!;
        const ex = existingByOrdinal.get(slot.ordinal);
        if (ex) {
          await client.query(
            `UPDATE "prize_units"
             SET "label" = $2,
                 "digital_digest" = $3,
                 "sealed_code" = $4,
                 "state" = 'stock',
                 "version" = "version" + 1,
                 "updated_at" = $5
             WHERE "id" = $1`,
            [ex.id, slot.label, sealed.digest, sealed.sealedCode, now],
          );
        } else {
          await client.query(
            `INSERT INTO "prize_units"
               ("giveaway_id", "ordinal", "kind", "label", "badge_id",
                "digital_digest", "sealed_code", "state", "created_at", "updated_at")
             VALUES ($1, $2, 'code', $3, NULL, $4, $5, 'stock', $6, $6)`,
            [ga.id, slot.ordinal, slot.label, sealed.digest, sealed.sealedCode, now],
          );
        }
      }
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError("VERSION_CONFLICT", {
          message: "提交的兑换码中存在全站重复码，请核对后重试",
        });
      }
      throw err;
    }

    // 审计日志严禁记录明文或密文
    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'giveaway.stock.add', $2, '批量录入加密数字兑换码库存', $3::jsonb, $4, 'ok')`,
      [
        params.actor.id,
        `giveaway:${ga.id}`,
        JSON.stringify({
          addedCount: sealedBatch.length,
          filledCount: filledCount + sealedBatch.length,
          requiredCodeUnits,
        }),
        params.requestId,
      ],
    );

    const summary = await getGiveawayStockSummary(client, ga.id);
    await client.query("COMMIT");

    return { ok: true, added: sealedBatch.length, summary };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 脱敏库存聚合汇总（读接口永不返回 sealed_code / 明文 / digital_digest）。
 */
export async function getGiveawayStockSummary(
  client: DbQueryable,
  giveawayId: string,
): Promise<GiveawayStockSummary> {
  const gaRes = await client.query<{ rules_snapshot: unknown }>(
    `SELECT "rules_snapshot" FROM "giveaways" WHERE "id" = $1`,
    [giveawayId],
  );
  const snap = parseRulesSnapshot(gaRes.rows[0]?.rules_snapshot);
  const prizes = snap?.prizes ?? [];
  const requiredUnits = prizes.reduce((acc, p) => acc + p.quantity, 0);
  const requiredCodeUnits = prizes
    .filter((p) => p.kind === "code")
    .reduce((acc, p) => acc + p.quantity, 0);

  const unitRes = await client.query<{
    kind: string;
    state: string;
    has_code: boolean;
    cnt: string;
  }>(
    `SELECT
       "kind",
       "state",
       ("sealed_code" IS NOT NULL AND "digital_digest" IS NOT NULL) AS has_code,
       count(*)::text AS cnt
     FROM "prize_units"
     WHERE "giveaway_id" = $1
     GROUP BY "kind", "state", ("sealed_code" IS NOT NULL AND "digital_digest" IS NOT NULL)`,
    [giveawayId],
  );

  const byState = { stock: 0, reserved: 0, claimed: 0, delivered: 0, returned: 0 };
  const byKind = { badge: 0, code: 0, physical: 0 };
  let totalUnits = 0;
  let stockedCodeUnits = 0;

  for (const row of unitRes.rows) {
    const cnt = Number(row.cnt);
    totalUnits += cnt;
    if (row.state in byState) {
      byState[row.state as keyof typeof byState] += cnt;
    }
    if (row.kind in byKind) {
      byKind[row.kind as keyof typeof byKind] += cnt;
    }
    if (row.kind === "code" && row.has_code) {
      stockedCodeUnits += cnt;
    }
  }

  return {
    totalUnits,
    requiredUnits,
    requiredCodeUnits,
    stockedCodeUnits,
    byState,
    byKind,
  };
}

/**
 * 审核通过时校验数字码库存完整性，并按规则快照补齐徽章与实物 prize_units。
 */
export async function lockAndVerifyPrizeUnitsOnApprove(
  client: DbQueryable,
  giveawayId: string,
  rulesSnapshot: unknown,
  now: Date,
): Promise<{ totalUnits: number; codeUnits: number }> {
  const snap = parseRulesSnapshot(rulesSnapshot);
  const prizes = snap?.prizes ?? [];
  if (prizes.length === 0) {
    throw new AppError("VALIDATION_ERROR", {
      message: "活动规则快照缺少奖品配置，无法通过审核",
    });
  }

  // 解析徽章 slug -> badge_id
  const badgeSlugs = [...new Set(prizes.filter((p) => p.kind === "badge" && p.badgeSlug).map((p) => p.badgeSlug!))];
  const badgeIdBySlug = new Map<string, string>();
  if (badgeSlugs.length > 0) {
    const bRes = await client.query<{ id: string; slug: string }>(
      `SELECT "id"::text, "slug" FROM "badges" WHERE "slug" = ANY($1::text[])`,
      [badgeSlugs],
    );
    for (const row of bRes.rows) {
      badgeIdBySlug.set(row.slug, row.id);
    }
    for (const slug of badgeSlugs) {
      if (!badgeIdBySlug.has(slug)) {
        throw new AppError("VALIDATION_ERROR", {
          message: `奖品配置的荣誉徽章不存在：${slug}`,
          details: { badgeSlug: slug },
        });
      }
    }
  }

  const existingRes = await client.query<{
    id: string;
    ordinal: number;
    kind: string;
    sealed_code: string | null;
    digital_digest: string | null;
  }>(
    `SELECT "id"::text, "ordinal", "kind", "sealed_code", "digital_digest"
     FROM "prize_units"
     WHERE "giveaway_id" = $1
     ORDER BY "ordinal" ASC
     FOR UPDATE`,
    [giveawayId],
  );
  const existingByOrdinal = new Map(existingRes.rows.map((r) => [r.ordinal, r]));

  let ordinal = 1;
  let codeUnits = 0;
  let stockedCodeUnits = 0;

  for (const p of prizes) {
    for (let i = 0; i < p.quantity; i += 1) {
      const ex = existingByOrdinal.get(ordinal);
      if (p.kind === "code") {
        codeUnits += 1;
        if (!ex || ex.kind !== "code" || !ex.sealed_code || !ex.digital_digest) {
          throw new AppError("VALIDATION_ERROR", {
            message: "数字兑换码库存不足或未加密入库，不能通过审核",
            details: { missingOrdinal: ordinal },
          });
        }
        stockedCodeUnits += 1;
      } else {
        const badgeId = p.kind === "badge" && p.badgeSlug ? (badgeIdBySlug.get(p.badgeSlug) ?? null) : null;
        if (ex) {
          await client.query(
            `UPDATE "prize_units"
             SET "kind" = $2,
                 "label" = $3,
                 "badge_id" = $4,
                 "state" = 'stock',
                 "updated_at" = $5
             WHERE "id" = $1`,
            [ex.id, p.kind, p.label, badgeId, now],
          );
        } else {
          await client.query(
            `INSERT INTO "prize_units"
               ("giveaway_id", "ordinal", "kind", "label", "badge_id",
                "digital_digest", "sealed_code", "state", "created_at", "updated_at")
             VALUES ($1, $2, $3, $4, $5, NULL, NULL, 'stock', $6, $6)`,
            [giveawayId, ordinal, p.kind, p.label, badgeId, now],
          );
        }
      }
      ordinal += 1;
    }
  }

  const totalUnits = ordinal - 1;
  // 若有超出规则总份数的残留库存，拒审避免库存口径混乱
  if (existingRes.rows.some((r) => r.ordinal > totalUnits)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "已录入库存份数超过当前规则快照总份数，请核对后重新提交",
    });
  }

  if (stockedCodeUnits < codeUnits) {
    throw new AppError("VALIDATION_ERROR", {
      message: `数字兑换码库存不足（已入库 ${stockedCodeUnits} / 需 ${codeUnits}），不能通过审核`,
    });
  }

  return { totalUnits, codeUnits };
}
