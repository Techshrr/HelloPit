"use client";

import * as React from "react";
import { RotateCcw } from "lucide-react";
import { Badge, Button, Input } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export interface TideLabManifestProps {
  moduleKey?: "tide-lab";
  schemaVersion?: 1;
  defaultFreq?: number;
  defaultPhase?: number;
}

export interface TideLabRestoreRequest {
  nonce: number;
  frequency: number;
  phaseDegrees: number;
}

export interface TideLabExperienceInput {
  kind: "wave";
  schemaVersion: 1;
  values: {
    frequency: number;
    phaseDegrees: number;
  };
}

export interface TideLabSimProps {
  manifest?: TideLabManifestProps;
  versionId?: string;
  versionLabel?: string;
  restoreRequest?: TideLabRestoreRequest | null;
  onRecordExperience?: (input: TideLabExperienceInput) => void;
  className?: string;
}

const LOGICAL_WIDTH = 640;
const LOGICAL_HEIGHT = 240;
const PAD_LEFT = 46;
const PAD_RIGHT = 18;
const PAD_TOP = 18;
const PAD_BOTTOM = 30;
const SAMPLE_COUNT = 720;

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

/**
 * 确定性双波叠加：y(t) = sin(freq * t) + sin(freq * t + phase)
 * 当 phaseDegrees === 180 时，理论峰值严格为 0.00。
 */
export function computeTidePeak(frequency: number, phaseDegrees: number): number {
  const f = clampInt(frequency, 4, 1, 8);
  const phaseRad = (clampInt(phaseDegrees, 40, 0, 360) * Math.PI) / 180;
  let peak = 0;
  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    const t = (i / SAMPLE_COUNT) * Math.PI * 2;
    const y = Math.sin(f * t) + Math.sin(f * t + phaseRad);
    const absY = Math.abs(y);
    if (absY > peak) peak = absY;
  }
  return peak < 1e-9 ? 0 : peak;
}

function drawWaveform(
  canvas: HTMLCanvasElement,
  frequency: number,
  phaseDegrees: number,
): boolean {
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;

  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(280, Math.round(rect.width || LOGICAL_WIDTH));
  const cssH = Math.round((cssW * LOGICAL_HEIGHT) / LOGICAL_WIDTH);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const styles = window.getComputedStyle(canvas);
  const bg = styles.getPropertyValue("--surface").trim() || "#ffffff";
  const grid = styles.getPropertyValue("--border").trim() || "#dfe5ea";
  const muted = styles.getPropertyValue("--muted").trim() || "#586777";
  const link = styles.getPropertyValue("--link").trim() || "#21599c";
  const accent = styles.getPropertyValue("--accent").trim() || "#334155";
  const good = styles.getPropertyValue("--good").trim() || "#116746";

  const plotW = cssW - PAD_LEFT - PAD_RIGHT;
  const plotH = cssH - PAD_TOP - PAD_BOTTOM;
  const midY = PAD_TOP + plotH / 2;
  const yScale = plotH / 4.4; // 显示范围 [-2.2, 2.2]

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, cssW, cssH);

  // 横向参考线（-2, -1, 0, +1, +2）
  ctx.font = "11px ui-monospace, Menlo, monospace";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of [-2, -1, 0, 1, 2]) {
    const py = midY - v * yScale;
    ctx.strokeStyle = v === 0 ? muted : grid;
    ctx.lineWidth = v === 0 ? 1.2 : 1;
    ctx.beginPath();
    ctx.moveTo(PAD_LEFT, py);
    ctx.lineTo(PAD_LEFT + plotW, py);
    ctx.stroke();

    ctx.fillStyle = muted;
    ctx.fillText(v > 0 ? `+${v}` : String(v), PAD_LEFT - 8, py);
  }

  // 纵向周期刻度（0, π/2, π, 3π/2, 2π）
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const xTicks: Array<[number, string]> = [
    [0, "0"],
    [0.25, "π/2"],
    [0.5, "π"],
    [0.75, "3π/2"],
    [1, "2π"],
  ];
  for (const [ratio, label] of xTicks) {
    const px = PAD_LEFT + ratio * plotW;
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px, PAD_TOP);
    ctx.lineTo(px, PAD_TOP + plotH);
    ctx.stroke();

    ctx.fillStyle = muted;
    ctx.fillText(label, px, PAD_TOP + plotH + 8);
  }

  const phaseRad = (phaseDegrees * Math.PI) / 180;

  // 分量波 A: sin(f*t)
  ctx.save();
  ctx.strokeStyle = muted;
  ctx.globalAlpha = 0.45;
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    const ratio = i / SAMPLE_COUNT;
    const t = ratio * Math.PI * 2;
    const px = PAD_LEFT + ratio * plotW;
    const py = midY - Math.sin(frequency * t) * yScale;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  // 分量波 B: sin(f*t + φ)
  ctx.save();
  ctx.strokeStyle = good;
  ctx.globalAlpha = 0.55;
  ctx.setLineDash([2, 3]);
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    const ratio = i / SAMPLE_COUNT;
    const t = ratio * Math.PI * 2;
    const px = PAD_LEFT + ratio * plotW;
    const py = midY - Math.sin(frequency * t + phaseRad) * yScale;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  // 叠加结果波: sin(f*t) + sin(f*t + φ)
  ctx.save();
  ctx.strokeStyle = link || accent;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    const ratio = i / SAMPLE_COUNT;
    const t = ratio * Math.PI * 2;
    const sum = Math.sin(frequency * t) + Math.sin(frequency * t + phaseRad);
    const cleanSum = Math.abs(sum) < 1e-9 ? 0 : sum;
    const px = PAD_LEFT + ratio * plotW;
    const py = midY - cleanSum * yScale;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();

  return true;
}

export default function TideLabSim({
  manifest,
  versionLabel = "受控模块",
  restoreRequest,
  onRecordExperience,
  className,
}: TideLabSimProps) {
  const defaultFreq = clampInt(manifest?.defaultFreq, 4, 1, 8);
  const defaultPhase = clampInt(manifest?.defaultPhase, 40, 0, 360);

  const [frequency, setFrequency] = React.useState(defaultFreq);
  const [phaseDegrees, setPhaseDegrees] = React.useState(defaultPhase);
  const [canvasFailed, setCanvasFailed] = React.useState(false);
  const [recordedNotice, setRecordedNotice] = React.useState<string | null>(null);
  const [themeTick, setThemeTick] = React.useState(0);

  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const freqId = React.useId();
  const phaseId = React.useId();

  // 兼容版本参数还原
  const lastNonceRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!restoreRequest || restoreRequest.nonce === lastNonceRef.current) return;
    lastNonceRef.current = restoreRequest.nonce;
    setFrequency(clampInt(restoreRequest.frequency, defaultFreq, 1, 8));
    setPhaseDegrees(clampInt(restoreRequest.phaseDegrees, defaultPhase, 0, 360));
    setRecordedNotice("已还原引用中的频率与相位参数。");
  }, [defaultFreq, defaultPhase, restoreRequest]);

  // 监听主题切换与容器尺寸变化以重绘
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const observer = new MutationObserver(() => setThemeTick((t) => t + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-accent"],
    });
    const canvas = canvasRef.current;
    const ro =
      typeof ResizeObserver !== "undefined" && canvas
        ? new ResizeObserver(() => setThemeTick((t) => t + 1))
        : null;
    if (canvas && ro) ro.observe(canvas);
    return () => {
      observer.disconnect();
      ro?.disconnect();
    };
  }, []);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ok = drawWaveform(canvas, frequency, phaseDegrees);
    if (!ok) setCanvasFailed(true);
  }, [frequency, phaseDegrees, themeTick]);

  const peak = React.useMemo(
    () => computeTidePeak(frequency, phaseDegrees),
    [frequency, phaseDegrees],
  );
  const peakText = peak.toFixed(2);

  const sampleValues = React.useMemo(() => {
    const phaseRad = (phaseDegrees * Math.PI) / 180;
    return [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2].map((t, idx) => {
      const val = Math.sin(frequency * t) + Math.sin(frequency * t + phaseRad);
      const safeVal = Math.abs(val) < 1e-9 ? 0 : val;
      return {
        label: ["0", "π/2", "π", "3π/2"][idx] ?? "",
        value: safeVal.toFixed(2),
      };
    });
  }, [frequency, phaseDegrees]);

  const handleRecord = () => {
    if (!onRecordExperience) return;
    onRecordExperience({
      kind: "wave",
      schemaVersion: 1,
      values: { frequency, phaseDegrees },
    });
    setRecordedNotice(`已记录：频率 ${frequency} · 相位 ${phaseDegrees}° · 峰值 ${peakText}`);
  };

  return (
    <div data-module="tide-lab" className={cn("of-panel overflow-hidden", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--soft)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-[var(--text)]">潮汐叠加模拟器</span>
          <Badge tone="neutral">{versionLabel}</Badge>
          <Badge tone="link">sin(f·t) + sin(f·t + φ)</Badge>
        </div>
        <div className="of-num flex items-center gap-2 text-[13px] text-[var(--muted)]">
          <span>叠加峰值</span>
          <span
            data-testid="tide-peak-value"
            className="rounded-[4px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[14px] font-semibold text-[var(--text)]"
          >
            {peakText}
          </span>
        </div>
      </div>

      <div className="space-y-4 p-4">
        {canvasFailed ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4 text-[13px]">
            <p className="m-0 font-medium text-[var(--text)]">当前环境无法绘制画布，以下为采样数值替代：</p>
            <div className="of-num mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {sampleValues.map((s) => (
                <div key={s.label} className="rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5">
                  <span className="text-[var(--muted)]">t={s.label}：</span>
                  <span className="font-mono font-medium text-[var(--text)]">{s.value}</span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-2">
            <canvas
              ref={canvasRef}
              role="img"
              aria-label={`潮汐波形图：频率 ${frequency}，相位差 ${phaseDegrees} 度，叠加峰值 ${peakText}`}
              className="block w-full"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] px-1 pt-2 text-[12px] text-[var(--muted)]">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-0.5 w-4 bg-[var(--link)]" aria-hidden="true" />
                  <span>叠加波</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-0 w-4 border-t border-dashed border-[var(--muted)]" aria-hidden="true" />
                  <span>波 A</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-0 w-4 border-t border-dotted border-[var(--good)]" aria-hidden="true" />
                  <span>波 B（相位偏移）</span>
                </span>
              </div>
              <span className="of-num">横轴：弧度 rad（0–2π） · 纵轴：振幅（−2 至 +2）</span>
            </div>
          </div>
        )}

        {/* 数值滑块与精确输入 */}
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={freqId} className="text-[13px] font-medium text-[var(--text)]">
                频率 f（整数 1–8）
              </label>
              <Input
                type="number"
                min={1}
                max={8}
                step={1}
                value={frequency}
                aria-label="频率数值"
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) setFrequency(clampInt(n, frequency, 1, 8));
                }}
                className="of-num h-9 w-20 text-center"
              />
            </div>
            <input
              id={freqId}
              type="range"
              min={1}
              max={8}
              step={1}
              value={frequency}
              onChange={(e) => setFrequency(clampInt(Number(e.target.value), frequency, 1, 8))}
              className="h-6 w-full cursor-pointer accent-[var(--accent)]"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={phaseId} className="text-[13px] font-medium text-[var(--text)]">
                相位差 φ（整数 0–360°）
              </label>
              <Input
                type="number"
                min={0}
                max={360}
                step={1}
                value={phaseDegrees}
                aria-label="相位差数值"
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) setPhaseDegrees(clampInt(n, phaseDegrees, 0, 360));
                }}
                className="of-num h-9 w-20 text-center"
              />
            </div>
            <input
              id={phaseId}
              type="range"
              min={0}
              max={360}
              step={1}
              value={phaseDegrees}
              onChange={(e) => setPhaseDegrees(clampInt(Number(e.target.value), phaseDegrees, 0, 360))}
              className="h-6 w-full cursor-pointer accent-[var(--accent)]"
            />
          </div>
        </div>

        {/* 采样读数与操作 */}
        <div className="of-num grid grid-cols-2 gap-2 text-[12px] text-[var(--muted)] sm:grid-cols-4">
          {sampleValues.map((s) => (
            <div
              key={s.label}
              className="flex items-center justify-between rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5"
            >
              <span>t = {s.label}</span>
              <span className="font-mono font-medium text-[var(--text)]">{s.value}</span>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              touch
              onClick={() => {
                setFrequency(4);
                setPhaseDegrees(0);
              }}
            >
              同相叠加（0°）
            </Button>
            <Button
              variant="secondary"
              size="sm"
              touch
              onClick={() => {
                setFrequency(3);
                setPhaseDegrees(180);
              }}
            >
              反相抵消（3 / 180°）
            </Button>
            <Button
              variant="ghost"
              size="sm"
              touch
              onClick={() => {
                setFrequency(defaultFreq);
                setPhaseDegrees(defaultPhase);
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>重置</span>
            </Button>
          </div>

          {onRecordExperience ? (
            <Button variant="primary" touch onClick={handleRecord}>
              记录当前参数
            </Button>
          ) : null}
        </div>

        {recordedNotice ? (
          <p role="status" aria-live="polite" className="m-0 text-[13px] text-[var(--good)]">
            {recordedNotice}
          </p>
        ) : null}
      </div>
    </div>
  );
}
