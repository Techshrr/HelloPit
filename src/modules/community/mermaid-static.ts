import sharp from "sharp";

/**
 * 安全静态 Mermaid 渲染器（纯函数布局 → 受控 SVG → 立即经 sharp 光栅化为 PNG Data URI）。
 * 严禁把任何 SVG 写入主页面 HTML，严禁发起任何第三方网络请求。
 *
 * 严格支持范围：
 * - flowchart（LR/RL/TD/TB/BT，节点形状：[]、()、{}、(())，中文标签，边：--> / --- / -->|label| / ---|label|）
 * - sequenceDiagram（participant/actor 及 as 别名，消息：->> / -->> / -> / -->，Note）
 *
 * 安全上限与拦截：
 * - 输入 ≤ 16 KiB（16384 字节）、节点 ≤ 50、边/消息 ≤ 100
 * - 显式拦截 click、href、%%{init、HTML 标签与外部 URL
 * - 语法错误、超限或光栅化失败优雅降级为可读提示 + 原始源码，绝不阻断其余段落
 */

export const MAX_MERMAID_BYTES = 16 * 1024;
export const MAX_MERMAID_NODES = 50;
export const MAX_MERMAID_EDGES = 100;

export type MermaidKind = "flowchart" | "sequenceDiagram";

export type MermaidNodeShape = "rect" | "round" | "diamond" | "circle";

export interface MermaidFlowNode {
  id: string;
  label: string;
  shape: MermaidNodeShape;
}

export interface MermaidFlowEdge {
  from: string;
  to: string;
  label?: string;
  arrow: boolean;
}

export interface ParsedFlowchart {
  kind: "flowchart";
  direction: "LR" | "RL" | "TD" | "TB" | "BT";
  nodes: MermaidFlowNode[];
  edges: MermaidFlowEdge[];
}

export interface MermaidParticipant {
  id: string;
  label: string;
  isActor: boolean;
}

export type MermaidSeqItem =
  | {
      type: "message";
      from: string;
      to: string;
      label: string;
      dashed: boolean;
      arrow: boolean;
    }
  | {
      type: "note";
      placement: "left" | "right" | "over";
      targets: string[];
      text: string;
    };

export interface ParsedSequenceDiagram {
  kind: "sequenceDiagram";
  participants: MermaidParticipant[];
  items: MermaidSeqItem[];
}

export type ParsedMermaid = ParsedFlowchart | ParsedSequenceDiagram;

export interface RenderMermaidResult {
  html: string;
  ok: boolean;
  kind?: MermaidKind;
  reason?: string;
  summary?: string;
  pngBytes?: number;
}

const FONT_FAMILY = "sans-serif";
const FORBIDDEN_DIRECTIVE_RES: ReadonlyArray<{ re: RegExp; reason: string }> = [
  { re: /%%\{\s*init/i, reason: "forbidden_init_directive" },
  { re: /%%\{/, reason: "forbidden_directive" },
  { re: /(?:^|\s|;)click\s+/im, reason: "forbidden_click" },
  { re: /\bhref\s*[:=]/i, reason: "forbidden_href" },
  { re: /<\s*\/?\s*[a-zA-Z!][^>]*>/, reason: "forbidden_html_tag" },
  { re: /(?:https?|ftp|javascript|vbscript|data):/i, reason: "forbidden_external_url" },
  { re: /\/\/[a-zA-Z0-9.-]+\//, reason: "forbidden_protocol_relative_url" },
];

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** 估算 SVG 文本像素宽度（中文/全角字符按 1.05 倍字号，ASCII 按 0.62 倍字号）。 */
function estimateTextWidth(text: string, fontSize = 14): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code > 0xff) {
      width += fontSize * 1.08;
    } else if (ch === " " || ch === "\t") {
      width += fontSize * 0.35;
    } else {
      width += fontSize * 0.62;
    }
  }
  return Math.ceil(width);
}

/** 安全检测危险指令、配置注入、HTML 标签与外部 URL。 */
export function detectForbiddenMermaidContent(source: string): string | null {
  for (const rule of FORBIDDEN_DIRECTIVE_RES) {
    if (rule.re.test(source)) {
      return rule.reason;
    }
  }
  return null;
}

// 节点/参与者 ID 允许中间含连字符，但不允许以连字符结尾（避免贪婪吞掉 -> / -->> 的前缀 -）
const NODE_ID_PATTERN = "[A-Za-z0-9_\\u4e00-\\u9fff](?:[A-Za-z0-9_\\u4e00-\\u9fff-]*[A-Za-z0-9_\\u4e00-\\u9fff])?";

function parseFlowNodeToken(raw: string): MermaidFlowNode | null {
  const s = raw.trim();
  if (!s) return null;

  // 圆形：ID((label))
  const circleMatch = s.match(new RegExp(`^(${NODE_ID_PATTERN})\\(\\(([^()]+)\\)\\)$`));
  if (circleMatch) {
    return { id: circleMatch[1]!, label: circleMatch[2]!.trim(), shape: "circle" };
  }
  // 菱形：ID{label}
  const diamondMatch = s.match(new RegExp(`^(${NODE_ID_PATTERN})\\{([^{}]+)\\}$`));
  if (diamondMatch) {
    return { id: diamondMatch[1]!, label: diamondMatch[2]!.trim(), shape: "diamond" };
  }
  // 矩形：ID[label]
  const rectMatch = s.match(new RegExp(`^(${NODE_ID_PATTERN})\\[([^\\[\\]]+)\\]$`));
  if (rectMatch) {
    return { id: rectMatch[1]!, label: rectMatch[2]!.trim(), shape: "rect" };
  }
  // 圆角：ID(label)
  const roundMatch = s.match(new RegExp(`^(${NODE_ID_PATTERN})\\(([^()]+)\\)$`));
  if (roundMatch) {
    return { id: roundMatch[1]!, label: roundMatch[2]!.trim(), shape: "round" };
  }
  // 裸节点 ID
  const bareMatch = s.match(new RegExp(`^(${NODE_ID_PATTERN})$`));
  if (bareMatch) {
    return { id: bareMatch[1]!, label: bareMatch[1]!, shape: "rect" };
  }
  return null;
}

function parseFlowchart(lines: string[]): { ok: true; data: ParsedFlowchart } | { ok: false; reason: string } {
  const header = lines[0]!.trim();
  const dirMatch = header.match(/^flowchart\s+(LR|RL|TD|TB|BT)$/);
  if (!dirMatch) {
    return { ok: false, reason: "unsupported_flowchart_direction" };
  }
  const direction = dirMatch[1]! as ParsedFlowchart["direction"];
  const nodeMap = new Map<string, MermaidFlowNode>();
  const edges: MermaidFlowEdge[] = [];

  const upsertNode = (node: MermaidFlowNode): boolean => {
    const existing = nodeMap.get(node.id);
    if (existing) {
      // 仅在原节点只是裸 ID 时更新标签与形状
      if (existing.label === existing.id && node.label !== node.id) {
        existing.label = node.label;
        existing.shape = node.shape;
      }
      return true;
    }
    if (nodeMap.size >= MAX_MERMAID_NODES) {
      return false;
    }
    nodeMap.set(node.id, node);
    return true;
  };

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (!line || line.startsWith("%%")) continue;

    // 拦截 subgraph、style、classDef 等未支持扩展
    if (/^(subgraph|end|style|classDef|class|linkStyle)\b/i.test(line)) {
      return { ok: false, reason: "unsupported_flowchart_keyword" };
    }

    // 查找边连接符（-->|label|、---|label|、-->、---）
    const edgeRe = /(-->|---)(?:\|([^|]*)\|)?/g;
    const matches = [...line.matchAll(edgeRe)];

    if (matches.length === 0) {
      const solo = parseFlowNodeToken(line);
      if (!solo) return { ok: false, reason: "flowchart_syntax_error" };
      if (!upsertNode(solo)) return { ok: false, reason: "node_limit_exceeded" };
      continue;
    }

    let cursor = 0;
    const segments: MermaidFlowNode[] = [];
    const connectors: Array<{ arrow: boolean; label?: string }> = [];
    for (const m of matches) {
      const idx = m.index ?? 0;
      const nodeRaw = line.slice(cursor, idx).trim();
      const node = parseFlowNodeToken(nodeRaw);
      if (!node) return { ok: false, reason: "flowchart_syntax_error" };
      if (!upsertNode(node)) return { ok: false, reason: "node_limit_exceeded" };
      segments.push(nodeMap.get(node.id)!);
      connectors.push({
        arrow: m[1] === "-->",
        label: m[2]?.trim() || undefined,
      });
      cursor = idx + m[0].length;
    }
    const tailRaw = line.slice(cursor).trim();
    const tailNode = parseFlowNodeToken(tailRaw);
    if (!tailNode) return { ok: false, reason: "flowchart_syntax_error" };
    if (!upsertNode(tailNode)) return { ok: false, reason: "node_limit_exceeded" };
    segments.push(nodeMap.get(tailNode.id)!);

    for (let j = 0; j < connectors.length; j += 1) {
      if (edges.length >= MAX_MERMAID_EDGES) {
        return { ok: false, reason: "edge_limit_exceeded" };
      }
      edges.push({
        from: segments[j]!.id,
        to: segments[j + 1]!.id,
        arrow: connectors[j]!.arrow,
        label: connectors[j]!.label,
      });
    }
  }

  if (nodeMap.size === 0) {
    return { ok: false, reason: "empty_flowchart" };
  }

  return {
    ok: true,
    data: {
      kind: "flowchart",
      direction,
      nodes: [...nodeMap.values()],
      edges,
    },
  };
}

function parseSequenceDiagram(
  lines: string[],
): { ok: true; data: ParsedSequenceDiagram } | { ok: false; reason: string } {
  const partMap = new Map<string, MermaidParticipant>();
  const items: MermaidSeqItem[] = [];

  const ensureParticipant = (id: string, label?: string, isActor = false): boolean => {
    const existing = partMap.get(id);
    if (existing) {
      if (label && existing.label === existing.id) {
        existing.label = label;
      }
      if (isActor) existing.isActor = true;
      return true;
    }
    if (partMap.size >= MAX_MERMAID_NODES) {
      return false;
    }
    partMap.set(id, { id, label: label || id, isActor });
    return true;
  };

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (!line || line.startsWith("%%")) continue;

    // participant / actor 声明
    const partMatch = line.match(
      new RegExp(`^(participant|actor)\\s+(${NODE_ID_PATTERN})(?:\\s+as\\s+(.+))?$`),
    );
    if (partMatch) {
      const isActor = partMatch[1] === "actor";
      const id = partMatch[2]!;
      const alias = partMatch[3]?.trim();
      if (!ensureParticipant(id, alias || id, isActor)) {
        return { ok: false, reason: "node_limit_exceeded" };
      }
      continue;
    }

    // Note left of / right of / over
    const noteMatch = line.match(
      new RegExp(`^Note\\s+(left of|right of|over)\\s+(${NODE_ID_PATTERN}(?:\\s*,\\s*${NODE_ID_PATTERN})?)\\s*:\\s*(.+)$`, "i"),
    );
    if (noteMatch) {
      if (items.length >= MAX_MERMAID_EDGES) {
        return { ok: false, reason: "edge_limit_exceeded" };
      }
      const modeRaw = noteMatch[1]!.toLowerCase();
      const placement: "left" | "right" | "over" = modeRaw.startsWith("left")
        ? "left"
        : modeRaw.startsWith("right")
          ? "right"
          : "over";
      const targets = noteMatch[2]!.split(",").map((s) => s.trim()).filter(Boolean);
      for (const tid of targets) {
        if (!ensureParticipant(tid)) return { ok: false, reason: "node_limit_exceeded" };
      }
      items.push({
        type: "note",
        placement,
        targets,
        text: noteMatch[3]!.trim(),
      });
      continue;
    }

    // 消息：E->>S: A / S-->>E: B / E->S: C / S-->E: D（排除 ID 吞噬箭头前缀）
    const msgMatch = line.match(
      /^([A-Za-z0-9_\u4e00-\u9fff](?:[A-Za-z0-9_\u4e00-\u9fff-]*[A-Za-z0-9_\u4e00-\u9fff])?)\s*(-->>|->>|-->|->)\s*([A-Za-z0-9_\u4e00-\u9fff](?:[A-Za-z0-9_\u4e00-\u9fff-]*[A-Za-z0-9_\u4e00-\u9fff])?)\s*:\s*(.*)$/,
    );
    if (msgMatch) {
      if (items.length >= MAX_MERMAID_EDGES) {
        return { ok: false, reason: "edge_limit_exceeded" };
      }
      const from = msgMatch[1]!;
      const op = msgMatch[2]!;
      const to = msgMatch[3]!;
      const label = msgMatch[4]!.trim();
      if (!ensureParticipant(from) || !ensureParticipant(to)) {
        return { ok: false, reason: "node_limit_exceeded" };
      }
      items.push({
        type: "message",
        from,
        to,
        label,
        dashed: op.startsWith("--"),
        arrow: op.endsWith(">>"),
      });
      continue;
    }

    return { ok: false, reason: "sequence_syntax_error" };
  }

  if (partMap.size === 0) {
    return { ok: false, reason: "empty_sequence" };
  }

  return {
    ok: true,
    data: {
      kind: "sequenceDiagram",
      participants: [...partMap.values()],
      items,
    },
  };
}

/** 解析受控 Mermaid 源码（仅支持 flowchart 与 sequenceDiagram）。 */
export function parseSafeMermaid(
  rawSource: string,
): { ok: true; data: ParsedMermaid } | { ok: false; reason: string } {
  const source = rawSource.replace(/\r\n/g, "\n").trim();
  if (!source) return { ok: false, reason: "empty" };
  if (Buffer.byteLength(source, "utf8") > MAX_MERMAID_BYTES) {
    return { ok: false, reason: "size_limit" };
  }

  const forbidden = detectForbiddenMermaidContent(source);
  if (forbidden) {
    return { ok: false, reason: forbidden };
  }

  const lines = source.split("\n");
  // 跳过前导空行或普通 %% 注释（已拦截 %%{ 指令）
  const firstCodeIdx = lines.findIndex((ln) => {
    const t = ln.trim();
    return t.length > 0 && !t.startsWith("%%");
  });
  if (firstCodeIdx < 0) return { ok: false, reason: "empty" };
  const effectiveLines = lines.slice(firstCodeIdx);
  const header = effectiveLines[0]!.trim();

  if (header.startsWith("flowchart")) {
    return parseFlowchart(effectiveLines);
  }
  if (header === "sequenceDiagram") {
    return parseSequenceDiagram(effectiveLines);
  }
  return { ok: false, reason: "unsupported_diagram_type" };
}

/** 计算 Flowchart 的纯函数 SVG（无外部资源、所有文本 XML 转义）。 */
function buildFlowchartSvg(diagram: ParsedFlowchart): { svg: string; summary: string } {
  const fontSize = 14;
  const paddingX = 28;
  const paddingY = 24;
  const nodeSizes = new Map<string, { w: number; h: number }>();

  for (const node of diagram.nodes) {
    const tw = estimateTextWidth(node.label, fontSize);
    if (node.shape === "circle") {
      const d = Math.max(54, tw + 26);
      nodeSizes.set(node.id, { w: d, h: d });
    } else if (node.shape === "diamond") {
      const w = Math.max(96, tw + 52);
      const h = Math.max(60, Math.round(w * 0.56));
      nodeSizes.set(node.id, { w, h });
    } else {
      nodeSizes.set(node.id, { w: Math.max(88, tw + 34), h: 42 });
    }
  }

  // 分层布局（防环 BFS / 入度放松）
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const node of diagram.nodes) {
    inDegree.set(node.id, 0);
    adj.set(node.id, []);
  }
  for (const edge of diagram.edges) {
    adj.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const layerMap = new Map<string, number>();
  const queue: string[] = [];
  for (const node of diagram.nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      layerMap.set(node.id, 0);
      queue.push(node.id);
    }
  }
  if (queue.length === 0 && diagram.nodes[0]) {
    layerMap.set(diagram.nodes[0].id, 0);
    queue.push(diagram.nodes[0].id);
  }

  const visits = new Map<string, number>();
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++]!;
    const uLayer = layerMap.get(u) ?? 0;
    for (const v of adj.get(u) ?? []) {
      const count = visits.get(v) ?? 0;
      if (count > diagram.nodes.length) continue;
      visits.set(v, count + 1);
      const prev = layerMap.get(v) ?? -1;
      if (uLayer + 1 > prev && uLayer + 1 < diagram.nodes.length) {
        layerMap.set(v, uLayer + 1);
        queue.push(v);
      }
    }
  }
  for (const node of diagram.nodes) {
    if (!layerMap.has(node.id)) layerMap.set(node.id, 0);
  }

  const layers = new Map<number, MermaidFlowNode[]>();
  let maxLayer = 0;
  for (const node of diagram.nodes) {
    const lv = layerMap.get(node.id) ?? 0;
    if (lv > maxLayer) maxLayer = lv;
    const list = layers.get(lv) ?? [];
    list.push(node);
    layers.set(lv, list);
  }

  const isHorizontal = diagram.direction === "LR" || diagram.direction === "RL";
  const isReversed = diagram.direction === "RL" || diagram.direction === "BT";
  const layerGap = 72;
  const itemGap = 28;

  // 计算每层主轴尺寸与交叉轴最大跨度
  const layerPrimary: number[] = [];
  const layerCross: number[] = [];
  let maxCross = 0;
  for (let lv = 0; lv <= maxLayer; lv += 1) {
    const items = layers.get(lv) ?? [];
    let pSize = 0;
    let cSize = 0;
    for (let i = 0; i < items.length; i += 1) {
      const sz = nodeSizes.get(items[i]!.id)!;
      pSize = Math.max(pSize, isHorizontal ? sz.w : sz.h);
      cSize += (isHorizontal ? sz.h : sz.w) + (i > 0 ? itemGap : 0);
    }
    layerPrimary.push(pSize);
    layerCross.push(cSize);
    if (cSize > maxCross) maxCross = cSize;
  }

  const totalPrimary =
    layerPrimary.reduce((acc, v) => acc + v, 0) + maxLayer * layerGap;
  const canvasW = (isHorizontal ? totalPrimary : maxCross) + paddingX * 2;
  const canvasH = (isHorizontal ? maxCross : totalPrimary) + paddingY * 2;

  const centers = new Map<string, { cx: number; cy: number; w: number; h: number }>();
  let offsetP = 0;
  for (let idx = 0; idx <= maxLayer; idx += 1) {
    const lv = isReversed ? maxLayer - idx : idx;
    const items = layers.get(lv) ?? [];
    const pSize = layerPrimary[lv] ?? 0;
    const cSize = layerCross[lv] ?? 0;
    let offsetC = (maxCross - cSize) / 2;

    for (const node of items) {
      const sz = nodeSizes.get(node.id)!;
      if (isHorizontal) {
        centers.set(node.id, {
          cx: paddingX + offsetP + pSize / 2,
          cy: paddingY + offsetC + sz.h / 2,
          w: sz.w,
          h: sz.h,
        });
        offsetC += sz.h + itemGap;
      } else {
        centers.set(node.id, {
          cx: paddingX + offsetC + sz.w / 2,
          cy: paddingY + offsetP + pSize / 2,
          w: sz.w,
          h: sz.h,
        });
        offsetC += sz.w + itemGap;
      }
    }
    offsetP += pSize + layerGap;
  }

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(canvasW)}" height="${Math.ceil(canvasH)}" viewBox="0 0 ${Math.ceil(canvasW)} ${Math.ceil(canvasH)}">`,
    `<defs>`,
    `<marker id="of-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`,
    `<path d="M 0 1 L 10 5 L 0 9 z" fill="#334155"/>`,
    `</marker>`,
    `</defs>`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
  ];

  // 先画边与边标签
  for (const edge of diagram.edges) {
    const from = centers.get(edge.from);
    const to = centers.get(edge.to);
    if (!from || !to) continue;

    let x1 = from.cx;
    let y1 = from.cy;
    let x2 = to.cx;
    let y2 = to.cy;

    if (isHorizontal) {
      if (to.cx >= from.cx) {
        x1 = from.cx + from.w / 2;
        x2 = to.cx - to.w / 2 - (edge.arrow ? 2 : 0);
      } else {
        x1 = from.cx - from.w / 2;
        x2 = to.cx + to.w / 2 + (edge.arrow ? 2 : 0);
      }
    } else if (to.cy >= from.cy) {
      y1 = from.cy + from.h / 2;
      y2 = to.cy - to.h / 2 - (edge.arrow ? 2 : 0);
    } else {
      y1 = from.cy - from.h / 2;
      y2 = to.cy + to.h / 2 + (edge.arrow ? 2 : 0);
    }

    const markerAttr = edge.arrow ? ` marker-end="url(#of-arrow)"` : "";
    parts.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#334155" stroke-width="1.6"${markerAttr}/>`,
    );

    if (edge.label) {
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const lw = estimateTextWidth(edge.label, 12) + 10;
      parts.push(
        `<rect x="${(mx - lw / 2).toFixed(1)}" y="${(my - 10).toFixed(1)}" width="${lw}" height="20" rx="4" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>`,
        `<text x="${mx.toFixed(1)}" y="${(my + 4).toFixed(1)}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="12" fill="#334155">${escapeXml(edge.label)}</text>`,
      );
    }
  }

  // 再画节点
  for (const node of diagram.nodes) {
    const pos = centers.get(node.id)!;
    const x = pos.cx - pos.w / 2;
    const y = pos.cy - pos.h / 2;

    if (node.shape === "circle") {
      parts.push(
        `<circle cx="${pos.cx.toFixed(1)}" cy="${pos.cy.toFixed(1)}" r="${(pos.w / 2).toFixed(1)}" fill="#f1f5f9" stroke="#334155" stroke-width="1.6"/>`,
      );
    } else if (node.shape === "diamond") {
      const pts = [
        `${pos.cx.toFixed(1)},${y.toFixed(1)}`,
        `${(x + pos.w).toFixed(1)},${pos.cy.toFixed(1)}`,
        `${pos.cx.toFixed(1)},${(y + pos.h).toFixed(1)}`,
        `${x.toFixed(1)},${pos.cy.toFixed(1)}`,
      ].join(" ");
      parts.push(
        `<polygon points="${pts}" fill="#eff6ff" stroke="#1d4ed8" stroke-width="1.6"/>`,
      );
    } else {
      const rx = node.shape === "round" ? 18 : 6;
      parts.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${pos.w}" height="${pos.h}" rx="${rx}" fill="#f1f5f9" stroke="#334155" stroke-width="1.6"/>`,
      );
    }

    parts.push(
      `<text x="${pos.cx.toFixed(1)}" y="${(pos.cy + 5).toFixed(1)}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="${fontSize}" fill="#0f172a">${escapeXml(node.label)}</text>`,
    );
  }

  parts.push(`</svg>`);

  const summaryLabels = diagram.nodes.slice(0, 6).map((n) => n.label).join(" → ");
  const more = diagram.nodes.length > 6 ? ` 等 ${diagram.nodes.length} 个节点` : "";
  return {
    svg: parts.join(""),
    summary: `流程图（${diagram.direction}）：${summaryLabels}${more}`,
  };
}

/** 计算 SequenceDiagram 的纯函数 SVG（无外部资源、所有文本 XML 转义）。 */
function buildSequenceSvg(diagram: ParsedSequenceDiagram): { svg: string; summary: string } {
  const fontSize = 13;
  const paddingX = 28;
  const paddingY = 24;
  const boxH = 38;
  const rowH = 44;

  const boxWidths = diagram.participants.map((p) =>
    Math.max(92, estimateTextWidth(p.label, 14) + 32),
  );
  // 计算相邻参与者的最小间距（兼顾消息文字宽度）
  const partIndex = new Map(diagram.participants.map((p, i) => [p.id, i]));
  const maxBoxW = Math.max(...boxWidths);
  let colGap = Math.max(150, maxBoxW + 48);
  for (const item of diagram.items) {
    if (item.type === "message") {
      const i1 = partIndex.get(item.from) ?? 0;
      const i2 = partIndex.get(item.to) ?? 0;
      const span = Math.max(1, Math.abs(i2 - i1));
      const needed = (estimateTextWidth(item.label, fontSize) + 40) / span;
      if (needed > colGap) colGap = Math.min(340, needed);
    }
  }

  const xCenters: number[] = [];
  let curX = paddingX + boxWidths[0]! / 2;
  for (let i = 0; i < diagram.participants.length; i += 1) {
    if (i > 0) {
      curX += colGap;
    }
    xCenters.push(curX);
  }

  const lastRight = xCenters[xCenters.length - 1]! + boxWidths[boxWidths.length - 1]! / 2;
  const canvasW = Math.ceil(lastRight + paddingX);
  const lifelineTop = paddingY + boxH;
  const bodyHeight = Math.max(1, diagram.items.length) * rowH + 20;
  const lifelineBottom = lifelineTop + bodyHeight;
  const canvasH = Math.ceil(lifelineBottom + boxH + paddingY);

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}" viewBox="0 0 ${canvasW} ${canvasH}">`,
    `<defs>`,
    `<marker id="of-seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`,
    `<path d="M 0 1 L 10 5 L 0 9 z" fill="#1d4ed8"/>`,
    `</marker>`,
    `</defs>`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
  ];

  // 生命线与顶部/底部参与者框
  diagram.participants.forEach((p, idx) => {
    const cx = xCenters[idx]!;
    const bw = boxWidths[idx]!;
    const x = cx - bw / 2;
    parts.push(
      `<line x1="${cx.toFixed(1)}" y1="${lifelineTop}" x2="${cx.toFixed(1)}" y2="${lifelineBottom}" stroke="#94a3b8" stroke-width="1.3" stroke-dasharray="5,5"/>`,
    );
    for (const boxY of [paddingY, lifelineBottom]) {
      const fill = p.isActor ? "#eff6ff" : "#f1f5f9";
      const rx = p.isActor ? 16 : 6;
      parts.push(
        `<rect x="${x.toFixed(1)}" y="${boxY}" width="${bw}" height="${boxH}" rx="${rx}" fill="${fill}" stroke="#334155" stroke-width="1.5"/>`,
        `<text x="${cx.toFixed(1)}" y="${boxY + 24}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="14" fill="#0f172a">${escapeXml(p.label)}</text>`,
      );
    }
  });

  // 消息与 Note
  diagram.items.forEach((item, idx) => {
    const y = lifelineTop + 28 + idx * rowH;

    if (item.type === "note") {
      const indices = item.targets
        .map((id) => partIndex.get(id))
        .filter((v): v is number => v !== undefined);
      const minX = Math.min(...indices.map((i) => xCenters[i]!));
      const maxX = Math.max(...indices.map((i) => xCenters[i]!));
      const tw = estimateTextWidth(item.text, 12) + 20;
      let cx = (minX + maxX) / 2;
      if (item.placement === "left") cx = minX - tw / 2 - 10;
      if (item.placement === "right") cx = maxX + tw / 2 + 10;
      const clampedX = Math.max(8, Math.min(canvasW - tw - 8, cx - tw / 2));
      parts.push(
        `<rect x="${clampedX.toFixed(1)}" y="${y - 14}" width="${tw}" height="28" rx="4" fill="#fef9c3" stroke="#ca8a04" stroke-width="1.2"/>`,
        `<text x="${(clampedX + tw / 2).toFixed(1)}" y="${y + 4}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="12" fill="#713f12">${escapeXml(item.text)}</text>`,
      );
      return;
    }

    const fromIdx = partIndex.get(item.from) ?? 0;
    const toIdx = partIndex.get(item.to) ?? 0;
    const x1 = xCenters[fromIdx]!;
    const x2 = xCenters[toIdx]!;
    const dashAttr = item.dashed ? ` stroke-dasharray="6,4"` : "";
    const markerAttr = item.arrow ? ` marker-end="url(#of-seq-arrow)"` : "";

    if (fromIdx === toIdx) {
      // 自调用折线
      parts.push(
        `<path d="M ${x1} ${y - 6} H ${x1 + 42} V ${y + 12} H ${x1 + 2}" fill="none" stroke="#1d4ed8" stroke-width="1.6"${dashAttr}${markerAttr}/>`,
        `<text x="${x1 + 48}" y="${y + 6}" text-anchor="start" font-family="${FONT_FAMILY}" font-size="${fontSize}" fill="#0f172a">${escapeXml(item.label)}</text>`,
      );
    } else {
      const targetX = x2 > x1 ? x2 - 2 : x2 + 2;
      const mx = (x1 + x2) / 2;
      parts.push(
        `<line x1="${x1.toFixed(1)}" y1="${y}" x2="${targetX.toFixed(1)}" y2="${y}" stroke="#1d4ed8" stroke-width="1.6"${dashAttr}${markerAttr}/>`,
      );
      if (item.label) {
        const lw = estimateTextWidth(item.label, fontSize) + 10;
        parts.push(
          `<rect x="${(mx - lw / 2).toFixed(1)}" y="${y - 22}" width="${lw}" height="18" rx="3" fill="#ffffff"/>`,
          `<text x="${mx.toFixed(1)}" y="${y - 9}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="${fontSize}" fill="#0f172a">${escapeXml(item.label)}</text>`,
        );
      }
    }
  });

  parts.push(`</svg>`);

  const pNames = diagram.participants.map((p) => p.label).join("、");
  return {
    svg: parts.join(""),
    summary: `时序图：${pNames}，共 ${diagram.items.filter((i) => i.type === "message").length} 条消息`,
  };
}

function renderMermaidFallback(source: string, reason: string): string {
  const normalized = source.replace(/\r\n/g, "\n").replace(/\n$/, "");
  return (
    `<div class="of-mermaid-fallback" data-mermaid-error="1" data-reason="${escapeHtmlAttr(reason)}">` +
    `<p class="of-mermaid-fallback-msg">图表暂无法渲染，以下为原始源码</p>` +
    `<pre class="of-mermaid-source" data-lang="mermaid" data-code="${escapeHtmlAttr(normalized)}">` +
    `<code class="language-mermaid">${escapeHtmlText(normalized)}</code>` +
    `</pre></div>\n`
  );
}

/**
 * 将 Mermaid 源码安全解析、布局生成受控 SVG 并立即通过 sharp 光栅化为 PNG data URI。
 * 绝不把任何 SVG 标签写入主页面 HTML。
 */
export async function renderStaticMermaid(rawSource: string): Promise<RenderMermaidResult> {
  const normalized = rawSource.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const parsed = parseSafeMermaid(normalized);
  if (!parsed.ok) {
    return {
      html: renderMermaidFallback(normalized, parsed.reason),
      ok: false,
      reason: parsed.reason,
    };
  }

  try {
    const built =
      parsed.data.kind === "flowchart"
        ? buildFlowchartSvg(parsed.data)
        : buildSequenceSvg(parsed.data);

    const pngBuffer = await sharp(Buffer.from(built.svg, "utf8"), {
      limitInputPixels: 4_000_000,
    })
      .png({ compressionLevel: 6 })
      .toBuffer();

    const dataUri = `data:image/png;base64,${pngBuffer.toString("base64")}`;
    const safeSummary = escapeHtmlAttr(built.summary);
    const html =
      `<figure class="of-mermaid-figure" data-mermaid-kind="${parsed.data.kind}">` +
      `<img class="of-mermaid-img" src="${dataUri}" alt="${safeSummary}" />` +
      `<figcaption>${escapeHtmlText(built.summary)}</figcaption>` +
      `<details class="of-mermaid-details">` +
      `<summary>查看图表源码</summary>` +
      `<pre class="of-mermaid-source" data-lang="mermaid" data-code="${escapeHtmlAttr(normalized)}">` +
      `<code class="language-mermaid">${escapeHtmlText(normalized)}</code>` +
      `</pre>` +
      `</details>` +
      `</figure>\n`;

    return {
      html,
      ok: true,
      kind: parsed.data.kind,
      summary: built.summary,
      pngBytes: pngBuffer.byteLength,
    };
  } catch {
    return {
      html: renderMermaidFallback(normalized, "rasterize_error"),
      ok: false,
      kind: parsed.data.kind,
      reason: "rasterize_error",
    };
  }
}
