import {
  InteractiveDemoManifestSchema,
  type DemoStep,
  type InteractiveDemoManifest,
} from "@/contracts/works";
import { AppError } from "@/lib/http/errors";

export interface DemoMediaAssetOwnershipRecord {
  id: string;
  ownerId: string;
  workId: string | null;
  status: string;
  reviewState: string;
  blockedDigest: boolean;
}

export interface ValidateDemoManifestOptions {
  ownerId?: string;
  workId?: string | null;
  /** 可选数据库查询回调或已查询记录，用于在服务端强校验每张步骤图的归属与 ready 状态 */
  resolveMediaAssets?: (
    assetIds: readonly string[],
  ) => Promise<readonly DemoMediaAssetOwnershipRecord[]>;
  mediaAssets?: readonly DemoMediaAssetOwnershipRecord[];
}

export interface ValidatedInteractiveDemoResult {
  manifest: InteractiveDemoManifest;
  terminalStepIds: string[];
  referencedImageAssetIds: string[];
}

/**
 * 纯图论校验 2–8 步无代码互动演示（DAG）：
 * 1. startStepId 必须存在，所有 step.id 必须唯一
 * 2. 所有 choice.nextStepId 必须存在
 * 3. 从 startStepId 出发 BFS 可达性校验：所有节点均须可达（无孤立节点）
 * 4. DFS 三色法环检测：拒绝任何有向环（含自环）
 * 5. 至少存在一个终态节点（choices.length === 0）
 */
export function validateInteractiveDemoGraph(rawManifest: unknown): ValidatedInteractiveDemoResult {
  const parsed = InteractiveDemoManifestSchema.safeParse(rawManifest);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", {
      message: "互动演示结构无效（须为 2–8 个步骤，每步最多 3 个选项，且字段长度须符合约束）",
      details: {
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      },
    });
  }

  const manifest = parsed.data;
  const stepMap = new Map<string, DemoStep>();
  for (const step of manifest.steps) {
    if (stepMap.has(step.id)) {
      throw new AppError("VALIDATION_ERROR", {
        message: `互动演示存在重复步骤标识：${step.id}`,
        details: { duplicateStepId: step.id },
      });
    }
    stepMap.set(step.id, step);
  }

  if (!stepMap.has(manifest.startStepId)) {
    throw new AppError("VALIDATION_ERROR", {
      message: `起始步骤 ${manifest.startStepId} 不存在`,
      details: { startStepId: manifest.startStepId },
    });
  }

  // 检查每个跳转目标是否存在，并收集终态节点与图片引用
  const terminalStepIds: string[] = [];
  const referencedImageAssetIds = new Set<string>();

  for (const step of manifest.steps) {
    if (step.imageAssetId) {
      referencedImageAssetIds.add(step.imageAssetId);
    }
    if (step.choices.length === 0) {
      terminalStepIds.push(step.id);
    }
    for (const choice of step.choices) {
      if (!stepMap.has(choice.nextStepId)) {
        throw new AppError("VALIDATION_ERROR", {
          message: `步骤 ${step.id} 的选项指向了不存在的步骤 ${choice.nextStepId}`,
          details: { stepId: step.id, nextStepId: choice.nextStepId },
        });
      }
      if (choice.nextStepId === step.id) {
        throw new AppError("VALIDATION_ERROR", {
          message: `步骤 ${step.id} 不允许跳转回自身形成循环`,
          details: { stepId: step.id },
        });
      }
    }
  }

  if (terminalStepIds.length === 0) {
    throw new AppError("VALIDATION_ERROR", {
      message: "互动演示必须至少包含一个无后续选项的终态步骤，以确保体验能够结束",
    });
  }

  // BFS 可达性检查：拒绝孤立节点
  const reachable = new Set<string>();
  const queue: string[] = [manifest.startStepId];
  reachable.add(manifest.startStepId);
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const current = stepMap.get(currentId);
    if (!current) continue;
    for (const choice of current.choices) {
      if (!reachable.has(choice.nextStepId)) {
        reachable.add(choice.nextStepId);
        queue.push(choice.nextStepId);
      }
    }
  }

  if (reachable.size !== manifest.steps.length) {
    const orphans = manifest.steps
      .map((s) => s.id)
      .filter((id) => !reachable.has(id));
    throw new AppError("VALIDATION_ERROR", {
      message: `互动演示存在不可达的孤立步骤：${orphans.join("、")}`,
      details: { orphanStepIds: orphans },
    });
  }

  // DFS 三色法（0=未访问，1=访问栈内，2=已完成）检测有向环
  const color = new Map<string, 0 | 1 | 2>();
  for (const step of manifest.steps) {
    color.set(step.id, 0);
  }

  const dfs = (stepId: string): void => {
    color.set(stepId, 1);
    const step = stepMap.get(stepId)!;
    for (const choice of step.choices) {
      const nextColor = color.get(choice.nextStepId) ?? 0;
      if (nextColor === 1) {
        throw new AppError("VALIDATION_ERROR", {
          message: `互动演示包含循环路径（${stepId} → ${choice.nextStepId}），必须为无环有向图`,
          details: { cycleEdge: [stepId, choice.nextStepId] },
        });
      }
      if (nextColor === 0) {
        dfs(choice.nextStepId);
      }
    }
    color.set(stepId, 2);
  };

  for (const step of manifest.steps) {
    if (color.get(step.id) === 0) {
      dfs(step.id);
    }
  }

  return {
    manifest,
    terminalStepIds,
    referencedImageAssetIds: Array.from(referencedImageAssetIds),
  };
}

/**
 * 完整校验互动演示（含步骤图归属与 ready 状态复核）。
 */
export async function validateInteractiveDemoManifest(
  rawManifest: unknown,
  options: ValidateDemoManifestOptions = {},
): Promise<ValidatedInteractiveDemoResult> {
  const graph = validateInteractiveDemoGraph(rawManifest);

  if (
    graph.referencedImageAssetIds.length > 0 &&
    (options.resolveMediaAssets || options.mediaAssets)
  ) {
    const rows = options.resolveMediaAssets
      ? await options.resolveMediaAssets(graph.referencedImageAssetIds)
      : (options.mediaAssets ?? []);

    const byId = new Map(rows.map((r) => [r.id, r]));

    for (const assetId of graph.referencedImageAssetIds) {
      const asset = byId.get(assetId);
      if (!asset) {
        throw new AppError("VALIDATION_ERROR", {
          message: `步骤引用的作品图片 ${assetId} 不存在`,
          details: { assetId },
        });
      }
      if (options.ownerId && asset.ownerId !== options.ownerId) {
        throw new AppError("FORBIDDEN", {
          message: `无权引用非本人上传的作品图片 ${assetId}`,
          details: { assetId },
        });
      }
      if (options.workId && asset.workId && asset.workId !== options.workId) {
        throw new AppError("FORBIDDEN", {
          message: `作品图片 ${assetId} 已绑定到其他作品，不能跨作品直接复用`,
          details: { assetId },
        });
      }
      if (asset.blockedDigest) {
        throw new AppError("FORBIDDEN", {
          message: `作品图片 ${assetId} 的摘要已被停用，请更换图片`,
          details: { assetId },
        });
      }
      if (asset.status !== "ready" || asset.reviewState !== "approved") {
        throw new AppError("VALIDATION_ERROR", {
          message: `作品图片 ${assetId} 尚未通过检测与审核，暂不可用于发布`,
          details: { assetId, status: asset.status, reviewState: asset.reviewState },
        });
      }
    }
  }

  return graph;
}
