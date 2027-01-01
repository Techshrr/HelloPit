/**
 * 跨设备阅读进度状态控制器（R5.2 04 / D03）：
 * - 显式管理 topicId、viewerId、maxSeenFloor、confirmedFloor、lastSentFloor、inFlight、generation、retryCount、pendingTimer、retryTimer
 * - 慢请求挂起期间收到更高楼层时先记录到 maxSeenFloor，当前请求完成后自动有界补发（无需再次滚动或离页）
 * - 区分“已发送（lastSentFloor）”与“已确认（confirmedFloor）”，失败后按有限指数退避重试（默认 500ms / 1s / 2s，最多 3 次）
 * - 切帖 / 切号（resetContext）或卸载（destroy）时递增 generation 隔离迟到响应，并无条件对旧上下文触发 keepalive flush
 */

export interface ReadProgressSnapshot {
  topicId: string;
  viewerId: string | null;
  maxSeenFloor: number;
  confirmedFloor: number;
  lastSentFloor: number;
  inFlight: boolean;
  generation: number;
  retryCount: number;
  maxRetries: number;
  hasPendingTimer: boolean;
  hasRetryTimer: boolean;
}

export interface ReadProgressSendResult {
  ok: boolean;
  lastReadFloor?: number;
}

export interface ReadProgressContext {
  topicId: string;
  viewerId?: string | null;
  initialLastReadFloor?: number;
}

export interface ReadProgressRequestParams {
  topicId: string;
  viewerId: string | null;
  lastReadFloor: number;
  generation: number;
}

export type TimerHandle = ReturnType<typeof setTimeout>;

export interface ReadProgressControllerOptions {
  topicId: string;
  viewerId?: string | null;
  initialLastReadFloor?: number;
  /** 常规上报节流延迟（毫秒），默认 1500ms */
  throttleMs?: number;
  /** 失败重试初始退避延迟（毫秒），默认 500ms（500 / 1000 / 2000） */
  baseRetryDelayMs?: number;
  /** 连续失败最大自动重试次数，默认 3 */
  maxRetries?: number;
  send: (params: ReadProgressRequestParams) => Promise<ReadProgressSendResult>;
  sendKeepalive?: (params: ReadProgressRequestParams) => void;
  onStateChange?: (snapshot: ReadProgressSnapshot) => void;
  setTimer?: (fn: () => void, ms: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
}

export interface ReadProgressController {
  reportSeen: (floor: number) => void;
  flushNow: () => Promise<void>;
  flushKeepalive: () => boolean;
  clearTimers: () => void;
  onVisibilityHidden: () => void;
  resetContext: (next: ReadProgressContext) => void;
  destroy: () => void;
  getState: () => ReadProgressSnapshot;
}

const DEFAULT_THROTTLE_MS = 1500;
const DEFAULT_BASE_RETRY_DELAY_MS = 500;
const DEFAULT_MAX_RETRIES = 3;

function normalizeFloor(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.floor(raw));
}

function normalizeViewerId(viewerId: string | null | undefined): string | null {
  return viewerId ?? null;
}

export function createReadProgressController(
  options: ReadProgressControllerOptions,
): ReadProgressController {
  const throttleMs = Math.max(0, options.throttleMs ?? DEFAULT_THROTTLE_MS);
  const baseRetryDelayMs = Math.max(0, options.baseRetryDelayMs ?? DEFAULT_BASE_RETRY_DELAY_MS);
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES));
  const setTimer = options.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => globalThis.clearTimeout(handle));

  let topicId = options.topicId;
  let viewerId = normalizeViewerId(options.viewerId);
  let maxSeenFloor = normalizeFloor(options.initialLastReadFloor);
  let confirmedFloor = maxSeenFloor;
  let lastSentFloor = maxSeenFloor;
  /**
   * 服务端已返回 ok=true 的最高尝试楼层（防止服务端权威裁剪返回值低于 candidate 时无限补发）。
   * 请求失败时绝不推进该水位，确保失败仍会按退避重试和触发 keepalive。
   */
  let settledAttemptFloor = maxSeenFloor;
  /** 当前上下文已触发 keepalive 的最高楼层，避免 visibilitychange -> pagehide 同上下文连发重复楼层。 */
  let lastKeepaliveFloor = maxSeenFloor;

  let inFlight = false;
  let generation = 0;
  let retryCount = 0;
  let retriesExhausted = false;
  let destroyed = false;

  let pendingTimer: TimerHandle | null = null;
  let retryTimer: TimerHandle | null = null;

  const getState = (): ReadProgressSnapshot => ({
    topicId,
    viewerId,
    maxSeenFloor,
    confirmedFloor,
    lastSentFloor,
    inFlight,
    generation,
    retryCount,
    maxRetries,
    hasPendingTimer: pendingTimer !== null,
    hasRetryTimer: retryTimer !== null,
  });

  const emitState = () => {
    options.onStateChange?.(getState());
  };

  const hasUnsyncedFloor = (): boolean =>
    maxSeenFloor > confirmedFloor && maxSeenFloor > settledAttemptFloor;

  const clearPendingTimer = () => {
    if (pendingTimer !== null) {
      clearTimer(pendingTimer);
      pendingTimer = null;
    }
  };

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimer(retryTimer);
      retryTimer = null;
    }
  };

  const clearTimers = () => {
    const hadTimer = pendingTimer !== null || retryTimer !== null;
    clearPendingTimer();
    clearRetryTimer();
    if (hadTimer) emitState();
  };

  const schedulePendingFlush = () => {
    if (destroyed || !hasUnsyncedFloor()) return;
    if (inFlight || pendingTimer !== null) return;
    clearRetryTimer();
    const scheduledGen = generation;
    pendingTimer = setTimer(() => {
      pendingTimer = null;
      if (destroyed || scheduledGen !== generation) return;
      emitState();
      void executeSend();
    }, throttleMs);
    emitState();
  };

  const scheduleRetry = () => {
    if (destroyed || !hasUnsyncedFloor()) return;
    if (inFlight || retryTimer !== null) return;
    if (retryCount >= maxRetries) {
      retriesExhausted = true;
      emitState();
      return;
    }
    retryCount += 1;
    const delayMs = baseRetryDelayMs * 2 ** (retryCount - 1);
    const scheduledGen = generation;
    clearPendingTimer();
    retryTimer = setTimer(() => {
      retryTimer = null;
      if (destroyed || scheduledGen !== generation) return;
      emitState();
      void executeSend();
    }, delayMs);
    emitState();
  };

  const executeSend = async (): Promise<void> => {
    if (destroyed || inFlight || !hasUnsyncedFloor()) return;
    clearPendingTimer();
    clearRetryTimer();

    const candidate = maxSeenFloor;
    const reqTopicId = topicId;
    const reqViewerId = viewerId;
    const reqGen = generation;

    inFlight = true;
    lastSentFloor = Math.max(lastSentFloor, candidate);
    emitState();

    let result: ReadProgressSendResult;
    try {
      result = await options.send({
        topicId: reqTopicId,
        viewerId: reqViewerId,
        lastReadFloor: candidate,
        generation: reqGen,
      });
    } catch {
      result = { ok: false };
    }

    // 迟到响应必须按 generation 严格丢弃，严禁污染新主题或新用户状态
    if (destroyed || reqGen !== generation) {
      return;
    }

    inFlight = false;

    if (result.ok) {
      const serverFloor =
        typeof result.lastReadFloor === "number" && Number.isFinite(result.lastReadFloor)
          ? Math.max(0, Math.floor(result.lastReadFloor))
          : candidate;
      confirmedFloor = Math.max(confirmedFloor, serverFloor);
      lastSentFloor = Math.max(lastSentFloor, serverFloor);
      settledAttemptFloor = Math.max(settledAttemptFloor, candidate, serverFloor);
      retryCount = 0;
      retriesExhausted = false;
      emitState();

      // 核心修复：慢请求完成期间若已推进更高楼层，自动有界补发
      if (hasUnsyncedFloor()) {
        schedulePendingFlush();
      }
      return;
    }

    // 失败不更新 confirmedFloor，也不更新 settledAttemptFloor，按有限指数退避重试
    emitState();
    scheduleRetry();
  };

  const flushKeepalive = (): boolean => {
    if (!options.sendKeepalive) return false;
    if (!hasUnsyncedFloor()) return false;
    const candidate = maxSeenFloor;
    if (candidate <= lastKeepaliveFloor) return false;

    lastKeepaliveFloor = candidate;
    lastSentFloor = Math.max(lastSentFloor, candidate);
    emitState();

    options.sendKeepalive({
      topicId,
      viewerId,
      lastReadFloor: candidate,
      generation,
    });
    return true;
  };

  const reportSeen = (floor: number) => {
    if (destroyed) return;
    const normalized = normalizeFloor(floor);
    if (normalized <= maxSeenFloor) return;

    maxSeenFloor = normalized;
    // 用户主动推进新楼层时重置重试计数与超限状态
    if (retryCount > 0 || retriesExhausted) {
      retryCount = 0;
      retriesExhausted = false;
      clearRetryTimer();
    }
    emitState();

    if (maxSeenFloor > Math.max(confirmedFloor, lastSentFloor) || hasUnsyncedFloor()) {
      schedulePendingFlush();
    }
  };

  const flushNow = async (): Promise<void> => {
    if (destroyed) return;
    clearPendingTimer();
    clearRetryTimer();
    await executeSend();
  };

  const onVisibilityHidden = () => {
    if (destroyed) return;
    clearTimers();
    // 隐藏事件重置重试配额，并无条件对未确认进度触发 keepalive
    retryCount = 0;
    retriesExhausted = false;
    flushKeepalive();
    emitState();
  };

  const resetContext = (next: ReadProgressContext) => {
    const nextTopicId = next.topicId;
    const nextViewerId = normalizeViewerId(next.viewerId);
    const sameContext = !destroyed && nextTopicId === topicId && nextViewerId === viewerId;
    if (sameContext) return;

    // 无论定时器是否为 null，只要旧上下文存在未确认进度，先向旧上下文保活上报
    if (!destroyed) {
      flushKeepalive();
    }

    clearPendingTimer();
    clearRetryTimer();
    generation += 1;
    destroyed = false;

    topicId = nextTopicId;
    viewerId = nextViewerId;
    const initial = normalizeFloor(next.initialLastReadFloor);
    maxSeenFloor = initial;
    confirmedFloor = initial;
    lastSentFloor = initial;
    settledAttemptFloor = initial;
    lastKeepaliveFloor = initial;
    inFlight = false;
    retryCount = 0;
    retriesExhausted = false;
    emitState();
  };

  const destroy = () => {
    if (destroyed) return;
    flushKeepalive();
    clearPendingTimer();
    clearRetryTimer();
    generation += 1;
    inFlight = false;
    destroyed = true;
    emitState();
  };

  return {
    reportSeen,
    flushNow,
    flushKeepalive,
    clearTimers,
    onVisibilityHidden,
    resetContext,
    destroy,
    getState,
  };
}
