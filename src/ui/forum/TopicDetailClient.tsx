"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Coins,
  Copy,
  FileText,
  Flag,
  ListTree,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
  X,
} from "lucide-react";
import {
  buildCodeCiteHash,
  codeCiteKindLabel,
  parseCodeCiteHash,
  parseCodeCiteToken,
  type CodeCiteKind,
  type ParsedCodeCite,
} from "@/lib/code-cite";
import { getCodeLangDisplayName } from "@/ui/editor/LanguagePicker";
import { Button, Dialog, Field, Select, Textarea, useToast } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
import { apiRequest, makeIdempotencyKey } from "./api-client";

const LINE_NUMBERS_STORAGE_KEY = "of_code_line_numbers";
const CODE_FOLD_LINE_THRESHOLD = 24;
const READING_RETURN_STORAGE_KEY = "of_reading_return";
const READING_RETURN_RESTORE_KEY = "of_reading_return_restore";
const DECIMAL_ID_RE = /^[1-9][0-9]{0,19}$/;

const CODE_READER_CSS = `
.of-code-block-header {
  flex-wrap: wrap;
}
.of-code-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.of-code-meta {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
}
.of-code-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.of-code-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
  padding: 2px 8px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background-color: var(--surface);
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  color: var(--muted);
  white-space: nowrap;
  cursor: pointer;
}
.of-code-tool-btn:hover {
  color: var(--text);
  border-color: var(--control);
  background-color: var(--soft);
}
.of-code-tool-btn[aria-pressed="true"] {
  color: var(--op-text);
  border-color: var(--op-border);
  background-color: var(--op-bg);
}
.of-code-cite-btn {
  color: var(--link);
  border-color: var(--op-border);
  background-color: var(--op-bg);
}
.of-code-block[data-collapsed="true"] pre {
  max-height: 420px;
  overflow-y: hidden;
}
.of-code-fold-bar {
  display: flex;
  justify-content: center;
  border-top: 1px solid var(--code-border);
  background-color: var(--code-header-bg);
  padding: 4px 10px;
}
.of-code-fold-btn {
  border: 0;
  background: transparent;
  color: var(--link);
  font-size: 12px;
  font-weight: 500;
  padding: 4px 10px;
  cursor: pointer;
}
.of-code-fold-btn:hover {
  text-decoration: underline;
}
.of-code-block pre.of-code-wrap {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow-x: visible;
}
.of-code-lines-container {
  display: block;
}
.of-code-line-row {
  display: flex;
  align-items: flex-start;
  min-height: 22px;
  border-radius: 3px;
}
.of-code-line-row[data-selected="true"] {
  background-color: var(--op-bg);
  box-shadow: inset 2px 0 0 var(--focus);
}
.of-code-line-row.code-line-add {
  background-color: color-mix(in srgb, var(--good) 12%, transparent);
}
.of-code-line-row.code-line-del {
  background-color: color-mix(in srgb, var(--danger) 12%, transparent);
}
.of-code-gutter {
  flex: 0 0 auto;
  min-width: 38px;
  padding: 0 10px 0 2px;
  border: 0;
  background: transparent;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 22px;
  text-align: right;
  color: var(--muted);
  user-select: none;
  -webkit-user-select: none;
  cursor: pointer;
}
.of-code-gutter:hover {
  color: var(--link);
}
.of-code-block[data-line-numbers="false"] .of-code-gutter {
  display: none;
}
.of-code-line-body {
  flex: 1 1 auto;
  min-width: 0;
  white-space: pre;
}
.of-code-block pre.of-code-wrap .of-code-line-body {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.of-code-manual-copy {
  border-top: 1px solid var(--code-border);
  background-color: var(--surface);
  padding: 8px 10px;
}
.of-code-manual-copy textarea {
  width: 100%;
  min-height: 96px;
  font-family: var(--font-mono);
  font-size: 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background-color: var(--bg);
  color: var(--text);
  padding: 8px;
}
.of-prose blockquote.of-code-cite-ref {
  margin: 12px 0;
  padding: 0;
  border: 1px solid var(--border);
  border-left: 3px solid var(--link);
  border-radius: var(--radius-control);
  background-color: var(--bg);
  color: var(--text);
  overflow: hidden;
}
.of-prose blockquote.of-code-cite-ref[data-code-cite-state="stale"],
.of-prose blockquote.of-code-cite-ref[data-code-cite-state="unavailable"] {
  border-left-color: var(--warn-border);
}
.of-code-cite-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  background-color: var(--code-header-bg);
  font-size: 12px;
  line-height: 1.4;
}
.of-code-cite-header a {
  color: var(--link);
  font-weight: 500;
  text-decoration: none;
}
.of-code-cite-header a:hover {
  text-decoration: underline;
}
.of-code-cite-label {
  color: var(--muted);
  font-weight: 500;
}
.of-code-cite-placeholder {
  padding: 10px 12px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--muted);
}
.of-prose blockquote.of-code-cite-ref[data-code-cite-state="stale"] .of-code-cite-placeholder,
.of-prose blockquote.of-code-cite-ref[data-code-cite-state="unavailable"] .of-code-cite-placeholder {
  background-color: var(--warn-bg);
  color: var(--warn-text);
}
.of-prose pre.of-code-cite-snippet {
  margin: 0;
  padding: 10px 12px;
  border: 0;
  border-radius: 0;
  overflow-x: auto;
  background-color: var(--code-bg, var(--bg));
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.6;
}
.of-prose pre.of-code-cite-snippet > code {
  display: block;
}
.of-prose pre.of-code-cite-snippet .code-line {
  display: block;
  min-height: 1.6em;
  white-space: pre;
}
.of-prose pre.of-code-cite-snippet .code-line::before {
  content: attr(data-line);
  display: inline-block;
  min-width: 2.5em;
  margin-right: 12px;
  color: var(--muted);
  text-align: right;
  user-select: none;
  -webkit-user-select: none;
}
`;

function loadLineNumbersPref(): boolean {
  try {
    const raw = window.localStorage.getItem(LINE_NUMBERS_STORAGE_KEY);
    if (raw === "0") return false;
    return true;
  } catch {
    return true;
  }
}

function saveLineNumbersPref(show: boolean): void {
  try {
    window.localStorage.setItem(LINE_NUMBERS_STORAGE_KEY, show ? "1" : "0");
    window.dispatchEvent(
      new CustomEvent("openforum:code-line-numbers-changed", { detail: { show } }),
    );
  } catch {
    // 忽略受限存储
  }
}

function resolveCodeLang(pre: HTMLPreElement, container: HTMLElement | null): string {
  const codeEl = pre.querySelector("code");
  const fromAttr =
    pre.getAttribute("data-lang") ??
    container?.getAttribute("data-lang") ??
    codeEl?.getAttribute("data-lang");
  if (fromAttr?.trim()) return fromAttr.trim();
  const cls = `${codeEl?.className ?? ""} ${pre.className ?? ""}`;
  const match = cls.match(/language-([a-z0-9_+#.-]+)/i);
  return match?.[1] ?? "plaintext";
}

function resolveTopicIdFromPath(pathname: string): string {
  const m = /^\/t\/([1-9][0-9]{0,19})(?:\/|$)/.exec(pathname);
  return m?.[1] ?? "";
}

function dispatchReadingJump(): void {
  window.dispatchEvent(
    new CustomEvent("openforum:reading-jump", {
      detail: { fromY: window.scrollY },
    }),
  );
}

/**
 * 增强 .of-prose 内代码块：
 * - 语言标签（覆盖全部 R5 扩充语言中文友好显示）
 * - 复制（严格读 data-code，折叠态仍返回完整源文，剪贴板失败提供自动选中的手选文本框）
 * - 换行/横滚切换、行号显隐开关（localStorage 记忆）、>24 行自动折叠并可展开/收起
 * - 点击行号或 Shift+点击连选起止行，高亮并更新锚点 #code-{kind}-{id}-r{rev}-b{blk}-L{s}-L{e}，支持「引用选中行到回复」
 * - Mermaid 源文折叠保护
 */
export function ProseWithCopy({
  html,
  collapsible = false,
  className,
  topicId,
  sourceKind = "t",
  sourceId,
  floor = null,
  citeParam = null,
  revision = 1,
  enableLineCite = false,
}: {
  html: string;
  collapsible?: boolean;
  className?: string;
  topicId?: string;
  sourceKind?: CodeCiteKind;
  sourceId?: string;
  floor?: number | null;
  citeParam?: string | null;
  revision?: number;
  /** 开启该内容块的代码行引用与深链定位 */
  enableLineCite?: boolean;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = React.useState(false);
  const [collapsed, setCollapsed] = React.useState(false);
  const [staleRefNotice, setStaleRefNotice] = React.useState<string | null>(null);

  const effectiveSourceId = sourceId ?? topicId ?? "";
  const citeScopeAttr = effectiveSourceId
    ? `${sourceKind}-${effectiveSourceId}`
    : `${sourceKind}-unknown`;

  React.useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    if (collapsible) {
      setOverflowing(root.scrollHeight > 600);
    }

    const syncLineNumbersAll = (show: boolean) => {
      for (const blk of Array.from(root.querySelectorAll<HTMLElement>(".of-code-block"))) {
        blk.dataset.lineNumbers = show ? "true" : "false";
        const btn = blk.querySelector<HTMLButtonElement>("[data-line-toggle='true']");
        if (btn) {
          btn.setAttribute("aria-pressed", show ? "true" : "false");
          btn.textContent = show ? "隐藏行号" : "显示行号";
        }
      }
    };

    const onGlobalLineToggle = (event: Event) => {
      const custom = event as CustomEvent<{ show: boolean }>;
      if (typeof custom.detail?.show === "boolean") {
        syncLineNumbersAll(custom.detail.show);
      }
    };
    window.addEventListener("openforum:code-line-numbers-changed", onGlobalLineToggle);

    const initialShowLineNumbers = loadLineNumbersPref();
    const blockRegistry = new Map<
      number,
      {
        wrapper: HTMLElement;
        totalLines: number;
        setExpanded: (expanded: boolean) => void;
        applySelection: (start: number, end: number, updateHash?: boolean) => void;
        scrollToLine: (line: number) => void;
      }
    >();

    // 增强 Mermaid 源文折叠
    for (const fig of Array.from(root.querySelectorAll<HTMLElement>(".of-mermaid-figure"))) {
      if (fig.dataset.mermaidEnhanced === "true") continue;
      fig.dataset.mermaidEnhanced = "true";
      const srcPre = fig.querySelector<HTMLPreElement>("pre.of-mermaid-source");
      if (!srcPre) continue;
      if (srcPre.closest("details")) continue;
      const details = document.createElement("details");
      details.className = "mt-2 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5";
      const summary = document.createElement("summary");
      summary.className = "cursor-pointer text-[12px] text-[var(--muted)]";
      summary.textContent = "查看 Mermaid 源文";
      srcPre.parentNode?.insertBefore(details, srcPre);
      details.appendChild(summary);
      details.appendChild(srcPre);
    }

    // 增强结构化代码引用块的轻量复制按钮（不计入本楼代码 blockRegistry，也不显示「引用选中行」）
    for (const citeBlock of Array.from(root.querySelectorAll<HTMLElement>("blockquote.of-code-cite-ref"))) {
      if (citeBlock.dataset.citeCopyEnhanced === "true") continue;
      citeBlock.dataset.citeCopyEnhanced = "true";
      const snippetPre = citeBlock.querySelector<HTMLPreElement>("pre.of-code-cite-snippet");
      const citeHeader = citeBlock.querySelector<HTMLElement>(".of-code-cite-header");
      if (!snippetPre || !citeHeader) continue;

      const copySnippetBtn = document.createElement("button");
      copySnippetBtn.type = "button";
      copySnippetBtn.className = "of-code-tool-btn";
      copySnippetBtn.textContent = "复制";
      copySnippetBtn.setAttribute("aria-label", "复制引用代码片段");
      let snippetTimer: number | null = null;
      copySnippetBtn.addEventListener("click", async () => {
        if (snippetTimer !== null) {
          window.clearTimeout(snippetTimer);
          snippetTimer = null;
        }
        const sourceToCopy =
          snippetPre.getAttribute("data-code") ??
          snippetPre.querySelector("code")?.textContent ??
          snippetPre.textContent ??
          "";
        try {
          if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(sourceToCopy);
          } else {
            throw new Error("clipboard unavailable");
          }
          copySnippetBtn.textContent = "已复制";
          snippetTimer = window.setTimeout(() => {
            copySnippetBtn.textContent = "复制";
          }, 1600);
        } catch {
          const existing = citeBlock.querySelector<HTMLElement>(".of-code-manual-copy");
          if (existing) {
            const ta = existing.querySelector("textarea");
            ta?.focus();
            ta?.select();
          } else {
            const box = document.createElement("div");
            box.className = "of-code-manual-copy";
            const ta = document.createElement("textarea");
            ta.readOnly = true;
            ta.value = sourceToCopy;
            ta.setAttribute("aria-label", "手动复制引用代码");
            box.appendChild(ta);
            citeBlock.appendChild(box);
            ta.focus();
            ta.select();
          }
          copySnippetBtn.textContent = "请手动复制";
          snippetTimer = window.setTimeout(() => {
            copySnippetBtn.textContent = "复制";
          }, 2600);
        }
      });
      citeHeader.appendChild(copySnippetBtn);
    }

    const pres = Array.from(root.querySelectorAll<HTMLPreElement>("pre"));
    let autoBlockCounter = 0;

    for (const pre of pres) {
      if (pre.dataset.copyEnhanced === "true") continue;
      if (pre.classList.contains("of-mermaid-source")) continue;
      if (pre.classList.contains("of-code-cite-snippet")) continue;
      pre.dataset.copyEnhanced = "true";
      autoBlockCounter += 1;

      const parent = pre.parentElement;
      const existingBlock =
        parent && parent.classList.contains("code-block") ? parent : null;

      const attrBlockIdx =
        pre.getAttribute("data-block-index") ?? existingBlock?.getAttribute("data-block-index");
      const blockIndex =
        attrBlockIdx && /^[1-9][0-9]*$/.test(attrBlockIdx)
          ? Number.parseInt(attrBlockIdx, 10)
          : autoBlockCounter;

      let wrapper: HTMLElement;
      if (existingBlock) {
        wrapper = existingBlock;
        wrapper.classList.add("of-code-block", "code-block");
      } else {
        wrapper = document.createElement("div");
        wrapper.className = "of-code-block code-block";
        pre.parentNode?.insertBefore(wrapper, pre);
        wrapper.appendChild(pre);
      }

      wrapper.dataset.lineNumbers = initialShowLineNumbers ? "true" : "false";
      wrapper.dataset.blockIndex = String(blockIndex);

      const codeEl = pre.querySelector("code");
      const rawCode =
        pre.getAttribute("data-code") ??
        codeEl?.getAttribute("data-code") ??
        codeEl?.textContent ??
        pre.textContent ??
        "";
      const rawLines = rawCode.split("\n");
      const totalLines = rawLines.length;
      const rawLang = resolveCodeLang(pre, existingBlock);
      const langDisplay = getCodeLangDisplayName(rawLang);

      // 重构带不可选行号 gutter 的行结构（保持 data-code 源文完全纯净）
      const lineRows: Array<{ line: number; row: HTMLElement }> = [];
      let anchorLine: number | null = null;
      let selStart: number | null = null;
      let selEnd: number | null = null;

      let citeBtn: HTMLButtonElement | null = null;

      const applySelection = (start: number, end: number, updateHash = true) => {
        const s = Math.max(1, Math.min(start, end));
        const e = Math.min(totalLines, Math.max(start, end));
        selStart = s;
        selEnd = e;
        for (const item of lineRows) {
          if (item.line >= s && item.line <= e) {
            item.row.dataset.selected = "true";
          } else {
            delete item.row.dataset.selected;
          }
        }
        if (citeBtn) {
          const rangeText = s === e ? `L${s}` : `L${s}-L${e}`;
          citeBtn.textContent = `引用 ${rangeText}`;
          citeBtn.hidden = false;
        }
        if (updateHash && enableLineCite && DECIMAL_ID_RE.test(effectiveSourceId)) {
          const hash = buildCodeCiteHash({
            kind: sourceKind,
            contentId: effectiveSourceId,
            revision,
            blockIndex,
            startLine: s,
            endLine: e,
          });
          // 同步清除旧 ?cite= 查询参数，避免刷新时跳回旧引用
          const nextUrl = new URL(window.location.href);
          nextUrl.searchParams.delete("cite");
          const qs = nextUrl.searchParams.toString();
          window.history.replaceState(null, "", `${nextUrl.pathname}${qs ? `?${qs}` : ""}${hash}`);
        }
      };

      const existingCodeLines = codeEl
        ? Array.from(codeEl.querySelectorAll<HTMLElement>(":scope > span.code-line"))
        : [];

      if (codeEl && existingCodeLines.length > 0) {
        const frag = document.createDocumentFragment();
        const container = document.createElement("div");
        container.className = "of-code-lines-container";

        existingCodeLines.forEach((lineSpan, idx) => {
          const lineNumAttr = lineSpan.getAttribute("data-line");
          const lineNum =
            lineNumAttr && /^[1-9][0-9]*$/.test(lineNumAttr)
              ? Number.parseInt(lineNumAttr, 10)
              : idx + 1;

          const row = document.createElement("div");
          row.className = "of-code-line-row";
          if (lineSpan.classList.contains("code-line-add")) row.classList.add("code-line-add");
          if (lineSpan.classList.contains("code-line-del")) row.classList.add("code-line-del");
          row.dataset.line = String(lineNum);

          const gutter = document.createElement("button");
          gutter.type = "button";
          gutter.className = "of-code-gutter";
          gutter.textContent = String(lineNum);
          gutter.setAttribute("aria-label", `选择第 ${lineNum} 行`);
          gutter.dataset.gutterLine = String(lineNum);
          gutter.addEventListener("click", (ev) => {
            if (ev.shiftKey && anchorLine !== null) {
              applySelection(anchorLine, lineNum, true);
            } else {
              anchorLine = lineNum;
              applySelection(lineNum, lineNum, true);
            }
          });

          const bodySpan = document.createElement("span");
          bodySpan.className = "of-code-line-body";
          bodySpan.appendChild(lineSpan);

          row.appendChild(gutter);
          row.appendChild(bodySpan);
          container.appendChild(row);
          lineRows.push({ line: lineNum, row });
        });

        frag.appendChild(container);
        codeEl.innerHTML = "";
        codeEl.appendChild(frag);
      }

      // 超过 24 行自动折叠
      const shouldFold = totalLines > CODE_FOLD_LINE_THRESHOLD;
      let foldBtn: HTMLButtonElement | null = null;
      const setExpanded = (expanded: boolean) => {
        if (!shouldFold) return;
        wrapper.dataset.collapsed = expanded ? "false" : "true";
        if (foldBtn) {
          foldBtn.textContent = expanded ? "收起代码" : `展开全部 ${totalLines} 行`;
        }
      };

      // 构建独立顶部工具栏
      const header = document.createElement("div");
      header.className = "of-code-block-header";

      const left = document.createElement("div");
      left.className = "of-code-header-left";
      const langSpan = document.createElement("span");
      langSpan.className = "of-code-lang";
      langSpan.textContent = langDisplay;
      left.appendChild(langSpan);

      const metaSpan = document.createElement("span");
      metaSpan.className = "of-code-meta of-num";
      metaSpan.textContent = `${totalLines} 行`;
      left.appendChild(metaSpan);
      header.appendChild(left);

      const actions = document.createElement("div");
      actions.className = "of-code-actions";

      if (topicId && lineRows.length > 0) {
        citeBtn = document.createElement("button");
        citeBtn.type = "button";
        citeBtn.hidden = true;
        citeBtn.className = "of-code-tool-btn of-code-cite-btn";
        citeBtn.textContent = "引用选中行";
        citeBtn.addEventListener("click", () => {
          if (selStart === null || selEnd === null) return;
          const snippet = rawLines.slice(selStart - 1, selEnd).join("\n");
          window.dispatchEvent(
            new CustomEvent("openforum:cite-code", {
              detail: {
                topicId,
                sourceKind,
                sourceId: effectiveSourceId,
                floor: floor ?? null,
                revision,
                blockIndex,
                startLine: selStart,
                endLine: selEnd,
                lang: rawLang,
                snippet,
              },
            }),
          );
        });
        actions.appendChild(citeBtn);
      }

      // 换行 / 横滚切换
      const wrapBtn = document.createElement("button");
      wrapBtn.type = "button";
      wrapBtn.className = "of-code-tool-btn";
      wrapBtn.setAttribute("aria-pressed", "false");
      wrapBtn.textContent = "换行";
      wrapBtn.addEventListener("click", () => {
        const nextWrap = !pre.classList.contains("of-code-wrap");
        pre.classList.toggle("of-code-wrap", nextWrap);
        wrapBtn.setAttribute("aria-pressed", nextWrap ? "true" : "false");
        wrapBtn.textContent = nextWrap ? "横滚" : "换行";
      });
      actions.appendChild(wrapBtn);

      // 行号显隐开关（记住用户偏好并同页联动）
      if (lineRows.length > 0) {
        const lineBtn = document.createElement("button");
        lineBtn.type = "button";
        lineBtn.className = "of-code-tool-btn";
        lineBtn.dataset.lineToggle = "true";
        lineBtn.setAttribute("aria-pressed", initialShowLineNumbers ? "true" : "false");
        lineBtn.textContent = initialShowLineNumbers ? "隐藏行号" : "显示行号";
        lineBtn.addEventListener("click", () => {
          const nextShow = wrapper.dataset.lineNumbers !== "true";
          saveLineNumbersPref(nextShow);
          syncLineNumbersAll(nextShow);
        });
        actions.appendChild(lineBtn);
      }

      // 复制按钮（严格读 data-code；失败提供自动选中手选文本框）
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.textContent = "复制";
      copyBtn.setAttribute("aria-label", "复制代码块");
      copyBtn.className = "of-code-copy-btn";

      let resetTimer: number | null = null;
      let manualBox: HTMLElement | null = null;
      copyBtn.addEventListener("click", async () => {
        if (resetTimer !== null) {
          window.clearTimeout(resetTimer);
          resetTimer = null;
        }
        const sourceToCopy =
          pre.getAttribute("data-code") ??
          codeEl?.getAttribute("data-code") ??
          rawCode;
        try {
          if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(sourceToCopy);
          } else {
            throw new Error("clipboard unavailable");
          }
          copyBtn.textContent = "已复制";
          copyBtn.dataset.copied = "true";
          if (manualBox) {
            manualBox.remove();
            manualBox = null;
          }
          resetTimer = window.setTimeout(() => {
            copyBtn.textContent = "复制";
            delete copyBtn.dataset.copied;
          }, 1600);
        } catch {
          // 剪贴板失败时展开自动选中的只读手选文本框
          if (!manualBox) {
            manualBox = document.createElement("div");
            manualBox.className = "of-code-manual-copy";
            const tip = document.createElement("div");
            tip.className = "mb-1.5 flex items-center justify-between text-[12px] text-[var(--muted)]";
            tip.textContent = "当前环境无法自动写入剪贴板，请按 Ctrl/⌘+C 手动复制：";
            const closeBtn = document.createElement("button");
            closeBtn.type = "button";
            closeBtn.className = "text-[var(--link)] hover:underline cursor-pointer";
            closeBtn.textContent = "收起";
            closeBtn.addEventListener("click", () => {
              manualBox?.remove();
              manualBox = null;
            });
            tip.appendChild(closeBtn);
            const ta = document.createElement("textarea");
            ta.readOnly = true;
            ta.value = sourceToCopy;
            ta.setAttribute("aria-label", "手动复制代码源文");
            manualBox.appendChild(tip);
            manualBox.appendChild(ta);
            wrapper.appendChild(manualBox);
            ta.focus();
            ta.select();
          } else {
            const ta = manualBox.querySelector("textarea");
            ta?.focus();
            ta?.select();
          }
          copyBtn.textContent = "请手动复制";
          delete copyBtn.dataset.copied;
          resetTimer = window.setTimeout(() => {
            copyBtn.textContent = "复制";
          }, 2600);
        }
      });
      actions.appendChild(copyBtn);
      header.appendChild(actions);

      wrapper.insertBefore(header, pre);

      if (shouldFold) {
        wrapper.dataset.collapsed = "true";
        const foldBar = document.createElement("div");
        foldBar.className = "of-code-fold-bar";
        foldBtn = document.createElement("button");
        foldBtn.type = "button";
        foldBtn.className = "of-code-fold-btn";
        foldBtn.textContent = `展开全部 ${totalLines} 行`;
        foldBtn.addEventListener("click", () => {
          const isCollapsed = wrapper.dataset.collapsed === "true";
          setExpanded(isCollapsed);
        });
        foldBar.appendChild(foldBtn);
        wrapper.appendChild(foldBar);
      }

      blockRegistry.set(blockIndex, {
        wrapper,
        totalLines,
        setExpanded,
        applySelection,
        scrollToLine: (line: number) => {
          const row = lineRows.find((r) => r.line === line)?.row ?? wrapper;
          row.scrollIntoView({ behavior: "smooth", block: "center" });
        },
      });
    }

    // 处理深链锚点（优先 ?cite= 新格式，再 window.location.hash；兼容历史旧格式且严禁猜测原楼）
    const applyHashRef = (fromHashChange: boolean) => {
      if (!enableLineCite) return;
      const parsed: ParsedCodeCite | null = fromHashChange
        ? parseCodeCiteHash(window.location.hash) ?? parseCodeCiteToken(citeParam)
        : parseCodeCiteToken(citeParam) ?? parseCodeCiteHash(window.location.hash);

      if (!parsed) {
        setStaleRefNotice(null);
        return;
      }

      if (parsed.format === "scoped") {
        if (parsed.kind !== sourceKind || parsed.contentId !== effectiveSourceId) {
          setStaleRefNotice(null);
          return;
        }
        if (parsed.revision !== revision) {
          // 版本不一致：绝不误跳同号新代码
          setStaleRefNotice(
            `该${codeCiteKindLabel(sourceKind)}代码引用来自旧版内容（r${parsed.revision}），当前内容已修订为 r${revision}，未自动定位到新代码行。`,
          );
          return;
        }
        const target = blockRegistry.get(parsed.blockIndex);
        if (
          !target ||
          parsed.startLine > target.totalLines ||
          parsed.endLine > target.totalLines
        ) {
          setStaleRefNotice("该代码引用指向的代码块或行号已不存在，已取消自动定位。");
          return;
        }
        setStaleRefNotice(null);
        target.setExpanded(true);
        target.applySelection(parsed.startLine, parsed.endLine, false);
        target.scrollToLine(parsed.startLine);
        return;
      }

      // 历史旧格式（format === "legacy"）：仅由主楼处理，严禁在存在歧义时猜测原楼
      if (sourceKind !== "t") {
        setStaleRefNotice(null);
        return;
      }
      const hasNonTopicCode =
        document.querySelectorAll(
          '[data-cite-scope]:not([data-cite-scope^="t-"]) pre:not(.of-mermaid-source):not(.of-code-cite-snippet)',
        ).length > 0;
      const target = blockRegistry.get(parsed.blockIndex);
      if (
        hasNonTopicCode ||
        parsed.revision !== revision ||
        !target ||
        parsed.startLine > target.totalLines ||
        parsed.endLine > target.totalLines
      ) {
        setStaleRefNotice(
          "该历史代码引用缺少来源标识，无法可靠确认归属原楼，已取消自动定位",
        );
        return;
      }
      setStaleRefNotice(null);
      target.setExpanded(true);
      target.applySelection(parsed.startLine, parsed.endLine, false);
      target.scrollToLine(parsed.startLine);
    };

    const onHashChange = () => applyHashRef(true);
    applyHashRef(false);
    window.addEventListener("hashchange", onHashChange);

    return () => {
      window.removeEventListener("openforum:code-line-numbers-changed", onGlobalLineToggle);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [html, collapsible, topicId, sourceKind, effectiveSourceId, floor, citeParam, revision, enableLineCite]);

  return (
    <div className="min-w-0">
      <style>{CODE_READER_CSS}</style>
      {staleRefNotice ? (
        <div
          role="status"
          className="mb-3 flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-2 text-[13px] text-[var(--warn-text)]"
        >
          <span>{staleRefNotice}</span>
          <button
            type="button"
            onClick={() => setStaleRefNotice(null)}
            aria-label="关闭提示"
            className="cursor-pointer opacity-80 hover:opacity-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <div className="relative">
        <div
          ref={containerRef}
          data-cite-scope={citeScopeAttr}
          data-cite-rev={String(revision)}
          className={cn(
            "of-prose text-[var(--base)] leading-[1.8] [overflow-wrap:anywhere]",
            collapsible && collapsed && "max-h-[420px] overflow-hidden",
            className,
          )}
          dangerouslySetInnerHTML={{ __html: html }}
        />
        {collapsible && overflowing && collapsed ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-[var(--surface)] to-transparent"
          />
        ) : null}
      </div>
      {collapsible && overflowing ? (
        <div className="mt-3 flex justify-center border-t border-[var(--border)] pt-2.5">
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            className="of-press inline-flex min-h-[40px] items-center gap-1 rounded-[6px] px-3 py-1.5 text-[13px] font-medium text-[var(--link)] of-hover-surface cursor-pointer sm:min-h-0"
          >
            {collapsed ? (
              <>
                <ChevronDown className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>展开全文</span>
              </>
            ) : (
              <>
                <ChevronUp className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>收起长文</span>
              </>
            )}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 主楼只读「看 Markdown 源文 / 回到排版」切换。
 */
export function TopicSourceToggle({
  topicId,
  revision,
  html,
  markdown,
  citeParam = null,
}: {
  topicId: string;
  revision: number;
  html: string;
  markdown: string;
  citeParam?: string | null;
}) {
  const { push } = useToast();
  const [showSource, setShowSource] = React.useState(false);

  const handleCopySource = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      push({ tone: "success", title: "已复制 Markdown 源文" });
    } catch {
      push({ tone: "info", title: "请手动选中源文复制" });
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {showSource ? (
          <button
            type="button"
            onClick={() => void handleCopySource()}
            className="of-press inline-flex items-center gap-1 rounded-[5px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--muted)] of-hover-surface cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span>复制源文</span>
          </button>
        ) : null}
        <button
          type="button"
          aria-pressed={showSource}
          onClick={() => setShowSource((prev) => !prev)}
          className="of-press inline-flex items-center gap-1 rounded-[5px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--muted)] of-hover-surface cursor-pointer"
        >
          {showSource ? (
            <>
              <FileText className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
              <span>回到排版</span>
            </>
          ) : (
            <>
              <Code2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
              <span>看 Markdown 源文</span>
            </>
          )}
        </button>
      </div>

      {showSource ? (
        <pre
          aria-label="主楼 Markdown 源文（只读）"
          className="m-0 overflow-x-auto rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4 font-mono text-[13.5px] leading-6 text-[var(--text)] whitespace-pre-wrap"
        >
          {markdown}
        </pre>
      ) : (
        <ProseWithCopy
          html={html}
          collapsible
          topicId={topicId}
          sourceKind="t"
          sourceId={topicId}
          citeParam={citeParam}
          revision={revision}
          enableLineCite
        />
      )}
    </div>
  );
}

/**
 * 小屏目录抽屉按钮（<lg 显示）。
 */
export function MobileTocButton({
  toc,
}: {
  toc: ReadonlyArray<{ id: string; label: string; level?: 2 | 3 }>;
}) {
  const [open, setOpen] = React.useState(false);
  if (toc.length === 0) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="of-press inline-flex min-h-[34px] items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[13px] text-[var(--text)] of-hover-surface cursor-pointer lg:hidden"
      >
        <ListTree className="h-3.5 w-3.5 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
        <span>目录（{toc.length}）</span>
      </button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="本帖目录"
        description="点击章节即可跳转，并可随时返回原阅读位置。"
        size="sm"
      >
        <nav aria-label="移动端本帖目录">
          <ul className="m-0 list-none space-y-1 p-0">
            {toc.map((item) => (
              <li key={item.id}>
                <a
                  href={`#${encodeURIComponent(item.id)}`}
                  onClick={() => {
                    dispatchReadingJump();
                    setOpen(false);
                  }}
                  className={cn(
                    "block rounded-[6px] py-2 text-[14px] leading-5 text-[var(--text)] of-hover-surface",
                    item.level === 3 ? "pl-6 pr-3 text-[var(--muted)]" : "px-3 font-medium",
                  )}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </Dialog>
    </>
  );
}

/**
 * 定位最新回复快捷按钮（跳转前记录原阅读位置）。
 */
export function JumpToLatestReplyButton({ href }: { href: string }) {
  return (
    <Link
      href={href}
      onClick={() => dispatchReadingJump()}
      className="of-press inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[13px] text-[var(--muted)] of-hover-surface"
    >
      <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
      <span>最新回复</span>
    </Link>
  );
}

interface StoredReadingReturn {
  topicId: string;
  fromHref: string;
  fromY: number;
}

interface StoredReadingRestore {
  href: string;
  y: number;
}

function readStoredReadingReturn(): StoredReadingReturn | null {
  try {
    const raw = window.sessionStorage.getItem(READING_RETURN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredReadingReturn>;
    if (
      typeof parsed.topicId === "string" &&
      typeof parsed.fromHref === "string" &&
      typeof parsed.fromY === "number" &&
      Number.isFinite(parsed.fromY)
    ) {
      const safeHref = sanitizeStoredReadingReturnHref(parsed.fromHref);
      if (!safeHref) return null;
      return {
        topicId: parsed.topicId,
        fromHref: safeHref,
        fromY: Math.max(0, parsed.fromY),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function sanitizeStoredReadingReturnHref(rawHref: string): string | null {
  try {
    if (!rawHref.startsWith("/") || rawHref.startsWith("//") || rawHref.includes("\\")) {
      return null;
    }
    const u = new URL(rawHref, window.location.origin);
    if (u.origin !== window.location.origin) return null;
    if (!/^\/t\/[1-9][0-9]{0,19}$/.test(u.pathname)) return null;
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

function saveStoredReadingReturn(record: StoredReadingReturn): void {
  const safeHref = sanitizeStoredReadingReturnHref(record.fromHref);
  if (!safeHref) return;
  try {
    window.sessionStorage.setItem(
      READING_RETURN_STORAGE_KEY,
      JSON.stringify({ ...record, fromHref: safeHref }),
    );
  } catch {
    // 忽略受限存储
  }
}

function clearStoredReadingReturn(): void {
  try {
    window.sessionStorage.removeItem(READING_RETURN_STORAGE_KEY);
  } catch {
    // 忽略受限存储
  }
}

/**
 * 返回原阅读位置轻量浮动按钮（支持同页与跨页返回） + 全页旧版/歧义代码引用点击保护。
 */
export function ReadingReturnBar({
  currentRevision,
  topicId,
}: {
  currentRevision: number;
  topicId?: string;
}) {
  const router = useRouter();
  const { push } = useToast();
  const [returnTarget, setReturnTarget] = React.useState<{
    fromHref: string;
    fromY: number;
  } | null>(null);

  React.useEffect(() => {
    const currentTopicId = topicId ?? resolveTopicIdFromPath(window.location.pathname);

    // 1. 若刚完成跨页返回跳转，恢复原阅读纵向位置
    try {
      const rawRestore = window.sessionStorage.getItem(READING_RETURN_RESTORE_KEY);
      if (rawRestore) {
        const parsed = JSON.parse(rawRestore) as Partial<StoredReadingRestore>;
        if (
          typeof parsed.href === "string" &&
          typeof parsed.y === "number" &&
          Number.isFinite(parsed.y)
        ) {
          const targetUrl = new URL(parsed.href, window.location.origin);
          if (
            targetUrl.pathname === window.location.pathname &&
            targetUrl.search === window.location.search
          ) {
            window.sessionStorage.removeItem(READING_RETURN_RESTORE_KEY);
            const restoreY = Math.max(0, parsed.y);
            window.requestAnimationFrame(() => {
              window.scrollTo({ top: restoreY, behavior: "smooth" });
            });
          }
        }
      }
    } catch {
      // 忽略受限存储
    }

    // 2. 目标页挂载时若存在匹配 topicId 的跨页返回记录，展示「返回原阅读位置」按钮
    let rafId: number | null = null;
    const stored = readStoredReadingReturn();
    if (stored && currentTopicId && stored.topicId === currentTopicId) {
      rafId = window.requestAnimationFrame(() => {
        setReturnTarget({ fromHref: stored.fromHref, fromY: stored.fromY });
      });
    }

    const onJump = (event: Event) => {
      const custom = event as CustomEvent<{ fromY?: number }>;
      const y = typeof custom.detail?.fromY === "number" ? custom.detail.fromY : window.scrollY;
      const fromHref = window.location.pathname + window.location.search + window.location.hash;
      setReturnTarget({ fromHref, fromY: y });
    };

    const onAnchorClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a");
      if (!anchor) return;
      const href = anchor.getAttribute("href") ?? "";
      if (!href) return;

      const fromHref = window.location.pathname + window.location.search + window.location.hash;
      const fromY = window.scrollY;

      // 情形 A：站内跨页/同页新格式代码引用链接 `/t/{id}?cite=...[#code-...]`
      const citeLinkMatch = /^\/t\/([1-9][0-9]{0,19})\?([^#]*)(#.*)?$/.exec(href);
      if (citeLinkMatch) {
        const targetTopicId = citeLinkMatch[1]!;
        const query = new URLSearchParams(citeLinkMatch[2] ?? "");
        const citeRaw = query.get("cite");
        const parsedToken = parseCodeCiteToken(citeRaw);
        if (parsedToken) {
          // 若引用指向当前页已渲染的内容块且版本不匹配，直接拦截防误跳
          if (targetTopicId === currentTopicId) {
            const scopeEl = document.querySelector<HTMLElement>(
              `[data-cite-scope="${parsedToken.kind}-${parsedToken.contentId}"]`,
            );
            const scopeRevRaw = scopeEl?.getAttribute("data-cite-rev");
            if (scopeRevRaw && Number(scopeRevRaw) !== parsedToken.revision) {
              event.preventDefault();
              push({
                tone: "info",
                title: `引用自旧版${codeCiteKindLabel(parsedToken.kind)}内容（r${parsedToken.revision}）`,
                description: `当前内容已修订为 r${scopeRevRaw}，已阻止误跳至同号新代码行。`,
              });
              return;
            }
          }

          saveStoredReadingReturn({
            topicId: targetTopicId,
            fromHref,
            fromY,
          });
          if (targetTopicId === currentTopicId) {
            setReturnTarget({ fromHref, fromY });
          }
          return;
        }
      }

      // 情形 B：纯 hash 代码引用 `#code-...`（同时兼容新格式与历史旧格式）
      if (href.startsWith("#code-")) {
        const parsed = parseCodeCiteHash(href);
        if (parsed) {
          if (parsed.format === "scoped") {
            const scopeEl = document.querySelector<HTMLElement>(
              `[data-cite-scope="${parsed.kind}-${parsed.contentId}"]`,
            );
            const scopeRevRaw = scopeEl?.getAttribute("data-cite-rev");
            if (scopeRevRaw && Number(scopeRevRaw) !== parsed.revision) {
              event.preventDefault();
              push({
                tone: "info",
                title: `引用自旧版${codeCiteKindLabel(parsed.kind)}内容（r${parsed.revision}）`,
                description: `当前内容已修订为 r${scopeRevRaw}，已阻止误跳至同号新代码行。`,
              });
              return;
            }
          } else {
            const hasNonTopicCode =
              document.querySelectorAll(
                '[data-cite-scope]:not([data-cite-scope^="t-"]) pre:not(.of-mermaid-source):not(.of-code-cite-snippet)',
              ).length > 0;
            if (hasNonTopicCode) {
              event.preventDefault();
              push({
                tone: "info",
                title: "历史代码引用缺少来源标识",
                description: "该历史代码引用缺少来源标识，无法可靠确认归属原楼，已取消自动定位。",
              });
              return;
            }
            if (parsed.revision !== currentRevision) {
              event.preventDefault();
              push({
                tone: "info",
                title: `引用自旧版内容（r${parsed.revision}）`,
                description: `当前正文已修订为 r${currentRevision}，已阻止误跳至同号新代码行。`,
              });
              return;
            }
          }
        }
        if (currentTopicId) {
          saveStoredReadingReturn({ topicId: currentTopicId, fromHref, fromY });
        }
        setReturnTarget({ fromHref, fromY });
      } else if (href.startsWith("#floor-") || href.startsWith("#h-")) {
        setReturnTarget({ fromHref, fromY });
      }
    };

    window.addEventListener("openforum:reading-jump", onJump);
    document.addEventListener("click", onAnchorClick, true);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("openforum:reading-jump", onJump);
      document.removeEventListener("click", onAnchorClick, true);
    };
  }, [currentRevision, topicId, push]);

  if (!returnTarget) return null;

  const handleReturn = () => {
    const target = returnTarget;
    clearStoredReadingReturn();
    setReturnTarget(null);

    const safeFromHref = sanitizeStoredReadingReturnHref(target.fromHref);
    if (!safeFromHref) {
      window.scrollTo({ top: target.fromY, behavior: "smooth" });
      return;
    }

    try {
      const targetUrl = new URL(safeFromHref, window.location.origin);
      const isSamePage =
        targetUrl.pathname === window.location.pathname &&
        targetUrl.search === window.location.search;
      if (isSamePage) {
        window.scrollTo({ top: target.fromY, behavior: "smooth" });
        return;
      }
      window.sessionStorage.setItem(
        READING_RETURN_RESTORE_KEY,
        JSON.stringify({ href: safeFromHref, y: target.fromY }),
      );
      router.push(safeFromHref);
    } catch {
      window.scrollTo({ top: target.fromY, behavior: "smooth" });
    }
  };

  return (
    <div className="fixed right-4 bottom-5 z-30 flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 shadow-md">
      <button
        type="button"
        onClick={handleReturn}
        className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--link)] cursor-pointer"
      >
        <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
        <span>返回原阅读位置</span>
      </button>
      <button
        type="button"
        aria-label="关闭返回按钮"
        onClick={() => {
          clearStoredReadingReturn();
          setReturnTarget(null);
        }}
        className="ml-1 text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * 轻量新回复提示条：
 * - 页面可见时每 30 秒静默检查末页新增可见楼层
 * - 发现新回复仅显示提示条「有 N 条新回复，点击加载」，绝不自动插入 DOM 顶走阅读段落
 */
export function NewRepliesBanner({
  topicId,
  initialTotalFloor,
  pageSize = 30,
}: {
  topicId: string;
  initialTotalFloor: number;
  pageSize?: number;
}) {
  const router = useRouter();
  const bannerKey = `${topicId}:${initialTotalFloor}`;
  const [pollState, setPollState] = React.useState<{
    key: string;
    count: number;
    latestFloor: number;
  }>({
    key: bannerKey,
    count: 0,
    latestFloor: initialTotalFloor,
  });
  const baselineFloorRef = React.useRef(initialTotalFloor);

  const newCount = pollState.key === bannerKey ? pollState.count : 0;
  const latestFloor = pollState.key === bannerKey ? pollState.latestFloor : initialTotalFloor;

  React.useEffect(() => {
    baselineFloorRef.current = initialTotalFloor;
  }, [initialTotalFloor, topicId]);

  React.useEffect(() => {
    let active = true;
    const poll = async () => {
      if (!active || document.visibilityState !== "visible") return;
      const checkPage = Math.max(1, Math.ceil((baselineFloorRef.current + 1) / pageSize));
      const res = await apiRequest<{
        total?: number;
        items?: Array<{ floor?: number | null; status?: string }>;
      }>(`/api/topics/${encodeURIComponent(topicId)}/comments?page=${checkPage}`, {
        method: "GET",
      });
      if (!active || !res.ok) return;
      const total = typeof res.data.total === "number" ? res.data.total : 0;
      if (total > baselineFloorRef.current) {
        setPollState({
          key: bannerKey,
          latestFloor: total,
          count: total - baselineFloorRef.current,
        });
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [topicId, pageSize, bannerKey]);

  if (newCount <= 0) return null;

  const targetPage = Math.max(1, Math.ceil(latestFloor / pageSize));
  const targetHref =
    targetPage > 1
      ? `/t/${encodeURIComponent(topicId)}?page=${targetPage}#floor-${latestFloor}`
      : `/t/${encodeURIComponent(topicId)}#floor-${latestFloor}`;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--op-border)] bg-[var(--op-bg)] px-4 py-2.5 text-[13px] text-[var(--op-text)] sm:px-5"
    >
      <span className="of-num">有 {newCount} 条新回复</span>
      <button
        type="button"
        onClick={() => {
          setPollState({ key: bannerKey, count: 0, latestFloor });
          baselineFloorRef.current = latestFloor;
          router.push(targetHref);
          router.refresh();
        }}
        className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--op-border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--link)] cursor-pointer"
      >
        <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
        <span>点击加载</span>
      </button>
    </div>
  );
}

export interface ReactionActionBarProps {
  targetType: "topic" | "comment";
  targetId: string;
  initialLikes: number;
  initialDislikes: number;
  initialAwards: number;
  initialVote: "like" | "dislike" | "none";
  initialBookmarked: boolean;
  initialTipped: boolean;
  isSelf: boolean;
  isAuthenticated: boolean;
  compact?: boolean;
}

export function ReactionActionBar({
  targetType,
  targetId,
  initialLikes,
  initialDislikes,
  initialAwards,
  initialVote,
  initialBookmarked,
  initialTipped,
  isSelf,
  isAuthenticated,
  compact = false,
}: ReactionActionBarProps) {
  const router = useRouter();
  const { push } = useToast();
  const [vote, setVote] = React.useState<"like" | "dislike" | "none">(initialVote);
  const [likes, setLikes] = React.useState(initialLikes);
  const [dislikes, setDislikes] = React.useState(initialDislikes);
  const [awards, setAwards] = React.useState(initialAwards);
  const [bookmarked, setBookmarked] = React.useState(initialBookmarked);
  const [tipped, setTipped] = React.useState(initialTipped);
  const [busy, setBusy] = React.useState<"vote" | "bookmark" | "tip" | "report" | null>(null);
  const [tipDialogOpen, setTipDialogOpen] = React.useState(false);
  const [reportDialogOpen, setReportDialogOpen] = React.useState(false);
  const [reportReason, setReportReason] = React.useState<
    "spam" | "harassment" | "sensitive" | "copyright" | "off_topic" | "cheating" | "other"
  >("spam");
  const [reportDetail, setReportDetail] = React.useState("");

  const requireAuthRedirect = () => {
    router.push(`/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  };

  const handleVote = async (clicked: "like" | "dislike") => {
    if (!isAuthenticated) {
      requireAuthRedirect();
      return;
    }
    if (isSelf) {
      push({ tone: "info", title: "不能为自己的内容投票" });
      return;
    }
    const next: "like" | "dislike" | "none" = vote === clicked ? "none" : clicked;
    setBusy("vote");
    const res = await apiRequest<{ ok: boolean }>("/api/reactions", {
      method: "PUT",
      body: { targetType, targetId, value: next },
    });
    setBusy(null);
    if (!res.ok) {
      push({ tone: "danger", title: "投票失败", description: res.message });
      return;
    }
    // 同步本地计数
    if (vote === "like") setLikes((v) => Math.max(0, v - 1));
    if (vote === "dislike") setDislikes((v) => Math.max(0, v - 1));
    if (next === "like") setLikes((v) => v + 1);
    if (next === "dislike") setDislikes((v) => v + 1);
    setVote(next);
  };

  const handleBookmark = async () => {
    if (!isAuthenticated) {
      requireAuthRedirect();
      return;
    }
    const next = !bookmarked;
    setBusy("bookmark");
    const res = await apiRequest<{ ok: boolean }>("/api/bookmarks", {
      method: "PUT",
      body: { targetType, targetId, enabled: next },
    });
    setBusy(null);
    if (!res.ok) {
      push({ tone: "danger", title: "收藏失败", description: res.message });
      return;
    }
    setBookmarked(next);
    push({ tone: "success", title: next ? "已加入私人收藏" : "已取消收藏" });
  };

  const handleConfirmTip = async () => {
    setBusy("tip");
    const res = await apiRequest<{ id: string; version: number; status: string }>(
      "/api/awards",
      {
        method: "POST",
        body: { targetType, targetId },
        idempotencyKey: makeIdempotencyKey("tip"),
      },
    );
    setBusy(null);
    setTipDialogOpen(false);
    if (!res.ok) {
      push({ tone: "danger", title: "打赏未完成", description: res.message });
      return;
    }
    setTipped(true);
    setAwards((v) => v + 1);
    push({ tone: "success", title: "已打赏 1 点积分", description: "感谢对优质内容的鼓励。" });
  };

  const handleSubmitReport = async () => {
    setBusy("report");
    const res = await apiRequest<{ caseId: string; duplicate?: boolean }>("/api/reports", {
      method: "POST",
      body: {
        targetType,
        targetId,
        reason: reportReason,
        ...(reportDetail.trim() ? { detail: reportDetail.trim() } : {}),
      },
    });
    setBusy(null);
    if (!res.ok) {
      push({ tone: "danger", title: "举报提交失败", description: res.message });
      return;
    }
    setReportDialogOpen(false);
    setReportDetail("");
    push({
      tone: "success",
      title: res.data.duplicate ? "你已举报过该内容" : "举报已提交",
      description: res.data.duplicate
        ? "我们会继续跟进既有案件。"
        : "感谢协助维护社区氛围，版主或管理员将尽快复核。",
    });
  };

  const btnCls = cn(
    "of-press inline-flex items-center gap-1 rounded-[6px] border text-[13px] cursor-pointer",
    compact
      ? "min-h-[40px] px-2.5 py-1.5 sm:min-h-[34px] sm:px-2 sm:py-1"
      : "min-h-[40px] px-3 py-1.5 sm:min-h-[38px] sm:px-2.5",
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="内容互动操作">
        <button
          type="button"
          disabled={busy === "vote" || isSelf}
          aria-pressed={vote === "like"}
          aria-label={isSelf ? "不能给自己点赞" : vote === "like" ? `取消点赞，当前 ${likes}` : `点赞，当前 ${likes}`}
          title={isSelf ? "不能给自己点赞" : vote === "like" ? "取消点赞" : "点赞"}
          onClick={() => handleVote("like")}
          className={cn(
            btnCls,
            vote === "like"
              ? "border-[var(--op-border)] bg-[var(--op-bg)] font-medium text-[var(--op-text)]"
              : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
            isSelf && "opacity-60 cursor-not-allowed",
          )}
        >
          <ThumbsUp className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
          <span className="of-num">{likes}</span>
        </button>

        <button
          type="button"
          disabled={busy === "vote" || isSelf}
          aria-pressed={vote === "dislike"}
          aria-label={isSelf ? "不能给自己反对" : vote === "dislike" ? "取消反对" : "反对"}
          title={isSelf ? "不能给自己反对" : vote === "dislike" ? "取消反对" : "反对"}
          onClick={() => handleVote("dislike")}
          className={cn(
            btnCls,
            vote === "dislike"
              ? "border-[var(--danger-border)] bg-[var(--danger-soft)] font-medium text-[var(--danger)]"
              : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
            isSelf && "opacity-60 cursor-not-allowed",
          )}
        >
          <ThumbsDown className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
          {dislikes > 0 ? <span className="of-num">{dislikes}</span> : null}
        </button>

        <button
          type="button"
          disabled={busy === "bookmark"}
          aria-pressed={bookmarked}
          onClick={handleBookmark}
          className={cn(
            btnCls,
            bookmarked
              ? "border-[var(--warn-border)] bg-[var(--warn-bg)] font-medium text-[var(--warn-text)]"
              : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
          )}
        >
          <Bookmark className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
          <span>{bookmarked ? "已收藏" : "收藏"}</span>
        </button>

        {!isSelf ? (
          <button
            type="button"
            disabled={busy === "tip" || tipped}
            onClick={() => {
              if (!isAuthenticated) {
                requireAuthRedirect();
                return;
              }
              setTipDialogOpen(true);
            }}
            className={cn(
              btnCls,
              tipped
                ? "border-[var(--mod-border)] bg-[var(--mod-bg)] font-medium text-[var(--mod-text)] cursor-default"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
            )}
          >
            <Coins className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span className="of-num">
              {tipped ? `已打赏${awards > 0 ? ` · ${awards}` : ""}` : `打赏${awards > 0 ? ` ${awards}` : ""}`}
            </span>
          </button>
        ) : awards > 0 ? (
          <span className="of-num inline-flex items-center gap-1 px-2 text-[12px] text-[var(--muted)]">
            <Coins className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span>收到 {awards} 次打赏</span>
          </span>
        ) : null}

        {!isSelf ? (
          <button
            type="button"
            disabled={busy === "report"}
            onClick={() => {
              if (!isAuthenticated) {
                requireAuthRedirect();
                return;
              }
              setReportDialogOpen(true);
            }}
            className={cn(
              btnCls,
              "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
            )}
            title="举报违规内容"
          >
            <Flag className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span>举报</span>
          </button>
        ) : null}
      </div>

      <Dialog
        open={tipDialogOpen}
        onOpenChange={setTipDialogOpen}
        title="确认打赏 1 点积分"
        description="将以你本人账号向该内容作者转出 1 点不可撤回的积分。每人每条内容限一次，每日最多 5 点。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setTipDialogOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={busy === "tip"} onClick={handleConfirmTip}>
              确认打赏 1 点
            </Button>
          </>
        }
      >
        <p className="m-0 text-[14px] leading-6 text-[var(--muted)]">
          新注册观察期账号暂不支持打赏；积分不足时不会扣减或透支。
        </p>
      </Dialog>

      <Dialog
        open={reportDialogOpen}
        onOpenChange={setReportDialogOpen}
        title={targetType === "topic" ? "举报主题" : "举报回复"}
        description="请选择最符合的情况并可选补充说明，举报记录仅治理团队可见。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setReportDialogOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={busy === "report"} onClick={() => void handleSubmitReport()}>
              提交举报
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="举报原因" required id={`report-reason-${targetType}-${targetId}`}>
            {(controlProps) => (
              <Select
                {...controlProps}
                value={reportReason}
                onChange={(e) =>
                  setReportReason(
                    e.target.value as
                      | "spam"
                      | "harassment"
                      | "sensitive"
                      | "copyright"
                      | "off_topic"
                      | "cheating"
                      | "other",
                  )
                }
              >
                <option value="spam">垃圾广告 / 灌水</option>
                <option value="harassment">人身攻击 / 骚扰</option>
                <option value="sensitive">违法或敏感信息</option>
                <option value="copyright">抄袭 / 侵权</option>
                <option value="off_topic">严重偏题</option>
                <option value="cheating">抽奖作弊 / 刷票</option>
                <option value="other">其他原因</option>
              </Select>
            )}
          </Field>
          <Field label="补充说明（可选）" id={`report-detail-${targetType}-${targetId}`}>
            {(controlProps) => (
              <Textarea
                {...controlProps}
                rows={3}
                maxLength={500}
                value={reportDetail}
                onChange={(e) => setReportDetail(e.target.value)}
                placeholder="可填写具体问题位置或线索…"
              />
            )}
          </Field>
        </div>
      </Dialog>
    </>
  );
}

/**
 * 问答帖采纳/撤销回答操作按钮（楼主免理由，版主须填写原因并写明操作身份与范围）。
 */
export function AcceptAnswerButton({
  topicId,
  topicVersion,
  commentId,
  isAccepted,
  isOp,
}: {
  topicId: string;
  topicVersion: number;
  commentId: string;
  isAccepted: boolean;
  isOp: boolean;
}) {
  const router = useRouter();
  const { push } = useToast();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const submit = async () => {
    setBusy(true);
    const body = isAccepted
      ? isOp
        ? {}
        : { reason: reason.trim() }
      : isOp
        ? { commentId }
        : { commentId, reason: reason.trim() };

    const res = await apiRequest<{ id: string; version: number; status: string }>(
      `/api/topics/${encodeURIComponent(topicId)}/accept`,
      {
        method: "POST",
        body,
        idempotencyKey: makeIdempotencyKey("accept"),
        ifMatchVersion: topicVersion,
      },
    );
    setBusy(false);
    setOpen(false);
    if (!res.ok) {
      push({ tone: "danger", title: "操作失败", description: res.message });
      return;
    }
    push({
      tone: "success",
      title: isAccepted ? "已撤销采纳" : "已设为采纳回答",
    });
    router.refresh();
  };

  if (isOp) {
    return (
      <Button
        type="button"
        variant={isAccepted ? "secondary" : "ghost"}
        size="sm"
        loading={busy}
        onClick={submit}
        className="border border-[var(--border)]"
      >
        <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
        <span>{isAccepted ? "取消采纳" : "采纳回答"}</span>
      </Button>
    );
  }

  return (
    <>
      <Button
        type="button"
        variant={isAccepted ? "secondary" : "ghost"}
        size="sm"
        onClick={() => setOpen(true)}
        className="border border-[var(--mod-border)] text-[var(--mod-text)]"
      >
        <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
        <span>{isAccepted ? "版主撤销采纳" : "版主采纳"}</span>
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={isAccepted ? "以版主身份撤销采纳" : "以版主身份采纳此回答"}
        description="作用范围：本问答主题。此操作将记入治理审计，并联动更新回答者信誉分。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={reason.trim().length < 5}
              onClick={submit}
            >
              确认执行
            </Button>
          </>
        }
      >
        <Field label="操作原因（必填，至少 5 字）" required id={`accept-reason-${commentId}`}>
          {(controlProps) => (
            <Textarea
              {...controlProps}
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="请说明采纳或撤销该回答的具体依据…"
            />
          )}
        </Field>
      </Dialog>
    </>
  );
}
