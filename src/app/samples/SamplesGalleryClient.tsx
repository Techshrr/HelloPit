"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { Play, RotateCcw, Trash2 } from "lucide-react";
import type { CommentExperienceInput, ControlledModuleKey } from "@/contracts/works";
import { Badge, Button } from "@/ui/primitives";
import {
  formatExperienceSummary,
  type ExperienceSnapshot,
} from "@/ui/works/ExperienceCitationBar";
import type { TideLabRestoreRequest } from "@/ui/works/TideLabSim";
import type { ColorKeepRestoreRequest } from "@/ui/works/ColorKeepTool";

function SampleLoading() {
  return (
    <div
      role="status"
      className="of-panel px-4 py-6 text-center text-[13px] text-[var(--muted)]"
    >
      正在按需加载官方示例模块…
    </div>
  );
}

// 严格按需懒加载（ssr: false）
const LazyPaperWingGame = dynamic(() => import("@/ui/works/PaperWingGame"), {
  ssr: false,
  loading: () => <SampleLoading />,
});
const LazyTideLabSim = dynamic(() => import("@/ui/works/TideLabSim"), {
  ssr: false,
  loading: () => <SampleLoading />,
});
const LazyNotePickAgent = dynamic(() => import("@/ui/works/NotePickAgent"), {
  ssr: false,
  loading: () => <SampleLoading />,
});
const LazyColorKeepTool = dynamic(() => import("@/ui/works/ColorKeepTool"), {
  ssr: false,
  loading: () => <SampleLoading />,
});

interface SampleDef {
  key: ControlledModuleKey;
  title: string;
  kindLabel: string;
  summary: string;
}

const OFFICIAL_SAMPLES: ReadonlyArray<SampleDef> = [
  {
    key: "paper-wing",
    title: "纸翼飞行",
    kindLabel: "小游戏",
    summary: "试玩纸翼飞行，感受不同门环半径（可切换 v1.2 紧凑 71px 与 v1.3 宽松 92px）下的滑翔节奏与穿环手感。",
  },
  {
    key: "tide-lab",
    title: "潮汐叠加模拟器",
    kindLabel: "模拟器",
    summary: "调节频率与相位，观察两列正弦波如何叠加增强或相互抵消，实时查看合成波形与峰值变化。",
  },
  {
    key: "note-pick",
    title: "摘记分拣助手",
    kindLabel: "Agent · 规则演示",
    summary: "输入零散摘记，看本地关键词规则如何快速分拣归类（零联网、不调用大模型，记录时仅统计条数）。",
  },
  {
    key: "color-keep",
    title: "色板与对比度检查",
    kindLabel: "小工具",
    summary: "自由调节色相、跨度与亮度生成五色配色方案，实时检查文字与背景的可读性对比度（AA / AAA）。",
  },
];

export function SamplesGalleryClient() {
  const [launchedMap, setLaunchedMap] = React.useState<Record<string, boolean>>({});
  const [paperWingPreset, setPaperWingPreset] = React.useState<"v1.2" | "v1.3">("v1.2");
  const [recordsByKey, setRecordsByKey] = React.useState<Record<string, ExperienceSnapshot[]>>(
    {},
  );
  const [waveRestore, setWaveRestore] = React.useState<TideLabRestoreRequest | null>(null);
  const [paletteRestore, setPaletteRestore] = React.useState<ColorKeepRestoreRequest | null>(null);
  const nonceRef = React.useRef(1);

  const appendRecord = (
    key: ControlledModuleKey,
    versionLabel: string,
    payload: Omit<CommentExperienceInput, "versionId">,
  ) => {
    nonceRef.current += 1;
    const seq = nonceRef.current;
    const fullInput = { ...payload, versionId: "1" } as CommentExperienceInput;
    const snap: ExperienceSnapshot = {
      id: `smp_${key}_${seq}`,
      workId: `sample-${key}`,
      versionId: "1",
      versionLabel,
      input: fullInput,
      summaryText: formatExperienceSummary(fullInput),
      createdAtLabel: `记录 #${seq}`,
    };
    setRecordsByKey((prev) => ({
      ...prev,
      [key]: [snap, ...(prev[key] ?? [])].slice(0, 3),
    }));
  };

  return (
    <div className="space-y-4">
      {OFFICIAL_SAMPLES.map((sample) => {
        const isOpen = Boolean(launchedMap[sample.key]);
        const records = recordsByKey[sample.key] ?? [];
        const versionLabel = sample.key === "paper-wing" ? paperWingPreset : "官方示例";
        return (
          <section key={sample.key} className="of-panel space-y-3 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="m-0 text-[17px] font-semibold text-[var(--text)]">
                    {sample.title}
                  </h2>
                  <Badge tone="neutral">{sample.kindLabel}</Badge>
                  <Badge tone="link">官方示例 · 仅本地运行</Badge>
                </div>
                <p className="m-0 text-[13px] leading-6 text-[var(--muted)]">{sample.summary}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {sample.key === "paper-wing" ? (
                  <div className="inline-flex items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setPaperWingPreset("v1.2")}
                      className={
                        paperWingPreset === "v1.2"
                          ? "of-num min-h-[36px] rounded-[4px] bg-[var(--accent)] px-2.5 text-[12px] font-medium text-[var(--on)] cursor-pointer"
                          : "of-num min-h-[36px] rounded-[4px] px-2.5 text-[12px] text-[var(--text)] cursor-pointer"
                      }
                    >
                      v1.2（71px）
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaperWingPreset("v1.3")}
                      className={
                        paperWingPreset === "v1.3"
                          ? "of-num min-h-[36px] rounded-[4px] bg-[var(--accent)] px-2.5 text-[12px] font-medium text-[var(--on)] cursor-pointer"
                          : "of-num min-h-[36px] rounded-[4px] px-2.5 text-[12px] text-[var(--text)] cursor-pointer"
                      }
                    >
                      v1.3（92px）
                    </button>
                  </div>
                ) : null}

                <Button
                  variant={isOpen ? "secondary" : "primary"}
                  size="sm"
                  touch
                  onClick={() =>
                    setLaunchedMap((prev) => ({ ...prev, [sample.key]: !prev[sample.key] }))
                  }
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{isOpen ? "收起模块" : "启动体验"}</span>
                </Button>
              </div>
            </div>

            {isOpen ? (
              <div className="pt-1">
                {sample.key === "paper-wing" ? (
                  <LazyPaperWingGame
                    manifest={{
                      moduleKey: "paper-wing",
                      schemaVersion: 1,
                      earlyGateRadius: 92,
                      lateGateRadius: paperWingPreset === "v1.3" ? 92 : 71,
                    }}
                    versionId={paperWingPreset}
                    versionLabel={`官方示例 ${paperWingPreset}`}
                    onRecordExperience={(input) => appendRecord("paper-wing", paperWingPreset, input)}
                  />
                ) : sample.key === "tide-lab" ? (
                  <LazyTideLabSim
                    manifest={{
                      moduleKey: "tide-lab",
                      schemaVersion: 1,
                      defaultFreq: 4,
                      defaultPhase: 40,
                    }}
                    versionLabel="官方示例"
                    restoreRequest={waveRestore}
                    onRecordExperience={(input) => appendRecord("tide-lab", versionLabel, input)}
                  />
                ) : sample.key === "note-pick" ? (
                  <LazyNotePickAgent
                    versionLabel="官方示例"
                    onRecordExperience={(input) => appendRecord("note-pick", versionLabel, input)}
                  />
                ) : (
                  <LazyColorKeepTool
                    manifest={{
                      moduleKey: "color-keep",
                      schemaVersion: 1,
                      defaultHue: 197,
                      defaultSpread: 26,
                      defaultLum: 54,
                    }}
                    versionLabel="官方示例"
                    restoreRequest={paletteRestore}
                    onRecordExperience={(input) => appendRecord("color-keep", versionLabel, input)}
                  />
                )}
              </div>
            ) : null}

            {records.length > 0 ? (
              <div className="space-y-2 border-t border-[var(--border)] pt-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-[var(--muted)]">
                    本次内存体验记录（仅当前标签页保存，最多 3 条，刷新即清空，不会上传）
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    touch
                    onClick={() => setRecordsByKey((prev) => ({ ...prev, [sample.key]: [] }))}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>清空</span>
                  </Button>
                </div>
                <ul className="m-0 list-none space-y-1.5 p-0 text-[13px]">
                  {records.map((rec) => (
                    <li
                      key={rec.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                    >
                      <span className="of-num text-[var(--text)]">
                        [{rec.versionLabel}] {rec.summaryText}
                      </span>
                      {rec.input.kind === "wave" ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          touch
                          onClick={() => {
                            nonceRef.current += 1;
                            setLaunchedMap((prev) => ({ ...prev, "tide-lab": true }));
                            setWaveRestore({
                              nonce: nonceRef.current,
                              frequency: rec.input.kind === "wave" ? rec.input.values.frequency : 4,
                              phaseDegrees:
                                rec.input.kind === "wave" ? rec.input.values.phaseDegrees : 40,
                            });
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>还原参数</span>
                        </Button>
                      ) : rec.input.kind === "palette" ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          touch
                          onClick={() => {
                            nonceRef.current += 1;
                            setLaunchedMap((prev) => ({ ...prev, "color-keep": true }));
                            setPaletteRestore({
                              nonce: nonceRef.current,
                              hue: rec.input.kind === "palette" ? rec.input.values.hue : 197,
                              spread: rec.input.kind === "palette" ? rec.input.values.spread : 26,
                              lum: rec.input.kind === "palette" ? rec.input.values.lum : 54,
                            });
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>还原参数</span>
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
