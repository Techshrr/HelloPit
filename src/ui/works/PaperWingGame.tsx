"use client";

import * as React from "react";
import { Pause, Play, RotateCcw, ShieldAlert, Square } from "lucide-react";
import { Badge, Button } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export interface PaperWingManifestProps {
  moduleKey?: "paper-wing";
  schemaVersion?: 1;
  lateGateRadius?: number;
  earlyGateRadius?: number;
}

export interface PaperWingExperienceInput {
  kind: "paper_wing";
  schemaVersion: 1;
  values: {
    ringsPassed: number;
    durationSeconds: number;
    routeIndex?: number;
  };
}

export interface PaperWingGameProps {
  manifest?: PaperWingManifestProps;
  versionId?: string;
  versionLabel?: string;
  runtimeStatusUrl?: string;
  disabled?: boolean;
  disabledReason?: string;
  onRecordExperience?: (input: PaperWingExperienceInput) => void;
  className?: string;
}

type GamePhase = "cover" | "playing" | "paused" | "ended" | "halted";

interface GateRing {
  id: number;
  x: number;
  centerY: number;
  radius: number;
  isLate: boolean;
  passed: boolean;
  missed: boolean;
}

interface GameSimState {
  planeY: number;
  velocityY: number;
  elapsedMs: number;
  ringsPassed: number;
  nextRingId: number;
  spawnTimerMs: number;
  rings: GateRing[];
  lastFrameTs: number;
  wingPhase: number;
  reducedMotion: boolean;
}

const LOGICAL_WIDTH = 640;
const LOGICAL_HEIGHT = 360;
const PLANE_X = 148;
const PLANE_RADIUS = 10;
const GRAVITY = 560;
const FLAP_IMPULSE = -238;
const GATE_SPEED = 148;
const SPAWN_INTERVAL_MS = 1650;
const EARLY_GATE_COUNT = 3;
const MAX_DURATION_MS = 120_000;
const RUNTIME_POLL_MS = 15_000;

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

/**
 * 计算第 index 个光圈（1-based）的实际半径：
 * 第 1–3 个光圈固定使用 earlyRadius，第 4 个起切换为 lateRadius。
 */
export function getGateRadiusForIndex(
  index: number,
  earlyRadius: number,
  lateRadius: number,
): number {
  if (!Number.isFinite(index) || index < 1) {
    return earlyRadius;
  }
  return index > EARLY_GATE_COUNT ? lateRadius : earlyRadius;
}

function createInitialSim(reducedMotion: boolean): GameSimState {
  return {
    planeY: LOGICAL_HEIGHT * 0.48,
    velocityY: 0,
    elapsedMs: 0,
    ringsPassed: 0,
    nextRingId: 1,
    spawnTimerMs: 650,
    rings: [],
    lastFrameTs: 0,
    wingPhase: 0,
    reducedMotion,
  };
}

function pickGateCenterY(ringId: number, radius: number): number {
  const minMargin = Math.max(radius + 20, 96);
  const maxY = LOGICAL_HEIGHT - minMargin;
  const minY = minMargin;
  if (maxY <= minY) return LOGICAL_HEIGHT / 2;
  // 确定性路线偏移，便于同版本对比不同后段光圈半径
  const pattern = [0.46, 0.34, 0.62, 0.40, 0.66, 0.30, 0.56, 0.44];
  const ratio = pattern[(ringId - 1) % pattern.length] ?? 0.5;
  return minY + (maxY - minY) * ratio;
}

function drawScene(
  ctx: CanvasRenderingContext2D,
  sim: GameSimState,
  earlyGateRadius: number,
  lateGateRadius: number,
  versionLabel: string,
  phase: GamePhase,
): void {
  // 海岸暮色场景仅限定在「纸翼飞行」画布内部，不污染论坛白底界面
  const sky = ctx.createLinearGradient(0, 0, 0, LOGICAL_HEIGHT);
  sky.addColorStop(0, "#1f4f80");
  sky.addColorStop(0.58, "#5d8db8");
  sky.addColorStop(0.84, "#e6a473");
  sky.addColorStop(1, "#c87958");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

  // 远山与海平面
  ctx.fillStyle = "rgba(33, 62, 92, 0.42)";
  ctx.beginPath();
  ctx.moveTo(0, LOGICAL_HEIGHT);
  ctx.lineTo(0, 294);
  ctx.lineTo(130, 272);
  ctx.lineTo(270, 289);
  ctx.lineTo(430, 265);
  ctx.lineTo(560, 286);
  ctx.lineTo(LOGICAL_WIDTH, 274);
  ctx.lineTo(LOGICAL_WIDTH, LOGICAL_HEIGHT);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "rgba(18, 52, 82, 0.55)";
  ctx.fillRect(0, 316, LOGICAL_WIDTH, 44);

  // 轻柔水平航线参考
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.setLineDash([6, 8]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, LOGICAL_HEIGHT / 2);
  ctx.lineTo(LOGICAL_WIDTH, LOGICAL_HEIGHT / 2);
  ctx.stroke();
  ctx.restore();

  // 光圈（上下柱仅做视觉边界提示，核心判定与渲染严格使用 ring.radius）
  for (const ring of sim.rings) {
    const topY = ring.centerY - ring.radius;
    const bottomY = ring.centerY + ring.radius;
    const strokeColor = ring.passed
      ? "#86efac"
      : ring.missed
        ? "rgba(248, 113, 113, 0.85)"
        : ring.isLate
          ? "#fde68a"
          : "#e0f2fe";

    // 上下引导竖线
    ctx.strokeStyle = ring.isLate ? "rgba(253, 230, 138, 0.28)" : "rgba(224, 242, 254, 0.22)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ring.x, 0);
    ctx.lineTo(ring.x, Math.max(0, topY));
    ctx.moveTo(ring.x, Math.min(LOGICAL_HEIGHT, bottomY));
    ctx.lineTo(ring.x, LOGICAL_HEIGHT);
    ctx.stroke();

    // 真实判定口径椭圆光圈（高度 = 2 * ring.radius）
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = ring.passed ? 4 : 5;
    ctx.beginPath();
    ctx.ellipse(ring.x, ring.centerY, 16, ring.radius, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 光圈编号与当前半径标注
    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    const labelText = `#${ring.id} · ${ring.radius}px`;
    ctx.font = "600 11px ui-monospace, Menlo, monospace";
    const textW = ctx.measureText(labelText).width;
    const badgeY = Math.max(18, topY - 10);
    ctx.fillRect(ring.x - textW / 2 - 5, badgeY - 11, textW + 10, 15);
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(labelText, ring.x, badgeY - 3.5);
  }

  // 纸飞机
  ctx.save();
  ctx.translate(PLANE_X, sim.planeY);
  const tilt = sim.reducedMotion ? 0 : Math.max(-0.42, Math.min(0.45, sim.velocityY / 420));
  ctx.rotate(tilt);

  // 机身
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#1e3a5f";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(19, 0);
  ctx.lineTo(-14, -9);
  ctx.lineTo(-8, 0);
  ctx.lineTo(-14, 9);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // 折痕
  ctx.fillStyle = "#cbd5e1";
  ctx.beginPath();
  ctx.moveTo(19, 0);
  ctx.lineTo(-8, 0);
  ctx.lineTo(-14, 9);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 画布内轻量参数水印
  ctx.fillStyle = "rgba(15, 23, 42, 0.56)";
  ctx.fillRect(12, 12, 236, 26);
  ctx.fillStyle = "#f8fafc";
  ctx.font = "500 12px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(`${versionLabel} · 前段 ${earlyGateRadius}px / 后段 ${lateGateRadius}px`, 20, 25);

  if (phase === "paused" || phase === "ended" || phase === "halted") {
    ctx.fillStyle = "rgba(15, 23, 42, 0.45)";
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
    ctx.fillStyle = "#ffffff";
    ctx.font = "600 18px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const statusLabel =
      phase === "paused"
        ? "已暂停"
        : phase === "halted"
          ? "运行入口已停用"
          : `本局结束 · 通过 ${sim.ringsPassed} 个光圈`;
    ctx.fillText(statusLabel, LOGICAL_WIDTH / 2, LOGICAL_HEIGHT / 2);
  }
}

export default function PaperWingGame({
  manifest,
  versionId,
  versionLabel = "受控模块",
  runtimeStatusUrl,
  disabled = false,
  disabledReason,
  onRecordExperience,
  className,
}: PaperWingGameProps) {
  const earlyGateRadius = clampInt(manifest?.earlyGateRadius, 92, 80, 110);
  const lateGateRadius = clampInt(manifest?.lateGateRadius, 71, 65, 105);

  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const simRef = React.useRef<GameSimState>(createInitialSim(false));
  const rafRef = React.useRef<number | null>(null);
  const phaseRef = React.useRef<GamePhase>("cover");

  const [phase, setPhase] = React.useState<GamePhase>("cover");
  const [ringsPassed, setRingsPassed] = React.useState(0);
  const [durationSeconds, setDurationSeconds] = React.useState(0);
  const [routeIndex, setRouteIndex] = React.useState(1);
  const [canvasFailed, setCanvasFailed] = React.useState(false);
  const [runtimeHaltedReason, setRuntimeHaltedReason] = React.useState<string | null>(null);
  const [recordedNotice, setRecordedNotice] = React.useState<string | null>(null);
  const [inLateZone, setInLateZone] = React.useState(false);
  const configKey = `${versionId ?? ""}:${earlyGateRadius}:${lateGateRadius}`;
  const [lastConfigKey, setLastConfigKey] = React.useState(configKey);

  // 版本参数变更时在渲染期重置状态至静态封面，绝不自动启动或触发 cascading effect
  if (lastConfigKey !== configKey) {
    setLastConfigKey(configKey);
    setRingsPassed(0);
    setDurationSeconds(0);
    setInLateZone(false);
    setRecordedNotice(null);
    setPhase("cover");
  }

  const syncPhase = React.useCallback((next: GamePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const stopLoop = React.useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const renderCurrentFrame = React.useCallback(
    (activePhase: GamePhase) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        setCanvasFailed(true);
        return;
      }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = LOGICAL_WIDTH * dpr;
      const targetH = LOGICAL_HEIGHT * dpr;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawScene(ctx, simRef.current, earlyGateRadius, lateGateRadius, versionLabel, activePhase);
    },
    [earlyGateRadius, lateGateRadius, versionLabel],
  );

  const finishRun = React.useCallback(
    (nextPhase: "ended" | "halted", reason?: string) => {
      stopLoop();
      if (reason) setRuntimeHaltedReason(reason);
      const elapsedSec = Math.min(120, Math.max(1, Math.round(simRef.current.elapsedMs / 1000)));
      setRingsPassed(Math.min(50, simRef.current.ringsPassed));
      setDurationSeconds(elapsedSec);
      syncPhase(nextPhase);
      renderCurrentFrame(nextPhase);
    },
    [renderCurrentFrame, stopLoop, syncPhase],
  );

  const pauseRun = React.useCallback(() => {
    if (phaseRef.current !== "playing") return;
    stopLoop();
    setRingsPassed(Math.min(50, simRef.current.ringsPassed));
    setDurationSeconds(Math.max(0, Math.round(simRef.current.elapsedMs / 1000)));
    syncPhase("paused");
    renderCurrentFrame("paused");
  }, [renderCurrentFrame, stopLoop, syncPhase]);

  const startLoop = React.useCallback(() => {
    stopLoop();
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    simRef.current.reducedMotion = Boolean(reduced);
    simRef.current.lastFrameTs = 0;

    const tick = (ts: number) => {
      if (phaseRef.current !== "playing") return;
      const sim = simRef.current;
      if (sim.lastFrameTs === 0) {
        sim.lastFrameTs = ts;
      }
      const dtMs = Math.min(40, Math.max(0, ts - sim.lastFrameTs));
      sim.lastFrameTs = ts;
      const dt = dtMs / 1000;

      sim.elapsedMs += dtMs;
      sim.wingPhase += dt;
      sim.velocityY += (sim.reducedMotion ? GRAVITY * 0.78 : GRAVITY) * dt;
      sim.planeY += sim.velocityY * dt;

      // 生成光圈：前 3 个使用 earlyGateRadius，第 4 个起使用 lateGateRadius
      sim.spawnTimerMs -= dtMs;
      if (sim.spawnTimerMs <= 0) {
        const ringId = sim.nextRingId++;
        const isLate = ringId > EARLY_GATE_COUNT;
        const radius = getGateRadiusForIndex(ringId, earlyGateRadius, lateGateRadius);
        sim.rings.push({
          id: ringId,
          x: LOGICAL_WIDTH + 34,
          centerY: pickGateCenterY(ringId, radius),
          radius,
          isLate,
          passed: false,
          missed: false,
        });
        sim.spawnTimerMs = SPAWN_INTERVAL_MS;
        if (isLate) setInLateZone(true);
      }

      // 更新光圈与精确碰撞判定
      let collided = false;
      for (const ring of sim.rings) {
        ring.x -= GATE_SPEED * dt;
        if (!ring.passed && !ring.missed && ring.x <= PLANE_X) {
          const distance = Math.abs(sim.planeY - ring.centerY);
          if (distance <= ring.radius - PLANE_RADIUS * 0.4) {
            ring.passed = true;
            sim.ringsPassed = Math.min(50, sim.ringsPassed + 1);
            setRingsPassed(sim.ringsPassed);
          } else {
            ring.missed = true;
            collided = true;
          }
        }
      }
      sim.rings = sim.rings.filter((r) => r.x > -48);

      const outOfBounds = sim.planeY < PLANE_RADIUS || sim.planeY > LOGICAL_HEIGHT - PLANE_RADIUS;
      const elapsedSec = Math.round(sim.elapsedMs / 1000);
      if (elapsedSec !== Math.round((sim.elapsedMs - dtMs) / 1000)) {
        setDurationSeconds(Math.min(120, elapsedSec));
      }

      renderCurrentFrame("playing");

      if (collided || outOfBounds || sim.elapsedMs >= MAX_DURATION_MS || sim.ringsPassed >= 50) {
        finishRun("ended");
        return;
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
  }, [earlyGateRadius, finishRun, lateGateRadius, renderCurrentFrame, stopLoop]);

  const handleStart = React.useCallback(() => {
    if (disabled || runtimeHaltedReason) return;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    simRef.current = createInitialSim(Boolean(reduced));
    setRingsPassed(0);
    setDurationSeconds(0);
    setInLateZone(false);
    setRecordedNotice(null);
    setCanvasFailed(false);
    const wasCover = phaseRef.current === "cover";
    setRouteIndex((prev) => (prev >= 999 ? 1 : prev + (wasCover ? 0 : 1)));
    syncPhase("playing");
    containerRef.current?.focus({ preventScroll: true });
    renderCurrentFrame("playing");
    startLoop();
  }, [disabled, renderCurrentFrame, runtimeHaltedReason, startLoop, syncPhase]);

  const handleResume = React.useCallback(() => {
    if (disabled || runtimeHaltedReason || phaseRef.current !== "paused") return;
    syncPhase("playing");
    containerRef.current?.focus({ preventScroll: true });
    startLoop();
  }, [disabled, runtimeHaltedReason, startLoop, syncPhase]);

  const handleFlap = React.useCallback(() => {
    if (phaseRef.current !== "playing") return;
    simRef.current.velocityY = simRef.current.reducedMotion ? FLAP_IMPULSE * 0.85 : FLAP_IMPULSE;
  }, []);

  // 版本参数变更时清理旧运行循环与仿真 ref（state 已在渲染期重置，避免 cascading effect）
  React.useEffect(() => {
    stopLoop();
    phaseRef.current = "cover";
    simRef.current = createInitialSim(false);
  }, [configKey, stopLoop]);

  // 监听全局暂停信号与页面切后台，返回后由用户手动继续
  React.useEffect(() => {
    const onGlobalPause = () => pauseRun();
    const onVisibilityChange = () => {
      if (document.hidden) pauseRun();
    };
    window.addEventListener("openforum:pause-runtime", onGlobalPause);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("openforum:pause-runtime", onGlobalPause);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stopLoop();
    };
  }, [pauseRun, stopLoop]);

  // 运行期间每 15 秒轮询运行状态接口，被停用则立即中止
  React.useEffect(() => {
    if (phase !== "playing" || !runtimeStatusUrl) return;
    let active = true;
    const controllers = new Set<AbortController>();

    const checkStatus = async () => {
      if (!active || phaseRef.current !== "playing") return;
      const controller = new AbortController();
      controllers.add(controller);
      try {
        const res = await fetch(runtimeStatusUrl, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        if (!active || controller.signal.aborted) return;
        if (res.status === 403 || res.status === 404 || res.status === 410) {
          finishRun("halted", "该作品或版本运行入口已停用，试玩已立即中止。");
          return;
        }
        if (!res.ok) return;
        type RuntimeStatusPayload = {
          allowed?: boolean;
          enabled?: boolean;
          runtimeEnabled?: boolean;
          status?: string;
          reason?: string;
        };
        const json = (await res.json()) as {
          ok?: boolean;
          data?: RuntimeStatusPayload;
        } & RuntimeStatusPayload;
        if (!active || controller.signal.aborted) return;
        const data: RuntimeStatusPayload | undefined = json?.data ?? json;
        if (
          data?.allowed === false ||
          data?.enabled === false ||
          data?.runtimeEnabled === false ||
          data?.status === "paused" ||
          data?.status === "revoked" ||
          data?.status === "disabled"
        ) {
          finishRun("halted", data.reason || "运行状态已变更为停用，试玩已中止。");
        }
      } catch {
        // 网络抖动或取消不中断用户当前本地帧，下次轮询再核查
      } finally {
        controllers.delete(controller);
      }
    };

    const timer = window.setInterval(checkStatus, RUNTIME_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
      for (const c of controllers) c.abort();
      controllers.clear();
    };
  }, [finishRun, phase, runtimeStatusUrl]);

  // 键盘控制不抢焦点：仅当试玩容器或画布聚焦且不在输入域时响应 Space / ArrowUp / Escape
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    if (e.key === "Escape" && phase === "playing") {
      e.preventDefault();
      pauseRun();
      return;
    }
    if ((e.key === " " || e.key === "ArrowUp") && phase === "playing") {
      // 若焦点落在显式按钮上（如“暂停”），尊重按钮原生激活，不劫持 Space
      if (target && target.tagName === "BUTTON") return;
      e.preventDefault();
      handleFlap();
    }
  };

  const handleRecord = () => {
    if (!onRecordExperience) return;
    const safeRings = Math.min(50, Math.max(0, Math.trunc(ringsPassed)));
    const safeSeconds = Math.min(120, Math.max(1, Math.trunc(durationSeconds || 1)));
    const safeRoute = Math.min(999, Math.max(1, Math.trunc(routeIndex)));
    onRecordExperience({
      kind: "paper_wing",
      schemaVersion: 1,
      values: {
        ringsPassed: safeRings,
        durationSeconds: safeSeconds,
        routeIndex: safeRoute,
      },
    });
    setRecordedNotice(`已记录：通过 ${safeRings} 圈 · ${safeSeconds} 秒（${versionLabel}）`);
  };

  const isUnavailable = disabled || phase === "halted";
  const effectiveDuration = Math.min(120, Math.max(0, durationSeconds));
  const ring4Radius = getGateRadiusForIndex(4, earlyGateRadius, lateGateRadius);

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      data-module="paper-wing"
      data-late-gate-radius={lateGateRadius}
      data-early-gate-radius={earlyGateRadius}
      data-ring4-radius={ring4Radius}
      data-work-version-id={versionId || undefined}
      className={cn(
        "of-panel overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]",
        className,
      )}
    >
      {/* 顶部版本与参数栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--soft)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-[var(--text)]">纸翼飞行</span>
          <Badge tone="neutral">{versionLabel}</Badge>
          <Badge tone="link" className="of-num">
            前段光圈 {earlyGateRadius}px
          </Badge>
          <Badge tone={lateGateRadius >= 85 ? "good" : "warn"} className="of-num">
            后段光圈 {lateGateRadius}px
          </Badge>
        </div>
        <div className="of-num flex items-center gap-3 text-[13px] text-[var(--muted)]">
          <span>
            已过 <strong className="font-semibold text-[var(--text)]">{ringsPassed}</strong> 圈
          </span>
          <span>
            用时 <strong className="font-semibold text-[var(--text)]">{effectiveDuration}</strong> 秒
          </span>
          {inLateZone ? <Badge tone="warn">后段区间</Badge> : null}
        </div>
      </div>

      {/* 主体：静态封面 / 故障回退 / 画布 */}
      <div className="p-4">
        {isUnavailable ? (
          <div className="flex flex-col items-start gap-2 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-4 text-[14px] text-[var(--warn-text)]">
            <div className="flex items-center gap-2 font-medium">
              <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>运行入口暂不可用</span>
            </div>
            <p className="m-0 leading-6">
              {runtimeHaltedReason || disabledReason || "当前版本的站内试玩已暂停或停用，你仍可正常阅读下方讨论。"}
            </p>
          </div>
        ) : canvasFailed ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4 text-[14px] text-[var(--text)]">
            <p className="m-0 font-medium">当前浏览器无法创建 2D 画布</p>
            <p className="mt-1 mb-0 text-[13px] leading-6 text-[var(--muted)]">
              当前版本（{versionLabel}）配置为前段光圈 {earlyGateRadius}px、后段光圈 {lateGateRadius}px。
              不影响阅读作品说明、历史更新与参与讨论。
            </p>
          </div>
        ) : phase === "cover" ? (
          <div className="flex flex-col gap-4 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
            <div className="min-w-0 space-y-1.5">
              <p className="m-0 text-[15px] font-semibold text-[var(--text)]">
                静态封面 · 点击按钮后再启动画布
              </p>
              <p className="m-0 text-[13px] leading-6 text-[var(--muted)]">
                第 1–3 个光圈半径固定为 <span className="of-num font-medium text-[var(--text)]">{earlyGateRadius}px</span>，
                从第 4 个光圈起切换为本版本配置的{" "}
                <span className="of-num font-medium text-[var(--text)]">{lateGateRadius}px</span>。
                试玩期间使用空格 / ↑ / 点击画布控制爬升，切离页面自动暂停。
              </p>
            </div>
            <Button
              variant="primary"
              touch
              onClick={handleStart}
              className="shrink-0 sm:min-w-[120px]"
            >
              <Play className="h-4 w-4" aria-hidden="true" />
              <span>开始试玩</span>
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="relative overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)]">
              <canvas
                ref={canvasRef}
                role="img"
                aria-label={`纸翼飞行画布，当前版本 ${versionLabel}，后段光圈半径 ${lateGateRadius}px，已通过 ${ringsPassed} 圈`}
                onPointerDown={(e) => {
                  if (phase === "playing") {
                    e.preventDefault();
                    containerRef.current?.focus({ preventScroll: true });
                    handleFlap();
                  }
                }}
                className="block aspect-[16/9] w-full touch-none select-none cursor-pointer"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {phase === "playing" ? (
                  <>
                    <Button variant="secondary" touch onClick={handleFlap}>
                      扇动爬升
                    </Button>
                    <Button variant="secondary" touch onClick={pauseRun}>
                      <Pause className="h-4 w-4" aria-hidden="true" />
                      <span>暂停</span>
                    </Button>
                    <Button variant="ghost" touch onClick={() => finishRun("ended")}>
                      <Square className="h-4 w-4" aria-hidden="true" />
                      <span>结束本局</span>
                    </Button>
                  </>
                ) : phase === "paused" ? (
                  <>
                    <Button variant="primary" touch onClick={handleResume}>
                      <Play className="h-4 w-4" aria-hidden="true" />
                      <span>继续</span>
                    </Button>
                    <Button variant="secondary" touch onClick={handleStart}>
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      <span>重新开始</span>
                    </Button>
                  </>
                ) : (
                  <Button variant="primary" touch onClick={handleStart}>
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    <span>再来一局</span>
                  </Button>
                )}
              </div>

              {onRecordExperience && (phase === "paused" || phase === "ended") ? (
                <Button
                  variant="secondary"
                  touch
                  onClick={handleRecord}
                  disabled={durationSeconds < 1 && ringsPassed === 0 && phase !== "ended"}
                >
                  记录本次体验
                </Button>
              ) : null}
            </div>

            <p className="m-0 text-[12px] text-[var(--muted)]">
              提示：点击画布区域后再按空格或 ↑ 可控制爬升；按 Esc 暂停；离开游戏区后键盘立即交还页面。
            </p>
          </div>
        )}

        {recordedNotice ? (
          <p role="status" aria-live="polite" className="mt-3 mb-0 text-[13px] text-[var(--good)]">
            {recordedNotice}
          </p>
        ) : null}
      </div>
    </div>
  );
}
