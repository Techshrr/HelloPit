"use client";

import * as React from "react";
import {
  AlertTriangle,
  Bold,
  Check,
  CheckSquare,
  Code,
  Columns2,
  Copy,
  Eye,
  FileCode2,
  Footprints,
  GitBranch,
  Heading2,
  HelpCircle,
  ImagePlus,
  Indent,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  PenLine,
  Quote,
  RefreshCw,
  Send,
  Sigma,
  Strikethrough,
  Table2,
  Workflow,
  X,
} from "lucide-react";
import type { TopicWorkDraftPartial } from "@/contracts/works";
import {
  apiRequest,
  clearCsrfCache,
  getCsrfToken,
  makeIdempotencyKey,
} from "@/ui/forum/api-client";
import { Button, Dialog, Popover, Textarea, useToast } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
import { buildSafeFence, LanguagePicker } from "./LanguagePicker";
import { MarkdownHelpDialog } from "./MarkdownHelpDialog";

export type EditorMode = "write" | "preview" | "split" | "focus";

export interface DraftSnapshotValue {
  title?: string;
  body: string;
  categoryId?: string;
  tagIds?: string[];
  assetIds?: string[];
  aiAssisted: boolean;
}

export interface MarkdownEditorProps {
  /** 草稿隔离场景键（如 new-topic / edit-topic:42 / reply:42） */
  draftContext: string;
  initialBody?: string;
  initialAiAssisted?: boolean;
  initialAssetIds?: string[];
  initialDraftId?: string;
  initialDraftVersion?: number;
  /** 可选同步进草稿的标题/分类/标签 */
  draftTitle?: string;
  draftCategoryId?: string;
  draftTagIds?: string[];
  /** 可选扩展草稿载荷（发帖模式与作品草稿配置） */
  extraDraftPayload?: {
    publishMode?: "discussion" | "work";
    workDraft?: TopicWorkDraftPartial | null;
  };
  minLength?: number;
  maxLength?: number;
  placeholder?: string;
  uploadPurpose?: "topic" | "comment";
  maxImages?: number;
  submitLabel?: string;
  submitting?: boolean;
  enableAutosave?: boolean;
  /** 紧凑模式（用于回复框），默认精简工具栏并支持一键展开完整工具栏 */
  compact?: boolean;
  /** 传给 /api/preview 的锚点作用域前缀（防同名标题与脚注碰撞） */
  scopePrefix?: string;
  /** 默认桌面编辑模式 */
  defaultMode?: EditorMode;
  /** 外部插入请求（例如代码行引用到回复框） */
  insertRequest?: { seq: number; text: string } | null;
  onClearInsertRequest?: () => void;
  onChangeBody?: (body: string) => void;
  onChangeAiAssisted?: (ai: boolean) => void;
  onChangeAssetIds?: (ids: string[]) => void;
  onSubmit: (payload: {
    body: string;
    aiAssisted: boolean;
    assetIds: string[];
    draftId?: string;
    draftVersion: number;
  }) => Promise<void>;
  errorText?: string | null;
}

type SaveState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "saved"; timeLabel: string; version: number }
  | { status: "error"; message: string };

interface ConflictState {
  localBody: string;
  remoteBody: string;
  remoteVersion: number;
}

function nowClock(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function deriveScopePrefix(draftContext: string): string {
  const cleaned = draftContext
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return cleaned || "p";
}

function isImeEvent(event: React.KeyboardEvent<HTMLTextAreaElement>, composingFlag: boolean): boolean {
  return composingFlag || event.nativeEvent.isComposing || event.keyCode === 229;
}

/**
 * 发起支持 AbortSignal 的服务端预览请求（严格不写外链/索引/通知）。
 */
async function fetchPreviewHtml(params: {
  body: string;
  scopePrefix: string;
  signal: AbortSignal;
  csrfRetried?: boolean;
}): Promise<
  | { ok: true; html: string }
  | { ok: false; aborted: true }
  | { ok: false; aborted: false; message: string }
> {
  const { body, scopePrefix, signal, csrfRetried = false } = params;
  let csrf: string;
  try {
    csrf = await getCsrfToken(csrfRetried);
  } catch (err) {
    if (signal.aborted) return { ok: false, aborted: true };
    return {
      ok: false,
      aborted: false,
      message: err instanceof Error ? err.message : "无法获取安全校验令牌",
    };
  }
  if (signal.aborted) return { ok: false, aborted: true };

  let res: Response;
  try {
    res = await fetch("/api/preview", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrf,
        "Idempotency-Key": makeIdempotencyKey("prev"),
      },
      credentials: "same-origin",
      cache: "no-store",
      signal,
      body: JSON.stringify({ body, scopePrefix }),
    });
  } catch (err) {
    if (signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      return { ok: false, aborted: true };
    }
    return { ok: false, aborted: false, message: "预览请求网络失败，请稍后重试" };
  }

  if (signal.aborted) return { ok: false, aborted: true };

  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (res.ok && payload && typeof payload === "object" && "ok" in payload) {
    const okPayload = payload as { ok: boolean; data?: { html?: string } };
    if (okPayload.ok && typeof okPayload.data?.html === "string") {
      return { ok: true, html: okPayload.data.html };
    }
  }

  const errObj =
    payload && typeof payload === "object" && "error" in payload
      ? (payload as { error?: { code?: string; message?: string } }).error
      : undefined;

  if (errObj?.code === "CSRF_INVALID" && !csrfRetried) {
    clearCsrfCache();
    return fetchPreviewHtml({ body, scopePrefix, signal, csrfRetried: true });
  }

  return {
    ok: false,
    aborted: false,
    message: errObj?.message ?? `预览更新失败（HTTP ${res.status}）`,
  };
}

/**
 * 论坛通用 Markdown 编辑器（RC.4.2 R5 完整版）：
 * - 默认 Markdown 源码；桌面支持编辑 / 预览 / 分栏 / 专注四模式；手机双页签保留选区与滚动
 * - 完整工具栏 + 可搜索 LanguagePicker（记住最近使用、防反引号冲突）+ MarkdownHelpDialog
 * - 选区插入保留一步撤销（优先 execCommand('insertText')，回退 setRangeText）
 * - Ctrl/⌘+K 编辑器内插链接并 stopPropagation() 避让全局命令面板
 * - 代码缩进模式（Tab 插入缩进、Shift+Tab 反缩进、Esc 退出）与严格 IME 保护
 * - 粘贴图片上传与多行代码缩进保留
 * - 单调递增 previewSeqRef + AbortController 防预览时序倒退（D12）
 * - 正文提交不做 trim()，按 [...body].length 计数，超限保留输入并清晰报错
 */
export function MarkdownEditor({
  draftContext,
  initialBody = "",
  initialAiAssisted = false,
  initialAssetIds = [],
  initialDraftId,
  initialDraftVersion = 0,
  draftTitle,
  draftCategoryId,
  draftTagIds,
  extraDraftPayload,
  minLength = 1,
  maxLength = 50_000,
  placeholder = "支持 Markdown 排版、代码块、数学公式、Mermaid 图表与图片粘贴上传…",
  uploadPurpose = "comment",
  maxImages = 4,
  submitLabel = "发布",
  submitting = false,
  enableAutosave = true,
  compact = false,
  scopePrefix,
  defaultMode = "split",
  insertRequest,
  onClearInsertRequest,
  onChangeBody,
  onChangeAiAssisted,
  onChangeAssetIds,
  onSubmit,
  errorText,
}: MarkdownEditorProps) {
  const { push } = useToast();
  const [body, setBody] = React.useState(initialBody);
  const [aiAssisted, setAiAssisted] = React.useState(initialAiAssisted);
  const [assetIds, setAssetIds] = React.useState<string[]>(initialAssetIds);
  const [draftId, setDraftId] = React.useState<string | undefined>(initialDraftId);
  const [draftVersion, setDraftVersion] = React.useState<number>(initialDraftVersion);

  const [mode, setMode] = React.useState<EditorMode>(defaultMode);
  const [mobileTab, setMobileTab] = React.useState<"write" | "preview">("write");
  const [toolbarExpanded, setToolbarExpanded] = React.useState(!compact);
  const [indentMode, setIndentMode] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [langPickerOpen, setLangPickerOpen] = React.useState(false);
  const [helpOpen, setHelpOpen] = React.useState(false);

  const [previewState, setPreviewState] = React.useState<{
    context: string;
    html: string;
    error: string | null;
    loading: boolean;
  }>({ context: draftContext, html: "", error: null, loading: false });
  const [uploading, setUploading] = React.useState(false);
  const [saveState, setSaveState] = React.useState<SaveState>({ status: "idle" });
  const [conflict, setConflict] = React.useState<ConflictState | null>(null);
  const [dirty, setDirty] = React.useState(false);

  const isComposingRef = React.useRef(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const autosaveTimerRef = React.useRef<number | null>(null);
  const previewTimerRef = React.useRef<number | null>(null);
  const previewSeqRef = React.useRef(0);
  const previewAbortRef = React.useRef<AbortController | null>(null);
  const lastSavedJsonRef = React.useRef<string>("");
  const extraDraftPayloadJson = React.useMemo(
    () => (extraDraftPayload ? JSON.stringify(extraDraftPayload) : ""),
    [extraDraftPayload],
  );
  const initialExtraDraftJsonRef = React.useRef<string>(extraDraftPayloadJson);
  const savedSelectionRef = React.useRef<{ start: number; end: number; scrollTop: number } | null>(
    null,
  );
  const lastHandledInsertSeqRef = React.useRef<number>(0);

  const effectiveScopePrefix = scopePrefix ?? deriveScopePrefix(draftContext);

  // 严格按码点计数（不做 trim），与服务端 Zod 校验规则一致；最短长度按去除首尾空白后的非空白内容判定
  const charCount = [...body].length;
  const nonEmptyCharCount = [...body.trim()].length;
  const tooShort = nonEmptyCharCount < minLength;
  const tooLong = charCount > maxLength;

  const abortPendingPreview = React.useCallback(() => {
    previewSeqRef.current += 1;
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (previewAbortRef.current) {
      previewAbortRef.current.abort();
      previewAbortRef.current = null;
    }
  }, []);

  // 离开前提示未保存改动
  React.useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  // 卸载时中止未完成的预览与自动保存定时器
  React.useEffect(() => {
    return () => {
      abortPendingPreview();
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
      }
    };
  }, [abortPendingPreview]);

  const previewIsStale = previewState.context !== draftContext || !body.trim();
  const previewHtml = previewIsStale ? "" : previewState.html;
  const previewError = previewIsStale ? null : previewState.error;
  const previewLoading = previewIsStale ? false : previewState.loading;

  // 切换 draftContext 时仅中止旧请求与递增序列，空预览态通过 context 派生（零 effect 级联 render）
  React.useEffect(() => {
    abortPendingPreview();
  }, [draftContext, abortPendingPreview]);

  // 服务端预览（D12：单调递增 seq + AbortController 防时序倒退）
  const refreshPreview = React.useCallback(
    async (text: string) => {
      abortPendingPreview();
      if (!text.trim()) {
        setPreviewState({ context: draftContext, html: "", error: null, loading: false });
        return;
      }

      const seq = previewSeqRef.current;
      const controller = new AbortController();
      previewAbortRef.current = controller;
      setPreviewState((prev) => ({
        context: draftContext,
        html: prev.context === draftContext ? prev.html : "",
        error: null,
        loading: true,
      }));

      const res = await fetchPreviewHtml({
        body: text,
        scopePrefix: effectiveScopePrefix,
        signal: controller.signal,
      });

      if (seq !== previewSeqRef.current || controller.signal.aborted) {
        return;
      }
      previewAbortRef.current = null;

      if (!res.ok) {
        if (!res.aborted) {
          // 失败时再次推进 seq，防止任何残余慢请求回填
          previewSeqRef.current += 1;
          setPreviewState((prev) => ({
            context: draftContext,
            html: prev.context === draftContext ? prev.html : "",
            error: res.message,
            loading: false,
          }));
        } else {
          setPreviewState((prev) => ({
            context: draftContext,
            html: prev.context === draftContext ? prev.html : "",
            error: prev.context === draftContext ? prev.error : null,
            loading: false,
          }));
        }
        return;
      }

      setPreviewState({
        context: draftContext,
        html: res.html,
        error: null,
        loading: false,
      });
    },
    [abortPendingPreview, draftContext, effectiveScopePrefix],
  );

  // 输入变更即中止旧预览并防抖调度新预览；空内容直接派生清空
  React.useEffect(() => {
    abortPendingPreview();
    if (!body.trim()) {
      return;
    }
    if (mode === "write" && mobileTab === "write") {
      // 仅在编辑态（未显示预览）时延迟后台刷新以免浪费带宽，切到预览时会主动触发
      return;
    }
    previewTimerRef.current = window.setTimeout(() => {
      void refreshPreview(body);
    }, 420);
    return () => {
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
    };
  }, [body, mode, mobileTab, abortPendingPreview, refreshPreview]);

  // 专注模式下按 Esc 退出（子弹窗打开或缩进模式激活时优先退出子层）
  React.useEffect(() => {
    if (mode !== "focus") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (langPickerOpen || helpOpen || moreOpen || conflict) return;
      if (indentMode) return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      setMode("split");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [mode, langPickerOpen, helpOpen, moreOpen, conflict, indentMode]);

  // 自动保存草稿（停止输入 2 秒；保留原始缩进与空白）
  const saveDraftNow = React.useCallback(
    async (overrideVersion?: number) => {
      if (!enableAutosave) return;
      const versionToUse = overrideVersion ?? draftVersion;
      const snapshotPayload = {
        content: {
          ...(draftTitle !== undefined ? { title: draftTitle.slice(0, 160) } : {}),
          body,
          ...(draftCategoryId ? { categoryId: draftCategoryId } : {}),
          ...(draftTagIds && draftTagIds.length > 0 ? { tagIds: draftTagIds.slice(0, 3) } : {}),
          ...(assetIds.length > 0 ? { assetIds } : {}),
          aiAssisted,
          ...(extraDraftPayload?.publishMode !== undefined
            ? { publishMode: extraDraftPayload.publishMode }
            : {}),
          ...(extraDraftPayload?.workDraft !== undefined
            ? { workDraft: extraDraftPayload.workDraft }
            : {}),
          baseVersion: versionToUse,
        },
      };

      const encoded = JSON.stringify(snapshotPayload);
      if (overrideVersion === undefined && encoded === lastSavedJsonRef.current) return;
      const hasWorkDraftContent =
        extraDraftPayload?.publishMode === "work" || Boolean(extraDraftPayload?.workDraft);
      const isModeSwitchOnExistingDraft =
        versionToUse > 0 && extraDraftPayload?.publishMode !== undefined;
      if (
        body.length === 0 &&
        !(draftTitle && draftTitle.trim()) &&
        !hasWorkDraftContent &&
        !isModeSwitchOnExistingDraft
      ) {
        return;
      }

      setSaveState({ status: "saving" });
      const res = await apiRequest<{ id: string; version: number; status: string }>(
        `/api/drafts/${encodeURIComponent(draftContext)}`,
        {
          method: "PUT",
          body: snapshotPayload,
        },
      );

      if (!res.ok) {
        if (res.status === 409 && res.code === "VERSION_CONFLICT") {
          const details = res.details ?? {};
          const remoteVersion = Number(details.currentVersion ?? versionToUse + 1);
          let remoteBody = "（另一窗口已更新草稿内容，请刷新对比）";
          if (typeof details.serverContent === "string") {
            try {
              const parsed = JSON.parse(details.serverContent) as { body?: unknown };
              remoteBody = typeof parsed.body === "string" ? parsed.body : details.serverContent;
            } catch {
              remoteBody = details.serverContent;
            }
          } else if (typeof details.currentBody === "string") {
            remoteBody = details.currentBody;
          }
          setConflict({
            localBody: body,
            remoteBody,
            remoteVersion,
          });
          setSaveState({ status: "error", message: "草稿存在版本冲突，请先对比" });
          return;
        }
        setSaveState({ status: "error", message: res.message || "保存失败" });
        return;
      }

      lastSavedJsonRef.current = encoded;
      if (res.data.id) setDraftId(res.data.id);
      setDraftVersion(res.data.version);
      setDirty(false);
      setSaveState({
        status: "saved",
        timeLabel: nowClock(),
        version: res.data.version,
      });
    },
    [
      aiAssisted,
      assetIds,
      body,
      draftCategoryId,
      draftContext,
      draftTagIds,
      draftTitle,
      draftVersion,
      enableAutosave,
      extraDraftPayload,
    ],
  );

  React.useEffect(() => {
    if (!enableAutosave || submitting) return;
    const extraChanged = extraDraftPayloadJson !== initialExtraDraftJsonRef.current;
    if (!dirty && !extraChanged) return;
    if (autosaveTimerRef.current !== null) window.clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = window.setTimeout(() => {
      void saveDraftNow();
    }, 2000);
    return () => {
      if (autosaveTimerRef.current !== null) window.clearTimeout(autosaveTimerRef.current);
    };
  }, [
    body,
    aiAssisted,
    assetIds,
    draftTitle,
    draftCategoryId,
    draftTagIds,
    extraDraftPayloadJson,
    dirty,
    submitting,
    enableAutosave,
    saveDraftNow,
  ]);

  const applyBodyChange = React.useCallback(
    (nextBody: string) => {
      abortPendingPreview();
      setBody(nextBody);
      setDirty(true);
      onChangeBody?.(nextBody);
      if (!nextBody.trim()) {
        setPreviewState({ context: draftContext, html: "", error: null, loading: false });
      }
    },
    [abortPendingPreview, draftContext, onChangeBody],
  );

  /**
   * 选区插入文本并尽量保留一步撤销能力：
   * 优先走 execCommand('insertText')，不支持时安全回退 setRangeText。
   */
  const replaceSelectionPreservingUndo = React.useCallback(
    (text: string, selectStartOffset?: number, selectEndOffset?: number) => {
      const el = textareaRef.current;
      if (!el) {
        const nextBody = `${body}${text}`;
        applyBodyChange(nextBody);
        return;
      }

      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      const prevScrollTop = el.scrollTop;
      el.focus();
      el.setSelectionRange(start, end);

      let insertedViaExec = false;
      try {
        if (typeof document.execCommand === "function") {
          insertedViaExec = document.execCommand("insertText", false, text);
        }
      } catch {
        insertedViaExec = false;
      }

      let nextBody: string;
      if (insertedViaExec) {
        nextBody = el.value;
      } else {
        try {
          el.setRangeText(text, start, end, "end");
          nextBody = el.value;
        } catch {
          nextBody = `${el.value.slice(0, start)}${text}${el.value.slice(end)}`;
        }
      }

      applyBodyChange(nextBody);
      const selStart = selectStartOffset !== undefined ? start + selectStartOffset : start + text.length;
      const selEnd = selectEndOffset !== undefined ? start + selectEndOffset : selStart;
      window.requestAnimationFrame(() => {
        el.focus();
        el.scrollTop = prevScrollTop;
        try {
          el.setSelectionRange(selStart, selEnd);
        } catch {
          // ignore
        }
      });
    },
    [body, applyBodyChange],
  );

  // 响应外部插入请求（例如代码行引用到回复框）
  React.useEffect(() => {
    if (!insertRequest || insertRequest.seq === lastHandledInsertSeqRef.current) return;
    lastHandledInsertSeqRef.current = insertRequest.seq;
    const prefix = body.length > 0 && !body.endsWith("\n") ? "\n\n" : body.length > 0 ? "\n" : "";
    const next = `${prefix}${insertRequest.text}\n`;
    const el = textareaRef.current;
    if (el && document.activeElement === el) {
      replaceSelectionPreservingUndo(next);
    } else {
      const merged = `${body}${next}`;
      applyBodyChange(merged);
      window.requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          const pos = merged.length;
          textareaRef.current.setSelectionRange(pos, pos);
        }
      });
    }
    onClearInsertRequest?.();
  }, [insertRequest, body, applyBodyChange, replaceSelectionPreservingUndo, onClearInsertRequest]);

  const insertFormat = React.useCallback(
    (prefix: string, suffix = "", placeholderText = "") => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? body.length;
      const end = el?.selectionEnd ?? body.length;
      const selected = body.slice(start, end);
      const inner = selected || placeholderText;
      const full = `${prefix}${inner}${suffix}`;
      replaceSelectionPreservingUndo(full, prefix.length, prefix.length + inner.length);
    },
    [body, replaceSelectionPreservingUndo],
  );

  const insertLink = React.useCallback(() => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    const selected = body.slice(start, end);
    const label = selected || "链接说明";
    const urlPlaceholder = "https://example.com";
    const full = `[${label}](${urlPlaceholder})`;
    const urlStart = label.length + 3;
    replaceSelectionPreservingUndo(full, urlStart, urlStart + urlPlaceholder.length);
  }, [body, replaceSelectionPreservingUndo]);

  const insertCodeBlockWithLang = React.useCallback(
    (langId: string) => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? body.length;
      const end = el?.selectionEnd ?? body.length;
      const selected = body.slice(start, end);
      const inner = selected || (langId === "mermaid" ? "flowchart LR\n  A[开始] --> B[完成]" : "在此输入或粘贴代码");
      const fence = buildSafeFence(inner);
      const langTag = langId === "plaintext" ? "" : langId;
      const leadingNl = start > 0 && body[start - 1] !== "\n" ? "\n" : "";
      const trailingNl = end < body.length && body[end] !== "\n" ? "\n" : "";
      const prefix = `${leadingNl}${fence}${langTag}\n`;
      const suffix = `\n${fence}${trailingNl}`;
      replaceSelectionPreservingUndo(
        `${prefix}${inner}${suffix}`,
        prefix.length,
        prefix.length + inner.length,
      );
    },
    [body, replaceSelectionPreservingUndo],
  );

  const uploadImageFile = React.useCallback(
    async (file: File) => {
      if (assetIds.length >= maxImages) {
        push({ tone: "danger", title: `最多上传 ${maxImages} 张图片` });
        return;
      }
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        push({ tone: "danger", title: "仅支持 JPG / PNG / WebP 图片格式" });
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        push({ tone: "danger", title: "单张图片不能超过 5 MB" });
        return;
      }

      const formData = new FormData();
      formData.append("file", file);
      formData.append("purpose", uploadPurpose);

      setUploading(true);
      const res = await apiRequest<{ id: string; url: string }>("/api/uploads", {
        method: "POST",
        formData,
        idempotencyKey: makeIdempotencyKey("img"),
      });
      setUploading(false);

      if (!res.ok) {
        push({ tone: "danger", title: "图片上传失败", description: res.message });
        return;
      }

      const nextIds = [...assetIds, res.data.id];
      setAssetIds(nextIds);
      onChangeAssetIds?.(nextIds);

      const snippet = `\n![图片](${res.data.url})\n`;
      replaceSelectionPreservingUndo(snippet);
      push({ tone: "success", title: "图片已上传并插入正文" });
    },
    [assetIds, maxImages, onChangeAssetIds, push, replaceSelectionPreservingUndo, uploadPurpose],
  );

  const handleUploadFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await uploadImageFile(file);
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          event.preventDefault();
          void uploadImageFile(file);
          return;
        }
      }
    }
    // 普通文本与多行代码走浏览器原生粘贴，完整保留原始缩进、Tab 与空白
  };

  const triggerSubmit = async () => {
    if (submitting || tooShort || tooLong) return;
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    await onSubmit({
      body,
      aiAssisted,
      assetIds,
      ...(draftId ? { draftId } : {}),
      draftVersion,
    });
    setDirty(false);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 严格保护中文输入法组合态：绝不误触发快捷提交、链接插入、缩进或 Esc 退出
    if (isImeEvent(event, isComposingRef.current)) {
      return;
    }

    // 编辑器内 Ctrl/⌘+K 插入链接，stopPropagation 阻止全局 CommandPalette 抢键
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      event.stopPropagation();
      insertLink();
      return;
    }

    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void triggerSubmit();
      return;
    }

    if (indentMode && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setIndentMode(false);
      push({ tone: "info", title: "已退出代码缩进模式，恢复 Tab 焦点切换" });
      return;
    }

    if (indentMode && event.key === "Tab") {
      event.preventDefault();
      const el = event.currentTarget;
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? 0;
      if (event.shiftKey) {
        // 反向缩进：移除行首最多两个空格或一个 Tab
        const lineStart = el.value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
        const lineText = el.value.slice(lineStart, end);
        if (start === end) {
          const singleLineEnd = el.value.indexOf("\n", lineStart);
          const actualEnd = singleLineEnd === -1 ? el.value.length : singleLineEnd;
          const currentLine = el.value.slice(lineStart, actualEnd);
          const removeCount = currentLine.startsWith("  ")
            ? 2
            : currentLine.startsWith("\t") || currentLine.startsWith(" ")
              ? 1
              : 0;
          if (removeCount > 0) {
            el.setSelectionRange(lineStart, lineStart + removeCount);
            replaceSelectionPreservingUndo("");
            window.requestAnimationFrame(() => {
              const nextPos = Math.max(lineStart, start - removeCount);
              el.setSelectionRange(nextPos, nextPos);
            });
          }
        } else {
          const unindented = lineText.replace(/(^|\n)(?:  |\t| )/g, "$1");
          el.setSelectionRange(lineStart, end);
          replaceSelectionPreservingUndo(unindented, 0, unindented.length);
        }
      } else if (start === end) {
        replaceSelectionPreservingUndo("  ");
      } else {
        const lineStart = el.value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
        const block = el.value.slice(lineStart, end);
        const indented = block.replace(/(^|\n)/g, "$1  ");
        el.setSelectionRange(lineStart, end);
        replaceSelectionPreservingUndo(indented, 0, indented.length);
      }
    }
  };

  // 手机切换编辑/预览页签时保存并恢复选区与滚动位置
  const switchMobileTab = (next: "write" | "preview") => {
    if (next === mobileTab) return;
    if (mobileTab === "write" && textareaRef.current) {
      savedSelectionRef.current = {
        start: textareaRef.current.selectionStart ?? 0,
        end: textareaRef.current.selectionEnd ?? 0,
        scrollTop: textareaRef.current.scrollTop,
      };
    }
    setMobileTab(next);
    if (next === "preview") {
      void refreshPreview(body);
    } else {
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        const saved = savedSelectionRef.current;
        if (el && saved) {
          el.scrollTop = saved.scrollTop;
          try {
            el.setSelectionRange(saved.start, saved.end);
          } catch {
            // ignore
          }
        }
      });
    }
  };

  const switchDesktopMode = (next: EditorMode) => {
    setMode(next);
    if (next === "preview" || next === "split") {
      void refreshPreview(body);
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      push({ tone: "success", title: `已复制${label}` });
    } catch {
      push({ tone: "info", title: "请手动选中文本复制" });
    }
  };

  const showWritePane = mode !== "preview";
  const showPreviewPane = mode === "preview" || mode === "split";

  const handleMoreAction = (key: string) => {
    setMoreOpen(false);
    switch (key) {
      case "strike":
        insertFormat("~~", "~~", "删除内容");
        break;
      case "task":
        insertFormat("\n- [ ] ", "\n", "待办事项");
        break;
      case "table":
        replaceSelectionPreservingUndo(
          "\n| 列一 | 列二 | 列三 |\n| :--- | :---: | ---: |\n| 内容 | 内容 | 内容 |\n",
        );
        break;
      case "math-inline":
        insertFormat("$", "$", "E = mc^2");
        break;
      case "math-block":
        insertFormat("\n$$\n", "\n$$\n", "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}");
        break;
      case "mermaid-flow":
        replaceSelectionPreservingUndo(
          "\n```mermaid\nflowchart LR\n  A[请求进入] --> B{校验权限}\n  B -->|通过| C[处理业务]\n  B -->|拒绝| D[返回 403]\n```\n",
        );
        break;
      case "mermaid-seq":
        replaceSelectionPreservingUndo(
          "\n```mermaid\nsequenceDiagram\n  participant U as 成员\n  participant S as 服务端\n  U->>S: 提交请求\n  S-->>U: 返回结果\n```\n",
        );
        break;
      case "footnote":
        insertFormat("[^1]", "\n\n[^1]: ", "脚注说明");
        break;
      default:
        break;
    }
  };

  const toolBtnCls =
    "of-press of-hover-surface inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer sm:h-7 sm:w-7";

  const editorContent = (
    <div
      className={cn(
        "space-y-3",
        mode === "focus" &&
          "mx-auto flex h-full w-full max-w-[960px] flex-col rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6 shadow-lg",
      )}
    >
      {mode === "focus" ? (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
          <span className="text-[15px] font-semibold text-[var(--text)]">专注写作模式</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setMode("split")}
          >
            <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span>退出专注（Esc）</span>
          </Button>
        </div>
      ) : null}

      {/* 顶部模式切换 + 格式工具栏 + 草稿保存状态 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* 手机双页签 */}
        <div className="inline-flex rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-0.5 md:hidden">
          <button
            type="button"
            onClick={() => switchMobileTab("write")}
            aria-pressed={mobileTab === "write"}
            className={cn(
              "min-h-[36px] rounded-[5px] px-3.5 py-1 text-[13px] cursor-pointer",
              mobileTab === "write"
                ? "bg-[var(--surface)] font-semibold text-[var(--text)]"
                : "text-[var(--muted)]",
            )}
          >
            编辑
          </button>
          <button
            type="button"
            onClick={() => switchMobileTab("preview")}
            aria-pressed={mobileTab === "preview"}
            className={cn(
              "min-h-[36px] rounded-[5px] px-3.5 py-1 text-[13px] cursor-pointer",
              mobileTab === "preview"
                ? "bg-[var(--surface)] font-semibold text-[var(--text)]"
                : "text-[var(--muted)]",
            )}
          >
            预览
          </button>
        </div>

        {/* 桌面四模式切换 */}
        <div
          role="group"
          aria-label="编辑器视图模式"
          className="hidden items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-0.5 md:inline-flex"
        >
          {(
            [
              { key: "write", label: "编辑", Icon: PenLine },
              { key: "preview", label: "预览", Icon: Eye },
              { key: "split", label: "分栏", Icon: Columns2 },
              { key: "focus", label: "专注", Icon: Maximize2 },
            ] as const
          ).map(({ key, label, Icon }) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              onClick={() => switchDesktopMode(key)}
              className={cn(
                "inline-flex items-center gap-1 rounded-[5px] px-2.5 py-1 text-[12px] cursor-pointer",
                mode === key
                  ? "bg-[var(--surface)] font-semibold text-[var(--text)] shadow-sm"
                  : "text-[var(--muted)] hover:text-[var(--text)]",
              )}
            >
              <Icon className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* 格式工具栏 */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="toolbar"
            aria-label="格式工具栏"
            className="inline-flex flex-wrap items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-0.5"
          >
            {toolbarExpanded ? (
              <button
                type="button"
                title="标题（H2）"
                aria-label="插入标题"
                onClick={() => insertFormat("\n## ", "\n", "小节标题")}
                className={toolBtnCls}
              >
                <Heading2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              title="粗体"
              aria-label="插入粗体"
              onClick={() => insertFormat("**", "**", "加粗文字")}
              className={toolBtnCls}
            >
              <Bold className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </button>
            {toolbarExpanded ? (
              <button
                type="button"
                title="斜体"
                aria-label="插入斜体"
                onClick={() => insertFormat("*", "*", "斜体文字")}
                className={toolBtnCls}
              >
                <Italic className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              title="引用"
              aria-label="插入引用"
              onClick={() => insertFormat("\n> ", "\n", "引用内容")}
              className={toolBtnCls}
            >
              <Quote className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </button>
            {toolbarExpanded ? (
              <>
                <button
                  type="button"
                  title="无序列表"
                  aria-label="插入无序列表"
                  onClick={() => insertFormat("\n- ", "\n", "列表项")}
                  className={toolBtnCls}
                >
                  <List className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  title="有序列表"
                  aria-label="插入有序列表"
                  onClick={() => insertFormat("\n1. ", "\n", "步骤一")}
                  className={toolBtnCls}
                >
                  <ListOrdered className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                </button>
              </>
            ) : null}
            <button
              type="button"
              title="链接（Ctrl/⌘+K）"
              aria-label="插入链接"
              onClick={insertLink}
              className={toolBtnCls}
            >
              <Link2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </button>
            <button
              type="button"
              title="行内代码"
              aria-label="插入行内代码"
              onClick={() => insertFormat("`", "`", "code")}
              className={toolBtnCls}
            >
              <Code className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </button>
            <button
              type="button"
              title="代码块（选择语言）"
              aria-label="插入代码块"
              onClick={() => setLangPickerOpen(true)}
              className={toolBtnCls}
            >
              <FileCode2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </button>

            {toolbarExpanded ? (
              <>
                <Popover
                  open={moreOpen}
                  onOpenChange={setMoreOpen}
                  align="start"
                  role="menu"
                  ariaLabel="更多 Markdown 格式"
                  trigger={(triggerProps) => (
                    <button
                      {...triggerProps}
                      type="button"
                      title="更多格式"
                      aria-label="更多格式"
                      className={toolBtnCls}
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                    </button>
                  )}
                >
                  <div className="min-w-[180px] p-1 space-y-0.5">
                    {(
                      [
                        { key: "strike", label: "删除线", Icon: Strikethrough },
                        { key: "task", label: "任务清单", Icon: CheckSquare },
                        { key: "table", label: "表格", Icon: Table2 },
                        { key: "math-inline", label: "行内公式 ($...$)", Icon: Sigma },
                        { key: "math-block", label: "块级公式 ($$...$$)", Icon: Sigma },
                        { key: "mermaid-flow", label: "Mermaid 流程图", Icon: Workflow },
                        { key: "mermaid-seq", label: "Mermaid 时序图", Icon: GitBranch },
                        { key: "footnote", label: "脚注", Icon: Footprints },
                      ] as const
                    ).map(({ key, label, Icon }) => (
                      <button
                        key={key}
                        type="button"
                        role="menuitem"
                        onClick={() => handleMoreAction(key)}
                        className="flex w-full items-center gap-2 rounded-[5px] px-2.5 py-1.5 text-left text-[13px] text-[var(--text)] of-hover-surface cursor-pointer"
                      >
                        <span className="text-[var(--muted)]">
                          <Icon className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                        </span>
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </Popover>

                <button
                  type="button"
                  title={indentMode ? "代码缩进模式：开（Tab 缩进，Esc 退出）" : "切换代码缩进模式"}
                  aria-label="切换代码缩进模式"
                  aria-pressed={indentMode}
                  onClick={() => setIndentMode((prev) => !prev)}
                  className={cn(
                    toolBtnCls,
                    indentMode && "bg-[var(--op-bg)] text-[var(--op-text)]",
                  )}
                >
                  <Indent className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                </button>

                <button
                  type="button"
                  title="Markdown 帮助"
                  aria-label="打开 Markdown 帮助"
                  onClick={() => setHelpOpen(true)}
                  className={toolBtnCls}
                >
                  <HelpCircle className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setToolbarExpanded(true)}
                aria-label="展开完整工具栏"
                className="of-press of-hover-surface inline-flex h-9 items-center gap-1 rounded-[4px] px-2 text-[12px] text-[var(--link)] cursor-pointer sm:h-7"
              >
                <span>完整工具栏</span>
              </button>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handleUploadFile}
            className="hidden"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[40px] sm:min-h-0"
          >
            <ImagePlus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span className="of-num">图片（{assetIds.length}/{maxImages}）</span>
          </Button>
        </div>

        {enableAutosave ? (
          <div
            aria-live="polite"
            className="inline-flex items-center gap-2 text-[12px] text-[var(--muted)]"
          >
            {saveState.status === "saving" ? (
              <span className="inline-flex items-center gap-1">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                保存中…
              </span>
            ) : saveState.status === "saved" ? (
              <span className="inline-flex items-center gap-1 text-[var(--good)]">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                已保存 {saveState.timeLabel}
              </span>
            ) : saveState.status === "error" ? (
              <span className="inline-flex items-center gap-1.5 text-[var(--danger)]">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{saveState.message}</span>
                <button
                  type="button"
                  onClick={() => void saveDraftNow()}
                  className="inline-flex items-center gap-0.5 underline cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  重试
                </button>
              </span>
            ) : (
              <span>自动保存草稿（30 日保留）</span>
            )}
          </div>
        ) : null}
      </div>

      {indentMode ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--op-border)] bg-[var(--op-bg)] px-3 py-1.5 text-[12px] text-[var(--op-text)]"
        >
          <span>代码缩进模式已开启：按 Tab 插入缩进，Shift+Tab 反缩进，Esc 退出以恢复焦点切换。</span>
          <button
            type="button"
            onClick={() => setIndentMode(false)}
            className="inline-flex items-center gap-0.5 underline cursor-pointer"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            退出
          </button>
        </div>
      ) : null}

      {/* 编辑区 + 实时预览区 */}
      <div
        className={cn(
          "grid min-w-0 gap-3",
          mode === "split" ? "md:grid-cols-2" : "md:grid-cols-1",
          mode === "focus" && "flex-1 min-h-0",
        )}
      >
        {showWritePane ? (
          <div
            className={cn(
              "min-w-0",
              mobileTab === "preview" && "hidden md:block",
              mode === "focus" && "flex flex-col flex-1 min-h-0",
            )}
          >
            <Textarea
              ref={textareaRef}
              data-editor-surface="true"
              rows={compact ? 6 : 10}
              value={body}
              placeholder={placeholder}
              aria-label="正文编辑器"
              aria-invalid={tooLong || Boolean(errorText)}
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onChange={(e) => applyBodyChange(e.target.value)}
              className={cn(
                "font-mono text-[15px] leading-6",
                compact ? "min-h-[150px]" : "min-h-[260px]",
                mode === "focus" && "flex-1 min-h-[360px] resize-none",
              )}
            />
          </div>
        ) : null}

        {showPreviewPane ? (
          <div
            aria-label="正文实时预览"
            className={cn(
              "min-w-0 overflow-x-hidden rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3.5",
              compact ? "min-h-[150px]" : "min-h-[260px]",
              mode === "split" && mobileTab === "write" && "hidden md:block",
              mode === "preview" && "block",
            )}
          >
            <div className="mb-2 flex items-center justify-between text-[12px] text-[var(--muted)]">
              <span>排版预览</span>
              {previewLoading ? <span>更新中…</span> : null}
            </div>
            {previewError ? (
              <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
                {previewError}
              </p>
            ) : previewHtml ? (
              <div
                className="of-prose text-[15px] leading-[1.75] [overflow-wrap:anywhere]"
                dangerouslySetInnerHTML={{ __html: previewHtml }}
              />
            ) : (
              <p className="m-0 text-[14px] text-[var(--muted)]">
                在此实时预览 Markdown 排版、代码高亮、公式与图表效果（仅本人可见）。
              </p>
            )}
          </div>
        ) : (
          <div
            aria-label="正文实时预览"
            className={cn(
              "min-w-0 overflow-x-hidden rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3.5 md:hidden",
              mobileTab === "write" && "hidden",
            )}
          >
            <div className="mb-2 flex items-center justify-between text-[12px] text-[var(--muted)]">
              <span>排版预览</span>
              {previewLoading ? <span>更新中…</span> : null}
            </div>
            {previewError ? (
              <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
                {previewError}
              </p>
            ) : previewHtml ? (
              <div
                className="of-prose text-[15px] leading-[1.75] [overflow-wrap:anywhere]"
                dangerouslySetInnerHTML={{ __html: previewHtml }}
              />
            ) : (
              <p className="m-0 text-[14px] text-[var(--muted)]">
                在此实时预览 Markdown 排版效果（仅本人可见）。
              </p>
            )}
          </div>
        )}
      </div>

      {tooLong ? (
        <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
          正文当前 {charCount} 字符，已超出上限 {maxLength} 字符；系统已完整保留你的输入，请精简后再提交。
        </p>
      ) : null}

      {errorText ? (
        <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
          {errorText}
        </p>
      ) : null}

      {/* 底部操作条 */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <label className="inline-flex cursor-pointer items-center gap-2 text-[14px] text-[var(--text)]">
          <input
            type="checkbox"
            checked={aiAssisted}
            onChange={(e) => {
              const next = e.target.checked;
              setAiAssisted(next);
              setDirty(true);
              onChangeAiAssisted?.(next);
            }}
            className="h-4 w-4 rounded border-[var(--control)] accent-[var(--accent)]"
          />
          <span>声明包含 AI 辅助创作内容</span>
        </label>

        <div className="flex items-center gap-3">
          <span
            className={cn(
              "of-num text-[12px]",
              tooLong ? "font-semibold text-[var(--danger)]" : "text-[var(--muted)]",
            )}
          >
            {charCount} / {maxLength}
          </span>
          <Button
            type="button"
            variant="primary"
            size="md"
            loading={submitting}
            disabled={tooShort || tooLong}
            onClick={() => void triggerSubmit()}
          >
            <Send className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>{submitLabel}</span>
          </Button>
        </div>
      </div>

      {/* 代码块语言选择器 */}
      <LanguagePicker
        open={langPickerOpen}
        onOpenChange={setLangPickerOpen}
        onSelect={(langId) => insertCodeBlockWithLang(langId)}
      />

      {/* Markdown 中文帮助弹窗 */}
      <MarkdownHelpDialog
        open={helpOpen}
        onOpenChange={setHelpOpen}
        onInsertSnippet={(snippet) => {
          const leading = body.length > 0 && !body.endsWith("\n") ? "\n\n" : "";
          replaceSelectionPreservingUndo(`${leading}${snippet}\n`);
        }}
      />

      {/* 409 草稿版本冲突双版本比对弹窗 */}
      <Dialog
        open={Boolean(conflict)}
        onOpenChange={(next) => {
          if (!next) setConflict(null);
        }}
        title="草稿已在其他位置更新"
        description="另一个标签页或设备保存了较新的草稿内容。为避免意外覆盖，请先对比并选择要保留的版本。"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                if (!conflict) return;
                applyBodyChange(conflict.remoteBody);
                setDraftVersion(conflict.remoteVersion);
                setConflict(null);
                setDirty(false);
              }}
            >
              采用云端版本
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (!conflict) return;
                const nextVer = conflict.remoteVersion;
                setDraftVersion(nextVer);
                setConflict(null);
                void saveDraftNow(nextVer);
              }}
            >
              以当前内容覆盖保存
            </Button>
          </>
        }
      >
        {conflict ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text)]">
                <span>本地当前内容</span>
                <button
                  type="button"
                  onClick={() => void copyText(conflict.localBody, "本地版本")}
                  className="inline-flex items-center gap-1 text-[var(--link)] hover:underline cursor-pointer"
                >
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  复制
                </button>
              </div>
              <pre className="m-0 max-h-[200px] overflow-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[12px] whitespace-pre-wrap">
                {conflict.localBody}
              </pre>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px] font-medium text-[var(--text)]">
                <span>云端最新版本</span>
                <button
                  type="button"
                  onClick={() => void copyText(conflict.remoteBody, "云端版本")}
                  className="inline-flex items-center gap-1 text-[var(--link)] hover:underline cursor-pointer"
                >
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  复制
                </button>
              </div>
              <pre className="m-0 max-h-[200px] overflow-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[12px] whitespace-pre-wrap">
                {conflict.remoteBody}
              </pre>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );

  if (mode === "focus") {
    return (
      <div
        role="region"
        aria-label="专注模式编辑器"
        className="fixed inset-0 z-40 bg-slate-950/50 p-3 sm:p-6 overflow-y-auto"
      >
        {editorContent}
      </div>
    );
  }

  return editorContent;
}
