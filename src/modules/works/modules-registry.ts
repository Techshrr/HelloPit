import {
  ColorKeepManifestSchema,
  CommentExperienceSchema,
  ControlledModuleKeySchema,
  InteractiveDemoManifestSchema,
  NotePickManifestSchema,
  PaperWingManifestSchema,
  TideLabManifestSchema,
  type CommentExperienceInput,
  type ControlledModuleKey,
  type InteractiveDemoManifest,
  type WorkDelivery,
  type WorkKind,
} from "@/contracts/works";
import { AppError } from "@/lib/http/errors";

export type ExperienceKind = CommentExperienceInput["kind"];

export interface ControlledModuleParamRange {
  min: number;
  max: number;
  defaultValue: number;
  unit?: string;
  label: string;
}

export interface ControlledModuleDefinition {
  key: ControlledModuleKey;
  displayName: string;
  kind: WorkKind;
  delivery: Extract<WorkDelivery, "local_module" | "rule_demo">;
  experienceKind: Exclude<ExperienceKind, "interactive_demo">;
  buildVersion: string;
  tagline: string;
  defaultParams: Record<string, number>;
  paramRanges: Record<string, ControlledModuleParamRange>;
  privacyNote: string;
  runtimeNote: string;
  /** 官方示例预设版本说明（仅用于官方示例页与确定性展示，不含假用户或假评论） */
  sampleVersions: readonly {
    label: string;
    changeNote: string;
    manifest: Record<string, unknown>;
  }[];
}

/**
 * 平台唯一受控模块白名单（只允许由维护者随构建发布的 4 个原创模块）。
 * 严禁任何动态代码、远程脚本、eval 或未受控模板。
 */
export const CONTROLLED_MODULES: Readonly<Record<ControlledModuleKey, ControlledModuleDefinition>> =
  Object.freeze({
    "paper-wing": {
      key: "paper-wing",
      displayName: "纸翼滑翔",
      kind: "game",
      delivery: "local_module",
      experienceKind: "paper_wing",
      buildVersion: "r5.1.0",
      tagline: "点击或按空格控制纸翼穿越风口光圈，比较不同版本后段光圈容错差异。",
      defaultParams: {
        lateGateRadius: 71,
        earlyGateRadius: 92,
      },
      paramRanges: {
        lateGateRadius: {
          min: 65,
          max: 105,
          defaultValue: 71,
          unit: "px",
          label: "后段光圈半径",
        },
        earlyGateRadius: {
          min: 80,
          max: 110,
          defaultValue: 92,
          unit: "px",
          label: "前段光圈半径",
        },
      },
      privacyNote: "全程在当前浏览器标签页本地运算，不上传键盘轨迹，关闭或刷新页面后临时记录即清空。",
      runtimeNote: "纯 Canvas 2D 受控模块，点击开始后运行，离开页面自动释放动画帧与监听。",
      sampleVersions: [
        {
          label: "v1.2",
          changeNote: "初始版本，后段光圈半径 71px，节奏偏紧凑。",
          manifest: {
            moduleKey: "paper-wing",
            schemaVersion: 1,
            earlyGateRadius: 92,
            lateGateRadius: 71,
          },
        },
        {
          label: "v1.3",
          changeNote: "根据社区反馈放宽后段光圈半径至 92px，提升中后段容错。",
          manifest: {
            moduleKey: "paper-wing",
            schemaVersion: 1,
            earlyGateRadius: 92,
            lateGateRadius: 92,
          },
        },
      ],
    },
    "tide-lab": {
      key: "tide-lab",
      displayName: "潮汐波干涉实验室",
      kind: "simulator",
      delivery: "local_module",
      experienceKind: "wave",
      buildVersion: "r5.1.0",
      tagline: "调节两列简谐波的频率与相位差，观察同相叠加与反相抵消。",
      defaultParams: {
        defaultFreq: 4,
        defaultPhase: 40,
      },
      paramRanges: {
        defaultFreq: {
          min: 1,
          max: 8,
          defaultValue: 4,
          unit: "Hz",
          label: "默认频率",
        },
        defaultPhase: {
          min: 0,
          max: 360,
          defaultValue: 40,
          unit: "°",
          label: "默认相位差",
        },
      },
      privacyNote: "仅在本地计算正弦叠加波形；引用到评论时只保存频率与相位整数，峰值由服务端重算。",
      runtimeNote: "确定性数学波形渲染，不发起任何外部请求。",
      sampleVersions: [
        {
          label: "v1.0",
          changeNote: "提供 1–8Hz 频率与 0–360° 相位差实时观察。",
          manifest: {
            moduleKey: "tide-lab",
            schemaVersion: 1,
            defaultFreq: 4,
            defaultPhase: 40,
          },
        },
      ],
    },
    "note-pick": {
      key: "note-pick",
      displayName: "便签规则分拣台",
      kind: "agent",
      delivery: "rule_demo",
      experienceKind: "agent_rule",
      buildVersion: "r5.1.0",
      tagline: "使用公开本地规则对示例便签做关键词归类，不调用模型或任何账号权限。",
      defaultParams: {},
      paramRanges: {},
      privacyNote: "本地规则演示，不连接外部大模型、无密钥、无工具权限；引用到评论仅保留条目计数，绝不保存任何原文。",
      runtimeNote: "纯前端确定性规则匹配演示，所有文本停留在当前页面内存。",
      sampleVersions: [
        {
          label: "v1.0",
          changeNote: "提供本地规则演示，严格隔离原文与评论引用。",
          manifest: {
            moduleKey: "note-pick",
            schemaVersion: 1,
          },
        },
      ],
    },
    "color-keep": {
      key: "color-keep",
      displayName: "色阶对比度校验器",
      kind: "tool",
      delivery: "local_module",
      experienceKind: "palette",
      buildVersion: "r5.1.0",
      tagline: "调节色相、跨度与明度，实时检视浅色与深色背景下的 WCAG 文本可读性。",
      defaultParams: {
        defaultHue: 197,
        defaultSpread: 26,
        defaultLum: 54,
      },
      paramRanges: {
        defaultHue: {
          min: 0,
          max: 359,
          defaultValue: 197,
          unit: "°",
          label: "默认色相",
        },
        defaultSpread: {
          min: 1,
          max: 75,
          defaultValue: 26,
          unit: "°",
          label: "默认色相跨度",
        },
        defaultLum: {
          min: 30,
          max: 72,
          defaultValue: 54,
          unit: "%",
          label: "默认明度",
        },
      },
      privacyNote: "本地计算色彩与对比度，无外部请求；引用仅保存色相、跨度与明度三个整数。",
      runtimeNote: "轻量本地色彩工具，按需加载，卸载立即释放。",
      sampleVersions: [
        {
          label: "v1.0",
          changeNote: "内置 WCAG 2.1 对比度核算，便于设计讨论快速复现参数。",
          manifest: {
            moduleKey: "color-keep",
            schemaVersion: 1,
            defaultHue: 197,
            defaultSpread: 26,
            defaultLum: 54,
          },
        },
      ],
    },
  });

export const CONTROLLED_MODULE_KEYS: readonly ControlledModuleKey[] = Object.freeze([
  "paper-wing",
  "tide-lab",
  "note-pick",
  "color-keep",
]);

export function getControlledModule(key: string | null | undefined): ControlledModuleDefinition | null {
  if (!key) return null;
  const parsed = ControlledModuleKeySchema.safeParse(key);
  if (!parsed.success) return null;
  return CONTROLLED_MODULES[parsed.data];
}

export function getOfficialSamples(): readonly ControlledModuleDefinition[] {
  return CONTROLLED_MODULE_KEYS.map((key) => CONTROLLED_MODULES[key]);
}

/**
 * 校验并标准化受控模块的 manifest 参数（严格白名单字段，无任意代码或多余字段）。
 */
export function validateControlledModuleManifest(
  moduleKey: ControlledModuleKey,
  rawManifest: unknown,
): Record<string, unknown> {
  const base =
    rawManifest && typeof rawManifest === "object" && !Array.isArray(rawManifest)
      ? { ...(rawManifest as Record<string, unknown>), moduleKey, schemaVersion: 1 }
      : { moduleKey, schemaVersion: 1 };

  switch (moduleKey) {
    case "paper-wing": {
      const parsed = PaperWingManifestSchema.safeParse(base);
      if (!parsed.success) {
        throw new AppError("VALIDATION_ERROR", {
          message: "纸翼模块参数超出允许范围（前段光圈 80–110，后段光圈 65–105）",
          details: { moduleKey, issues: parsed.error.issues.map((i) => i.message) },
        });
      }
      return parsed.data;
    }
    case "tide-lab": {
      const parsed = TideLabManifestSchema.safeParse(base);
      if (!parsed.success) {
        throw new AppError("VALIDATION_ERROR", {
          message: "波形模块参数超出允许范围（频率 1–8，相位 0–360）",
          details: { moduleKey, issues: parsed.error.issues.map((i) => i.message) },
        });
      }
      return parsed.data;
    }
    case "note-pick": {
      const parsed = NotePickManifestSchema.safeParse(base);
      if (!parsed.success) {
        throw new AppError("VALIDATION_ERROR", {
          message: "规则分拣模块不支持自定义参数或额外字段",
          details: { moduleKey, issues: parsed.error.issues.map((i) => i.message) },
        });
      }
      return parsed.data;
    }
    case "color-keep": {
      const parsed = ColorKeepManifestSchema.safeParse(base);
      if (!parsed.success) {
        throw new AppError("VALIDATION_ERROR", {
          message: "色阶模块参数超出允许范围（色相 0–359，跨度 1–75，明度 30–72）",
          details: { moduleKey, issues: parsed.error.issues.map((i) => i.message) },
        });
      }
      return parsed.data;
    }
  }
}

/**
 * 确定性计算两列同频简谐波叠加 sin(freq*t) + sin(freq*t + phase) 的精确峰值振幅。
 * 解析式：sin(a) + sin(a + φ) = 2 * cos(φ/2) * sin(a + φ/2)，最大峰值为 2 * |cos(φ/2)|。
 * 当 phaseDegrees = 180 时，严格输出 0.00。
 */
export function computeWavePeakAmplitude(frequency: number, phaseDegrees: number): {
  peakNumber: number;
  peakFormatted: string;
} {
  if (!Number.isInteger(frequency) || frequency < 1 || frequency > 8) {
    throw new AppError("VALIDATION_ERROR", { message: "波形频率必须为 1–8 的整数" });
  }
  if (!Number.isInteger(phaseDegrees) || phaseDegrees < 0 || phaseDegrees > 360) {
    throw new AppError("VALIDATION_ERROR", { message: "波形相位必须为 0–360 的整数" });
  }
  const normalizedPhase = ((phaseDegrees % 360) + 360) % 360;
  if (normalizedPhase === 180) {
    return { peakNumber: 0, peakFormatted: "0.00" };
  }
  const rad = (normalizedPhase * Math.PI) / 180;
  const rawPeak = 2 * Math.abs(Math.cos(rad / 2));
  const clamped = rawPeak < 1e-9 ? 0 : Math.round(rawPeak * 100) / 100;
  return {
    peakNumber: clamped,
    peakFormatted: clamped.toFixed(2),
  };
}

/**
 * HSL (h: 0..359, s: 0..100, l: 0..100) 转 sRGB (0..255) 并按 WCAG 2.1 计算相对亮度与对比度。
 */
function hslToRgb(h: number, sPercent: number, lPercent: number): [number, number, number] {
  const s = sPercent / 100;
  const l = lPercent / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    [r1, g1, b1] = [c, x, 0];
  } else if (h < 120) {
    [r1, g1, b1] = [x, c, 0];
  } else if (h < 180) {
    [r1, g1, b1] = [0, c, x];
  } else if (h < 240) {
    [r1, g1, b1] = [0, x, c];
  } else if (h < 300) {
    [r1, g1, b1] = [x, 0, c];
  } else {
    [r1, g1, b1] = [c, 0, x];
  }
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (channel: number): number => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(lum1: number, lum2: number): number {
  const lighter = Math.max(lum1, lum2);
  const darker = Math.min(lum1, lum2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

export function computeColorKeepWcagSummary(hue: number, spread: number, lum: number): {
  hex: string;
  contrastOnWhite: number;
  contrastOnDark: number;
  wcagAaOnWhite: boolean;
  wcagAaOnDark: boolean;
  summaryText: string;
} {
  if (!Number.isInteger(hue) || hue < 0 || hue > 359) {
    throw new AppError("VALIDATION_ERROR", { message: "色相必须为 0–359 的整数" });
  }
  if (!Number.isInteger(spread) || spread < 1 || spread > 75) {
    throw new AppError("VALIDATION_ERROR", { message: "色相跨度必须为 1–75 的整数" });
  }
  if (!Number.isInteger(lum) || lum < 30 || lum > 72) {
    throw new AppError("VALIDATION_ERROR", { message: "明度必须为 30–72 的整数" });
  }
  const [r, g, b] = hslToRgb(hue, 62, lum);
  const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  const mainLum = relativeLuminance(r, g, b);
  const whiteLum = 1;
  const darkLum = relativeLuminance(17, 24, 39); // #111827
  const contrastOnWhite = contrastRatio(mainLum, whiteLum);
  const contrastOnDark = contrastRatio(mainLum, darkLum);
  const wcagAaOnWhite = contrastOnWhite >= 4.5;
  const wcagAaOnDark = contrastOnDark >= 4.5;

  const badge =
    wcagAaOnWhite && wcagAaOnDark
      ? "白底与深底均达 WCAG AA"
      : wcagAaOnWhite
        ? "白底达 WCAG AA"
        : wcagAaOnDark
          ? "深底达 WCAG AA"
          : "常规正文字号未达 WCAG AA（建议调明度或用于大号标题）";

  const summaryText =
    `色阶参数（H ${hue}° / 跨度 ±${spread}° / 明度 ${lum}%，主色 ${hex}）：` +
    `白底对比度 ${contrastOnWhite.toFixed(2)}:1，深底对比度 ${contrastOnDark.toFixed(2)}:1（${badge}）`;

  return {
    hex,
    contrastOnWhite,
    contrastOnDark,
    wcagAaOnWhite,
    wcagAaOnDark,
    summaryText,
  };
}

export interface ExperienceVersionContext {
  versionId: string;
  label: string;
  delivery: WorkDelivery;
  moduleKey: ControlledModuleKey | null;
  manifest: Record<string, unknown>;
}

export interface RecomputedExperienceResult {
  versionId: string;
  schemaVersion: 1;
  kind: ExperienceKind;
  values: Record<string, unknown>;
  summaryText: string;
  selfReported: true;
}

/**
 * 严格按版本定义在服务端校验并重算评论体验摘要（不信任客户端文本，不接收任意 JSON/原文）。
 */
export function recomputeCommentExperience(
  rawExperience: unknown,
  version: ExperienceVersionContext,
): RecomputedExperienceResult {
  const parsed = CommentExperienceSchema.safeParse(rawExperience);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", {
      message: "体验引用格式不符合规范或包含未允许字段",
      details: {
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      },
    });
  }

  const input = parsed.data;
  if (input.versionId !== version.versionId) {
    throw new AppError("VALIDATION_ERROR", {
      message: "体验引用的版本标识与目标版本不一致",
    });
  }

  switch (input.kind) {
    case "paper_wing": {
      if (version.delivery !== "local_module" || version.moduleKey !== "paper-wing") {
        throw new AppError("VALIDATION_ERROR", {
          message: "该作品版本不支持纸翼体验引用",
        });
      }
      const manifest = PaperWingManifestSchema.safeParse({
        moduleKey: "paper-wing",
        schemaVersion: 1,
        ...version.manifest,
      });
      const lateGateRadius = manifest.success ? manifest.data.lateGateRadius : 71;
      const earlyGateRadius = manifest.success ? manifest.data.earlyGateRadius : 92;
      const { ringsPassed, durationSeconds, routeIndex } = input.values;
      const routeSuffix = routeIndex !== undefined ? `，路线 #${routeIndex}` : "";
      const summaryText =
        `纸翼滑翔（${version.label} · 前段光圈 ${earlyGateRadius}px / 后段光圈 ${lateGateRadius}px）：` +
        `通过 ${ringsPassed} 环，用时 ${durationSeconds} 秒${routeSuffix}`;

      return {
        versionId: version.versionId,
        schemaVersion: 1,
        kind: "paper_wing",
        values: {
          ringsPassed,
          durationSeconds,
          ...(routeIndex !== undefined ? { routeIndex } : {}),
          lateGateRadius,
          earlyGateRadius,
        },
        summaryText,
        selfReported: true,
      };
    }

    case "wave": {
      if (version.delivery !== "local_module" || version.moduleKey !== "tide-lab") {
        throw new AppError("VALIDATION_ERROR", {
          message: "该作品版本不支持潮汐波体验引用",
        });
      }
      const { frequency, phaseDegrees } = input.values;
      const { peakNumber, peakFormatted } = computeWavePeakAmplitude(frequency, phaseDegrees);
      const summaryText =
        `潮汐波形（${version.label} · 频率 ${frequency}Hz，相位 ${phaseDegrees}°）：` +
        `合成峰值 ${peakFormatted}`;
      return {
        versionId: version.versionId,
        schemaVersion: 1,
        kind: "wave",
        values: {
          frequency,
          phaseDegrees,
          peakAmplitude: peakNumber,
          peakFormatted,
        },
        summaryText,
        selfReported: true,
      };
    }

    case "agent_rule": {
      if (
        (version.delivery !== "rule_demo" && version.delivery !== "local_module") ||
        version.moduleKey !== "note-pick"
      ) {
        throw new AppError("VALIDATION_ERROR", {
          message: "该作品版本不支持规则分拣体验引用",
        });
      }
      const { itemCount, unassignedCount } = input.values;
      if (unassignedCount > itemCount) {
        throw new AppError("VALIDATION_ERROR", {
          message: "待确认条目数不能超过总条目数",
        });
      }
      const assignedCount = itemCount - unassignedCount;
      const summaryText =
        `规则分拣（${version.label} · 本地规则演示）：` +
        `共处理 ${itemCount} 条，已归类 ${assignedCount} 条，待确认 ${unassignedCount} 条`;
      return {
        versionId: version.versionId,
        schemaVersion: 1,
        kind: "agent_rule",
        values: {
          itemCount,
          unassignedCount,
        },
        summaryText,
        selfReported: true,
      };
    }

    case "palette": {
      if (version.delivery !== "local_module" || version.moduleKey !== "color-keep") {
        throw new AppError("VALIDATION_ERROR", {
          message: "该作品版本不支持色阶对比度体验引用",
        });
      }
      const { hue, spread, lum } = input.values;
      const wcag = computeColorKeepWcagSummary(hue, spread, lum);
      return {
        versionId: version.versionId,
        schemaVersion: 1,
        kind: "palette",
        values: {
          hue,
          spread,
          lum,
          hex: wcag.hex,
          contrastOnWhite: wcag.contrastOnWhite,
          contrastOnDark: wcag.contrastOnDark,
          wcagAaOnWhite: wcag.wcagAaOnWhite,
          wcagAaOnDark: wcag.wcagAaOnDark,
        },
        summaryText: wcag.summaryText,
        selfReported: true,
      };
    }

    case "interactive_demo": {
      if (version.delivery !== "interactive_demo") {
        throw new AppError("VALIDATION_ERROR", {
          message: "该作品版本不支持互动演示体验引用",
        });
      }
      const demoParsed = InteractiveDemoManifestSchema.safeParse(version.manifest);
      if (!demoParsed.success) {
        throw new AppError("VALIDATION_ERROR", {
          message: "作品版本的互动演示配置无效，无法关联体验摘要",
        });
      }
      const demo: InteractiveDemoManifest = demoParsed.data;
      const endStep = demo.steps.find((s) => s.id === input.values.endStepId);
      if (!endStep) {
        throw new AppError("VALIDATION_ERROR", {
          message: "体验引用中的结束步骤不存在于该版本定义中",
        });
      }
      if (endStep.choices.length !== 0) {
        throw new AppError("VALIDATION_ERROR", {
          message: "体验引用的结束步骤必须为无后续选项的终态步骤",
        });
      }
      if (input.values.completedSteps > demo.steps.length) {
        throw new AppError("VALIDATION_ERROR", {
          message: "完成步数不能超过演示总步骤数",
        });
      }
      const summaryText =
        `本地互动演示（${version.label}）：` +
        `完成 ${input.values.completedSteps} 步，抵达终点「${endStep.title}」`;
      return {
        versionId: version.versionId,
        schemaVersion: 1,
        kind: "interactive_demo",
        values: {
          completedSteps: input.values.completedSteps,
          endStepId: endStep.id,
        },
        summaryText,
        selfReported: true,
      };
    }
  }
}
