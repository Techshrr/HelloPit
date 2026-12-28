import type { Pool, PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { writeAdminAudit } from "@/modules/admin/guard";
import { getDefaultSection } from "@/modules/site/defaults";

export interface ReconciliationIssue {
  domain: "wallet" | "growth" | "checkin" | "giveaway" | "recovery";
  code: string;
  severity: "warning" | "critical";
  target: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ReconcileReport {
  checkedAt: string;
  ok: boolean;
  frozenTriggered: boolean;
  frozenGiveaways: boolean;
  frozenCheckins: boolean;
  walletChecks: {
    unbalancedTransfers: number;
    mismatchedWallets: number;
    negativeBalances: number;
  };
  growthChecks: {
    accountsChecked: number;
    xpMismatches: number;
    levelMismatches: number;
  };
  checkinChecks: {
    usersChecked: number;
    duplicateRows: number;
    actualTotalMismatches: number;
  };
  giveawayChecks: {
    mismatchedUnitTotals: number;
    duplicateActiveAwardUnits: number;
    duplicateCommittedDraws: number;
    latestAwardDeliveredAt: string | null;
    latestDrawnAt: string | null;
  };
  recoveryCheck: {
    snapshotAt: string | null;
    externalIssuedAt: string | null;
    snapshotOlderThanExternal: boolean;
  };
  issues: ReconciliationIssue[];
}

export interface RunReconciliationOptions {
  pool?: Pool;
  autoFreeze?: boolean;
  freezeCheckinsOnError?: boolean;
  snapshotAtIso?: string;
  externalIssuedAtIso?: string;
  actorId?: string | null;
  requestId?: string;
  scopeUserIds?: string[];
  scopeGiveawayIds?: string[];
}

function resolveExpectedLevel(
  xp: bigint,
  rules: Array<{ level: number; minXp: bigint }>,
): number {
  let matched = 1;
  for (const rule of rules) {
    if (xp >= rule.minXp && rule.level >= matched) {
      matched = rule.level;
    }
  }
  return matched;
}

async function setFeatureFlagsFrozen(
  db: Pick<Pool | PoolClient, "query">,
  flags: { giveaways?: boolean; checkin?: boolean },
  actorId: string | null,
): Promise<void> {
  const existing = await db.query<{ id: string; value: unknown; revision: string }>(
    `SELECT "id"::text, "value", "revision"::text
     FROM "settings"
     WHERE "config_key" = 'features' AND "state" = 'published'
     LIMIT 1`,
  );

  const defaultFeatures = { ...getDefaultSection("features") } as Record<string, unknown>;
  const currentRow = existing.rows[0];
  const merged: Record<string, unknown> =
    currentRow && currentRow.value && typeof currentRow.value === "object" && !Array.isArray(currentRow.value)
      ? { ...defaultFeatures, ...(currentRow.value as Record<string, unknown>) }
      : defaultFeatures;

  if (flags.giveaways !== undefined) merged.giveaways = flags.giveaways;
  if (flags.checkin !== undefined) merged.checkin = flags.checkin;

  if (currentRow) {
    await db.query(
      `UPDATE "settings"
       SET "value" = $2::jsonb, "editor_id" = $3, "updated_at" = now()
       WHERE "id" = $1`,
      [currentRow.id, JSON.stringify(merged), actorId],
    );
  } else {
    const revRes = await db.query<{ next_rev: string }>(
      `SELECT (COALESCE(max("revision"), 0) + 1)::text AS next_rev
       FROM "settings" WHERE "config_key" = 'features'`,
    );
    const nextRev = revRes.rows[0]?.next_rev ?? "1";
    await db.query(
      `INSERT INTO "settings" ("config_key", "value", "state", "editor_id", "revision")
       VALUES ('features', $1::jsonb, 'published', $2, $3)`,
      [JSON.stringify(merged), actorId, nextRev],
    );
  }
}

/**
 * 灾备与账本全量核验（M7-05, Q068, X037）：
 * 1. 双分录积分钱包借贷平衡与余额核验
 * 2. 成长 XP 账本汇总与等级规则一致性核验
 * 3. 签到连续性、实签总数与防重复核验
 * 4. 抽奖奖品库存守恒、防重复有效持有人、防同场多次 committed 抽取
 * 5. 发奖前快照恢复检测：外部发放时间晚于恢复点/库内时间时自动冻结发奖开关
 */
export async function runReconciliation(
  options: RunReconciliationOptions = {},
): Promise<ReconcileReport> {
  const pool = options.pool ?? getAppPool();
  const checkedAt = new Date().toISOString();
  const requestId = options.requestId ?? `reconcile_${Date.now()}`;
  const issues: ReconciliationIssue[] = [];

  // 1. 双分录积分钱包借贷平衡
  const unbalancedRes = await pool.query<{ transfer_id: string; net_delta: string }>(
    `SELECT "transfer_id"::text, SUM("delta")::text AS net_delta
     FROM "entries"
     GROUP BY "transfer_id"
     HAVING SUM("delta") <> 0`,
  );
  for (const row of unbalancedRes.rows) {
    issues.push({
      domain: "wallet",
      code: "WALLET_TRANSFER_UNBALANCED",
      severity: "critical",
      target: `transfer:${row.transfer_id}`,
      message: `双分录借贷不平衡，net_delta=${row.net_delta}`,
    });
  }

  const walletMismatchRes = await pool.query<{
    id: string;
    balance: string;
    entry_sum: string;
    frozen: string;
  }>(
    `SELECT
       w."id"::text,
       w."balance"::text,
       COALESCE(SUM(e."delta"), 0)::text AS entry_sum,
       w."frozen"::text
     FROM "wallets" w
     LEFT JOIN "entries" e ON e."wallet_id" = w."id"
     GROUP BY w."id", w."balance", w."frozen"
     HAVING w."balance" <> COALESCE(SUM(e."delta"), 0)`,
  );
  for (const row of walletMismatchRes.rows) {
    issues.push({
      domain: "wallet",
      code: "WALLET_BALANCE_MISMATCH",
      severity: "critical",
      target: `wallet:${row.id}`,
      message: `钱包余额与流水合计不一致: balance=${row.balance}, entries=${row.entry_sum}`,
    });
  }

  const negWalletRes = await pool.query<{ id: string; balance: string }>(
    `SELECT "id"::text, "balance"::text FROM "wallets" WHERE "balance" < 0 AND "kind" = 'user'`,
  );
  for (const row of negWalletRes.rows) {
    issues.push({
      domain: "wallet",
      code: "WALLET_NEGATIVE_BALANCE",
      severity: "critical",
      target: `wallet:${row.id}`,
      message: `用户积分钱包出现负余额: ${row.balance}`,
    });
  }

  // 2. 成长 XP 汇总与等级一致性
  const rulesRes = await pool.query<{ level: number; min_xp: string; revision: string }>(
    `SELECT "level", "min_xp"::text, "revision"::text
     FROM "level_rules"
     WHERE "revision" = (SELECT COALESCE(max("revision"), 1) FROM "level_rules")
     ORDER BY "level" ASC`,
  );
  const rules =
    rulesRes.rows.length > 0
      ? rulesRes.rows.map((r) => ({ level: r.level, minXp: BigInt(r.min_xp) }))
      : getDefaultSection("growth").levels.map((l) => ({
          level: l.level,
          minXp: BigInt(l.minXp),
        }));

  const userFilter =
    options.scopeUserIds && options.scopeUserIds.length > 0 ? options.scopeUserIds : null;

  const growthRes = userFilter
    ? await pool.query<{
        user_id: string;
        xp: string;
        level: number;
        ledger_xp: string;
      }>(
        `SELECT
           ga."user_id"::text,
           ga."xp"::text,
           ga."level",
           COALESCE(SUM(xe."delta"), 0)::text AS ledger_xp
         FROM "growth_accounts" ga
         LEFT JOIN "xp_entries" xe ON xe."user_id" = ga."user_id"
         WHERE ga."user_id" = ANY($1::bigint[])
         GROUP BY ga."user_id", ga."xp", ga."level"`,
        [userFilter],
      )
    : await pool.query<{
        user_id: string;
        xp: string;
        level: number;
        ledger_xp: string;
      }>(
        `SELECT
           ga."user_id"::text,
           ga."xp"::text,
           ga."level",
           COALESCE(SUM(xe."delta"), 0)::text AS ledger_xp
         FROM "growth_accounts" ga
         LEFT JOIN "xp_entries" xe ON xe."user_id" = ga."user_id"
         GROUP BY ga."user_id", ga."xp", ga."level"`,
      );

  let xpMismatches = 0;
  let levelMismatches = 0;
  for (const row of growthRes.rows) {
    const accountXp = BigInt(row.xp);
    const ledgerXp = BigInt(row.ledger_xp);
    if (accountXp !== ledgerXp) {
      xpMismatches += 1;
      issues.push({
        domain: "growth",
        code: "XP_LEDGER_MISMATCH",
        severity: "critical",
        target: `user:${row.user_id}`,
        message: `成长 XP 投影与流水不符: account=${row.xp}, ledger=${row.ledger_xp}`,
      });
    }
    const effectiveXp = ledgerXp < 0n ? 0n : ledgerXp;
    const expectedLevel = resolveExpectedLevel(effectiveXp, rules);
    if (row.level !== expectedLevel) {
      levelMismatches += 1;
      issues.push({
        domain: "growth",
        code: "LEVEL_MISMATCH",
        severity: "warning",
        target: `user:${row.user_id}`,
        message: `等级投影与阈值表不符: actual=${row.level}, expected=${expectedLevel}`,
      });
    }
  }

  // 3. 签到防重与实签总数一致性
  const dupCheckinRes = await pool.query<{ user_id: string; day: string; cnt: string }>(
    `SELECT "user_id"::text, "day"::text, count(*)::text AS cnt
     FROM "checkins"
     GROUP BY "user_id", "day"
     HAVING count(*) > 1`,
  );
  for (const row of dupCheckinRes.rows) {
    issues.push({
      domain: "checkin",
      code: "CHECKIN_DUPLICATE_DAY",
      severity: "critical",
      target: `user:${row.user_id}:${row.day}`,
      message: `同一站点日存在 ${row.cnt} 条重复签到记录`,
    });
  }

  const checkinMismatchRes = userFilter
    ? await pool.query<{ user_id: string; actual_total: string; real_count: string }>(
        `SELECT
           ga."user_id"::text,
           ga."actual_total"::text,
           count(c."id") FILTER (WHERE c."kind" = 'actual')::text AS real_count
         FROM "growth_accounts" ga
         LEFT JOIN "checkins" c ON c."user_id" = ga."user_id"
         WHERE ga."user_id" = ANY($1::bigint[])
         GROUP BY ga."user_id", ga."actual_total"
         HAVING ga."actual_total" <> count(c."id") FILTER (WHERE c."kind" = 'actual')`,
        [userFilter],
      )
    : await pool.query<{ user_id: string; actual_total: string; real_count: string }>(
        `SELECT
           ga."user_id"::text,
           ga."actual_total"::text,
           count(c."id") FILTER (WHERE c."kind" = 'actual')::text AS real_count
         FROM "growth_accounts" ga
         LEFT JOIN "checkins" c ON c."user_id" = ga."user_id"
         GROUP BY ga."user_id", ga."actual_total"
         HAVING ga."actual_total" <> count(c."id") FILTER (WHERE c."kind" = 'actual')`,
      );
  for (const row of checkinMismatchRes.rows) {
    issues.push({
      domain: "checkin",
      code: "CHECKIN_ACTUAL_TOTAL_MISMATCH",
      severity: "critical",
      target: `user:${row.user_id}`,
      message: `累计实签数与真实签到行不一致: account=${row.actual_total}, actualRows=${row.real_count}`,
    });
  }

  // 4. 抽奖库存、防重复中奖与水位线核验
  const gaFilter =
    options.scopeGiveawayIds && options.scopeGiveawayIds.length > 0
      ? options.scopeGiveawayIds
      : null;

  const badUnitsRes = gaFilter
    ? await pool.query<{ giveaway_id: string; total_cnt: string; valid_cnt: string }>(
        `SELECT
           "giveaway_id"::text,
           count(*)::text AS total_cnt,
           count(*) FILTER (WHERE "state" IN ('stock','reserved','claimed','delivered','returned'))::text AS valid_cnt
         FROM "prize_units"
         WHERE "giveaway_id" = ANY($1::bigint[])
         GROUP BY "giveaway_id"
         HAVING count(*) <> count(*) FILTER (WHERE "state" IN ('stock','reserved','claimed','delivered','returned'))`,
        [gaFilter],
      )
    : await pool.query<{ giveaway_id: string; total_cnt: string; valid_cnt: string }>(
        `SELECT
           "giveaway_id"::text,
           count(*)::text AS total_cnt,
           count(*) FILTER (WHERE "state" IN ('stock','reserved','claimed','delivered','returned'))::text AS valid_cnt
         FROM "prize_units"
         GROUP BY "giveaway_id"
         HAVING count(*) <> count(*) FILTER (WHERE "state" IN ('stock','reserved','claimed','delivered','returned'))`,
      );
  for (const row of badUnitsRes.rows) {
    issues.push({
      domain: "giveaway",
      code: "PRIZE_UNIT_STATE_INVALID",
      severity: "critical",
      target: `giveaway:${row.giveaway_id}`,
      message: `奖品单位存在未知状态: total=${row.total_cnt}, valid=${row.valid_cnt}`,
    });
  }

  const dupAwardUnitsRes = await pool.query<{ unit_id: string; cnt: string }>(
    `SELECT "unit_id"::text, count(*)::text AS cnt
     FROM "awards"
     WHERE "status" IN ('offered', 'claimed', 'delivered')
     GROUP BY "unit_id"
     HAVING count(*) > 1`,
  );
  for (const row of dupAwardUnitsRes.rows) {
    issues.push({
      domain: "giveaway",
      code: "DUPLICATE_ACTIVE_AWARD_UNIT",
      severity: "critical",
      target: `prize_unit:${row.unit_id}`,
      message: `同一奖品单位存在 ${row.cnt} 个有效持有人`,
    });
  }

  const dupDrawRes = await pool.query<{ giveaway_id: string; cnt: string }>(
    `SELECT "giveaway_id"::text, count(*)::text AS cnt
     FROM "draws"
     WHERE "committed_at" IS NOT NULL
     GROUP BY "giveaway_id"
     HAVING count(*) > 1`,
  );
  for (const row of dupDrawRes.rows) {
    issues.push({
      domain: "giveaway",
      code: "DUPLICATE_COMMITTED_DRAW",
      severity: "critical",
      target: `giveaway:${row.giveaway_id}`,
      message: `同一场抽奖存在 ${row.cnt} 条已提交抽取记录`,
    });
  }

  const watermarkRes = await pool.query<{
    latest_delivered: Date | null;
    latest_drawn: Date | null;
  }>(
    `SELECT
       (SELECT max("delivered_at") FROM "awards") AS latest_delivered,
       (SELECT max("committed_at") FROM "draws") AS latest_drawn`,
  );
  const latestAwardDeliveredAt = watermarkRes.rows[0]?.latest_delivered
    ? new Date(watermarkRes.rows[0].latest_delivered).toISOString()
    : null;
  const latestDrawnAt = watermarkRes.rows[0]?.latest_drawn
    ? new Date(watermarkRes.rows[0].latest_drawn).toISOString()
    : null;

  // 5. 发奖前快照恢复检测（X037 / Q068）
  const snapshotAt = options.snapshotAtIso ?? latestAwardDeliveredAt ?? latestDrawnAt;
  const externalIssuedAt = options.externalIssuedAtIso ?? null;
  let snapshotOlderThanExternal = false;

  if (externalIssuedAt) {
    const extMs = Date.parse(externalIssuedAt);
    const snapMs = snapshotAt ? Date.parse(snapshotAt) : 0;
    if (Number.isFinite(extMs) && (!Number.isFinite(snapMs) || snapMs < extMs)) {
      snapshotOlderThanExternal = true;
      issues.push({
        domain: "recovery",
        code: "SNAPSHOT_OLDER_THAN_EXTERNAL_ISSUE",
        severity: "critical",
        target: "giveaways:global",
        message: "检测到恢复库存/快照时间早于外部已发奖记录，已要求冻结发奖并人工核对（禁止自动重抽）",
        details: {
          snapshotAt: snapshotAt ?? null,
          externalIssuedAt,
        },
      });
    }
  }

  const hasCritical = issues.some((i) => i.severity === "critical");
  let frozenTriggered = false;
  let frozenGiveaways = false;
  let frozenCheckins = false;

  if (hasCritical && options.autoFreeze !== false) {
    const shouldFreezeGiveaways = issues.some(
      (i) => i.domain === "giveaway" || i.domain === "recovery" || i.domain === "wallet",
    );
    const shouldFreezeCheckins = Boolean(
      options.freezeCheckinsOnError && issues.some((i) => i.domain === "checkin" || i.domain === "growth"),
    );

    if (shouldFreezeGiveaways || shouldFreezeCheckins) {
      await setFeatureFlagsFrozen(
        pool,
        {
          ...(shouldFreezeGiveaways ? { giveaways: false } : {}),
          ...(shouldFreezeCheckins ? { checkin: false } : {}),
        },
        options.actorId ?? null,
      );
      frozenTriggered = true;
      frozenGiveaways = shouldFreezeGiveaways;
      frozenCheckins = shouldFreezeCheckins;

      await writeAdminAudit(pool, {
        actorId: options.actorId ?? null,
        action: "reconcile.auto_freeze",
        target: "site:features",
        reason: snapshotOlderThanExternal
          ? "发奖前快照恢复时间早于外部发放时间，自动冻结发奖开关等待人工核对"
          : "对账发现关键账实不一致，自动冻结受影响开关",
        maskedDiff: {
          frozenGiveaways,
          frozenCheckins,
          issueCount: issues.length,
          issueCodes: Array.from(new Set(issues.map((i) => i.code))),
        },
        requestId,
        result: "error",
      });
    }
  }

  return {
    checkedAt,
    ok: !hasCritical && issues.length === 0,
    frozenTriggered,
    frozenGiveaways,
    frozenCheckins,
    walletChecks: {
      unbalancedTransfers: unbalancedRes.rows.length,
      mismatchedWallets: walletMismatchRes.rows.length,
      negativeBalances: negWalletRes.rows.length,
    },
    growthChecks: {
      accountsChecked: growthRes.rows.length,
      xpMismatches,
      levelMismatches,
    },
    checkinChecks: {
      usersChecked: growthRes.rows.length,
      duplicateRows: dupCheckinRes.rows.length,
      actualTotalMismatches: checkinMismatchRes.rows.length,
    },
    giveawayChecks: {
      mismatchedUnitTotals: badUnitsRes.rows.length,
      duplicateActiveAwardUnits: dupAwardUnitsRes.rows.length,
      duplicateCommittedDraws: dupDrawRes.rows.length,
      latestAwardDeliveredAt,
      latestDrawnAt,
    },
    recoveryCheck: {
      snapshotAt: snapshotAt ?? null,
      externalIssuedAt,
      snapshotOlderThanExternal,
    },
    issues,
  };
}
