import net from "node:net";

export type WorkMediaScanStatus =
  | "clean"
  | "infected"
  | "db_stale"
  | "unavailable"
  | "error";

export interface WorkMediaScanResult {
  status: WorkMediaScanStatus;
  engine: string;
  signatureDbUpdatedAt: Date | null;
  rawDetail: string;
  checkedAt: Date;
}

export interface WorkMediaScanner {
  readonly engine: string;
  scan(buffer: Buffer, options?: { signal?: AbortSignal }): Promise<WorkMediaScanResult>;
}

export interface ClamdScannerConfig {
  host: string;
  port: number;
  timeoutMs: number;
  maxDbAgeHours: number;
  chunkSize?: number;
  now?: () => Date;
}

const DEFAULT_CLAMD_PORT = 3310;
const DEFAULT_CLAMD_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_DB_AGE_HOURS = 48;
const DEFAULT_CHUNK_SIZE = 64 * 1024;
const MAX_REPLY_BYTES = 4096;

function sanitizeDetail(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/**
 * 解析 clamd `zVERSION` 响应（如 `ClamAV 1.3.1/27254/Mon Apr 15 08:25:11 2024`）。
 */
export function parseClamdVersionReply(rawReply: string): {
  engine: string;
  signatureDbVersion: string | null;
  signatureDbUpdatedAt: Date | null;
  sanitized: string;
} {
  const sanitized = sanitizeDetail(rawReply);
  if (!sanitized) {
    return {
      engine: "clamd",
      signatureDbVersion: null,
      signatureDbUpdatedAt: null,
      sanitized: "",
    };
  }
  const parts = sanitized.split("/").map((p) => p.trim());
  const engine = parts[0] && parts[0].length > 0 ? parts[0].slice(0, 64) : "clamd";
  const signatureDbVersion = parts[1] && parts[1].length > 0 ? parts[1].slice(0, 32) : null;
  let signatureDbUpdatedAt: Date | null = null;

  if (parts.length >= 3) {
    const datePart = parts.slice(2).join("/").trim();
    const parsedMs = Date.parse(datePart);
    if (Number.isFinite(parsedMs)) {
      signatureDbUpdatedAt = new Date(parsedMs);
    }
  }

  return {
    engine,
    signatureDbVersion,
    signatureDbUpdatedAt,
    sanitized,
  };
}

function sendClamdTcpRequest(params: {
  host: string;
  port: number;
  timeoutMs: number;
  signal?: AbortSignal;
  writePayload: (socket: net.Socket) => void;
}): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (params.signal?.aborted) {
      reject(new Error("扫描请求已取消"));
      return;
    }

    const socket = new net.Socket();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      if (params.signal) {
        params.signal.removeEventListener("abort", onAbort);
      }
      socket.removeAllListeners();
      socket.destroy();
    };

    const finishOk = (reply: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(reply);
    };

    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      finishErr(new Error("扫描请求被中止"));
    };

    if (params.signal) {
      params.signal.addEventListener("abort", onAbort, { once: true });
    }

    socket.setTimeout(params.timeoutMs);

    socket.on("timeout", () => {
      finishErr(new Error(`扫描连接超时（>${params.timeoutMs}ms）`));
    });

    socket.on("error", (err) => {
      finishErr(err);
    });

    socket.on("data", (chunk: Buffer) => {
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_REPLY_BYTES) {
        finishErr(new Error("扫描服务返回内容异常过长"));
        return;
      }
      chunks.push(chunk);
      const nulIndex = chunk.indexOf(0x00);
      if (nulIndex !== -1) {
        const merged = Buffer.concat(chunks);
        const end = merged.indexOf(0x00);
        const reply = merged.subarray(0, end >= 0 ? end : merged.byteLength).toString("utf8");
        finishOk(reply);
      }
    });

    socket.on("end", () => {
      if (settled) return;
      const merged = Buffer.concat(chunks);
      const end = merged.indexOf(0x00);
      const reply = merged.subarray(0, end >= 0 ? end : merged.byteLength).toString("utf8");
      finishOk(reply);
    });

    socket.connect(params.port, params.host, () => {
      try {
        params.writePayload(socket);
      } catch (err) {
        finishErr(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}

/**
 * 真实 ClamAV TCP 协议适配器（zVERSION + zINSTREAM）。
 * 严格遵循失败关闭原则：未配置、连接拒绝、超时、库龄超期、畸形响应或异常一律禁止放行。
 */
export class ClamdScannerAdapter implements WorkMediaScanner {
  public readonly engine = "clamd";
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;
  private readonly maxDbAgeHours: number;
  private readonly chunkSize: number;
  private readonly now: () => Date;

  constructor(config: Partial<ClamdScannerConfig> = {}) {
    const envPort = Number.parseInt(process.env.CLAMD_PORT ?? "", 10);
    const envTimeout = Number.parseInt(process.env.CLAMD_TIMEOUT_MS ?? "", 10);
    const envMaxAge = Number.parseFloat(process.env.WORK_SCANNER_MAX_DB_AGE_HOURS ?? "");

    this.host = (config.host ?? process.env.CLAMD_HOST ?? "").trim();
    this.port =
      config.port ??
      (Number.isInteger(envPort) && envPort > 0 && envPort <= 65535 ? envPort : DEFAULT_CLAMD_PORT);
    this.timeoutMs =
      config.timeoutMs ??
      (Number.isInteger(envTimeout) && envTimeout >= 500 ? envTimeout : DEFAULT_CLAMD_TIMEOUT_MS);
    this.maxDbAgeHours =
      config.maxDbAgeHours ??
      (Number.isFinite(envMaxAge) && envMaxAge > 0 ? envMaxAge : DEFAULT_MAX_DB_AGE_HOURS);
    this.chunkSize = Math.max(1024, config.chunkSize ?? DEFAULT_CHUNK_SIZE);
    this.now = config.now ?? (() => new Date());
  }

  public async scan(
    buffer: Buffer,
    options: { signal?: AbortSignal } = {},
  ): Promise<WorkMediaScanResult> {
    const checkedAt = this.now();

    if (!this.host) {
      return {
        status: "unavailable",
        engine: this.engine,
        signatureDbUpdatedAt: null,
        rawDetail: "未配置扫描服务地址（CLAMD_HOST）",
        checkedAt,
      };
    }

    if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
      return {
        status: "error",
        engine: this.engine,
        signatureDbUpdatedAt: null,
        rawDetail: "待扫描缓冲区为空",
        checkedAt,
      };
    }

    // 第一步：查询引擎版本与特征库时间，强制执行库龄上限校验
    let engineName = this.engine;
    let signatureDbUpdatedAt: Date | null = null;
    try {
      const versionReply = await sendClamdTcpRequest({
        host: this.host,
        port: this.port,
        timeoutMs: this.timeoutMs,
        signal: options.signal,
        writePayload: (socket) => {
          socket.write(Buffer.from("zVERSION\0", "ascii"));
        },
      });

      const parsedVersion = parseClamdVersionReply(versionReply);
      engineName = parsedVersion.engine;
      signatureDbUpdatedAt = parsedVersion.signatureDbUpdatedAt;

      if (!signatureDbUpdatedAt) {
        return {
          status: "db_stale",
          engine: engineName,
          signatureDbUpdatedAt: null,
          rawDetail: parsedVersion.sanitized
            ? `无法解析病毒库更新时间：${parsedVersion.sanitized}`
            : "扫描服务未返回病毒库版本信息",
          checkedAt,
        };
      }

      const ageMs = checkedAt.getTime() - signatureDbUpdatedAt.getTime();
      const maxAgeMs = this.maxDbAgeHours * 60 * 60 * 1000;
      if (ageMs > maxAgeMs) {
        const ageHours = Math.round((ageMs / 3_600_000) * 10) / 10;
        return {
          status: "db_stale",
          engine: engineName,
          signatureDbUpdatedAt,
          rawDetail: `病毒库已过期（约 ${ageHours} 小时前更新，超过上限 ${this.maxDbAgeHours} 小时）`,
          checkedAt,
        };
      }
    } catch (err) {
      return {
        status: "unavailable",
        engine: engineName,
        signatureDbUpdatedAt: null,
        rawDetail: sanitizeDetail(
          `扫描服务版本探针失败：${err instanceof Error ? err.message : String(err)}`,
        ),
        checkedAt,
      };
    }

    // 第二步：通过 zINSTREAM 流式传输待检测字节
    try {
      const scanReply = await sendClamdTcpRequest({
        host: this.host,
        port: this.port,
        timeoutMs: this.timeoutMs,
        signal: options.signal,
        writePayload: (socket) => {
          socket.write(Buffer.from("zINSTREAM\0", "ascii"));
          const lenBuf = Buffer.allocUnsafe(4);
          for (let offset = 0; offset < buffer.byteLength; offset += this.chunkSize) {
            const slice = buffer.subarray(
              offset,
              Math.min(offset + this.chunkSize, buffer.byteLength),
            );
            lenBuf.writeUInt32BE(slice.byteLength, 0);
            socket.write(Buffer.from(lenBuf));
            socket.write(slice);
          }
          socket.write(Buffer.from([0x00, 0x00, 0x00, 0x00]));
        },
      });

      const detail = sanitizeDetail(scanReply);
      if (/^stream:\s*OK$/i.test(detail)) {
        return {
          status: "clean",
          engine: engineName,
          signatureDbUpdatedAt,
          rawDetail: detail,
          checkedAt,
        };
      }

      if (/^stream:\s*.+\s+FOUND$/i.test(detail)) {
        return {
          status: "infected",
          engine: engineName,
          signatureDbUpdatedAt,
          rawDetail: detail,
          checkedAt,
        };
      }

      if (/ERROR$/i.test(detail)) {
        return {
          status: "error",
          engine: engineName,
          signatureDbUpdatedAt,
          rawDetail: detail,
          checkedAt,
        };
      }

      return {
        status: "unavailable",
        engine: engineName,
        signatureDbUpdatedAt,
        rawDetail: detail ? `无法识别扫描响应：${detail}` : "扫描服务返回空响应",
        checkedAt,
      };
    } catch (err) {
      return {
        status: "unavailable",
        engine: engineName,
        signatureDbUpdatedAt,
        rawDetail: sanitizeDetail(
          `扫描流传输失败：${err instanceof Error ? err.message : String(err)}`,
        ),
        checkedAt,
      };
    }
  }
}

export function createWorkMediaScannerFromEnv(): WorkMediaScanner {
  return new ClamdScannerAdapter();
}
