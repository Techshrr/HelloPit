import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { generateSync } from "otplib";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { POST as installClaimPost } from "@/app/api/install/claim/route";
import { POST as installEnrollPost } from "@/app/api/install/enroll/route";
import { hashToken, loadKeyRingFromEnv } from "@/lib/crypto";
import {
  claimSiteOwner,
  enrollInstallMfa,
  getInstallStatus,
  issueSiteClaimToken,
} from "@/modules/install";
import {
  enqueueMailJob,
  NodemailerSmtpAdapter,
  processMailJob,
  renderMailTemplate,
  type SmtpTransportAdapter,
} from "@/modules/mail";

function loadDotEnvValue(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return undefined;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq).trim() === key) {
      return trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    }
  }
  return undefined;
}

const LIVE_DATABASE_URL = loadDotEnvValue("DATABASE_URL");
const LIVE_MIGRATION_DATABASE_URL = loadDotEnvValue("MIGRATION_DATABASE_URL");
const LIVE_APP_ENCRYPTION_KEY =
  loadDotEnvValue("APP_ENCRYPTION_KEY") ?? crypto.randomBytes(32).toString("hex");
const MAILPIT_API_BASE = (
  loadDotEnvValue("MAILPIT_API_URL") ??
  loadDotEnvValue("RC2_MAILPIT_URL") ??
  "http://127.0.0.1:8027"
).replace(/\/+$/, "");
const MAILPIT_SMTP_HOST = loadDotEnvValue("MAILPIT_SMTP_HOST") ?? "127.0.0.1";
const MAILPIT_SMTP_PORT = Number(loadDotEnvValue("MAILPIT_SMTP_PORT") ?? "1027");

interface MailpitMessageListItem {
  ID: string;
  Subject: string;
  To: Array<{ Address: string }>;
}

async function isMailpitReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${MAILPIT_API_BASE}/api/v1/info`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function findMailpitMessagesByRecipient(
  recipient: string,
): Promise<MailpitMessageListItem[]> {
  const res = await fetch(`${MAILPIT_API_BASE}/api/v1/messages`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`Mailpit list failed: ${res.status}`);
  const data = (await res.json()) as { messages?: MailpitMessageListItem[] };
  return (data.messages ?? []).filter((m) =>
    m.To.some((t) => t.Address.toLowerCase() === recipient.toLowerCase()),
  );
}

async function getMailpitMessageDetail(id: string): Promise<{
  ID: string;
  Subject: string;
  HTML: string;
  Text: string;
}> {
  const res = await fetch(`${MAILPIT_API_BASE}/api/v1/message/${id}`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`Mailpit detail failed: ${res.status}`);
  return (await res.json()) as {
    ID: string;
    Subject: string;
    HTML: string;
    Text: string;
  };
}

async function deleteMailpitMessage(id: string): Promise<void> {
  await fetch(`${MAILPIT_API_BASE}/api/v1/messages`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ IDs: [id] }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});
}

describe("M2 Mailpit 实投 + 邮件投递状态机 + 站点认领安装链 (Q012 / Q013)", () => {
  it("install/enroll 与 install/claim 畸形 JSON 返回 400 BAD_REQUEST 而非 500", async () => {
    const enrollReq = new Request("http://127.0.0.1:3000/api/install/enroll", {
      method: "POST",
      headers: {
        Origin: "http://127.0.0.1:3000",
        "Content-Type": "application/json",
      },
      body: "{bad json",
    });
    const enrollRes = await installEnrollPost(enrollReq);
    expect(enrollRes.status).toBe(400);
    const enrollJson = (await enrollRes.json()) as { error?: { code?: string } };
    expect(enrollJson.error?.code).toBe("BAD_REQUEST");

    const claimReq = new Request("http://127.0.0.1:3000/api/install/claim", {
      method: "POST",
      headers: {
        Origin: "http://127.0.0.1:3000",
        "Content-Type": "application/json",
      },
      body: "{bad json",
    });
    const claimRes = await installClaimPost(claimReq);
    expect(claimRes.status).toBe(400);
    const claimJson = (await claimRes.json()) as { error?: { code?: string } };
    expect(claimJson.error?.code).toBe("BAD_REQUEST");
  });

  it("真实 Mailpit SMTP 实投并经 Web API 回读校验双格式与无明文泄漏", async () => {
    const reachable = await isMailpitReachable();
    expect(reachable, `Mailpit API 不可达: ${MAILPIT_API_BASE}`).toBe(true);

    const recipient = `m2-verify-${crypto.randomUUID().slice(0, 8)}@example.invalid`;
    const adapter = new NodemailerSmtpAdapter(
      {
        host: MAILPIT_SMTP_HOST,
        port: MAILPIT_SMTP_PORT,
        tlsMode: "plain",
        fromName: "山野同行",
        fromEmail: "noreply@openforum.local",
        timeoutMs: 5000,
      },
      { appEnv: "development", allowedHostsRaw: "127.0.0.1,localhost,mailpit" },
    );

    const createdIds: string[] = [];
    try {
      const rendered = renderMailTemplate({
        template: "notification_reply",
        variables: {
          actor: "林舟",
          title: "本地 Mailpit 联调验证",
          floor: 7,
          id: 123,
          page: 1,
        },
        appUrl: "http://127.0.0.1:3000",
        siteName: "山野同行",
        contactEmail: "support@example.invalid",
      });

      const result = await adapter.send({
        to: recipient,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        messageId: `<m2-test-${crypto.randomUUID()}@openforum.local>`,
        listUnsubscribeUrl: "http://127.0.0.1:3000/settings/notifications",
      });
      expect(result.accepted.length).toBeGreaterThanOrEqual(1);

      const list = await findMailpitMessagesByRecipient(recipient);
      expect(list.length).toBe(1);
      createdIds.push(list[0]!.ID);

      const detail = await getMailpitMessageDetail(list[0]!.ID);
      expect(detail.Subject).toBe("有人回复了你的讨论");
      expect(detail.HTML).toContain("本地 Mailpit 联调验证");
      expect(detail.Text).toContain("/t/123?page=1#floor-7");
      expect(detail.HTML).toContain("support@example.invalid");
      expect(detail.HTML.toLowerCase()).not.toContain("<script");
    } finally {
      adapter.close();
      for (const id of createdIds) {
        await deleteMailpitMessage(id);
      }
    }
  });

  it.skipIf(!LIVE_DATABASE_URL)(
    "真实 PG mail_jobs 状态机：accepted/retry_wait(4xx)/failed(5xx)/unknown(DATA)/suppressed 且用后销毁密文",
    async () => {
      const pool = new Pool({ connectionString: LIVE_DATABASE_URL, max: 3 });
      const keyRing = loadKeyRingFromEnv({
        APP_KEY_ID: "k1",
        APP_ENCRYPTION_KEY: LIVE_APP_ENCRYPTION_KEY,
      });
      const runTag = crypto.randomUUID().slice(0, 8);
      const jobIds: string[] = [];
      const suppHashes: string[] = [];
      const mailpitIds: string[] = [];
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 60 * 60_000);

      const realAdapter = new NodemailerSmtpAdapter(
        {
          host: MAILPIT_SMTP_HOST,
          port: MAILPIT_SMTP_PORT,
          tlsMode: "plain",
          fromName: "山野同行",
          fromEmail: "noreply@openforum.local",
        },
        { appEnv: "development", allowedHostsRaw: "127.0.0.1,localhost,mailpit" },
      );

      const makeFailingAdapter = (errObj: Record<string, unknown>): SmtpTransportAdapter => ({
        async send() {
          throw Object.assign(new Error(String(errObj.message ?? "fail")), errObj);
        },
        async verifyConnection() {
          return { stages: ["connect"] };
        },
        close() {},
      });

      try {
        const toOk = `m2-ok-${runTag}@example.invalid`;
        const enqOk = await enqueueMailJob(pool, {
          eventKey: `m2:${runTag}:ok`,
          template: "welcome",
          payload: {
            to: toOk,
            template: "welcome",
            variables: { siteName: "山野同行", username: "tester" },
            siteName: "山野同行",
            contactEmail: "support@example.invalid",
            appUrl: "http://127.0.0.1:3000",
          },
          expiresAt,
          keyRing,
        });
        jobIds.push(enqOk.id);

        const outOk = await processMailJob(pool, enqOk.id, { adapter: realAdapter, keyRing, now: () => now });
        expect(outOk.status).toBe("accepted");

        const okRow = await pool.query<{ sealed_payload: string | null; status: string }>(
          `SELECT sealed_payload, status FROM mail_jobs WHERE id = $1`,
          [enqOk.id],
        );
        expect(okRow.rows[0]?.status).toBe("accepted");
        expect(okRow.rows[0]?.sealed_payload).toBeNull();

        const okMailpit = await findMailpitMessagesByRecipient(toOk);
        for (const m of okMailpit) mailpitIds.push(m.ID);

        // 4xx 临时错误 -> retry_wait，退避 1 分钟，保留密文
        const secretToken = `SECRET_TOKEN_${runTag}`;
        const enq4xx = await enqueueMailJob(pool, {
          eventKey: `m2:${runTag}:4xx`,
          template: "verify_email",
          payload: {
            to: `m2-4xx-${runTag}@example.invalid`,
            template: "verify_email",
            variables: { token: secretToken },
            siteName: "山野同行",
            contactEmail: "support@example.invalid",
            appUrl: "http://127.0.0.1:3000",
          },
          expiresAt,
          keyRing,
        });
        jobIds.push(enq4xx.id);
        const out4xx = await processMailJob(pool, enq4xx.id, {
          adapter: makeFailingAdapter({ responseCode: 451, message: "Temp error" }),
          keyRing,
          now: () => now,
        });
        expect(out4xx.status).toBe("retry_wait");
        const r4 = await pool.query<{ next_at: Date; sealed_payload: string | null }>(
          `SELECT next_at, sealed_payload FROM mail_jobs WHERE id = $1`,
          [enq4xx.id],
        );
        expect(r4.rows[0]?.next_at.getTime()).toBe(now.getTime() + 60_000);
        expect(r4.rows[0]?.sealed_payload).not.toBeNull();

        // 5xx 永久错误 -> failed 且销毁密文
        const enq5xx = await enqueueMailJob(pool, {
          eventKey: `m2:${runTag}:5xx`,
          template: "verify_email",
          payload: {
            to: `m2-5xx-${runTag}@example.invalid`,
            template: "verify_email",
            variables: { token: secretToken },
            siteName: "山野同行",
            contactEmail: "support@example.invalid",
            appUrl: "http://127.0.0.1:3000",
          },
          expiresAt,
          keyRing,
        });
        jobIds.push(enq5xx.id);
        const out5xx = await processMailJob(pool, enq5xx.id, {
          adapter: makeFailingAdapter({ responseCode: 550, message: "User unknown" }),
          keyRing,
          now: () => now,
        });
        expect(out5xx.status).toBe("failed");
        const r5 = await pool.query<{ sealed_payload: string | null }>(
          `SELECT sealed_payload FROM mail_jobs WHERE id = $1`,
          [enq5xx.id],
        );
        expect(r5.rows[0]?.sealed_payload).toBeNull();

        // DATA 阶段断线 -> unknown 不盲目重发
        const enqData = await enqueueMailJob(pool, {
          eventKey: `m2:${runTag}:data`,
          template: "existing_login",
          payload: {
            to: `m2-data-${runTag}@example.invalid`,
            template: "existing_login",
            variables: {},
            siteName: "山野同行",
            contactEmail: "support@example.invalid",
            appUrl: "http://127.0.0.1:3000",
          },
          expiresAt,
          keyRing,
        });
        jobIds.push(enqData.id);
        const outData = await processMailJob(pool, enqData.id, {
          adapter: makeFailingAdapter({ command: "DATA", code: "ECONNRESET", message: "reset" }),
          keyRing,
          now: () => now,
        });
        expect(outData.status).toBe("unknown");

        // 抑制名单 -> suppressed 且销毁密文
        const toSupp = `m2-supp-${runTag}@example.invalid`;
        const suppHash = hashToken(`recipient:${toSupp}`);
        suppHashes.push(suppHash);
        await pool.query(
          `INSERT INTO suppressions (recipient_hash, reason) VALUES ($1, 'hard_bounce')`,
          [suppHash],
        );
        const enqSupp = await enqueueMailJob(pool, {
          eventKey: `m2:${runTag}:supp`,
          template: "welcome",
          payload: {
            to: toSupp,
            template: "welcome",
            variables: { siteName: "山野同行", username: "suppressed" },
            siteName: "山野同行",
            contactEmail: "support@example.invalid",
            appUrl: "http://127.0.0.1:3000",
          },
          expiresAt,
          keyRing,
        });
        jobIds.push(enqSupp.id);
        const outSupp = await processMailJob(pool, enqSupp.id, { adapter: realAdapter, keyRing, now: () => now });
        expect(outSupp.status).toBe("suppressed");

        // 发信前重查用户可选偏好：已退订 growth -> suppressed 且立即销毁密文
        const prefUserRes = await pool.query<{ id: string }>(
          `INSERT INTO users
             (username, email, email_key, display_name, role, status, auth_epoch, sandbox_until, mail_prefs)
           VALUES ($1, $2, $3, '偏好测试用户', 'user', 'active', 0, $4, '{"growth":"off"}'::jsonb)
           RETURNING id::text`,
          [
            `m2p_${runTag}`,
            `m2-pref-${runTag}@example.invalid`,
            `m2-pref-${runTag}@example.invalid`,
            now,
          ],
        );
        const prefUserId = prefUserRes.rows[0]!.id;
        try {
          const enqPrefOptOut = await enqueueMailJob(pool, {
            eventKey: `m2:${runTag}:pref_off`,
            template: "level_up",
            payload: {
              userId: prefUserId,
              to: `m2-pref-${runTag}@example.invalid`,
              template: "level_up",
              variables: { level: 3 },
              siteName: "山野同行",
              contactEmail: "support@example.invalid",
              appUrl: "http://127.0.0.1:3000",
            },
            expiresAt,
            keyRing,
          });
          jobIds.push(enqPrefOptOut.id);
          const outPrefOff = await processMailJob(pool, enqPrefOptOut.id, {
            adapter: realAdapter,
            keyRing,
            now: () => now,
          });
          expect(outPrefOff.status).toBe("suppressed");
          expect(outPrefOff.errorClass).toBe("PREF_OPTED_OUT");
          const prefRow = await pool.query<{ sealed_payload: string | null }>(
            `SELECT sealed_payload FROM mail_jobs WHERE id = $1`,
            [enqPrefOptOut.id],
          );
          expect(prefRow.rows[0]?.sealed_payload).toBeNull();
        } finally {
          const cleanupPool = new Pool({
            connectionString: LIVE_MIGRATION_DATABASE_URL ?? LIVE_DATABASE_URL,
            max: 1,
          });
          try {
            await cleanupPool.query(`DELETE FROM users WHERE id = $1`, [prefUserId]);
          } finally {
            await cleanupPool.end();
          }
        }

        // 检查 mail_logs 脱敏且绝不含明文令牌
        const logsRes = await pool.query<{ masked_recipient: string; error_class: string | null }>(
          `SELECT masked_recipient, error_class FROM mail_logs WHERE job_id = ANY($1::bigint[])`,
          [jobIds],
        );
        expect(logsRes.rows.length).toBeGreaterThanOrEqual(5);
        for (const row of logsRes.rows) {
          expect(row.masked_recipient).not.toContain(secretToken);
          expect(row.masked_recipient).not.toContain(`m2-ok-${runTag}@`);
          expect(row.error_class ?? "").not.toContain(secretToken);
        }
      } finally {
        realAdapter.close();
        if (jobIds.length > 0) {
          await pool.query(`DELETE FROM mail_logs WHERE job_id = ANY($1::bigint[])`, [jobIds]);
          await pool.query(`DELETE FROM mail_jobs WHERE id = ANY($1::bigint[])`, [jobIds]);
        }
        if (suppHashes.length > 0) {
          await pool.query(`DELETE FROM suppressions WHERE recipient_hash = ANY($1::text[])`, [suppHashes]);
        }
        for (const id of mailpitIds) await deleteMailpitMessage(id);
        await pool.end();
      }
    },
  );

  it.skipIf(!LIVE_DATABASE_URL)(
    "真实 PG 空站认领仅一次建 owner + 10 枚恢复码哈希入库 + 重放拒绝 + 精准清理零残留",
    async () => {
      const pool = new Pool({ connectionString: LIVE_DATABASE_URL, max: 3 });
      const keyRing = loadKeyRingFromEnv({
        APP_KEY_ID: "k1",
        APP_ENCRYPTION_KEY: LIVE_APP_ENCRYPTION_KEY,
      });

      const existingOwner = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM users WHERE role = 'owner' AND status <> 'erased'`,
      );
      if (Number(existingOwner.rows[0]?.count ?? "0") > 0) {
        await pool.end();
        throw new Error("测试库中已存在 owner，拒绝覆盖现有账号");
      }

      const priorInstallSetting = await pool.query<{ id: string }>(
        `SELECT id::text FROM settings WHERE config_key = 'install'`,
      );
      const hadInstallSetting = priorInstallSetting.rows.length > 0;

      const adminEmail = `owner-claim-${crypto.randomUUID().slice(0, 8)}@example.invalid`;
      const adapter = new NodemailerSmtpAdapter(
        {
          host: MAILPIT_SMTP_HOST,
          port: MAILPIT_SMTP_PORT,
          tlsMode: "plain",
          fromName: "山野同行",
          fromEmail: "noreply@openforum.local",
        },
        { appEnv: "development", allowedHostsRaw: "127.0.0.1,localhost,mailpit" },
      );

      let createdOwnerId: string | null = null;
      const mailpitIds: string[] = [];
      const digestsToClean: string[] = [];

      try {
        // 1. 首次签发认领邮件
        const issued1 = await issueSiteClaimToken(pool, {
          email: adminEmail,
          siteName: "山野同行",
          appUrl: "http://127.0.0.1:3000",
          adapter,
          keyRing,
        });
        digestsToClean.push(issued1.challengeDigest);
        expect(issued1.installPath).toBe("/install");
        expect(JSON.stringify(issued1)).not.toContain("#token=");

        // 2. --reissue 重发并作废前令牌
        const issued2 = await issueSiteClaimToken(pool, {
          email: adminEmail,
          siteName: "山野同行",
          appUrl: "http://127.0.0.1:3000",
          reissue: true,
          adapter,
          keyRing,
        });
        digestsToClean.push(issued2.challengeDigest);
        expect(issued2.reissued).toBe(true);

        // 从 Mailpit 取出两封邮件中的令牌
        const messages = await findMailpitMessagesByRecipient(adminEmail);
        expect(messages.length).toBe(2);
        const tokens: string[] = [];
        for (const msg of messages) {
          mailpitIds.push(msg.ID);
          const detail = await getMailpitMessageDetail(msg.ID);
          const m = /#token=([A-Za-z0-9_-]+)/.exec(detail.Text);
          if (m?.[1]) tokens.push(m[1]);
        }
        expect(tokens).toHaveLength(2);
        const activeToken =
          tokens.find((t) => hashToken(t) === issued2.challengeDigest) ?? "";
        const revokedToken =
          tokens.find((t) => hashToken(t) === issued1.challengeDigest) ?? "";
        expect(activeToken.length).toBeGreaterThan(20);
        expect(revokedToken.length).toBeGreaterThan(20);

        // 旧令牌已被作废
        await expect(
          enrollInstallMfa(pool, { token: revokedToken, keyRing }),
        ).rejects.toThrow();

        // 3. 合法令牌发起 TOTP 配对
        const enroll = await enrollInstallMfa(pool, {
          token: activeToken,
          keyRing,
        });
        digestsToClean.push(hashToken(enroll.challengeId));
        expect(enroll.otpauthUrl.startsWith("otpauth://totp/")).toBe(true);
        expect(enroll.qrCodeDataUrl.startsWith("data:image/png;base64,")).toBe(true);

        const totpCode = generateSync({ secret: enroll.secret });
        const strongPassword = "mount rainier crisp cedar trail 2027";

        // 4. 完成认领创建唯一 owner + 10 枚恢复码
        const claimed = await claimSiteOwner(pool, {
          token: activeToken,
          challengeId: enroll.challengeId,
          password: strongPassword,
          totp: totpCode,
          requestId: `req_claim_${crypto.randomUUID().slice(0, 8)}`,
          keyRing,
        });
        createdOwnerId = claimed.ownerId;
        expect(claimed.recoveryCodes).toHaveLength(10);

        // 校验 DB 仅存 10 枚 SHA-256 摘要，绝无明文恢复码
        const rcRows = await pool.query<{ digest: string }>(
          `SELECT digest FROM recovery_codes WHERE user_id = $1`,
          [createdOwnerId],
        );
        expect(rcRows.rows).toHaveLength(10);
        for (const plain of claimed.recoveryCodes) {
          expect(rcRows.rows.some((r) => r.digest === plain)).toBe(false);
        }

        const status = await getInstallStatus(pool);
        expect(status.installed).toBe(true);

        // 5. 重放认领 / 重放 enroll 一律拒绝
        await expect(
          claimSiteOwner(pool, {
            token: activeToken,
            challengeId: enroll.challengeId,
            password: strongPassword,
            totp: totpCode,
            requestId: "req_replay_1",
            keyRing,
          }),
        ).rejects.toThrow();

        await expect(
          enrollInstallMfa(pool, { token: activeToken, keyRing }),
        ).rejects.toThrow();
      } finally {
        adapter.close();
        // openforum_app 为最小权限运行账号，禁止 DELETE audit；仅在测试收尾使用迁移连接清理测试数据
        const cleanupPool = new Pool({
          connectionString: LIVE_MIGRATION_DATABASE_URL ?? LIVE_DATABASE_URL,
          max: 1,
        });
        try {
          if (createdOwnerId) {
            await cleanupPool.query(`DELETE FROM audit WHERE actor_id = $1 AND action = 'site.claim'`, [createdOwnerId]);
            await cleanupPool.query(`DELETE FROM recovery_codes WHERE user_id = $1`, [createdOwnerId]);
            await cleanupPool.query(`DELETE FROM mfa_factors WHERE user_id = $1`, [createdOwnerId]);
            if (!hadInstallSetting) {
              await cleanupPool.query(`DELETE FROM settings WHERE config_key = 'install'`);
            }
            await cleanupPool.query(`DELETE FROM users WHERE id = $1`, [createdOwnerId]);
          }
          if (digestsToClean.length > 0) {
            await cleanupPool.query(`DELETE FROM auth_challenges WHERE digest = ANY($1::text[])`, [digestsToClean]);
          }
        } finally {
          await cleanupPool.end();
        }
        for (const id of mailpitIds) await deleteMailpitMessage(id);
        await pool.end();
      }
    },
  );
});
