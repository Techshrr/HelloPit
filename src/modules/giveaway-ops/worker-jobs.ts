import { getAppPool } from "@/db/client";
import { hashToken } from "@/lib/crypto";
import { getSiteContextFallback } from "@/modules/identity/http-helpers";
import { enqueueMailJob } from "@/modules/mail/queue";
import { isTemplateAllowedByPrefs } from "@/modules/mail/unsubscribe";
import { createOrRebuildCutoffSnapshot } from "./snapshot";
import { executeGiveawayDraw } from "./draw";
import {
  advanceExpiredAwardsAndWaitlist,
  purgeExpiredFulfilmentContacts,
} from "./fulfilment";

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

/**
 * 催领提醒（到期前 24 小时一次，X026）：
 * - 已领取/已交付/已过期绝不催领
 * - 停用可选邮件（preferences.allowed = false）仍写站内通知，且绝不投递邮件任务
 */
export async function sendClaimReminders(params: {
  now?: Date;
} = {}): Promise<{ sentInApp: number; queuedMail: number; skippedOptOut: number }> {
  const pool = getAppPool();
  const clockRes = await pool.query<{ db_now: Date }>(`SELECT now() AS db_now`);
  const dbNow = params.now ?? clockRes.rows[0]!.db_now;
  const horizon = new Date(dbNow.getTime() + TWENTY_FOUR_HOURS_MS);

  // 仅挑选 offered 且未到期且在 24h 窗口内的中奖记录
  const res = await pool.query<{
    award_id: string;
    giveaway_id: string;
    giveaway_title: string;
    unit_label: string;
    user_id: string;
    email: string;
    email_key: string;
    mail_prefs: unknown;
    expires_at: Date;
    round: number;
  }>(
    `SELECT
       a."id"::text AS award_id,
       a."giveaway_id"::text,
       g."title" AS giveaway_title,
       pu."label" AS unit_label,
       ge."user_id"::text,
       u."email",
       u."email_key",
       u."mail_prefs",
       a."expires_at",
       a."round"
     FROM "awards" a
     INNER JOIN "giveaways" g ON g."id" = a."giveaway_id"
     INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
     INNER JOIN "prize_units" pu ON pu."id" = a."unit_id"
     INNER JOIN "users" u ON u."id" = ge."user_id"
     WHERE a."status" = 'offered'
       AND a."expires_at" > $1
       AND a."expires_at" <= $2
       AND u."status" = 'active'`,
    [dbNow, horizon],
  );

  const siteCtx = getSiteContextFallback();
  let sentInApp = 0;
  let queuedMail = 0;
  let skippedOptOut = 0;

  for (const row of res.rows) {
    const eventKey = `award.claim_reminder:${row.award_id}`;
    const notifRes = await pool.query(
      `INSERT INTO "notifications"
         ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
       VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
       ON CONFLICT ("recipient_id", "event_key") DO NOTHING
       RETURNING "id"`,
      [
        row.user_id,
        eventKey,
        JSON.stringify({
          title: "奖品领取即将截止（不足 24 小时）",
          excerpt: `您在「${row.giveaway_title}」获得的「${row.unit_label}」将于 24 小时内过期，请尽快领取。`,
          link: `/me/giveaways/${row.giveaway_id}/claim`,
          giveawayId: row.giveaway_id,
          awardId: row.award_id,
          expiresAt: row.expires_at.toISOString(),
        }),
        dbNow,
      ],
    );
    if ((notifRes.rowCount ?? 0) === 0) {
      // 已发送过一次提醒，保持幂等
      continue;
    }
    sentInApp += 1;

    // 核查可选邮件偏好：优先遵循 users.mail_prefs（M2 邮件契约），并兼容 preferences 显式停用记录
    const mailPrefsObj =
      row.mail_prefs && typeof row.mail_prefs === "object" && !Array.isArray(row.mail_prefs)
        ? (row.mail_prefs as Record<string, unknown>)
        : null;
    let mailAllowed = isTemplateAllowedByPrefs("award_reminder", mailPrefsObj);

    if (mailAllowed) {
      const subjectHash = hashToken(`email:${row.email_key.toLowerCase()}`);
      const prefRes = await pool.query<{ allowed: boolean }>(
        `SELECT "allowed" FROM "preferences"
         WHERE "subject_hash" = $1
           AND "purpose" IN ('giveaway_reminders', 'optional_email', 'notifications_email')
         ORDER BY "changed_at" DESC
         LIMIT 1`,
        [subjectHash],
      );
      if (prefRes.rows[0]?.allowed === false) {
        mailAllowed = false;
      }
    }

    if (!mailAllowed) {
      skippedOptOut += 1;
      continue;
    }

    const enq = await enqueueMailJob(pool, {
      eventKey,
      template: "award_reminder",
      expiresAt: row.expires_at,
      nextAt: dbNow,
      payload: {
        userId: row.user_id,
        to: row.email,
        template: "award_reminder",
        variables: {
          id: row.giveaway_id,
          expiresAt: row.expires_at.toISOString(),
        },
        siteName: siteCtx.siteName,
        contactEmail: siteCtx.contactEmail,
        appUrl: siteCtx.appUrl,
        timezone: siteCtx.timezone,
      },
    });
    if (!enq.deduplicated) {
      queuedMail += 1;
    }
  }

  return { sentInApp, queuedMail, skippedOptOut };
}

export interface InventoryReconciliationItem {
  giveawayId: string;
  totalUnits: number;
  stock: number;
  reserved: number;
  claimed: number;
  delivered: number;
  returned: number;
  sumMatchesTotal: boolean;
  doubleActiveAwardUnits: number;
  ok: boolean;
  pausedOnError: boolean;
}

/**
 * 每日奖品库存对账（docs/18）：
 * 可用(stock) + 预留待领(reserved) + 已领待履约(claimed) + 已交付(delivered) + 已关闭未发(returned) === 总份数；
 * 过期和候补历史不重复计数；发现不一致时自动暂停活动并写审计。
 */
export async function reconcileGiveawayInventory(params: {
  giveawayId?: string;
  pauseOnMismatch?: boolean;
  now?: Date;
} = {}): Promise<InventoryReconciliationItem[]> {
  const pool = getAppPool();
  const clockRes = await pool.query<{ db_now: Date }>(`SELECT now() AS db_now`);
  const dbNow = params.now ?? clockRes.rows[0]!.db_now;

  const gaRes = params.giveawayId
    ? await pool.query<{ id: string; state: string }>(
        `SELECT "id"::text, "state" FROM "giveaways" WHERE "id" = $1`,
        [params.giveawayId],
      )
    : await pool.query<{ id: string; state: string }>(
        `SELECT "id"::text, "state" FROM "giveaways" WHERE "state" IN ('scheduled','open','paused','frozen','drawn','fulfilling','closed')`,
      );

  const results: InventoryReconciliationItem[] = [];
  for (const ga of gaRes.rows) {
    const unitRes = await pool.query<{ state: string; cnt: string }>(
      `SELECT "state", count(*)::text AS cnt
       FROM "prize_units"
       WHERE "giveaway_id" = $1
       GROUP BY "state"`,
      [ga.id],
    );
    const counts = { stock: 0, reserved: 0, claimed: 0, delivered: 0, returned: 0 };
    let totalUnits = 0;
    let unknownStateCount = 0;
    for (const r of unitRes.rows) {
      const cnt = Number(r.cnt);
      totalUnits += cnt;
      if (r.state in counts) {
        counts[r.state as keyof typeof counts] += cnt;
      } else {
        unknownStateCount += cnt;
      }
    }

    const activeDupRes = await pool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM (
         SELECT "unit_id" FROM "awards"
         WHERE "giveaway_id" = $1 AND "status" IN ('offered', 'claimed', 'delivered')
         GROUP BY "unit_id"
         HAVING count(*) > 1
       ) t`,
      [ga.id],
    );
    const doubleActiveAwardUnits = Number(activeDupRes.rows[0]?.cnt ?? 0);

    const sum = counts.stock + counts.reserved + counts.claimed + counts.delivered + counts.returned;
    const sumMatchesTotal = unknownStateCount === 0 && sum === totalUnits;
    const ok = sumMatchesTotal && doubleActiveAwardUnits === 0;

    let pausedOnError = false;
    if (!ok && params.pauseOnMismatch !== false && !["closed", "cancelled", "paused"].includes(ga.state)) {
      await pool.query(
        `UPDATE "giveaways"
         SET "state" = 'paused',
             "reason" = '每日库存对账发现不一致，已自动暂停',
             "version" = "version" + 1,
             "updated_at" = $2
         WHERE "id" = $1`,
        [ga.id, dbNow],
      );
      await pool.query(
        `INSERT INTO "audit"
           ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
         VALUES (NULL, 'giveaway.inventory.mismatch', $1, '库存对账不一致，已暂停活动', $2::jsonb, $3, 'error')`,
        [
          `giveaway:${ga.id}`,
          JSON.stringify({ totalUnits, sum, ...counts, doubleActiveAwardUnits }),
          `sys_reconcile_${ga.id}`,
        ],
      );
      pausedOnError = true;
    }

    results.push({
      giveawayId: ga.id,
      totalUnits,
      ...counts,
      sumMatchesTotal,
      doubleActiveAwardUnits,
      ok,
      pausedOnError,
    });
  }

  return results;
}

/**
 * 定时 worker 扫描入口（每分钟调用）：
 * 1. scheduled → open
 * 2. open → 截止快照（frozen 或因复核挂起转 paused）
 * 3. frozen 且已到 draw_at → 无偏开奖
 * 4. 到期未领奖项 → 递补
 * 5. 到期前 24h 催领提醒
 * 6. 结案无争议满 30 日清理实物地址
 */
export async function runGiveawayOpsTick(params: { now?: Date } = {}) {
  const pool = getAppPool();
  const clockRes = await pool.query<{ db_now: Date }>(`SELECT now() AS db_now`);
  const dbNow = params.now ?? clockRes.rows[0]!.db_now;

  // 1. scheduled -> open
  const opened = await pool.query(
    `UPDATE "giveaways"
     SET "state" = 'open', "version" = "version" + 1, "updated_at" = $1
     WHERE "state" = 'scheduled' AND "starts_at" <= $1 AND "closes_at" > $1`,
    [dbNow],
  );

  // 2. 到期 open -> 快照冻结
  const toFreeze = await pool.query<{ id: string }>(
    `SELECT "id"::text FROM "giveaways" WHERE "state" = 'open' AND "closes_at" <= $1`,
    [dbNow],
  );
  let frozenCount = 0;
  for (const row of toFreeze.rows) {
    try {
      await createOrRebuildCutoffSnapshot({ giveawayId: row.id, now: dbNow });
      frozenCount += 1;
    } catch {
      // 单场异常不阻断其他活动
    }
  }

  // 3. 到期 frozen -> 无偏开奖
  const toDraw = await pool.query<{ id: string }>(
    `SELECT "id"::text FROM "giveaways" WHERE "state" = 'frozen' AND "draw_at" <= $1`,
    [dbNow],
  );
  let drawnCount = 0;
  for (const row of toDraw.rows) {
    try {
      await executeGiveawayDraw({ giveawayId: row.id, now: dbNow });
      drawnCount += 1;
    } catch {
      // 挂起复核等情况不阻断其他活动
    }
  }

  // 4. 递补
  const waitlist = await advanceExpiredAwardsAndWaitlist({ now: dbNow });

  // 5. 催领提醒
  const reminders = await sendClaimReminders({ now: dbNow });

  // 6. 实物收件资料 30 日清理
  const purged = await purgeExpiredFulfilmentContacts({ now: dbNow });

  return {
    openedCount: opened.rowCount ?? 0,
    frozenCount,
    drawnCount,
    waitlist,
    reminders,
    purgedCount: purged.purgedCount,
  };
}
