import http from "node:http";
import { NonceStore, verifyUpdaterRequest } from "./hmac";
import {
  verifySignedManifest,
  type SignedReleaseEnvelope,
  type VerifyManifestPolicy,
} from "./manifest";
import { UpgradeStateMachine, type UpdaterHooks } from "./state-machine";

export interface UpdaterServerConfig {
  internalSecret: string;
  trustedPublicKeys: Record<string, string>;
  allowedRepos: string[];
  currentVersion: string;
  currentSequence: number;
  initialDigest?: string;
  /** 按 releaseId 预载的离线签名清单包 */
  manifestRegistry?: Map<string, SignedReleaseEnvelope>;
  hooks?: UpdaterHooks;
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_BODY_BYTES = 128 * 1024;

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error("BODY_TOO_LARGE"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

/**
 * 仅接受严格白名单字段（releaseId, jobId），禁止任意 URL/tag/command/mount。
 */
function parseStrictJobPayload(body: Buffer): {
  ok: true;
  releaseId: string;
  jobId: string;
  signedManifest?: SignedReleaseEnvelope;
} | { ok: false; message: string } {
  let obj: unknown;
  try {
    obj = JSON.parse(body.toString("utf8"));
  } catch {
    return { ok: false, message: "请求体不是合法 JSON" };
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, message: "请求体必须是对象" };
  }
  const record = obj as Record<string, unknown>;
  const allowedKeys = new Set(["releaseId", "jobId", "signedManifest"]);
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, message: `禁止传递未授权字段: ${key}` };
    }
  }
  if (typeof record.releaseId !== "string" || !SAFE_ID_PATTERN.test(record.releaseId)) {
    return { ok: false, message: "releaseId 非法" };
  }
  if (typeof record.jobId !== "string" || !SAFE_ID_PATTERN.test(record.jobId)) {
    return { ok: false, message: "jobId 非法" };
  }
  const out: {
    ok: true;
    releaseId: string;
    jobId: string;
    signedManifest?: SignedReleaseEnvelope;
  } = {
    ok: true,
    releaseId: record.releaseId,
    jobId: record.jobId,
  };
  if (record.signedManifest !== undefined) {
    const sm = record.signedManifest as Record<string, unknown>;
    if (
      !sm ||
      typeof sm !== "object" ||
      typeof sm.rawManifest !== "string" ||
      typeof sm.signatureBase64 !== "string"
    ) {
      return { ok: false, message: "signedManifest 结构非法" };
    }
    out.signedManifest = {
      rawManifest: sm.rawManifest,
      signatureBase64: sm.signatureBase64,
    };
  }
  return out;
}

/**
 * 创建隔离受控升级器 HTTP 服务。
 * 固定且仅暴露四个受 HMAC-SHA256 保护的端点：
 *   - POST /internal/check
 *   - POST /internal/apply
 *   - POST /internal/rollback
 *   - GET  /internal/stream/{jobId}
 * 严禁暴露任何通用 shell/command/exec/Docker 端点。
 */
export function createUpdaterServer(config: UpdaterServerConfig): {
  server: http.Server;
  stateMachine: UpgradeStateMachine;
  nonceStore: NonceStore;
} {
  const nonceStore = new NonceStore();
  const stateMachine = new UpgradeStateMachine(config.initialDigest, config.hooks);
  const registry = config.manifestRegistry ?? new Map<string, SignedReleaseEnvelope>();

  const buildPolicy = (allowRollback: boolean): VerifyManifestPolicy => ({
    trustedPublicKeys: config.trustedPublicKeys,
    allowedRepos: config.allowedRepos,
    currentVersion: config.currentVersion,
    currentSequence: config.currentSequence,
    allowRollback,
  });

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? "").toUpperCase();
    const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
    const canonicalPath = urlObj.pathname;

    // 仅匹配固定 4 路由，其他一律 404（无任何通用命令端点）
    const isCheck = canonicalPath === "/internal/check";
    const isApply = canonicalPath === "/internal/apply";
    const isRollback = canonicalPath === "/internal/rollback";
    const streamMatch = /^\/internal\/stream\/([A-Za-z0-9_-]{1,64})$/.exec(canonicalPath);

    if (!isCheck && !isApply && !isRollback && !streamMatch) {
      sendJson(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "未知升级器端点" } });
      return;
    }

    if ((isCheck || isApply || isRollback) && method !== "POST") {
      sendJson(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "仅支持 POST" } });
      return;
    }
    if (streamMatch && method !== "GET") {
      sendJson(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "仅支持 GET" } });
      return;
    }

    let body: Buffer = Buffer.alloc(0);
    if (method === "POST") {
      try {
        body = await readBody(req);
      } catch {
        sendJson(res, 413, { ok: false, error: { code: "TOO_LARGE", message: "请求体过大" } });
        return;
      }
    }

    // 所有方法均强制 HMAC-SHA256 + 60s 时间窗 + 180s nonce 防重放校验
    const auth = verifyUpdaterRequest({
      secret: config.internalSecret,
      method,
      canonicalPath,
      body,
      headers: req.headers,
      nonceStore,
    });
    if (!auth.ok) {
      sendJson(res, 401, {
        ok: false,
        error: { code: auth.code ?? "UNAUTHORIZED", message: auth.message ?? "HMAC 鉴权失败" },
      });
      return;
    }

    // SSE 进度流（支持按 jobId 或回退按 releaseId 查找最新任务，并支持 Last-Event-ID 断点续传）
    if (streamMatch) {
      const requestedId = streamMatch[1]!;
      const job = stateMachine.getJob(requestedId) ?? stateMachine.getLatestJobForRelease(requestedId);
      if (!job) {
        sendJson(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "升级任务不存在" } });
        return;
      }
      const jobId = job.jobId;
      const rawLastId =
        req.headers["last-event-id"] ?? urlObj.searchParams.get("lastEventId") ?? "0";
      const lastSeq = Number.parseInt(Array.isArray(rawLastId) ? rawLastId[0] ?? "0" : rawLastId, 10);
      const startSeq = Number.isFinite(lastSeq) && lastSeq >= 0 ? lastSeq : 0;

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "private, no-store, no-transform",
        connection: "keep-alive",
      });

      const writeEvent = (ev: { seq: number; stage: string; percent: number; message: string; at: string }) => {
        res.write(`id: ${ev.seq}\nevent: progress\ndata: ${JSON.stringify(ev)}\n\n`);
      };

      for (const ev of stateMachine.getEventsSince(jobId, startSeq)) {
        writeEvent(ev);
      }

      if (job.finishedAt) {
        res.write(`event: done\ndata: ${JSON.stringify({ jobId: job.jobId, stage: job.stage, maintenanceMode: job.maintenanceMode })}\n\n`);
        res.end();
        return;
      }

      const unsubscribe = stateMachine.subscribe(jobId, (ev) => {
        writeEvent(ev);
        if (ev.stage === "succeeded" || ev.stage === "rolled_back" || ev.stage === "maintenance") {
          res.write(`event: done\ndata: ${JSON.stringify({ jobId, stage: ev.stage, maintenanceMode: job.maintenanceMode })}\n\n`);
          unsubscribe();
          res.end();
        }
      });

      req.on("close", () => {
        unsubscribe();
      });
      return;
    }

    const parsed = parseStrictJobPayload(body);
    if (!parsed.ok) {
      sendJson(res, 400, { ok: false, error: { code: "VALIDATION_ERROR", message: parsed.message } });
      return;
    }

    const envelope = parsed.signedManifest ?? registry.get(parsed.releaseId);
    if (!envelope) {
      sendJson(res, 404, {
        ok: false,
        error: { code: "NOT_FOUND", message: "未找到已签名的发布清单" },
      });
      return;
    }

    const allowRollback = isRollback;
    const verified = verifySignedManifest(envelope, buildPolicy(allowRollback));
    if (!verified.ok || !verified.manifest) {
      sendJson(res, 422, {
        ok: false,
        error: {
          code: verified.code ?? "SIGNATURE_INVALID",
          message: verified.message ?? "发布清单校验失败",
        },
      });
      return;
    }

    try {
      if (isCheck) {
        const job = await stateMachine.runCheck({
          jobId: parsed.jobId,
          releaseId: parsed.releaseId,
          manifest: verified.manifest,
        });
        sendJson(res, job.stage === "succeeded" ? 200 : 409, { ok: job.stage === "succeeded", data: job });
        return;
      }
      if (isApply) {
        const job = await stateMachine.runApply({
          jobId: parsed.jobId,
          releaseId: parsed.releaseId,
          manifest: verified.manifest,
        });
        const status = job.stage === "maintenance" ? 503 : 200;
        if (status === 503) {
          res.setHeader("Retry-After", "15");
        }
        sendJson(res, status, { ok: job.stage === "succeeded", data: job });
        return;
      }
      const job = await stateMachine.runRollback({
        jobId: parsed.jobId,
        releaseId: parsed.releaseId,
        targetDigest: verified.manifest.imageDigest,
      });
      const status = job.stage === "maintenance" ? 503 : 200;
      if (status === 503) {
        res.setHeader("Retry-After", "15");
      }
      sendJson(res, status, { ok: job.stage === "rolled_back", data: job });
    } catch (err) {
      sendJson(res, 409, {
        ok: false,
        error: {
          code: "VERSION_CONFLICT",
          message: err instanceof Error ? err.message : "升级任务执行冲突",
        },
      });
    }
  });

  return { server, stateMachine, nonceStore };
}

if (require.main === module) {
  const port = Number.parseInt(process.env.UPDATER_PORT ?? "9100", 10);
  const host = process.env.UPDATER_HOST ?? "127.0.0.1";
  const secret = process.env.UPDATER_INTERNAL_SECRET ?? "";
  const allowedRepos = (process.env.ALLOWED_IMAGE_REPO ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const trustedPublicKeys: Record<string, string> = {};
  if (process.env.RELEASE_PUBLIC_KEY) {
    trustedPublicKeys[process.env.RELEASE_PUBLIC_KEY_ID ?? "default"] =
      process.env.RELEASE_PUBLIC_KEY.replace(/\\n/g, "\n");
  }

  const { server } = createUpdaterServer({
    internalSecret: secret,
    trustedPublicKeys,
    allowedRepos,
    currentVersion: process.env.APP_VERSION ?? "0.1.0",
    currentSequence: Number.parseInt(process.env.APP_SEQUENCE ?? "1", 10) || 1,
  });

  server.listen(port, host, () => {
    console.log(`[updater] listening on http://${host}:${port} (strict HMAC + Ed25519 mode)`);
  });
}
