"use client";

import * as React from "react";
import { ShieldAlert } from "lucide-react";
import type {
  ControlledModuleKey,
  InteractiveDemoManifest,
  TopicWorkDraftInput,
  WorkDelivery,
  WorkKind,
} from "@/contracts/works";
import { Field, Input, Select, Textarea } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
import {
  MODULE_KEY_LABELS,
  WORK_DELIVERY_LABELS,
  WORK_KIND_LABELS,
} from "./ExperienceCitationBar";
import {
  StepDemoEditor,
  createDefaultDemoManifest,
  type StepMediaOption,
} from "./StepDemoEditor";
import { WorkMediaDropzone, type WorkMediaItemState } from "./WorkMediaDropzone";

export interface WorkPublishDraftValue extends TopicWorkDraftInput {
  mediaItems?: WorkMediaItemState[];
}

export interface WorkPublishSectionProps {
  enabled: boolean;
  value: WorkPublishDraftValue;
  onChange: (next: WorkPublishDraftValue) => void;
  imageUploadEnabled: boolean;
  csrfToken?: string;
  errors?: Partial<Record<string, string>>;
  disabled?: boolean;
  className?: string;
}

const WORK_KINDS: ReadonlyArray<WorkKind> = [
  "tool",
  "agent",
  "game",
  "simulator",
  "miniprogram",
  "app",
];

const WORK_DELIVERIES: ReadonlyArray<WorkDelivery> = [
  "interactive_demo",
  "local_module",
  "rule_demo",
  "prerecorded",
  "external_web",
  "intro_only",
];

const MODULE_KEYS: ReadonlyArray<ControlledModuleKey> = [
  "paper-wing",
  "tide-lab",
  "note-pick",
  "color-keep",
];

function isInteractiveManifest(raw: unknown): raw is InteractiveDemoManifest {
  return (
    Boolean(raw) &&
    typeof raw === "object" &&
    "steps" in (raw as Record<string, unknown>) &&
    Array.isArray((raw as { steps?: unknown }).steps)
  );
}

function buildDefaultModuleManifest(moduleKey: ControlledModuleKey): Record<string, unknown> {
  switch (moduleKey) {
    case "paper-wing":
      return { moduleKey: "paper-wing", schemaVersion: 1, lateGateRadius: 71, earlyGateRadius: 92 };
    case "tide-lab":
      return { moduleKey: "tide-lab", schemaVersion: 1, defaultFreq: 4, defaultPhase: 40 };
    case "note-pick":
      return { moduleKey: "note-pick", schemaVersion: 1 };
    case "color-keep":
      return { moduleKey: "color-keep", schemaVersion: 1, defaultHue: 197, defaultSpread: 26, defaultLum: 54 };
  }
}

export function createDefaultWorkDraft(): WorkPublishDraftValue {
  return {
    kind: "app",
    label: "v1.0",
    tagline: "",
    changeNote: "",
    ask: "",
    privacyNote: "",
    runtimeNote: "",
    delivery: "interactive_demo",
    moduleKey: null,
    externalUrl: null,
    externalRequiresLogin: false,
    manifest: createDefaultDemoManifest(),
    coverAssetId: null,
    coverAlt: "",
    mediaAssetIds: [],
    rightsConfirmed: false,
    mediaItems: [],
  };
}

export function WorkPublishSection({
  enabled,
  value,
  onChange,
  imageUploadEnabled,
  csrfToken,
  errors,
  disabled = false,
  className,
}: WorkPublishSectionProps) {
  if (!enabled) return null;

  const mediaItems = value.mediaItems ?? [];
  const BINDABLE_STATUSES = new Set([
    "pending_scan",
    "scanning",
    "pending_review",
    "ready",
  ]);
  const readyOptions: StepMediaOption[] = mediaItems
    .filter((item) => BINDABLE_STATUSES.has(item.status) && Boolean(item.assetId))
    .map((item) => ({
      id: item.assetId!,
      label: item.status === "ready" ? item.filename : `${item.filename}（待检测/复核）`,
      alt: item.alt,
    }));

  const currentModuleKey: ControlledModuleKey = value.moduleKey ?? "paper-wing";
  const manifestObj = (value.manifest ?? {}) as Record<string, unknown>;

  const demoManifest: InteractiveDemoManifest = isInteractiveManifest(value.manifest)
    ? value.manifest
    : createDefaultDemoManifest();

  const patch = (partial: Partial<WorkPublishDraftValue>) => {
    onChange({ ...value, ...partial });
  };

  const handleDeliveryChange = (delivery: WorkDelivery) => {
    if (delivery === "interactive_demo") {
      patch({
        delivery,
        moduleKey: null,
        externalUrl: null,
        manifest: isInteractiveManifest(value.manifest)
          ? value.manifest
          : createDefaultDemoManifest(),
      });
    } else if (delivery === "local_module" || delivery === "rule_demo") {
      const nextMod: ControlledModuleKey =
        delivery === "rule_demo" ? "note-pick" : currentModuleKey;
      patch({
        delivery,
        moduleKey: nextMod,
        externalUrl: null,
        manifest: buildDefaultModuleManifest(nextMod) as TopicWorkDraftInput["manifest"],
      });
    } else if (delivery === "external_web") {
      patch({
        delivery,
        moduleKey: null,
        manifest: { schemaVersion: 1 },
      });
    } else {
      patch({
        delivery,
        moduleKey: null,
        externalUrl: null,
        manifest: { schemaVersion: 1 },
      });
    }
  };

  const handleModuleChange = (moduleKey: ControlledModuleKey) => {
    patch({
      moduleKey,
      manifest: buildDefaultModuleManifest(moduleKey) as TopicWorkDraftInput["manifest"],
    });
  };

  const handleMediaChange = (nextItems: WorkMediaItemState[]) => {
    const bindable = new Set(["pending_scan", "scanning", "pending_review", "ready"]);
    const bindableIds = nextItems
      .filter((i) => bindable.has(i.status) && Boolean(i.assetId))
      .map((i) => i.assetId!);
    const coverCandidate =
      nextItems.find((i) => bindable.has(i.status) && i.purpose === "cover" && i.assetId) ??
      nextItems.find((i) => bindable.has(i.status) && i.assetId);
    patch({
      mediaItems: nextItems,
      mediaAssetIds: bindableIds.slice(0, 9),
      coverAssetId: coverCandidate?.assetId ?? null,
      coverAlt: coverCandidate?.alt ?? value.coverAlt ?? "",
    });
  };

  return (
    <section
      aria-label="作品扩展信息"
      className={cn("of-panel space-y-5 p-4 sm:p-5", className)}
    >
      <div className="border-b border-[var(--border)] pb-3">
        <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">作品信息与体验配置</h2>
        <p className="mt-1 mb-0 text-[13px] leading-5 text-[var(--muted)]">
          无需开源或上传源码。可选择无代码互动步骤、平台受控模块、纯文字介绍或经审核的外部 HTTPS 入口。
        </p>
      </div>

      {/* 基础信息 */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="work-kind" label="作品类型" required error={errors?.kind}>
          {(ctrl) => (
            <Select
              {...ctrl}
              value={value.kind}
              disabled={disabled}
              onChange={(e) => patch({ kind: e.target.value as WorkKind })}
            >
              {WORK_KINDS.map((k) => (
                <option key={k} value={k}>
                  {WORK_KIND_LABELS[k]}
                </option>
              ))}
            </Select>
          )}
        </Field>

        <Field
          id="work-label"
          label="版本标签"
          required
          hint="如 v1.0、v1.2"
          error={errors?.label}
        >
          {(ctrl) => (
            <Input
              {...ctrl}
              value={value.label}
              maxLength={32}
              disabled={disabled}
              onChange={(e) => patch({ label: e.target.value })}
              placeholder="v1.0"
            />
          )}
        </Field>

        <Field id="work-delivery" label="体验方式" required error={errors?.delivery}>
          {(ctrl) => (
            <Select
              {...ctrl}
              value={value.delivery}
              disabled={disabled}
              onChange={(e) => handleDeliveryChange(e.target.value as WorkDelivery)}
            >
              {WORK_DELIVERIES.map((d) => (
                <option key={d} value={d}>
                  {WORK_DELIVERY_LABELS[d]}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>

      <Field
        id="work-tagline"
        label="一句话介绍"
        required
        hint="2–120 字，说明这个作品能做什么"
        error={errors?.tagline}
      >
        {(ctrl) => (
          <Input
            {...ctrl}
            value={value.tagline}
            maxLength={120}
            disabled={disabled}
            onChange={(e) => patch({ tagline: e.target.value })}
            placeholder="例如：用三个步骤体验记账主流程，帮我看看哪一步文案容易迷路"
          />
        )}
      </Field>

      {/* 根据 delivery 展示对应受控配置 */}
      {value.delivery === "local_module" || value.delivery === "rule_demo" ? (
        <div className="space-y-4 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4">
          <Field
            id="work-module-key"
            label="受控平台模块"
            hint="仅允许维护者审查构建的固定模块与有限参数范围"
            error={errors?.moduleKey}
          >
            {(ctrl) => (
              <Select
                {...ctrl}
                value={currentModuleKey}
                disabled={disabled}
                onChange={(e) => handleModuleChange(e.target.value as ControlledModuleKey)}
              >
                {MODULE_KEYS.map((mk) => (
                  <option key={mk} value={mk}>
                    {MODULE_KEY_LABELS[mk]}（{mk}）
                  </option>
                ))}
              </Select>
            )}
          </Field>

          {currentModuleKey === "paper-wing" ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-[13px] font-medium text-[var(--text)]">
                  后段光圈半径（65–105px，默认 v1.2=71 / v1.3=92）
                </label>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={65}
                    max={105}
                    step={1}
                    disabled={disabled}
                    value={Number(manifestObj.lateGateRadius ?? 71)}
                    onChange={(e) =>
                      patch({
                        manifest: {
                          moduleKey: "paper-wing",
                          schemaVersion: 1,
                          lateGateRadius: Number(e.target.value),
                          earlyGateRadius: Number(manifestObj.earlyGateRadius ?? 92),
                        },
                      })
                    }
                    className="h-6 flex-1 cursor-pointer accent-[var(--accent)]"
                  />
                  <span className="of-num w-14 text-right font-mono text-[13px] font-medium text-[var(--text)]">
                    {Number(manifestObj.lateGateRadius ?? 71)}px
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[13px] font-medium text-[var(--text)]">
                  前段光圈半径（80–110px）
                </label>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={80}
                    max={110}
                    step={1}
                    disabled={disabled}
                    value={Number(manifestObj.earlyGateRadius ?? 92)}
                    onChange={(e) =>
                      patch({
                        manifest: {
                          moduleKey: "paper-wing",
                          schemaVersion: 1,
                          lateGateRadius: Number(manifestObj.lateGateRadius ?? 71),
                          earlyGateRadius: Number(e.target.value),
                        },
                      })
                    }
                    className="h-6 flex-1 cursor-pointer accent-[var(--accent)]"
                  />
                  <span className="of-num w-14 text-right font-mono text-[13px] font-medium text-[var(--text)]">
                    {Number(manifestObj.earlyGateRadius ?? 92)}px
                  </span>
                </div>
              </div>
            </div>
          ) : currentModuleKey === "tide-lab" ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-[13px] font-medium text-[var(--text)]">
                  默认频率（1–8）
                </label>
                <Input
                  type="number"
                  min={1}
                  max={8}
                  disabled={disabled}
                  value={Number(manifestObj.defaultFreq ?? 4)}
                  onChange={(e) =>
                    patch({
                      manifest: {
                        moduleKey: "tide-lab",
                        schemaVersion: 1,
                        defaultFreq: Math.min(8, Math.max(1, Math.round(Number(e.target.value) || 4))),
                        defaultPhase: Number(manifestObj.defaultPhase ?? 40),
                      },
                    })
                  }
                  className="of-num"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[13px] font-medium text-[var(--text)]">
                  默认相位差（0–360°）
                </label>
                <Input
                  type="number"
                  min={0}
                  max={360}
                  disabled={disabled}
                  value={Number(manifestObj.defaultPhase ?? 40)}
                  onChange={(e) =>
                    patch({
                      manifest: {
                        moduleKey: "tide-lab",
                        schemaVersion: 1,
                        defaultFreq: Number(manifestObj.defaultFreq ?? 4),
                        defaultPhase: Math.min(360, Math.max(0, Math.round(Number(e.target.value) || 0))),
                      },
                    })
                  }
                  className="of-num"
                />
              </div>
            </div>
          ) : currentModuleKey === "color-keep" ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1">
                <label className="text-[13px] font-medium text-[var(--text)]">默认色相（0–359）</label>
                <Input
                  type="number"
                  min={0}
                  max={359}
                  disabled={disabled}
                  value={Number(manifestObj.defaultHue ?? 197)}
                  onChange={(e) =>
                    patch({
                      manifest: {
                        moduleKey: "color-keep",
                        schemaVersion: 1,
                        defaultHue: Math.min(359, Math.max(0, Math.round(Number(e.target.value) || 0))),
                        defaultSpread: Number(manifestObj.defaultSpread ?? 26),
                        defaultLum: Number(manifestObj.defaultLum ?? 54),
                      },
                    })
                  }
                  className="of-num"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[13px] font-medium text-[var(--text)]">默认跨度（1–75）</label>
                <Input
                  type="number"
                  min={1}
                  max={75}
                  disabled={disabled}
                  value={Number(manifestObj.defaultSpread ?? 26)}
                  onChange={(e) =>
                    patch({
                      manifest: {
                        moduleKey: "color-keep",
                        schemaVersion: 1,
                        defaultHue: Number(manifestObj.defaultHue ?? 197),
                        defaultSpread: Math.min(75, Math.max(1, Math.round(Number(e.target.value) || 26))),
                        defaultLum: Number(manifestObj.defaultLum ?? 54),
                      },
                    })
                  }
                  className="of-num"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[13px] font-medium text-[var(--text)]">默认亮度（30–72）</label>
                <Input
                  type="number"
                  min={30}
                  max={72}
                  disabled={disabled}
                  value={Number(manifestObj.defaultLum ?? 54)}
                  onChange={(e) =>
                    patch({
                      manifest: {
                        moduleKey: "color-keep",
                        schemaVersion: 1,
                        defaultHue: Number(manifestObj.defaultHue ?? 197),
                        defaultSpread: Number(manifestObj.defaultSpread ?? 26),
                        defaultLum: Math.min(72, Math.max(30, Math.round(Number(e.target.value) || 54))),
                      },
                    })
                  }
                  className="of-num"
                />
              </div>
            </div>
          ) : (
            <p className="m-0 text-[13px] text-[var(--muted)]">
              摘记分拣助手使用固定确定性本地关键词规则，无需额外配置参数，不会接入大模型或发送任何原文。
            </p>
          )}
        </div>
      ) : null}

      {value.delivery === "interactive_demo" ? (
        <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4">
          <StepDemoEditor
            value={demoManifest}
            onChange={(nextManifest) => patch({ manifest: nextManifest })}
            mediaOptions={readyOptions}
            disabled={disabled}
          />
        </div>
      ) : null}

      {value.delivery === "external_web" ? (
        <div className="space-y-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4">
          <Field
            id="work-external-url"
            label="外部 HTTPS 地址"
            required
            hint="仅允许已规范化的 HTTPS 地址，拒绝短链、直链安装包及非安全协议"
            error={errors?.externalUrl}
          >
            {(ctrl) => (
              <Input
                {...ctrl}
                type="url"
                value={value.externalUrl ?? ""}
                maxLength={2048}
                disabled={disabled}
                onChange={(e) => patch({ externalUrl: e.target.value || null })}
                placeholder="https://example.com/demo"
              />
            )}
          </Field>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-[13px] text-[var(--text)]">
            <input
              type="checkbox"
              checked={Boolean(value.externalRequiresLogin)}
              disabled={disabled}
              onChange={(e) => patch({ externalRequiresLogin: e.target.checked })}
              className="h-4 w-4 accent-[var(--accent)]"
            />
            <span>目标站点需要用户登录账号</span>
          </label>

          <div className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-[12px] leading-5 text-[var(--warn-text)]">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              外部网站将在用户点击时经离站确认页跳转，站内不会内嵌或自动抓取目标内容。若未接入外部信誉服务，页面将如实标注「未进行外部信誉检测」。
            </span>
          </div>
        </div>
      ) : null}

      {value.delivery === "prerecorded" || value.delivery === "intro_only" ? (
        <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[13px] text-[var(--muted)]">
          {value.delivery === "prerecorded"
            ? "预录示例仅展示静态图文说明或已审素材，不会宣称为实机实时运行。"
            : "纯文字介绍帖暂不提供站内运行入口，发布后仍可随时补充互动步骤或提交新版本。"}
        </div>
      ) : null}

      {/* 封面与步骤图片上传（严格遵从服务端开关） */}
      <div className="space-y-2">
        <div className="text-[14px] font-medium text-[var(--text)]">封面与步骤图片（可选）</div>
        <WorkMediaDropzone
          uploadEnabled={imageUploadEnabled}
          items={mediaItems}
          onChange={handleMediaChange}
          csrfToken={csrfToken}
          disabled={disabled}
        />
      </div>

      {/* 变更说明 / 想听的反馈 / 隐私与运行说明 */}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="work-ask" label="想听的反馈" hint="最多 200 字，引导大家给出具体可复现的建议" error={errors?.ask}>
          {(ctrl) => (
            <Textarea
              {...ctrl}
              rows={2}
              maxLength={200}
              disabled={disabled}
              value={value.ask ?? ""}
              onChange={(e) => patch({ ask: e.target.value })}
              placeholder="例如：第一次玩时，你从第几个圈开始觉得太快？"
              className="text-[14px]"
            />
          )}
        </Field>

        <Field id="work-change-note" label="本版改动说明" hint="最多 400 字" error={errors?.changeNote}>
          {(ctrl) => (
            <Textarea
              {...ctrl}
              rows={2}
              maxLength={400}
              disabled={disabled}
              value={value.changeNote ?? ""}
              onChange={(e) => patch({ changeNote: e.target.value })}
              placeholder="例如：首版发布，开放 3 步流程演示。"
              className="text-[14px]"
            />
          )}
        </Field>

        <Field id="work-privacy-note" label="隐私与数据去向说明" hint="最多 300 字" error={errors?.privacyNote}>
          {(ctrl) => (
            <Textarea
              {...ctrl}
              rows={2}
              maxLength={300}
              disabled={disabled}
              value={value.privacyNote ?? ""}
              onChange={(e) => patch({ privacyNote: e.target.value })}
              placeholder="例如：仅在本地运行，不收集任何个人数据。"
              className="text-[14px]"
            />
          )}
        </Field>

        <Field id="work-runtime-note" label="运行说明" hint="最多 300 字（设备、浏览器或系统要求）" error={errors?.runtimeNote}>
          {(ctrl) => (
            <Textarea
              {...ctrl}
              rows={2}
              maxLength={300}
              disabled={disabled}
              value={value.runtimeNote ?? ""}
              onChange={(e) => patch({ runtimeNote: e.target.value })}
              placeholder="例如：桌面与手机浏览器均可直接点击体验。"
              className="text-[14px]"
            />
          )}
        </Field>
      </div>

      {/* 权利确认（必选） */}
      <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)]/60 p-3">
        <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 text-[13px] leading-6 text-[var(--text)]">
          <input
            type="checkbox"
            checked={Boolean(value.rightsConfirmed)}
            disabled={disabled}
            onChange={(e) => patch({ rightsConfirmed: e.target.checked })}
            className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
          />
          <span>
            我确认有权展示本作品介绍、文案与所传素材，并已如实说明数据去向与运行限制。
            <span className="ml-1 text-[var(--danger)]">*</span>
          </span>
        </label>
        {errors?.rightsConfirmed ? (
          <p role="alert" className="mt-1 mb-0 text-[12px] text-[var(--danger)]">
            {errors.rightsConfirmed}
          </p>
        ) : null}
      </div>
    </section>
  );
}
