import crypto from "node:crypto";
import { getAppPool } from "@/db/client";
import { generateToken, hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { writeAdminAudit } from "@/modules/admin/guard";
import { enqueueMailJob } from "@/modules/mail";
import { createStorageAdapterFromEnv, type StorageAdapter } from "@/modules/media/storage";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";
import { deleteExportFile } from "./export";

export const DEFAULT_DELETION_GRACE_DAYS = 7;

/**
 * 生成确定性且不含明文 PII 的删除墓碑主体哈希（用于快照恢复后重放删除）。
 */
export function computeErasureSubjectHash(userId: string): string {
  return hashToken(`erasure_user:${userId}`);
}

/**
 * 发起 7 日冷静期注销申请：
 * - 校验近期认证、输入本人用户名、confirm=true
 * - 保护最后一位所有者（须先移交）
 * - 立即冻结业务会话与待发邮件投递
 * - 生成 7 日冷静期撤销凭据（auth_challenges kind='delete_cancel'）
 */
export async function requestAccountDeletion(params: {
  userId: string;
  usernameInput: string;
  confirm: true;
  recentlyElevated: boolean;
  requestId: string;
  graceDays?: number;
  appUrl?: string;
  now?: Date;
}): Promise<{ jobId: string; dueAt: string; cancelToken: string }> {
  if (!params.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "发起账号注销需要 5 分钟内完成身份再认证",
    });
  }
  if (!params.confirm) {
    throw new AppError("VALIDATION_ERROR", {
      message: "请勾选确认理解注销后果",
    });
  }

  const now = params.now ?? new Date();
  const siteService = new SiteSettingsService(new PgSiteRepository(getAppPool()));
  const [privacyCfg, siteCfg] = await Promise.all([
    siteService.getEffectiveSection("privacy").catch(() => null),
    siteService.getEffectiveSection("site").catch(() => null),
  ]);
  const graceDays =
    params.graceDays ??
    (privacyCfg?.values && typeof privacyCfg.values.deletionGraceDays === "number"
      ? privacyCfg.values.deletionGraceDays
      : DEFAULT_DELETION_GRACE_DAYS);
  const appUrl = params.appUrl?.trim() || process.env.APP_URL?.trim() || "http://127.0.0.1:3000";
  const siteName = siteCfg?.values.name ?? "OpenForum";
  const contactEmail = siteCfg?.values.contactEmail ?? "support@example.invalid";
  const timezone = siteCfg?.values.timezone ?? "Asia/Shanghai";

  const dueAt = new Date(now.getTime() + graceDays * 24 * 60 * 60 * 1000);
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    const userRes = await client.query<{
      id: string;
      username: string;
      email: string;
      role: string;
      status: string;
    }>(
      `SELECT "id"::text, "username", "email", "role", "status"
       FROM "users" WHERE "id" = $1 FOR UPDATE`,
      [params.userId],
    );
    const user = userRes.rows[0];
    if (!user || user.status === "erased") {
      throw new AppError("NOT_FOUND", { message: "账号不存在或已注销" });
    }
    if (user.username !== params.usernameInput.trim()) {
      throw new AppError("VALIDATION_ERROR", {
        message: "输入的用户名与当前账号不一致",
      });
    }
    if (user.role === "owner") {
      const ownerRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
         FROM "users"
         WHERE "role" = 'owner' AND "status" NOT IN ('banned', 'closing', 'erased')`,
      );
      if (Number(ownerRes.rows[0]?.cnt ?? "0") <= 1) {
        throw new AppError("FORBIDDEN", {
          message: "最后一位所有者必须先移交站点所有权后再注销",
        });
      }
    }

    // 冻结账号并递增 auth_epoch 使所有旧会话失效
    await client.query(
      `UPDATE "users"
       SET "status" = 'closing', "auth_epoch" = "auth_epoch" + 1, "updated_at" = $2
       WHERE "id" = $1`,
      [user.id, now],
    );

    // 立即撤销全部活跃会话
    await client.query(
      `UPDATE "user_sessions"
       SET "revoked_at" = $2, "updated_at" = $2
       WHERE "user_id" = $1 AND "revoked_at" IS NULL`,
      [user.id, now],
    );

    // 冻结并抑制待发邮件（基于 email_key 无法反推时匹配 recipient_hash 可由 mail consumer 的 USER_INACTIVE 自动拦截）
    // 创建 7 日冷静期注销作业
    const existingJob = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "privacy_jobs"
       WHERE "user_id" = $1 AND "kind" = 'delete' AND "status" IN ('queued', 'processing')
       LIMIT 1`,
      [user.id],
    );
    let jobId = existingJob.rows[0]?.id;
    if (!jobId) {
      const jobIns = await client.query<{ id: string }>(
        `INSERT INTO "privacy_jobs" ("user_id", "kind", "status", "due_at", "created_at", "updated_at")
         VALUES ($1, 'delete', 'queued', $2, $3, $3)
         RETURNING "id"::text`,
        [user.id, dueAt, now],
      );
      jobId = jobIns.rows[0]!.id;
    } else {
      await client.query(
        `UPDATE "privacy_jobs" SET "due_at" = $2, "updated_at" = $3 WHERE "id" = $1`,
        [jobId, dueAt, now],
      );
    }

    // 生成冷静期撤销令牌（7 日有效）
    const cancelToken = generateToken(32);
    const digest = hashToken(`delete_cancel:${cancelToken}`);
    await client.query(
      `INSERT INTO "auth_challenges" ("digest", "kind", "user_id", "expires_at")
       VALUES ($1, 'delete_cancel', $2, $3)`,
      [digest, user.id, dueAt],
    );

    // 事务内必投递 closure 邮件（含冷静期到期时间与撤销令牌），确保匿名撤销路径可达
    if (user.email && !user.email.toLowerCase().endsWith("@erased.invalid")) {
      await enqueueMailJob(client, {
        eventKey: `closure:${jobId}:${digest.slice(0, 16)}`,
        template: "closure",
        expiresAt: dueAt,
        payload: {
          to: user.email,
          template: "closure",
          siteName,
          contactEmail,
          appUrl,
          timezone,
          variables: {
            expiresAt: dueAt.toISOString(),
            token: cancelToken,
          },
        },
      });
    }

    await writeAdminAudit(client, {
      actorId: user.id,
      action: "privacy.delete.request",
      target: `privacy_job:${jobId}`,
      reason: `用户申请注销账号（${graceDays} 日冷静期）`,
      maskedDiff: { dueAt: dueAt.toISOString(), jobId },
      requestId: params.requestId,
      result: "ok",
    });

    await client.query("COMMIT");
    return {
      jobId,
      dueAt: dueAt.toISOString(),
      cancelToken,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 冷静期内撤销注销申请并恢复账号（须提供撤销凭据 + 原身份校验 proof）。
 */
export async function cancelAccountDeletion(params: {
  token: string;
  proof: string;
  requestId: string;
  now?: Date;
}): Promise<{ userId: string; status: "active" }> {
  const now = params.now ?? new Date();
  const digest = hashToken(`delete_cancel:${params.token.trim()}`);
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");
    const chRes = await client.query<{
      id: string;
      user_id: string | null;
      expires_at: Date;
      consumed_at: Date | null;
    }>(
      `SELECT "id"::text, "user_id"::text, "expires_at", "consumed_at"
       FROM "auth_challenges"
       WHERE "digest" = $1 AND "kind" = 'delete_cancel'
       LIMIT 1
       FOR UPDATE`,
      [digest],
    );
    const ch = chRes.rows[0];
    if (!ch || !ch.user_id || ch.consumed_at || ch.expires_at.getTime() <= now.getTime()) {
      throw new AppError("TOKEN_EXPIRED", {
        message: "撤销注销凭据无效或已超过冷静期",
      });
    }

    const userRes = await client.query<{
      id: string;
      username: string;
      email: string;
      status: string;
    }>(
      `SELECT "id"::text, "username", "email", "status"
       FROM "users" WHERE "id" = $1 FOR UPDATE`,
      [ch.user_id],
    );
    const user = userRes.rows[0];
    if (!user || user.status === "erased") {
      throw new AppError("TOKEN_EXPIRED", {
        message: "账号已完成注销，无法撤销",
      });
    }

    // proof 校验：支持传入原用户名、原邮箱（大小写不敏感）或原用户 ID
    const normalizedProof = params.proof.trim().toLowerCase();
    const matches =
      normalizedProof === user.username.toLowerCase() ||
      normalizedProof === user.email.toLowerCase() ||
      normalizedProof === user.id;
    if (!matches) {
      throw new AppError("FORBIDDEN", {
        message: "原身份验证信息不匹配",
      });
    }

    await client.query(
      `UPDATE "auth_challenges" SET "consumed_at" = $2, "updated_at" = $2 WHERE "id" = $1`,
      [ch.id, now],
    );
    await client.query(
      `UPDATE "users" SET "status" = 'active', "updated_at" = $2 WHERE "id" = $1`,
      [user.id, now],
    );
    await client.query(
      `UPDATE "privacy_jobs"
       SET "status" = 'cancelled', "updated_at" = $2
       WHERE "user_id" = $1 AND "kind" = 'delete' AND "status" IN ('queued', 'processing')`,
      [user.id, now],
    );

    await writeAdminAudit(client, {
      actorId: user.id,
      action: "privacy.delete.cancel",
      target: `user:${user.id}`,
      reason: "冷静期内验证撤销凭据并恢复账号",
      requestId: params.requestId,
      result: "ok",
    });

    await client.query("COMMIT");
    return { userId: user.id, status: "active" };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface ErasureExecutionResult {
  userId: string;
  subjectHash: string;
  steps: string[];
  alreadyErased: boolean;
}

/**
 * 幂等执行账号彻底擦除、匿名化、跳过抽奖候补（X036）、消除公开楼号（R034）、写删除墓碑（erasure_receipts）。
 * 可被到期定时作业及 `src/cli/replay-deletions.ts` 重复安全调用。
 */
export async function executeUserErasure(
  userId: string,
  options: {
    now?: Date;
    requestId?: string;
    storage?: StorageAdapter;
    forceReplay?: boolean;
  } = {},
): Promise<ErasureExecutionResult> {
  const now = options.now ?? new Date();
  const subjectHash = computeErasureSubjectHash(userId);
  const shortTag = subjectHash.slice(0, 10);
  const steps: string[] = [];
  const exportKeysToDelete: string[] = [];
  const assetKeysToDelete: string[] = [];

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const userRes = await client.query<{
      id: string;
      role: string;
      status: string;
    }>(
      `SELECT "id"::text, "role", "status" FROM "users" WHERE "id" = $1 FOR UPDATE`,
      [userId],
    );
    const user = userRes.rows[0];
    if (!user) {
      await client.query("COMMIT");
      return { userId, subjectHash, steps: ["user_not_found"], alreadyErased: true };
    }

    if (user.status === "erased" && !options.forceReplay) {
      await client.query("COMMIT");
      return { userId, subjectHash, steps: ["already_erased"], alreadyErased: true };
    }

    if (user.role === "owner" && !options.forceReplay) {
      const ownerRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
         FROM "users"
         WHERE "role" = 'owner' AND "status" NOT IN ('banned', 'closing', 'erased')`,
      );
      if (Number(ownerRes.rows[0]?.cnt ?? "0") <= 1) {
        throw new AppError("FORBIDDEN", {
          message: "最后一位所有者必须先移交后才能执行注销擦除",
        });
      }
    }

    // 1. 清除会话、第三方绑定、MFA、恢复码与验证挑战
    await client.query(
      `UPDATE "user_sessions" SET "revoked_at" = $2, "updated_at" = $2 WHERE "user_id" = $1 AND "revoked_at" IS NULL`,
      [userId, now],
    );
    await client.query(`DELETE FROM "identities" WHERE "user_id" = $1`, [userId]);
    await client.query(`DELETE FROM "mfa_factors" WHERE "user_id" = $1`, [userId]);
    await client.query(`DELETE FROM "recovery_codes" WHERE "user_id" = $1`, [userId]);
    await client.query(`DELETE FROM "auth_challenges" WHERE "user_id" = $1`, [userId]);
    steps.push("credentials_and_sessions_cleared");

    // 2. 清除草稿、关注、拉黑、收藏与通知
    await client.query(`DELETE FROM "drafts" WHERE "user_id" = $1`, [userId]);
    await client.query(`DELETE FROM "follows" WHERE "user_id" = $1`, [userId]);
    await client.query(`DELETE FROM "blocks" WHERE "user_id" = $1 OR "blocked_id" = $1`, [userId]);
    await client.query(`DELETE FROM "bookmarks" WHERE "user_id" = $1`, [userId]);
    await client.query(`DELETE FROM "notifications" WHERE "recipient_id" = $1`, [userId]);
    await client.query(`DELETE FROM "user_badges" WHERE "user_id" = $1`, [userId]);
    steps.push("private_records_cleared");

    // 3. 离任并撤销全部版主授权
    await client.query(
      `UPDATE "moderator_scopes"
       SET "state" = 'revoked', "public_note" = NULL, "updated_at" = $2
       WHERE "user_id" = $1 AND "state" IN ('invited', 'active', 'suspended')`,
      [userId, now],
    );
    steps.push("moderator_scopes_revoked");

    // 4. 去标识成长档案并立即退出榜单
    await client.query(
      `UPDATE "growth_accounts"
       SET "show_level" = false,
           "join_ranking" = false,
           "signature" = NULL,
           "pins" = '[]'::jsonb,
           "frame" = NULL,
           "updated_at" = $2
       WHERE "user_id" = $1`,
      [userId, now],
    );
    steps.push("growth_anonymized");

    // 5. 抽奖候补与待审意图（X036：注销正在候补的账户不再补位）
    await client.query(
      `UPDATE "entry_intents"
       SET "status" = 'withdrawn', "reason" = 'account_erased', "updated_at" = $2
       WHERE "user_id" = $1 AND "status" = 'pending'`,
      [userId, now],
    );
    await client.query(
      `UPDATE "giveaway_entries"
       SET "eligible" = false,
           "state" = CASE WHEN "state" IN ('entered', 'review', 'frozen', 'not_selected') THEN 'withdrawn' ELSE "state" END,
           "reason" = 'account_erased',
           "updated_at" = $2
       WHERE "user_id" = $1`,
      [userId, now],
    );
    // 清理未领取奖品的待领状态，防止继续向已注销用户催领
    await client.query(
      `UPDATE "awards" a
       SET "status" = 'declined', "updated_at" = $2
       FROM "giveaway_entries" ge
       WHERE ge."id" = a."entry_id" AND ge."user_id" = $1 AND a."status" = 'offered'`,
      [userId, now],
    );
    steps.push("giveaway_waitlist_skipped");

    // 6. 匿名化个人资料，彻底断开邮箱/用户名/头像/密码（公开楼号查询自动隐藏原楼并显示已注销，R034）
    await client.query(
      `UPDATE "users"
       SET "username" = $2,
           "email" = $3,
           "email_key" = $4,
           "password_hash" = NULL,
           "display_name" = '已注销用户',
           "bio" = NULL,
           "avatar_id" = NULL,
           "role" = 'user',
           "status" = 'erased',
           "mail_prefs" = '{}'::jsonb,
           "auth_epoch" = "auth_epoch" + 1,
           "deleted_at" = $5,
           "updated_at" = $5
       WHERE "id" = $1`,
      [
        userId,
        `erased_${shortTag}`,
        `erased_${shortTag}@erased.invalid`,
        `erased_${subjectHash}`,
        now,
      ],
    );
    steps.push("user_profile_anonymized");

    // 7. 清理无引用资产（不删已被其他公开内容引用的资产）
    const orphanAssets = await client.query<{ id: string; object_key: string }>(
      `UPDATE "assets" a
       SET "status" = 'deleted', "updated_at" = $2
       WHERE a."owner_id" = $1
         AND a."status" <> 'deleted'
         AND NOT EXISTS (SELECT 1 FROM "asset_links" al WHERE al."asset_id" = a."id")
       RETURNING a."id"::text, a."object_key"`,
      [userId, now],
    );
    for (const a of orphanAssets.rows) {
      assetKeysToDelete.push(a.object_key);
    }
    steps.push("orphan_assets_marked");

    // 8. 清理该用户未销毁的导出对象并完成 delete 任务
    const exportRows = await client.query<{ object_key: string | null }>(
      `UPDATE "privacy_jobs"
       SET "status" = 'completed', "object_key" = NULL, "completed_at" = $2, "updated_at" = $2
       WHERE "user_id" = $1 AND "kind" = 'export' AND "object_key" IS NOT NULL
       RETURNING "object_key"`,
      [userId, now],
    );
    for (const r of exportRows.rows) {
      if (r.object_key) exportKeysToDelete.push(r.object_key);
    }

    await client.query(
      `UPDATE "privacy_jobs"
       SET "status" = 'completed', "completed_at" = $2, "updated_at" = $2
       WHERE "user_id" = $1 AND "kind" = 'delete' AND "status" IN ('queued', 'processing')`,
      [userId, now],
    );
    steps.push("privacy_jobs_completed");

    // 9. 写入删除墓碑（不可变只增回执，供备份恢复后重放）
    await client.query(
      `INSERT INTO "erasure_receipts" ("subject_hash", "erased_at", "steps")
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT ("subject_hash") DO NOTHING`,
      [subjectHash, now, JSON.stringify(steps)],
    );
    steps.push("tombstone_recorded");

    await writeAdminAudit(client, {
      actorId: null,
      action: options.forceReplay ? "privacy.erasure.replay" : "privacy.erasure.execute",
      target: `erasure:${shortTag}`,
      reason: options.forceReplay ? "备份恢复后重放删除墓碑" : "冷静期届满执行账号注销擦除",
      maskedDiff: { stepsCount: steps.length, subjectHashPrefix: shortTag },
      requestId: options.requestId ?? `sys_erase_${crypto.randomUUID().slice(0, 12)}`,
      result: "ok",
    });

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  // 事务外安全清理磁盘/对象存储文件
  for (const key of exportKeysToDelete) {
    await deleteExportFile(key);
  }
  if (assetKeysToDelete.length > 0) {
    const storage = options.storage ?? createStorageAdapterFromEnv();
    for (const key of assetKeysToDelete) {
      await storage.delete(key).catch(() => undefined);
    }
  }

  return { userId, subjectHash, steps, alreadyErased: false };
}

/**
 * 扫描并执行全部冷静期已到期的注销任务。
 */
export async function processDueDeletions(now: Date = new Date()): Promise<ErasureExecutionResult[]> {
  const res = await getAppPool().query<{ user_id: string }>(
    `SELECT DISTINCT "user_id"::text
     FROM "privacy_jobs"
     WHERE "kind" = 'delete' AND "status" IN ('queued', 'processing') AND "due_at" <= $1`,
    [now],
  );
  const results: ErasureExecutionResult[] = [];
  for (const row of res.rows) {
    results.push(await executeUserErasure(row.user_id, { now }));
  }
  return results;
}

/**
 * 备份恢复后重放删除墓碑（供 `src/cli/replay-deletions.ts` 调用）：
 * 扫描全部未彻底擦除用户，若其确定性 subject_hash 命中 erasure_receipts 则重放擦除。
 */
export async function replayErasureTombstones(options: {
  now?: Date;
  dryRun?: boolean;
  storage?: StorageAdapter;
} = {}): Promise<{ checked: number; matched: number; replayed: string[] }> {
  const db = getAppPool();
  const [receiptsRes, usersRes] = await Promise.all([
    db.query<{ subject_hash: string }>(`SELECT "subject_hash" FROM "erasure_receipts"`),
    db.query<{ id: string }>(`SELECT "id"::text FROM "users" WHERE "status" <> 'erased'`),
  ]);

  const tombstones = new Set(receiptsRes.rows.map((r) => r.subject_hash));
  const replayed: string[] = [];
  let matched = 0;

  for (const user of usersRes.rows) {
    const hash = computeErasureSubjectHash(user.id);
    if (!tombstones.has(hash)) continue;
    matched += 1;
    if (!options.dryRun) {
      await executeUserErasure(user.id, {
        now: options.now,
        storage: options.storage,
        forceReplay: true,
      });
    }
    replayed.push(hash.slice(0, 10));
  }

  return {
    checked: usersRes.rows.length,
    matched,
    replayed,
  };
}
