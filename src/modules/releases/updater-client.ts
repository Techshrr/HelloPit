import { AppError } from "@/lib/http/errors";
import { signUpdaterRequest, UPDATER_HEADERS } from "./manifest";
import type { SignedReleaseEnvelope } from "./manifest";
import type { UpdaterCapabilityName, UpgradeJobRecord } from "../../../updater/state-machine";

export interface UpdaterClientConfig {
  baseUrl?: string;
  internalSecret?: string;
  timeoutMs?: number;
}

export interface UpdaterJobResponse {
  ok: boolean;
  data?: UpgradeJobRecord;
  error?: {
    code: string;
    message: string;
    missingCapabilities?: UpdaterCapabilityName[];
  };
}

export interface UpdaterHealthStatus {
  ok: boolean;
  mode: string;
  stage: string;
  maintenanceMode: boolean;
  capabilities: Record<UpdaterCapabilityName, boolean>;
  missingCapabilities: UpdaterCapabilityName[];
}

function resolveClientConfig(override: UpdaterClientConfig = {}) {
  const baseUrl = (override.baseUrl ?? process.env.UPDATER_URL ?? "").trim().replace(/\/+$/, "");
  const internalSecret = (override.internalSecret ?? process.env.UPDATER_INTERNAL_SECRET ?? "").trim();
  const timeoutMs = override.timeoutMs ?? 15_000;
  return { baseUrl, internalSecret, timeoutMs };
}

/**
 * Web → Updater 内网受控 HMAC 客户端。
 * 严禁传递任意 URL、tag、命令或宿主挂载路径；仅允许固定路由与 releaseId/jobId。
 */
export class UpdaterClient {
  private readonly baseUrl: string;
  private readonly internalSecret: string;
  private readonly timeoutMs: number;

  constructor(config: UpdaterClientConfig = {}) {
    const resolved = resolveClientConfig(config);
    this.baseUrl = resolved.baseUrl;
    this.internalSecret = resolved.internalSecret;
    this.timeoutMs = resolved.timeoutMs;
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl && this.internalSecret.length >= 16);
  }

  private assertConfigured(): void {
    if (!this.isConfigured()) {
      throw new AppError("DEPENDENCY_UNAVAILABLE", {
        message: "受控升级器尚未启用或缺少内部通信密钥",
      });
    }
  }

  async getHealth(timeoutMs = 1500): Promise<UpdaterHealthStatus | null> {
    if (!this.baseUrl) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(300, timeoutMs));
    try {
      const response = await fetch(`${this.baseUrl}/internal/healthz`, {
        method: "GET",
        headers: { "cache-control": "no-store" },
        signal: controller.signal,
      });
      if (!response.ok) return null;
      return (await response.json()) as UpdaterHealthStatus;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async postAction(
    canonicalPath: "/internal/check" | "/internal/apply" | "/internal/rollback",
    payload: {
      releaseId: string;
      jobId: string;
      signedManifest?: SignedReleaseEnvelope;
    },
  ): Promise<{ status: number; body: UpdaterJobResponse }> {
    this.assertConfigured();
    const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
    const signed = signUpdaterRequest({
      secret: this.internalSecret,
      method: "POST",
      canonicalPath,
      body: rawBody,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}${canonicalPath}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signed.headers,
        },
        body: rawBody,
        signal: controller.signal,
      });
      const json = (await response.json().catch(() => ({
        ok: false,
        error: { code: "INVALID_RESPONSE", message: "升级器返回了非 JSON 响应" },
      }))) as UpdaterJobResponse;
      return { status: response.status, body: json };
    } catch (err) {
      throw new AppError("DEPENDENCY_UNAVAILABLE", {
        message: "无法连接隔离升级器服务",
        details: { reason: err instanceof Error ? err.name : "FETCH_ERROR" },
      });
    } finally {
      clearTimeout(timer);
    }
  }

  check(releaseId: string, jobId: string, signedManifest?: SignedReleaseEnvelope) {
    return this.postAction("/internal/check", { releaseId, jobId, signedManifest });
  }

  apply(releaseId: string, jobId: string, signedManifest?: SignedReleaseEnvelope) {
    return this.postAction("/internal/apply", { releaseId, jobId, signedManifest });
  }

  rollback(releaseId: string, jobId: string, signedManifest?: SignedReleaseEnvelope) {
    return this.postAction("/internal/rollback", { releaseId, jobId, signedManifest });
  }

  async openStream(jobId: string, lastEventId?: string): Promise<Response> {
    this.assertConfigured();
    const canonicalPath = `/internal/stream/${jobId}`;
    const signed = signUpdaterRequest({
      secret: this.internalSecret,
      method: "GET",
      canonicalPath,
      body: "",
    });
    const headers: Record<string, string> = {
      ...signed.headers,
      accept: "text/event-stream",
    };
    if (lastEventId) {
      headers["last-event-id"] = lastEventId;
    }
    if (!headers[UPDATER_HEADERS.bodySha256]) {
      headers[UPDATER_HEADERS.bodySha256] = signed.bodySha256;
    }
    return fetch(`${this.baseUrl}${canonicalPath}`, {
      method: "GET",
      headers,
    });
  }
}
