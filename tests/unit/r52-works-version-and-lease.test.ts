import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildWorkVersionHref, resolveRequestedWorkVersion } from "@/lib/work-version-link";
import { getGateRadiusForIndex } from "@/ui/works/PaperWingGame";
import {
  DEFAULT_RUNTIME_LEASE_MS,
  DEFAULT_RUNTIME_REQUEST_TIMEOUT_MS,
  createRuntimeLeaseMonitor,
  type RuntimeLeaseCheckResult,
} from "@/ui/works/runtime-lease";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

describe("R5.2 01：作品版本链接构造与安全解析", () => {
  const sampleVersions = [
    { id: "42", label: "v1.3" },
    { id: "55", label: "v1.4" },
  ];

  it("buildWorkVersionHref 新链接统一输出 ?versionId=<id> 并保留锚点", () => {
    expect(buildWorkVersionHref("108", { versionId: "42" })).toBe("/t/108?versionId=42");
    expect(buildWorkVersionHref(108, { versionId: 42, anchor: "#floor-5" })).toBe(
      "/t/108?versionId=42#floor-5",
    );
    expect(buildWorkVersionHref("108", { versionId: "42", label: "v1.3" })).toBe(
      "/t/108?versionId=42",
    );
    // 仅在缺失 versionId 时兼容旧 label 输出
    expect(buildWorkVersionHref("108", { label: "v1.3", anchor: "work-panel" })).toBe(
      "/t/108?version=v1.3#work-panel",
    );
    expect(buildWorkVersionHref("108")).toBe("/t/108");
  });

  it("versionId 优先级最高，匹配失败绝不回退 current 或 version", () => {
    expect(
      resolveRequestedWorkVersion(sampleVersions, {
        versionId: "42",
        version: "v1.4",
        currentVersionId: "55",
      }),
    ).toEqual({
      status: "matched",
      version: { id: "42", label: "v1.3" },
      matchedBy: "versionId",
    });

    expect(
      resolveRequestedWorkVersion(sampleVersions, {
        versionId: "999",
        version: "v1.4",
        currentVersionId: "55",
      }),
    ).toEqual({
      status: "unavailable",
      raw: "999",
      reason: "not_found",
    });

    expect(
      resolveRequestedWorkVersion(sampleVersions, {
        versionId: "abc",
        currentVersionId: "55",
      }),
    ).toEqual({
      status: "unavailable",
      raw: "abc",
      reason: "invalid_id",
    });
  });

  it("兼容旧格式 ?version=<label|id>，且纯数字歧义严禁静默猜测", () => {
    expect(
      resolveRequestedWorkVersion(sampleVersions, {
        version: "v1.3",
        currentVersionId: "55",
      }),
    ).toEqual({
      status: "matched",
      version: { id: "42", label: "v1.3" },
      matchedBy: "label",
    });

    expect(
      resolveRequestedWorkVersion(sampleVersions, {
        version: "42",
        currentVersionId: "55",
      }),
    ).toEqual({
      status: "matched",
      version: { id: "42", label: "v1.3" },
      matchedBy: "legacyId",
    });

    // 版本 42 的 label 是 "v1.3"，另一版本 55 的 label 恰为 "42"：?version=42 必须返回 ambiguous
    const ambiguousVersions = [
      { id: "42", label: "v1.3" },
      { id: "55", label: "42" },
    ];
    const res = resolveRequestedWorkVersion(ambiguousVersions, {
      version: "42",
      currentVersionId: "55",
    });
    expect(res.status).toBe("ambiguous");
    if (res.status === "ambiguous") {
      expect(res.raw).toBe("42");
      expect(res.candidates).toEqual([
        { id: "55", label: "42" },
        { id: "42", label: "v1.3" },
      ]);
    }
  });

  it("不存在或无权查看的版本返回 unavailable；未传参数时返回默认 current", () => {
    expect(
      resolveRequestedWorkVersion(sampleVersions, {
        version: "v9.9",
        currentVersionId: "55",
      }),
    ).toEqual({
      status: "unavailable",
      raw: "v9.9",
      reason: "not_found",
    });

    expect(
      resolveRequestedWorkVersion(sampleVersions, {
        currentVersionId: "55",
      }),
    ).toEqual({
      status: "default",
      version: { id: "55", label: "v1.4" },
    });

    expect(resolveRequestedWorkVersion([])).toEqual({
      status: "default",
      version: null,
    });
  });
});

describe("R5.2 05：运行许可独立 deadline、超时取消、epoch 防迟到与前后台切换", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("恢复请求未完成时再次隐藏，即便旧请求成功也要等待下一次前台校验", async () => {
    const first = createDeferred<RuntimeLeaseCheckResult>();
    const second = createDeferred<RuntimeLeaseCheckResult>();
    const signals: AbortSignal[] = [];
    const onVerified = vi.fn();
    const monitor = createRuntimeLeaseMonitor({
      check: (signal) => {
        signals.push(signal);
        return signals.length === 1 ? first.promise : second.promise;
      },
      onHalt: vi.fn(),
      onVerified,
    });
    try {
      await monitor.start({ verifiedNow: true });
      monitor.onVisibilityChange(true);
      monitor.onVisibilityChange(false);
      await flushMicrotasks();
      monitor.onVisibilityChange(true);
      first.resolve({ ok: true });
      await flushMicrotasks();
      expect(monitor.getState().suspended).toBe(true);
      expect(monitor.getState().deadlineAtMs).toBeNull();
      expect(signals[0]?.aborted).toBe(true);
      expect(onVerified).toHaveBeenCalledTimes(1);
      monitor.onVisibilityChange(false);
      await flushMicrotasks();
      expect(signals).toHaveLength(2);
      expect(monitor.getState().suspended).toBe(true);
      second.resolve({ ok: true });
      await flushMicrotasks();
      expect(onVerified).toHaveBeenCalledTimes(2);
      expect(monitor.getState().suspended).toBe(false);
    } finally {
      monitor.dispose();
    }
  });

  it("已取消的轮询迟到返回，不得清除恢复请求自己的八秒超时", async () => {
    const poll = createDeferred<RuntimeLeaseCheckResult>();
    const resume = createDeferred<RuntimeLeaseCheckResult>();
    const signals: AbortSignal[] = [];
    const onHalt = vi.fn();
    const monitor = createRuntimeLeaseMonitor({
      check: (signal) => {
        signals.push(signal);
        return signals.length === 1 ? poll.promise : resume.promise;
      },
      onHalt,
    });
    try {
      await monitor.start({ verifiedNow: true });
      await vi.advanceTimersByTimeAsync(15_000);
      monitor.onVisibilityChange(true);
      monitor.onVisibilityChange(false);
      await flushMicrotasks();
      expect(signals).toHaveLength(2);
      expect(signals[0]?.aborted).toBe(true);
      poll.resolve({ ok: false, kind: "network", reason: "上一次请求已取消" });
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(7_999);
      expect(onHalt).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(signals[1]?.aborted).toBe(true);
      expect(onHalt).toHaveBeenCalledTimes(1);
      expect(monitor.getState().active).toBe(false);
      resume.resolve({ ok: true });
      await flushMicrotasks();
      expect(monitor.getState().active).toBe(false);
    } finally {
      monitor.dispose();
    }
  });

  it("默认 45s 截止前保持运行，恰好 45s 立即停止（即使请求一直挂起且单次超时被设长）", async () => {
    const signals: AbortSignal[] = [];
    const onHalt = vi.fn();
    const pending = createDeferred<RuntimeLeaseCheckResult>();

    const monitor = createRuntimeLeaseMonitor({
      leaseMs: DEFAULT_RUNTIME_LEASE_MS,
      pollIntervalMs: 15_000,
      requestTimeoutMs: 60_000,
      check: (signal) => {
        signals.push(signal);
        return pending.promise;
      },
      onHalt,
    });

    await monitor.start({ verifiedNow: true });
    expect(monitor.getState().active).toBe(true);
    expect(monitor.getState().deadlineAtMs).toBe(Date.now() + 45_000);

    // 15s 触发第一次轮询并挂起
    await vi.advanceTimersByTimeAsync(15_000);
    expect(signals.length).toBe(1);
    expect(signals[0]!.aborted).toBe(false);
    expect(onHalt).not.toHaveBeenCalled();

    // 44_999ms 尚未到上限
    await vi.advanceTimersByTimeAsync(29_999);
    expect(onHalt).not.toHaveBeenCalled();
    expect(monitor.getState().active).toBe(true);

    // 恰好 45_000ms：独立 deadline 立即触发 halt 并中止挂起请求
    await vi.advanceTimersByTimeAsync(1);
    expect(onHalt).toHaveBeenCalledTimes(1);
    expect(onHalt.mock.calls[0]![0].kind).toBe("deadline");
    expect(signals[0]!.aborted).toBe(true);
    expect(monitor.getState().active).toBe(false);

    // 旧 epoch 挂起请求迟到返回 ok: true，必须被严格丢弃，绝不复活许可
    pending.resolve({ ok: true });
    await flushMicrotasks();
    expect(monitor.getState().active).toBe(false);
    expect(monitor.getState().deadlineAtMs).toBeNull();
    monitor.dispose();
  });

  it("单次校验请求默认 8s 触发 AbortController 超时，连续 2 次超时自动停止", async () => {
    const signals: AbortSignal[] = [];
    const onHalt = vi.fn();
    const check = vi.fn((signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<RuntimeLeaseCheckResult>(() => {
        // 永不 resolve，模拟网络挂起
      });
    });

    const monitor = createRuntimeLeaseMonitor({
      leaseMs: DEFAULT_RUNTIME_LEASE_MS,
      pollIntervalMs: 15_000,
      requestTimeoutMs: DEFAULT_RUNTIME_REQUEST_TIMEOUT_MS,
      maxConsecutiveNetworkFailures: 2,
      check,
      onHalt,
    });

    await monitor.start({ verifiedNow: true });

    // 第 1 次轮询：15s 发起，23s 触发 8s abort
    await vi.advanceTimersByTimeAsync(15_000);
    expect(signals.length).toBe(1);
    await vi.advanceTimersByTimeAsync(7_999);
    expect(signals[0]!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals[0]!.aborted).toBe(true);
    expect(monitor.getState().consecutiveNetworkFailures).toBe(1);
    expect(onHalt).not.toHaveBeenCalled();

    // 第 2 次轮询（在 23s + 15s = 38s 发起，38s + 8s = 46s > 45s 截止）
    // 独立 deadline 定时器在恰好 45s 触发 halt 并中止第 2 次挂起请求
    await vi.advanceTimersByTimeAsync(15_000); // 38s
    expect(signals.length).toBe(2);
    await vi.advanceTimersByTimeAsync(7_000); // 45s
    expect(signals[1]!.aborted).toBe(true);
    expect(onHalt).toHaveBeenCalledTimes(1);
    expect(onHalt.mock.calls[0]![0].kind).toBe("deadline");

    monitor.dispose();
  });

  it("忽略忽略 AbortSignal 的旧 epoch 迟到响应，不得延长许可", async () => {
    const onHalt = vi.fn();
    const onVerified = vi.fn();
    const staleDeferred = createDeferred<RuntimeLeaseCheckResult>();
    let callCount = 0;

    const monitor = createRuntimeLeaseMonitor({
      leaseMs: 45_000,
      pollIntervalMs: 15_000,
      requestTimeoutMs: 8_000,
      check: () => {
        callCount += 1;
        if (callCount === 1) return staleDeferred.promise;
        return Promise.resolve({ ok: true });
      },
      onHalt,
      onVerified,
    });

    await monitor.start({ verifiedNow: true });
    const initialDeadline = monitor.getState().deadlineAtMs;
    expect(onVerified).toHaveBeenCalledTimes(1);

    // 15s 发起第 1 次请求，23s 超时（尽管 check 无视 abort 仍在挂起）
    await vi.advanceTimersByTimeAsync(23_000);
    expect(monitor.getState().consecutiveNetworkFailures).toBe(1);

    // 25s 时那个旧响应迟到返回 ok: true，必须被 settled 锁丢弃，不能延长 deadline
    staleDeferred.resolve({ ok: true });
    await flushMicrotasks();
    expect(monitor.getState().deadlineAtMs).toBe(initialDeadline);
    expect(monitor.getState().consecutiveNetworkFailures).toBe(1);
    expect(onVerified).toHaveBeenCalledTimes(1);
    expect(onHalt).not.toHaveBeenCalled();

    monitor.dispose();
  });

  it("明确 denied 立即停止运行", async () => {
    const onHalt = vi.fn();
    const monitor = createRuntimeLeaseMonitor({
      leaseMs: 45_000,
      pollIntervalMs: 15_000,
      check: async () => ({ ok: false, kind: "denied", reason: "管理员已撤销运行许可" }),
      onHalt,
    });

    await monitor.start({ verifiedNow: true });
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();

    expect(onHalt).toHaveBeenCalledTimes(1);
    expect(onHalt).toHaveBeenCalledWith({
      kind: "denied",
      reason: "管理员已撤销运行许可",
    });
    expect(monitor.getState().active).toBe(false);
    monitor.dispose();
  });

  it("切后台立即暂停并清除定时器，切前台先核验再决定恢复，支持停止后重新授权", async () => {
    const onSuspend = vi.fn();
    const onResuming = vi.fn();
    const onVerified = vi.fn();
    const onHalt = vi.fn();

    let resumeGate = createDeferred<RuntimeLeaseCheckResult>();
    const monitor = createRuntimeLeaseMonitor({
      leaseMs: 45_000,
      pollIntervalMs: 15_000,
      requestTimeoutMs: 8_000,
      check: () => resumeGate.promise,
      onSuspend,
      onResuming,
      onVerified,
      onHalt,
    });

    await monitor.start({ verifiedNow: true });
    expect(onVerified).toHaveBeenCalledTimes(1);

    // 切后台：立即暂停并清掉 45s 截止定时器
    monitor.onVisibilityChange(true);
    expect(onSuspend).toHaveBeenCalledTimes(1);
    expect(monitor.getState().suspended).toBe(true);
    expect(monitor.getState().deadlineAtMs).toBeNull();

    // 在后台停留 120s 不应误报超时停止
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onHalt).not.toHaveBeenCalled();

    // 切前台：核验通过前保持 suspended
    monitor.onVisibilityChange(false);
    expect(onResuming).toHaveBeenCalledWith(true);
    expect(monitor.getState().suspended).toBe(true);

    // 核验通过：恢复运行并重新建立 45s deadline
    resumeGate.resolve({ ok: true });
    await flushMicrotasks();
    expect(monitor.getState().suspended).toBe(false);
    expect(onResuming).toHaveBeenLastCalledWith(false);
    expect(onVerified).toHaveBeenCalledTimes(2);
    expect(monitor.getState().deadlineAtMs).toBe(Date.now() + 45_000);

    // 再次切后台并切回前台，此次核验失败 -> fail-closed 立即停止
    resumeGate = createDeferred<RuntimeLeaseCheckResult>();
    monitor.onVisibilityChange(true);
    monitor.onVisibilityChange(false);
    resumeGate.resolve({ ok: false, kind: "denied", reason: "已停用" });
    await flushMicrotasks();
    expect(onHalt).toHaveBeenCalledTimes(1);
    expect(monitor.getState().active).toBe(false);

    // 重新授权（start）应恢复运行并刷新 epoch 与 deadline
    resumeGate = createDeferred<RuntimeLeaseCheckResult>();
    const epochBeforeReauth = monitor.getState().epoch;
    const startPromise = monitor.start();
    resumeGate.resolve({ ok: true });
    expect(await startPromise).toBe(true);
    expect(monitor.getState().active).toBe(true);
    expect(monitor.getState().epoch).toBeGreaterThan(epochBeforeReauth);
    expect(monitor.getState().deadlineAtMs).toBe(Date.now() + 45_000);

    monitor.dispose();
    // 销毁后不能再 start
    expect(await monitor.start({ verifiedNow: true })).toBe(false);
  });
});

describe("R5.2 06-PaperWing：光圈半径按索引计算纯函数", () => {
  it("第 1–3 个光圈固定返回 earlyRadius，第 4 个起返回 lateRadius", () => {
    expect(getGateRadiusForIndex(1, 92, 100)).toBe(92);
    expect(getGateRadiusForIndex(2, 92, 100)).toBe(92);
    expect(getGateRadiusForIndex(3, 92, 100)).toBe(92);
    expect(getGateRadiusForIndex(4, 92, 100)).toBe(100);
    expect(getGateRadiusForIndex(5, 92, 100)).toBe(100);
    expect(getGateRadiusForIndex(4, 92, 71)).toBe(71);
    // 异常索引保护回落 earlyRadius
    expect(getGateRadiusForIndex(0, 92, 100)).toBe(92);
    expect(getGateRadiusForIndex(Number.NaN, 92, 100)).toBe(92);
  });
});
