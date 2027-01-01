"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Copy, RotateCcw } from "lucide-react";
import { Badge, Button, Input } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export interface ColorKeepManifestProps {
  moduleKey?: "color-keep";
  schemaVersion?: 1;
  defaultHue?: number;
  defaultSpread?: number;
  defaultLum?: number;
}

export interface ColorKeepRestoreRequest {
  nonce: number;
  hue: number;
  spread: number;
  lum: number;
}

export interface ColorKeepExperienceInput {
  kind: "palette";
  schemaVersion: 1;
  values: {
    hue: number;
    spread: number;
    lum: number;
  };
}

export interface ColorKeepToolProps {
  manifest?: ColorKeepManifestProps;
  versionId?: string;
  versionLabel?: string;
  restoreRequest?: ColorKeepRestoreRequest | null;
  onRecordExperience?: (input: ColorKeepExperienceInput) => void;
  className?: string;
}

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

function hslToRgb(h: number, sPct: number, lPct: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const s = Math.max(0, Math.min(1, sPct / 100));
  const l = Math.max(0, Math.min(1, lPct / 100));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) [r1, g1, b1] = [c, x, 0];
  else if (hue < 120) [r1, g1, b1] = [x, c, 0];
  else if (hue < 180) [r1, g1, b1] = [0, c, x];
  else if (hue < 240) [r1, g1, b1] = [0, x, c];
  else if (hue < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

function rgbToHex(rgb: [number, number, number]): string {
  return (
    "#" +
    rgb
      .map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const linear = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function evaluateWcag(ratio: number): { label: string; tone: "good" | "warn" | "danger"; pass: boolean } {
  if (ratio >= 7) return { label: "AAA 增强通过", tone: "good", pass: true };
  if (ratio >= 4.5) return { label: "AA 正文通过", tone: "good", pass: true };
  if (ratio >= 3) return { label: "AA 大字通过", tone: "warn", pass: true };
  return { label: "对比度不足", tone: "danger", pass: false };
}

export default function ColorKeepTool({
  manifest,
  versionLabel = "受控模块",
  restoreRequest,
  onRecordExperience,
  className,
}: ColorKeepToolProps) {
  const defaultHue = clampInt(manifest?.defaultHue, 197, 0, 359);
  const defaultSpread = clampInt(manifest?.defaultSpread, 26, 1, 75);
  const defaultLum = clampInt(manifest?.defaultLum, 54, 30, 72);

  const [hue, setHue] = React.useState(defaultHue);
  const [spread, setSpread] = React.useState(defaultSpread);
  const [lum, setLum] = React.useState(defaultLum);
  const [copiedHex, setCopiedHex] = React.useState<string | null>(null);
  const [recordedNotice, setRecordedNotice] = React.useState<string | null>(null);

  const hueId = React.useId();
  const spreadId = React.useId();
  const lumId = React.useId();

  const lastNonceRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!restoreRequest || restoreRequest.nonce === lastNonceRef.current) return;
    lastNonceRef.current = restoreRequest.nonce;
    setHue(clampInt(restoreRequest.hue, defaultHue, 0, 359));
    setSpread(clampInt(restoreRequest.spread, defaultSpread, 1, 75));
    setLum(clampInt(restoreRequest.lum, defaultLum, 30, 72));
    setRecordedNotice("已还原引用中的配色参数。");
  }, [defaultHue, defaultLum, defaultSpread, restoreRequest]);

  const swatches = React.useMemo(() => {
    const offsets = [-2, -1, 0, 1, 2];
    return offsets.map((step, idx) => {
      const h = (hue + step * spread + 720) % 360;
      const l = clampInt(lum + step * 5, lum, 18, 86);
      const s = 56;
      const rgb = hslToRgb(h, s, l);
      const hex = rgbToHex(rgb);
      const onWhite = contrastRatio(rgb, [255, 255, 255]);
      const onDark = contrastRatio(rgb, [25, 38, 51]);
      const textOnSwatch = onDark >= onWhite ? "#192633" : "#FFFFFF";
      return {
        key: `${idx}`,
        role: step === 0 ? "主色" : step < 0 ? `邻近 ${step}` : `邻近 +${step}`,
        hex,
        hue: h,
        lum: l,
        onWhite,
        onDark,
        textOnSwatch,
      };
    });
  }, [hue, spread, lum]);

  const primary = swatches[2]!;
  const whiteGrade = evaluateWcag(primary.onWhite);
  const darkGrade = evaluateWcag(primary.onDark);

  const handleCopy = async (hex: string) => {
    try {
      await navigator.clipboard.writeText(hex);
      setCopiedHex(`已复制 ${hex}`);
    } catch {
      setCopiedHex(`请手动复制：${hex}`);
    }
  };

  const handleRecord = () => {
    if (!onRecordExperience) return;
    onRecordExperience({
      kind: "palette",
      schemaVersion: 1,
      values: { hue, spread, lum },
    });
    setRecordedNotice(`已记录：色相 ${hue}° · 跨度 ${spread}° · 亮度 ${lum}%`);
  };

  return (
    <div data-module="color-keep" className={cn("of-panel overflow-hidden", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--soft)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-[var(--text)]">色板与对比度检查</span>
          <Badge tone="neutral">{versionLabel}</Badge>
          <Badge tone="link" className="of-num">
            主色 {primary.hex}
          </Badge>
        </div>
        <span className="of-num text-[13px] text-[var(--muted)]">
          H {hue}° · 跨度 {spread}° · L {lum}%
        </span>
      </div>

      <div className="space-y-4 p-4">
        {/* 五色色板 */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
          {swatches.map((sw) => (
            <button
              key={sw.key}
              type="button"
              onClick={() => handleCopy(sw.hex)}
              aria-label={`复制 ${sw.role} 色值 ${sw.hex}`}
              className="of-press flex min-h-[76px] flex-col justify-between rounded-[var(--radius-control)] border border-[var(--border)] p-2.5 text-left cursor-pointer"
              style={{ backgroundColor: sw.hex, color: sw.textOnSwatch }}
            >
              <div className="flex items-center justify-between gap-1 text-[12px] font-medium">
                <span>{sw.role}</span>
                <Copy className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
              </div>
              <span className="of-num font-mono text-[13px] font-semibold">{sw.hex}</span>
            </button>
          ))}
        </div>

        {/* 对比度读数（文字+图标，绝不只靠颜色） */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[#FFFFFF] px-3 py-2.5 text-[#192633]">
            <div className="min-w-0">
              <div className="text-[12px] text-[#586777]">在纯白背景 (#FFFFFF) 上</div>
              <div className="of-num font-mono text-[15px] font-semibold" style={{ color: primary.hex }}>
                示例文字 {primary.onWhite.toFixed(2)}:1
              </div>
            </div>
            <Badge tone={whiteGrade.tone}>
              {whiteGrade.pass ? (
                <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
              <span>{whiteGrade.label}</span>
            </Badge>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[#192633] px-3 py-2.5 text-[#ECF1F7]">
            <div className="min-w-0">
              <div className="text-[12px] text-[#ACBACA]">在深色背景 (#192633) 上</div>
              <div className="of-num font-mono text-[15px] font-semibold" style={{ color: primary.hex }}>
                示例文字 {primary.onDark.toFixed(2)}:1
              </div>
            </div>
            <Badge tone={darkGrade.tone}>
              {darkGrade.pass ? (
                <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
              <span>{darkGrade.label}</span>
            </Badge>
          </div>
        </div>

        {/* 三个受限参数滑块 */}
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={hueId} className="text-[13px] font-medium text-[var(--text)]">
                色相（0–359°）
              </label>
              <Input
                type="number"
                min={0}
                max={359}
                value={hue}
                aria-label="色相数值"
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) setHue(clampInt(n, hue, 0, 359));
                }}
                className="of-num h-9 w-20 text-center"
              />
            </div>
            <input
              id={hueId}
              type="range"
              min={0}
              max={359}
              step={1}
              value={hue}
              onChange={(e) => setHue(clampInt(Number(e.target.value), hue, 0, 359))}
              className="h-6 w-full cursor-pointer accent-[var(--accent)]"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={spreadId} className="text-[13px] font-medium text-[var(--text)]">
                跨度（1–75°）
              </label>
              <Input
                type="number"
                min={1}
                max={75}
                value={spread}
                aria-label="跨度数值"
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) setSpread(clampInt(n, spread, 1, 75));
                }}
                className="of-num h-9 w-20 text-center"
              />
            </div>
            <input
              id={spreadId}
              type="range"
              min={1}
              max={75}
              step={1}
              value={spread}
              onChange={(e) => setSpread(clampInt(Number(e.target.value), spread, 1, 75))}
              className="h-6 w-full cursor-pointer accent-[var(--accent)]"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={lumId} className="text-[13px] font-medium text-[var(--text)]">
                亮度（30–72%）
              </label>
              <Input
                type="number"
                min={30}
                max={72}
                value={lum}
                aria-label="亮度数值"
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) setLum(clampInt(n, lum, 30, 72));
                }}
                className="of-num h-9 w-20 text-center"
              />
            </div>
            <input
              id={lumId}
              type="range"
              min={30}
              max={72}
              step={1}
              value={lum}
              onChange={(e) => setLum(clampInt(Number(e.target.value), lum, 30, 72))}
              className="h-6 w-full cursor-pointer accent-[var(--accent)]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            touch
            onClick={() => {
              setHue(defaultHue);
              setSpread(defaultSpread);
              setLum(defaultLum);
              setRecordedNotice(null);
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>重置默认参数</span>
          </Button>

          {onRecordExperience ? (
            <Button variant="primary" touch onClick={handleRecord}>
              记录配色参数
            </Button>
          ) : null}
        </div>

        <div aria-live="polite" className="min-h-[20px] space-y-1 text-[13px]">
          {copiedHex ? <p className="m-0 text-[var(--muted)]">{copiedHex}</p> : null}
          {recordedNotice ? <p className="m-0 text-[var(--good)]">{recordedNotice}</p> : null}
        </div>
      </div>
    </div>
  );
}
