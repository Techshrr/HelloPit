export type RuntimeLeaseCheckResult =
  | { ok: true }
  | { ok: false; kind: "denied"; reason: string }
  | { ok: false; kind: "network"; reason: string };

export interface RuntimeLeaseHaltInfo {
  kind: "denied" | "deadline" | "network";
  reason: string;
}

export interface RuntimeLeaseMonitorOptions {
  /** 运行许可校验函数；必须尽量尊重传入的 AbortSignal 以便超时与取消 */
  check: (signal: AbortSignal) => Promise<RuntimeLeaseCheckResult>;
  /** 许可有效期上限（毫秒），独立于轮询完成，默认 45_000 */
  leaseMs?: number;
  /** 轮询间隔（毫秒），默认 15_000 */
  pollIntervalMs?: number;
  /** 单次校验请求超时（毫秒），默认 8_000 */
  requestTimeoutMs?: number;
  /** 连续网络失败/超时停止阈值，默认 2 */
  maxConsecutiveNetworkFailures?: number;
  /** 当前页面是否处于后台隐藏态 */
  isHidden?: () => boolean;
  /** 许可失效或被拒绝时的停止回调 */
  onHalt: (info: RuntimeLeaseHaltInfo) => void;
  /** 切到后台时立即暂停回调 */
  onSuspend?: () => void;
  /** 切回前台重新核验状态变化回调 */
  onResuming?: (resuming: boolean) => void;
  /** 校验通过（含启动确认、周期续期与切前台恢复）回调 */
  onVerified?: (verifiedAtMs: number) => void;
}

export interface RuntimeLeaseState {
  active: boolean;
  suspended: boolean;
  epoch: number;
  deadlineAtMs: number | null;
  lastVerifiedAtMs: number | null;
  consecutiveNetworkFailures: number;
}

export interface RuntimeLeaseMonitor {
  /** 启动或重新授权监控（递增 epoch；默认先核验，若刚刚核验过可传 verifiedNow: true） */
  start: (options?: { verifiedNow?: boolean }) => Promise<boolean>;
  /** 页面前后台切换通知：切后台立即暂停并清理定时，切前台先核验再决定恢复 */
  onVisibilityChange: (hidden: boolean) => void;
  /** 停止监控并释放全部定时器与进行中请求（不触发 onHalt，允许后续重新 start） */
  stop: () => void;
  /** 彻底销毁监控（释放资源且不再允许 start） */
  dispose: () => void;
  /** 获取当前运行许可状态快照 */
  getState: () => RuntimeLeaseState;
}

export const DEFAULT_RUNTIME_LEASE_MS = 45_000;
export const DEFAULT_RUNTIME_POLL_INTERVAL_MS = 15_000;
export const DEFAULT_RUNTIME_REQUEST_TIMEOUT_MS = 8_000;
export const DEFAULT_MAX_CONSECUTIVE_NETWORK_FAILURES = 2;

/**
 * 发起一次支持 AbortSignal 的运行许可校验请求。
 */
export async function fetchRuntimeAllowanceWithSignal(
  pollUrl: string,
  signal?: AbortSignal,
): Promise<RuntimeLeaseCheckResult> {
  try {
    const res = await fetch(pollUrl, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });

    if (res.status === 403 || res.status === 404 || res.status === 410) {
      let reason = "该作品或版本运行入口已停用，体验已立即停止。";
      try {
        const body = (await res.json()) as {
          error?: { message?: string };
          data?: { reason?: string };
          reason?: string;
        };
        const msg = body?.data?.reason || body?.reason || body?.error?.message;
        if (typeof msg === "string" && msg.trim()) {
          reason = msg.trim();
        }
      } catch {
        // 忽略非 JSON 错误体
      }
      return { ok: false, kind: "denied", reason };
    }

    if (!res.ok) {
      return {
        ok: false,
        kind: "network",
        reason: `运行许可校验暂不可用（HTTP ${res.status}），为确保安全已暂停运行，请稍后重试。`,
      };
    }

    const json = (await res.json()) as {
      ok?: boolean;
      data?: { allowed?: boolean; reason?: string };
      allowed?: boolean;
      reason?: string;
    };
    const payload = json?.data ?? json;
    if (payload?.allowed === true) {
      return { ok: true };
    }
    return {
      ok: false,
      kind: "denied",
      reason: payload?.reason || "该模块运行许可已撤销或暂未允许运行，体验已停止。",
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return {
        ok: false,
        kind: "network",
        reason: "运行许可校验请求已超时或被取消，为确保安全已暂停运行。",
      };
    }
    return {
      ok: false,
      kind: "network",
      reason: "无法连接运行许可校验服务，为确保安全已暂停启动或运行，请检查网络后重新校验。",
    };
  }
}

/**
 * 创建独立于轮询完成的运行许可监控器：
 * - 使用独立的 deadline setTimeout（默认 45s），即使请求挂起也准时触发停止；
 * - 每次校验请求带独立 AbortController 与超时（默认 8s）；
 * - 维护单调递增 epoch，旧 epoch 或到期后的迟到响应严格丢弃，绝不延长或复活许可；
 * - 明确 denied 立即停止；
 * - 切后台立即暂停并清除定时，切前台先重新核验通过后再恢复运行。
 */
export function createRuntimeLeaseMonitor(
  options: RuntimeLeaseMonitorOptions,
): RuntimeLeaseMonitor {
  const leaseMs = Math.max(100, options.leaseMs ?? DEFAULT_RUNTIME_LEASE_MS);
  const pollIntervalMs = Math.max(50, options.pollIntervalMs ?? DEFAULT_RUNTIME_POLL_INTERVAL_MS);
  const requestTimeoutMs = Math.max(
    50,
    options.requestTimeoutMs ?? DEFAULT_RUNTIME_REQUEST_TIMEOUT_MS,
  );
  const maxFailures = Math.max(
    1,
    options.maxConsecutiveNetworkFailures ?? DEFAULT_MAX_CONSECUTIVE_NETWORK_FAILURES,
  );
  const isHidden = options.isHidden ?? (() => false);

  let active = false;
  let disposed = false;
  let suspended = false;
  let epoch = 0;
  let deadlineAtMs: number | null = null;
  let lastVerifiedAtMs: number | null = null;
  let consecutiveNetworkFailures = 0;

  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let requestTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const clearTimers = () => {
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer);
      deadlineTimer = null;
    }
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (requestTimeoutTimer !== null) {
      clearTimeout(requestTimeoutTimer);
      requestTimeoutTimer = null;
    }
  };

  const abortInFlight = () => {
    if (activeController !== null) {
      const controller = activeController;
      activeController = null;
      controller.abort();
    }
  };

  const clearRuntimeResources = () => {
    clearTimers();
    abortInFlight();
  };

  const haltInternal = (info: RuntimeLeaseHaltInfo) => {
    if (disposed) return;
    epoch += 1;
    active = false;
    suspended = false;
    deadlineAtMs = null;
    clearRuntimeResources();
    options.onHalt(info);
  };

  const schedulePoll = (expectedEpoch: number) => {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (!active || disposed || suspended || epoch !== expectedEpoch) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (!active || disposed || suspended || epoch !== expectedEpoch) return;
      if (isHidden()) {
        onVisibilityChange(true);
        return;
      }
      void performCheck("poll", expectedEpoch);
    }, pollIntervalMs);
  };

  const armDeadline = (verifiedAt: number, expectedEpoch: number) => {
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer);
      deadlineTimer = null;
    }
    lastVerifiedAtMs = verifiedAt;
    deadlineAtMs = verifiedAt + leaseMs;
    deadlineTimer = setTimeout(() => {
      deadlineTimer = null;
      if (!active || disposed || suspended || epoch !== expectedEpoch) return;
      haltInternal({
        kind: "deadline",
        reason: `距上次成功核验运行许可已达 ${Math.round(leaseMs / 1000)} 秒上限，已自动停止运行。请确认网络后点击重新校验恢复。`,
      });
    }, leaseMs);
  };

  const performCheck = (mode: "start" | "poll" | "resume", expectedEpoch: number): Promise<boolean> => {
    // 取消上一个尚未结束的校验请求，防止旧响应乱序回写
    abortInFlight();
    if (requestTimeoutTimer !== null) {
      clearTimeout(requestTimeoutTimer);
      requestTimeoutTimer = null;
    }

    const controller = new AbortController();
    activeController = controller;
    let settled = false;

    return new Promise<boolean>((resolve) => {
      const handleFailure = (result: Extract<RuntimeLeaseCheckResult, { ok: false }>) => {
        if (settled) return;
        settled = true;
        if (activeController === controller) activeController = null;
        if (requestTimeoutTimer !== null) {
          clearTimeout(requestTimeoutTimer);
          requestTimeoutTimer = null;
        }
        if (disposed || !active || epoch !== expectedEpoch) {
          resolve(false);
          return;
        }
        if (mode === "resume") {
          options.onResuming?.(false);
        }

        if (result.kind === "denied") {
          haltInternal({ kind: "denied", reason: result.reason });
          resolve(false);
          return;
        }

        // 启动前或切前台恢复校验采用 fail-closed，任何异常都拒绝进入运行态
        if (mode === "start" || mode === "resume") {
          haltInternal({ kind: "network", reason: result.reason });
          resolve(false);
          return;
        }

        consecutiveNetworkFailures += 1;
        const expired = deadlineAtMs !== null && Date.now() >= deadlineAtMs;
        if (expired) {
          haltInternal({
            kind: "deadline",
            reason: `超过 ${Math.round(leaseMs / 1000)} 秒未能完成运行许可校验，已自动停止运行。请确认网络后点击重新校验恢复。`,
          });
          resolve(false);
          return;
        }
        if (consecutiveNetworkFailures >= maxFailures) {
          haltInternal({
            kind: "network",
            reason: `连续 ${maxFailures} 次无法连接运行许可校验服务，已自动停止运行。请检查网络后点击重新校验恢复。`,
          });
          resolve(false);
          return;
        }
        schedulePoll(expectedEpoch);
        resolve(false);
      };

      const handleSuccess = () => {
        if (settled) return;
        settled = true;
        if (activeController === controller) activeController = null;
        if (requestTimeoutTimer !== null) {
          clearTimeout(requestTimeoutTimer);
          requestTimeoutTimer = null;
        }
        if (disposed || !active || epoch !== expectedEpoch) {
          resolve(false);
          return;
        }

        const now = Date.now();
        // 严格防迟到续命：若已过许可上限，直接停止而不是延长
        if (mode === "poll" && deadlineAtMs !== null && now >= deadlineAtMs) {
          haltInternal({
            kind: "deadline",
            reason: `距上次成功核验运行许可已达 ${Math.round(leaseMs / 1000)} 秒上限，已自动停止运行。请确认网络后点击重新校验恢复。`,
          });
          resolve(false);
          return;
        }

        consecutiveNetworkFailures = 0;
        suspended = false;
        armDeadline(now, expectedEpoch);
        options.onVerified?.(now);
        if (mode === "resume") {
          options.onResuming?.(false);
        }
        schedulePoll(expectedEpoch);
        resolve(true);
      };

      requestTimeoutTimer = setTimeout(() => {
        requestTimeoutTimer = null;
        if (settled) return;
        controller.abort();
        handleFailure({
          ok: false,
          kind: "network",
          reason: `运行许可校验超时（超过 ${Math.round(requestTimeoutMs / 1000)} 秒未响应），为确保安全已暂停运行，请稍后重试。`,
        });
      }, requestTimeoutMs);

      Promise.resolve()
        .then(() => options.check(controller.signal))
        .then(
          (res) => {
            if (res.ok) handleSuccess();
            else handleFailure(res);
          },
          () => {
            handleFailure({
              ok: false,
              kind: "network",
              reason: "无法连接运行许可校验服务，为确保安全已暂停启动或运行，请检查网络后重新校验。",
            });
          },
        );
    });
  };

  const stop = () => {
    epoch += 1;
    active = false;
    suspended = false;
    deadlineAtMs = null;
    consecutiveNetworkFailures = 0;
    clearRuntimeResources();
  };

  const onVisibilityChange = (hidden: boolean) => {
    if (!active || disposed) return;
    if (hidden) {
      if (suspended) return;
      epoch += 1;
      suspended = true;
      deadlineAtMs = null;
      clearRuntimeResources();
      options.onSuspend?.();
      return;
    }

    if (!suspended) return;
    epoch += 1;
    const resumeEpoch = epoch;
    consecutiveNetworkFailures = 0;
    clearRuntimeResources();
    options.onResuming?.(true);
    void performCheck("resume", resumeEpoch);
  };

  const start = async (startOpts?: { verifiedNow?: boolean }): Promise<boolean> => {
    if (disposed) return false;
    epoch += 1;
    const startEpoch = epoch;
    clearRuntimeResources();
    active = true;
    consecutiveNetworkFailures = 0;

    if (isHidden()) {
      suspended = true;
      deadlineAtMs = null;
      options.onSuspend?.();
      return false;
    }

    if (startOpts?.verifiedNow) {
      const now = Date.now();
      suspended = false;
      armDeadline(now, startEpoch);
      options.onVerified?.(now);
      schedulePoll(startEpoch);
      return true;
    }

    suspended = true;
    return performCheck("start", startEpoch);
  };

  const dispose = () => {
    disposed = true;
    stop();
  };

  return {
    start,
    onVisibilityChange,
    stop,
    dispose,
    getState: () => ({
      active,
      suspended,
      epoch,
      deadlineAtMs,
      lastVerifiedAtMs,
      consecutiveNetworkFailures,
    }),
  };
}
