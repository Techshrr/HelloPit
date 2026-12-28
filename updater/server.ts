import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createControlledUpdaterHooksFromEnv,
  readMaintenanceState,
  type UpdaterExecutionMode,
} from "./executors";
import { NonceStore, verifyUpdaterRequest } from "./hmac";
import {
  verifySignedManifest,
  type SignedReleaseEnvelope,
  type VerifyManifestPolicy,
} from "./manifest";
import {
  ALL_UPDATER_CAPABILITIES,
  UpgradeStateMachine,
  type UpdaterCapabilityName,
  type UpdaterHooks,
} from "./state-machine";

export interface UpdaterServerConfig {
  internalSecret: string;
  trustedPublicKeys: Record<string, string>;
  allowedRepos: string[];
  currentVersion: string;
  currentSequence: number;
  initialDigest?: string;
  executionMode?: UpdaterExecutionMode | "custom";
  maintenanceFile?: string | null;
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
 * 仅接受严格白名单字段（releaseId, jobId, signedManifest），禁止任意 URL/tag/command/mount。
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

function getMissingFromMap(caps: Record<UpdaterCapabilityName, boolean>): UpdaterCapabilityName[] {
  return ALL_UPDATER_CAPABILITIES.filter((name) => !caps[name]);
}

function resolveJobErrorHttpStatus(errorCode: string | null): number {
  if (errorCode === "CAPABILITY_MISSING" || errorCode === "EXECUTION_MODE_DISABLED") {
    return 503;
  }
  if (errorCode === "IRREVERSIBLE_MIGRATION") {
    return 422;
  }
  return 409;
}

/**
 * 创建隔离受控升级器 HTTP 服务。
 * 固定暴露：
 *   - GET  /internal/healthz        （无敏感信息健康与能力探测端点）
 *   - POST /internal/check          （HMAC-SHA256 保护）
 *   - POST /internal/apply          （HMAC-SHA256 保护）
 *   - POST /internal/rollback       （HMAC-SHA256 保护）
 *   - GET  /internal/stream/{jobId} （HMAC-SHA256 保护）
 * 严禁暴露任何通用 shell/command/exec/Docker 端点。
 */
export function createUpdaterServer(config: UpdaterServerConfig): {
  server: http.Server;
  stateMachine: UpgradeStateMachine;
  nonceStore: NonceStore;
} {
  const nonceStore = new NonceStore();
  const executionMode: UpdaterExecutionMode | "custom" = config.executionMode ?? "custom";
  const stateMachine = new UpgradeStateMachine(config.initialDigest, config.hooks ?? {});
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

    // 仅暴露无敏感信息的健康与能力探测端点（供容器 healthcheck 与管理后台状态提示）
    if (canonicalPath === "/internal/healthz") {
      if (method !== "GET") {
        sendJson(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "仅支持 GET" } });
        return;
      }
      const smState = stateMachine.getState();
      const fileMaint = readMaintenanceState(config.maintenanceFile);
      const capabilities = smState.capabilities;
      const missingCapabilities = getMissingFromMap(capabilities);
      sendJson(res, 200, {
        ok: true,
        mode: executionMode,
        stage: smState.stage,
        maintenanceMode: smState.maintenanceMode || Boolean(fileMaint?.enabled),
        capabilities,
        missingCapabilities,
      });
      return;
    }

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

    // 所有受保护端点均强制 HMAC-SHA256 + 60s 时间窗 + 180s nonce 防重放校验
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
        if (
          ev.stage === "succeeded" ||
          ev.stage === "rolled_back" ||
          ev.stage === "failed" ||
          ev.stage === "maintenance"
        ) {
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

    // 默认安全态：executionMode=disabled 时一律显式拒绝，绝不假成功
    if (executionMode === "disabled") {
      sendJson(res, 503, {
        ok: false,
        error: {
          code: "EXECUTION_MODE_DISABLED",
          message: "升级器当前处于 disabled 默认安全态，已拒绝执行升级操作",
        },
      });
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
        if (job.stage === "succeeded") {
          sendJson(res, 200, { ok: true, data: job });
          return;
        }
        sendJson(res, resolveJobErrorHttpStatus(job.errorCode), {
          ok: false,
          error: {
            code: job.errorCode ?? "CHECK_FAILED",
            message: job.events[job.events.length - 1]?.message ?? "升级预检失败",
            missingCapabilities: job.missingCapabilities,
          },
          data: job,
        });
        return;
      }

      if (isApply) {
        const job = await stateMachine.runApply({
          jobId: parsed.jobId,
          releaseId: parsed.releaseId,
          manifest: verified.manifest,
        });
        if (job.stage === "maintenance") {
          res.setHeader("Retry-After", "15");
          sendJson(res, 503, {
            ok: false,
            error: {
              code: job.errorCode ?? "MAINTENANCE_MODE",
              message: job.events[job.events.length - 1]?.message ?? "升级失败，系统停留在安全维护态（503）",
            },
            data: job,
          });
          return;
        }
        if (job.stage === "failed") {
          sendJson(res, resolveJobErrorHttpStatus(job.errorCode), {
            ok: false,
            error: {
              code: job.errorCode ?? "UPGRADE_STEP_FAILED",
              message: job.events[job.events.length - 1]?.message ?? "升级被拒绝或失败",
              missingCapabilities: job.missingCapabilities,
            },
            data: job,
          });
          return;
        }
        sendJson(res, 200, { ok: job.stage === "succeeded", data: job });
        return;
      }

      const job = await stateMachine.runRollback({
        jobId: parsed.jobId,
        releaseId: parsed.releaseId,
        targetDigest: verified.manifest.imageDigest,
      });
      if (job.stage === "maintenance") {
        res.setHeader("Retry-After", "15");
        sendJson(res, 503, {
          ok: false,
          error: {
            code: job.errorCode ?? "MAINTENANCE_MODE",
            message: job.events[job.events.length - 1]?.message ?? "回滚健康验证失败，停留在安全维护态（503）",
          },
          data: job,
        });
        return;
      }
      if (job.stage === "failed") {
        sendJson(res, resolveJobErrorHttpStatus(job.errorCode), {
          ok: false,
          error: {
            code: job.errorCode ?? "ROLLBACK_FAILED",
            message: job.events[job.events.length - 1]?.message ?? "回滚被拒绝",
            missingCapabilities: job.missingCapabilities,
          },
          data: job,
        });
        return;
      }
      sendJson(res, 200, { ok: job.stage === "rolled_back", data: job });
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

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectExecution) {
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

  const executor = createControlledUpdaterHooksFromEnv(process.env);
  const { server } = createUpdaterServer({
    internalSecret: secret,
    trustedPublicKeys,
    allowedRepos,
    currentVersion: process.env.APP_VERSION ?? "0.1.0",
    currentSequence: Number.parseInt(process.env.APP_SEQUENCE ?? "1", 10) || 1,
    initialDigest: process.env.UPDATER_INITIAL_DIGEST,
    executionMode: executor.mode,
    maintenanceFile: executor.maintenanceFile,
    hooks: executor.hooks,
  });

  const gracefulShutdown = () => {
    void executor.cleanup().finally(() => {
      server.close(() => {
        process.exit(0);
      });
      setTimeout(() => process.exit(0), 3000).unref();
    });
  };
  process.once("SIGTERM", gracefulShutdown);
  process.once("SIGINT", gracefulShutdown);

  server.listen(port, host, () => {
    console.log(
      `[updater] listening on http://${host}:${port} (mode=${executor.mode}, missing=${executor.missingCapabilities.length})`,
    );
  });
}
