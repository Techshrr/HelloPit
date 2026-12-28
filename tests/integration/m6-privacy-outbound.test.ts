import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools } from "@/db/client";
import { encryptEnvelope, hashToken } from "@/lib/crypto";
import { isAppError } from "@/lib/http/errors";
import { createCsrfToken } from "@/lib/http/security";
import {
  GET as continueGet,
  POST as continuePost,
} from "@/app/(exit)/jump/[ref]/continue/route";
import {
  confirmOutboundContinue,
  createDomainRule,
  createTemporaryOutboundRef,
  getLinkStats,
  inspectOutboundForAdmin,
  issueOutboundChallenge,
  reportOutboundLink,
  resolveOutboundRefForPage,
  revertDomainRule,
  updateDomainRule,
} from "@/modules/outbound";
import {
  buildAndStoreExportJob,
  cancelAccountDeletion,
  computeErasureSubjectHash,
  createLegalDraft,
  downloadExportJob,
  executeUserErasure,
  getPendingMandatoryConsents,
  getPreferencesForSubject,
  publishLegalDraftById,
  recordUserLegalConsents,
  replayErasureTombstones,
  requestAccountDeletion,
  requestAccountExport,
  subjectHashForPreference,
  updatePreferencesForSubject,
} from "@/modules/privacy";
import { listPublicGiveawayResults } from "@/modules/giveaways/participation";

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (process.env[key] !== undefined) continue;
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

describe("M6 · 法律隐私、导出注销墓碑与外链跳转 PG 集成测试 (X027–X036, R033–R035)", () => {
  const tag = `m6_${crypto.randomBytes(4).toString("hex")}`;
  const origin = "https://community.example.org";
  let pool: Pool;
  const savedAppUrl = process.env.APP_URL;

  const userIds: string[] = [];
  const categoryIds: string[] = [];
  const topicIds: string[] = [];
  const commentIds: string[] = [];
  const giveawayIds: string[] = [];
  const outboundRefs: string[] = [];
  const outboundIds: string[] = [];
  const ruleHosts: string[] = [];
  const legalDocIds: string[] = [];
  const caseIds: string[] = [];
  const prefHashes: string[] = [];
  const subjectHashes: string[] = [];
  const extraBrowserHashes: string[] = [];
  const linkTotalsSnapshot = new Map<string, number>();

  let adminId = "";
  let memberId = "";
  let memberUsername = "";
  let otherId = "";
  let catId = "";
  let testTopicId = "";

  async function createUser(suffix: string, role: "user" | "admin" | "owner" = "user") {
    const uname = `${tag}_${suffix}`.slice(0, 24);
    const email = `${tag}_${suffix}@example.invalid`;
    const res = await pool.query<{ id: string }>(
      `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until", "password_hash")
       VALUES ($1, $2, $3, $4, $5, 'active', now(), 'secret_scrypt_hash_never_export')
       RETURNING "id"::text`,
      [uname, email, email, `测试_${suffix}`, role],
    );
    const id = res.rows[0]!.id;
    userIds.push(id);
    return { id, username: uname, email };
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    process.env.APP_URL = origin;
    const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!url) throw new Error("缺少数据库环境变量");
    pool = new Pool({ connectionString: url });

    const admin = await createUser("adm", "admin");
    adminId = admin.id;
    const member = await createUser("mem", "user");
    memberId = member.id;
    memberUsername = member.username;
    const other = await createUser("oth", "user");
    otherId = other.id;

    const catRes = await pool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, 'M6 test', 'MessageSquare', '#334155', 90, false, 'active')
       RETURNING "id"::text`,
      [`cat-${tag}`, `分类_${tag}`],
    );
    catId = catRes.rows[0]!.id;
    categoryIds.push(catId);

    const tRes = await pool.query<{ id: string }>(
      `INSERT INTO "topics" ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at")
       VALUES ($1, $2, $3, 'hello', '<p>hello</p>', 'discussion', 'published', now())
       RETURNING "id"::text`,
      [catId, memberId, `主题_${tag}`],
    );
    testTopicId = tRes.rows[0]!.id;
    topicIds.push(testTopicId);

    const ltSnap = await pool.query<{ day: string; decision: string; total: number }>(
      `SELECT "day"::text AS "day", "decision", "total" FROM "link_totals"`,
    );
    for (const row of ltSnap.rows) {
      linkTotalsSnapshot.set(`${row.day}|${row.decision}`, row.total);
    }
  });

  afterAll(async () => {
    process.env.APP_URL = savedAppUrl;
    if (pool) {
      // 精确清理全部测试数据
      if (caseIds.length > 0) {
        await pool.query(`DELETE FROM "outbox" WHERE "kind" = 'link.reported' AND ("aggregate_id" = ANY($1::text[]) OR ("payload"->>'caseId') = ANY($1::text[]))`, [caseIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "reports" WHERE "case_id" = ANY($1::bigint[])`, [caseIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "cases" WHERE "id" = ANY($1::bigint[])`, [caseIds]).catch(() => undefined);
      }
      if (outboundIds.length > 0) {
        const linkedCases = await pool.query<{ id: string }>(
          `SELECT "id"::text FROM "cases" WHERE "kind" = 'outbound' AND "resource_id" = ANY($1::bigint[])`,
          [outboundIds],
        ).catch(() => ({ rows: [] as { id: string }[] }));
        if (linkedCases.rows.length > 0) {
          const linkedIds = linkedCases.rows.map((r) => r.id);
          await pool.query(
            `DELETE FROM "outbox" WHERE "kind" = 'link.reported' AND ("aggregate_id" = ANY($1::text[]) OR ("payload"->>'caseId') = ANY($1::text[]))`,
            [linkedIds],
          ).catch(() => undefined);
        }
        await pool.query(
          `DELETE FROM "outbox" WHERE "kind" = 'link.reported' AND ("payload"->>'linkId') = ANY($1::text[])`,
          [outboundIds],
        ).catch(() => undefined);
        await pool.query(`DELETE FROM "cases" WHERE "kind" = 'outbound' AND "resource_id" = ANY($1::bigint[])`, [outboundIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "outbound_links" WHERE "id" = ANY($1::bigint[])`, [outboundIds]).catch(() => undefined);
      }
      if (outboundRefs.length > 0) {
        await pool.query(
          `DELETE FROM "outbox" WHERE "kind" = 'link.reported' AND ("payload"->>'linkId') IN (SELECT "id"::text FROM "outbound_links" WHERE "ref" = ANY($1::text[]))`,
          [outboundRefs],
        ).catch(() => undefined);
        await pool.query(`DELETE FROM "outbound_links" WHERE "ref" = ANY($1::text[])`, [outboundRefs]).catch(() => undefined);
      }
      if (ruleHosts.length > 0) {
        await pool.query(`DELETE FROM "outbox" WHERE "kind" = 'domain.policy.changed' AND ("payload"->>'hostAscii') = ANY($1::text[])`, [ruleHosts]).catch(() => undefined);
        await pool.query(`DELETE FROM "domain_rules" WHERE "host_ascii" = ANY($1::text[])`, [ruleHosts]).catch(() => undefined);
      }
      if (giveawayIds.length > 0) {
        await pool.query(`DELETE FROM "fulfilments" WHERE "award_id" IN (SELECT "id" FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[]))`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "draw_order" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "draws" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "giveaway_candidates" WHERE "snapshot_id" IN (SELECT "id" FROM "giveaway_snapshots" WHERE "giveaway_id" = ANY($1::bigint[]))`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "giveaway_snapshots" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "entry_events" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "entry_intents" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "giveaway_entries" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "prize_units" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "topic_permissions" WHERE "giveaway_id" = ANY($1::bigint[])`, [giveawayIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "giveaways" WHERE "id" = ANY($1::bigint[])`, [giveawayIds]).catch(() => undefined);
      }
      if (userIds.length > 0) {
        await pool.query(`DELETE FROM "consents" WHERE "user_id" = ANY($1::bigint[])`, [userIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "privacy_jobs" WHERE "user_id" = ANY($1::bigint[])`, [userIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "auth_challenges" WHERE "user_id" = ANY($1::bigint[])`, [userIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [userIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "user_sessions" WHERE "user_id" = ANY($1::bigint[])`, [userIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [userIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [userIds]).catch(() => undefined);
      }
      if (legalDocIds.length > 0) {
        await pool.query(`DELETE FROM "consents" WHERE "document_id" = ANY($1::bigint[])`, [legalDocIds]).catch(() => undefined);
        await pool.query(`DELETE FROM "legal_documents" WHERE "id" = ANY($1::bigint[])`, [legalDocIds]).catch(() => undefined);
      }
      if (prefHashes.length > 0) {
        await pool.query(`DELETE FROM "preferences" WHERE "subject_hash" = ANY($1::text[])`, [prefHashes]).catch(() => undefined);
      }
      if (subjectHashes.length > 0) {
        await pool.query(`DELETE FROM "audit" WHERE "target" = ANY($1::text[])`, [subjectHashes.map((h) => `erasure:${h.slice(0, 10)}`)]).catch(() => undefined);
        await pool.query(`DELETE FROM "erasure_receipts" WHERE "subject_hash" = ANY($1::text[])`, [subjectHashes]).catch(() => undefined);
      }
      if (commentIds.length > 0) {
        await pool.query(`DELETE FROM "comments" WHERE "id" = ANY($1::bigint[])`, [commentIds]).catch(() => undefined);
      }
      if (topicIds.length > 0) {
        await pool.query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [topicIds]).catch(() => undefined);
      }
      if (categoryIds.length > 0) {
        await pool.query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [categoryIds]).catch(() => undefined);
      }
      if (userIds.length > 0) {
        await pool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [userIds]).catch(() => undefined);
      }
      if (extraBrowserHashes.length > 0) {
        await pool.query(`DELETE FROM "auth_challenges" WHERE "browser_hash" = ANY($1::text[])`, [extraBrowserHashes]).catch(() => undefined);
      }
      await pool.query(`DELETE FROM "auth_challenges" WHERE "kind" = 'outbound_confirm' AND "browser_hash" LIKE 'm6_bh_%'`).catch(() => undefined);
      // 还原 link_totals 至 beforeAll 快照
      const ltNow = await pool.query<{ day: string; decision: string; total: number }>(
        `SELECT "day"::text AS "day", "decision", "total" FROM "link_totals"`,
      ).catch(() => ({ rows: [] as { day: string; decision: string; total: number }[] }));
      for (const row of ltNow.rows) {
        const key = `${row.day}|${row.decision}`;
        const prev = linkTotalsSnapshot.get(key);
        if (prev === undefined) {
          await pool.query(
            `DELETE FROM "link_totals" WHERE "day" = $1::date AND "decision" = $2`,
            [row.day, row.decision],
          ).catch(() => undefined);
        } else if (prev !== row.total) {
          await pool.query(
            `UPDATE "link_totals" SET "total" = $3 WHERE "day" = $1::date AND "decision" = $2`,
            [row.day, row.decision, prev],
          ).catch(() => undefined);
        }
      }
      await pool.end();
    }
    await closeAllPools();
  });

  it("X027/X028：标准确认 303 + 一次性挑战防重放 + GET 405 + warn 未勾选拒绝", async () => {
    const { ref } = await createTemporaryOutboundRef({
      rawUrl: "https://notes.example.org/doc?a=1#h",
      origin,
    });
    outboundRefs.push(ref);

    // GET /continue 严禁触发外跳
    const getRes = await continueGet();
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("Referrer-Policy")).toBe("no-referrer");

    const resolved = await resolveOutboundRefForPage({ ref, origin });
    expect(resolved.status).toBe("ready");
    expect(resolved.classification?.decision).toBe("confirm");

    const browserHash = `m6_bh_${tag}_1`;
    const challenge = await issueOutboundChallenge({
      ref,
      browserHash,
      policyRevision: resolved.policyRevision ?? 0,
      urlDigest: resolved.urlDigest!,
    });

    const ok = await confirmOutboundContinue({
      ref,
      challenge,
      browserHash,
      origin,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.redirectUrl).toBe("https://notes.example.org/doc?a=1#h");
    }

    // 重放同一个 challenge 必须被拒绝
    const replay = await confirmOutboundContinue({
      ref,
      challenge,
      browserHash,
      origin,
    });
    expect(replay.ok).toBe(false);
    if (!replay.ok) {
      expect(replay.status).toBe(410);
    }

    // HTTP + IDN warn 未勾选 acknowledged=1 拒绝，勾选后通过
    const warnCreated = await createTemporaryOutboundRef({
      rawUrl: "http://例子.example.org/",
      origin,
    });
    outboundRefs.push(warnCreated.ref);
    const warnView = await resolveOutboundRefForPage({ ref: warnCreated.ref, origin });
    expect(warnView.classification?.decision).toBe("warn");
    const warnChallenge = await issueOutboundChallenge({
      ref: warnCreated.ref,
      browserHash,
      policyRevision: warnView.policyRevision ?? 0,
      urlDigest: warnView.urlDigest!,
    });
    const noAck = await confirmOutboundContinue({
      ref: warnCreated.ref,
      challenge: warnChallenge,
      browserHash,
      acknowledged: null,
      origin,
    });
    expect(noAck.ok).toBe(false);
    if (!noAck.ok) expect(noAck.status).toBe(400);

    const withAck = await confirmOutboundContinue({
      ref: warnCreated.ref,
      challenge: warnChallenge,
      browserHash,
      acknowledged: "1",
      origin,
    });
    expect(withAck.ok).toBe(true);

    // 验证原生 POST Route Handler 303 + 安全响应头
    const routeRef = await createTemporaryOutboundRef({
      rawUrl: "https://route-test.example.org/hello",
      origin,
    });
    outboundRefs.push(routeRef.ref);
    const routeView = await resolveOutboundRefForPage({ ref: routeRef.ref, origin });
    const rawBrowserCookie = `b_${crypto.randomBytes(24).toString("base64url")}`;
    const routeBindingHash = hashToken(`browser:${rawBrowserCookie}`);
    extraBrowserHashes.push(routeBindingHash);
    const routeChallenge = await issueOutboundChallenge({
      ref: routeRef.ref,
      browserHash: routeBindingHash,
      policyRevision: routeView.policyRevision ?? 0,
      urlDigest: routeView.urlDigest!,
    });
    const csrfSecret =
      process.env.CSRF_SECRET?.trim() ||
      process.env.SESSION_PEPPER?.trim() ||
      process.env.APP_ENCRYPTION_KEY?.trim() ||
      "openforum-outbound-dev-csrf-secret";
    const csrf = createCsrfToken(csrfSecret, `b:${routeBindingHash}`);
    const body = new URLSearchParams({ csrf, challenge: routeChallenge });
    const req = new Request(`${origin}/jump/${routeRef.ref}/continue`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: `__Host-of_browser=${rawBrowserCookie}`,
      },
      body: body.toString(),
    });
    const postRes = await continuePost(req, { params: Promise.resolve({ ref: routeRef.ref }) });
    expect(postRes.status).toBe(303);
    expect(postRes.headers.get("Location")).toBe("https://route-test.example.org/hello");
    expect(postRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(postRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(postRes.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(postRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("X030/X031：来源删除/编辑版本变动后旧引用失效且不泄旧主机", async () => {
    const ref = crypto.randomBytes(24).toString("base64url");
    const sealed = encryptEnvelope("https://secret-old.example.org/path", `outbound_link:${ref}`).envelope;
    const ins = await pool.query<{ id: string }>(
      `INSERT INTO "outbound_links" ("ref", "source_type", "source_id", "source_version", "sealed_url", "host_ascii", "state")
       VALUES ($1, 'topic', $2, '1', $3, 'secret-old.example.org', 'active')
       RETURNING "id"::text`,
      [ref, testTopicId, sealed],
    );
    outboundIds.push(ins.rows[0]!.id);

    // 模拟帖子编辑导致 version 递增（1 -> 2）
    await pool.query(`UPDATE "topics" SET "version" = 2 WHERE "id" = $1`, [testTopicId]);
    const editedView = await resolveOutboundRefForPage({ ref, origin });
    expect(editedView.status).toBe("unavailable");
    expect(editedView.classification?.hostAscii).toBeUndefined();

    // 还原 version
    await pool.query(`UPDATE "topics" SET "version" = 1 WHERE "id" = $1`, [testTopicId]);

    // 模拟过期引用
    const expRef = crypto.randomBytes(24).toString("base64url");
    const expSealed = encryptEnvelope("https://expired.example.org/", `outbound_link:${expRef}`).envelope;
    const expIns = await pool.query<{ id: string }>(
      `INSERT INTO "outbound_links" ("ref", "source_type", "sealed_url", "host_ascii", "expires_at", "state")
       VALUES ($1, 'legacy', $2, 'expired.example.org', now() - interval '1 minute', 'active')
       RETURNING "id"::text`,
      [expRef, expSealed],
    );
    outboundIds.push(expIns.rows[0]!.id);
    const expView = await resolveOutboundRefForPage({ ref: expRef, origin });
    expect(expView.status).toBe("expired");
    expect(expView.classification?.hostAscii).toBeUndefined();
  });

  it("X034/X035：打开后管理员中途阻断返回 409，误拦回退生成新 revision，模拟判定不回显原 URL", async () => {
    const host = `dyn-${tag}.example.org`;
    ruleHosts.push(host);
    const created = await createTemporaryOutboundRef({
      rawUrl: `https://${host}/secret-path?k=v`,
      origin,
    });
    outboundRefs.push(created.ref);

    const view = await resolveOutboundRefForPage({ ref: created.ref, origin });
    expect(view.status).toBe("ready");

    const browserHash = `m6_bh_${tag}_mid`;
    const challenge = await issueOutboundChallenge({
      ref: created.ref,
      browserHash,
      policyRevision: view.policyRevision ?? 0,
      urlDigest: view.urlDigest!,
    });

    // 管理员中途阻断域名
    const rule1 = await createDomainRule({
      host,
      includeSubdomains: true,
      action: "deny",
      reason: "疑似钓鱼",
      actorId: adminId,
      requestId: `req_m6_rule1_${tag}`,
    });
    expect(rule1.rule).toBeDefined();

    // 旧确认提交 -> 409 POLICY_CHANGED
    const blockedOutcome = await confirmOutboundContinue({
      ref: created.ref,
      challenge,
      browserHash,
      origin,
    });
    expect(blockedOutcome.ok).toBe(false);
    if (!blockedOutcome.ok) {
      expect(blockedOutcome.status).toBe(409);
      expect(blockedOutcome.code).toBe("POLICY_CHANGED");
    }

    // 模拟判定绝不回显原始 URL/查询参数
    const verdict = await inspectOutboundForAdmin({
      url: `https://${host}/secret-path?secret_query=XYZ`,
      origin,
    });
    expect(verdict.decision).toBe("deny");
    expect(JSON.stringify(verdict)).not.toContain("secret_query");
    expect(JSON.stringify(verdict)).not.toContain("secret-path");

    // 举报该外链
    const reportRes = await reportOutboundLink({
      ref: created.ref,
      reporterId: memberId,
      reason: "false_positive",
      detail: "测试误拦申诉",
      origin,
    });
    caseIds.push(reportRes.caseId);
    expect(reportRes.created).toBe(true);

    // 修改为 confirm 再回退（X035：保留历史，生成新 revision）
    const rule2 = await updateDomainRule({
      id: rule1.rule!.id,
      action: "confirm",
      reason: "核实为误拦，恢复确认",
      actorId: adminId,
      requestId: `req_m6_rule2_${tag}`,
    });
    expect(rule2.policyRevision).toBeGreaterThan(rule1.policyRevision);

    const afterUpdate = await resolveOutboundRefForPage({ ref: created.ref, origin });
    expect(afterUpdate.status).toBe("ready");
    expect(afterUpdate.classification?.decision).toBe("confirm");

    const reverted = await revertDomainRule({
      id: rule2.rule.id,
      targetRevision: rule1.policyRevision,
      reason: "回退测试",
      actorId: adminId,
      requestId: `req_m6_rev_${tag}`,
    });
    expect(reverted.policyRevision).toBeGreaterThan(rule2.policyRevision);
    expect(reverted.rule.action).toBe("deny");

    // 去标识汇总统计存在
    const today = new Date().toISOString().slice(0, 10);
    const stats = await getLinkStats({ from: today, to: today });
    expect(stats.length).toBeGreaterThan(0);
  });

  it("法律草稿发布触发强制重签，偏好默认拒绝", async () => {
    const draft = await createLegalDraft({
      slug: "terms",
      locale: "zh-CN",
      body: `# 测试条款 ${tag}\n这是测试正文。`,
      actorId: adminId,
      requestId: `req_m6_lg1_${tag}`,
    });
    legalDocIds.push(draft.id);

    const pub = await publishLegalDraftById({
      id: draft.id,
      effectiveAt: new Date().toISOString(),
      mandatory: true,
      reason: "重大条款测试",
      actorId: adminId,
      requestId: `req_m6_lg2_${tag}`,
    });
    expect(pub.status).toBe("published");

    const pendingBefore = await getPendingMandatoryConsents(memberId);
    expect(pendingBefore.some((p) => p.id === draft.id)).toBe(true);

    await recordUserLegalConsents({
      userId: memberId,
      policyIds: [draft.id],
      policyRevision: pub.revision,
    });

    const pendingAfter = await getPendingMandatoryConsents(memberId);
    expect(pendingAfter.some((p) => p.id === draft.id)).toBe(false);

    // 隐私偏好默认全部拒绝
    const sh = subjectHashForPreference({ browserHash: `m6_pref_${tag}` });
    prefHashes.push(sh);
    const defPrefs = await getPreferencesForSubject(sh);
    expect(defPrefs.choices).toEqual({
      identityPrompt: false,
      telemetry: false,
      analytics: false,
    });
    const updPrefs = await updatePreferencesForSubject({
      subjectHash: sh,
      choices: { identityPrompt: false, telemetry: false, analytics: true },
      revision: defPrefs.revision,
    });
    expect(updPrefs.choices.analytics).toBe(true);
    expect(updPrefs.revision).toBe(1);
  });

  it("R035：导出 JSON 含本人全量数据且不含密码/秘密，支持一次性下载并拒绝他人与二次下载", async () => {
    await expect(
      requestAccountExport({
        userId: memberId,
        recentlyElevated: false,
        requestId: `req_m6_exp0_${tag}`,
      }),
    ).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });

    const job = await requestAccountExport({
      userId: memberId,
      recentlyElevated: true,
      requestId: `req_m6_exp1_${tag}`,
    });
    const built = await buildAndStoreExportJob(job.id);
    expect(built.status).toBe("ready");

    // 他人下载拒绝
    try {
      await downloadExportJob({ jobId: job.id, userId: otherId });
      expect.unreachable("他人下载应当被拒绝");
    } catch (err) {
      expect(isAppError(err) && err.code === "FORBIDDEN").toBe(true);
    }

    // 本人首次下载成功
    const file = await downloadExportJob({ jobId: job.id, userId: memberId });
    const text = file.buffer.toString("utf8");
    const parsed = JSON.parse(text) as {
      formatVersion: string;
      account: { username: string };
      content: { topics: unknown[] };
      growth: Record<string, unknown>;
      giveaways: Record<string, unknown>;
    };
    expect(parsed.formatVersion).toBe("1.2.0");
    expect(parsed.account.username).toBe(memberUsername);
    expect(parsed.content.topics.length).toBeGreaterThan(0);
    expect(parsed.growth).toBeDefined();
    expect(parsed.giveaways).toBeDefined();
    expect(text).not.toContain("secret_scrypt_hash_never_export");
    expect(text).not.toContain("passwordHash");
    expect(text).not.toContain("sealedCode");
    expect(text).not.toContain("sealedUrl");

    // 二次下载拒绝
    await expect(downloadExportJob({ jobId: job.id, userId: memberId })).rejects.toMatchObject({
      code: "TOKEN_EXPIRED",
    });
  });

  it("X036/R033/R034：7 日冷静期撤销、到期注销跳过候补、公开楼号注销消隐与删除墓碑重放", async () => {
    const doomed = await createUser("doomed", "user");
    subjectHashes.push(computeErasureSubjectHash(doomed.id));

    // 创建一个评论抽奖（public_floor）并让 doomed 成为中奖候选（再另测候补跳过）
    const gaTopicRes = await pool.query<{ id: string }>(
      `INSERT INTO "topics" ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at")
       VALUES ($1, $2, $3, 'ga', '<p>ga</p>', 'discussion', 'published', now())
       RETURNING "id"::text`,
      [catId, otherId, `抽奖主题_${tag}`],
    );
    const gaTopicId = gaTopicRes.rows[0]!.id;
    topicIds.push(gaTopicId);

    const cRes = await pool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "published_at")
       VALUES ($1, $2, 12, '参与抽奖评论内容', '<p>参与抽奖评论内容</p>', 'published', now())
       RETURNING "id"::text`,
      [gaTopicId, doomed.id],
    );
    const cId = cRes.rows[0]!.id;
    commentIds.push(cId);

    const gaRes = await pool.query<{ id: string }>(
      `INSERT INTO "giveaways" ("owner_id", "topic_id", "official", "entry_mode", "allow_op", "result_visibility", "title", "description", "starts_at", "closes_at", "draw_at", "max_entries", "minimum", "state")
       VALUES ($1, $2, false, 'comment', false, 'public_floor', 'M6 注销测试抽奖', 'desc', now() - interval '2 day', now() - interval '1 day', now() - interval '12 hour', 10, 1, 'drawn')
       RETURNING "id"::text`,
      [adminId, gaTopicId],
    );
    const gaId = gaRes.rows[0]!.id;
    giveawayIds.push(gaId);

    const entryRes = await pool.query<{ id: string }>(
      `INSERT INTO "giveaway_entries" ("giveaway_id", "user_id", "ticket", "source_comment_id", "source_version", "entered_at", "accepted_at", "state", "eligible")
       VALUES ($1, $2, $3, $4, 1, now() - interval '36 hour', now() - interval '36 hour', 'not_selected', true)
       RETURNING "id"::text`,
      [gaId, doomed.id, `T-M6-${tag}`, cId],
    );
    const entryId = entryRes.rows[0]!.id;

    const unitRes = await pool.query<{ id: string }>(
      `INSERT INTO "prize_units" ("giveaway_id", "ordinal", "kind", "label", "state")
       VALUES ($1, 1, 'physical', '奖品A', 'reserved')
       RETURNING "id"::text`,
      [gaId],
    );
    await pool.query(
      `INSERT INTO "awards" ("giveaway_id", "unit_id", "entry_id", "round", "status", "expires_at")
       VALUES ($1, $2, $3, 1, 'claimed', now() + interval '7 day')`,
      [gaId, unitRes.rows[0]!.id, entryId],
    );

    // R033：注销前 public_floor 可见楼号 12
    const beforeResults = await listPublicGiveawayResults(gaId);
    expect(beforeResults[0]?.floor).toBe(12);
    expect(beforeResults[0]?.sourceUrl).toContain("#floor-12");

    // 申请注销 -> 冷静期内撤销恢复
    const reqDel = await requestAccountDeletion({
      userId: doomed.id,
      usernameInput: doomed.username,
      confirm: true,
      recentlyElevated: true,
      requestId: `req_m6_del1_${tag}`,
    });
    expect(reqDel.jobId).toBeTruthy();

    const cancelled = await cancelAccountDeletion({
      token: reqDel.cancelToken,
      proof: doomed.username,
      requestId: `req_m6_cdel_${tag}`,
    });
    expect(cancelled.status).toBe("active");

    // 执行彻底注销擦除
    const erased = await executeUserErasure(doomed.id, {
      requestId: `req_m6_erase_${tag}`,
    });
    expect(erased.alreadyErased).toBe(false);

    // X036：候补候选被标记 eligible=false, state='withdrawn'，不会再被补位
    const geAfter = await pool.query<{ eligible: boolean; state: string }>(
      `SELECT "eligible", "state" FROM "giveaway_entries" WHERE "id" = $1`,
      [entryId],
    );
    expect(geAfter.rows[0]?.eligible).toBe(false);
    expect(geAfter.rows[0]?.state).toBe("withdrawn");

    // R034：公开楼号注销后彻底隐藏楼号与跳转链接，显示「已注销」
    const afterResults = await listPublicGiveawayResults(gaId);
    expect(afterResults[0]?.maskedName).toBe("已注销");
    expect(afterResults[0]?.floor).toBeUndefined();
    expect(afterResults[0]?.sourceUrl).toBeUndefined();

    // 删除墓碑重放测试：模拟从备份快照恢复该用户为 active -> 运行 replayErasureTombstones -> 再次彻底擦除
    await pool.query(
      `UPDATE "users" SET "status" = 'active', "display_name" = 'RestoredFromBackup' WHERE "id" = $1`,
      [doomed.id],
    );
    const replay = await replayErasureTombstones({ dryRun: false });
    expect(replay.matched).toBeGreaterThanOrEqual(1);
    const uFinal = await pool.query<{ status: string; display_name: string }>(
      `SELECT "status", "display_name" FROM "users" WHERE "id" = $1`,
      [doomed.id],
    );
    expect(uFinal.rows[0]?.status).toBe("erased");
    expect(uFinal.rows[0]?.display_name).toBe("已注销用户");
  });
});
