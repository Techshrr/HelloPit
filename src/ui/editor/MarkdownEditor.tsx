"use client";

import * as React from "react";
import {
  AlertTriangle,
  Bold,
  Check,
  Code,
  Copy,
  FileCode2,
  ImagePlus,
  Link2,
  Loader2,
  Quote,
  RefreshCw,
  Send,
} from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Button, Dialog, Textarea, useToast } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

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
  minLength?: number;
  maxLength?: number;
  placeholder?: string;
  uploadPurpose?: "topic" | "comment";
  maxImages?: number;
  submitLabel?: string;
  submitting?: boolean;
  enableAutosave?: boolean;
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

/**
 * 论坛通用 Markdown 编辑器（对齐 docs/05 与 DESIGN.md）：
 * - 桌面并排预览、手机标签切换
 * - IME 中文输入法组合态禁用 Ctrl/Cmd+Enter 快捷提交
 * - 图片上传按钮（调用 /api/uploads）
 * - AI 辅助披露勾选
 * - 2 秒防抖自动保存草稿（保存中 / 已保存 HH:mm / 保存失败，重试）
 * - 409 版本冲突双版本对比（复制双方 / 另存或覆盖，禁止静默覆盖）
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
  minLength = 1,
  maxLength = 50_000,
  placeholder = "支持 Markdown 排版、代码块与图片上传…",
  uploadPurpose = "comment",
  maxImages = 4,
  submitLabel = "发布",
  submitting = false,
  enableAutosave = true,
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
  const [mobileTab, setMobileTab] = React.useState<"write" | "preview">("write");
  const [previewHtml, setPreviewHtml] = React.useState("");
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [saveState, setSaveState] = React.useState<SaveState>({ status: "idle" });
  const [conflict, setConflict] = React.useState<ConflictState | null>(null);
  const [dirty, setDirty] = React.useState(false);

  const isComposingRef = React.useRef(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const autosaveTimerRef = React.useRef<number | null>(null);
  const previewTimerRef = React.useRef<number | null>(null);
  const lastSavedJsonRef = React.useRef<string>("");

  const charCount = [...body.trim()].length;
  const tooShort = charCount < minLength;
  const tooLong = charCount > maxLength;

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

  // 服务端预览（防抖 450ms，无索引无外链入库）
  const refreshPreview = React.useCallback(async (text: string) => {
    if (!text.trim()) {
      setPreviewHtml("");
      return;
    }
    setPreviewLoading(true);
    const res = await apiRequest<{ html: string }>("/api/preview", {
      method: "POST",
      body: { body: text },
      idempotencyKey: makeIdempotencyKey("prev"),
    });
    setPreviewLoading(false);
    if (res.ok) {
      setPreviewHtml(res.data.html);
    }
  }, []);

  React.useEffect(() => {
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    previewTimerRef.current = window.setTimeout(() => {
      void refreshPreview(body);
    }, 450);
    return () => {
      if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    };
  }, [body, refreshPreview]);

  // 自动保存草稿（停止输入 2 秒）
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
          baseVersion: versionToUse,
        },
      };

      const encoded = JSON.stringify(snapshotPayload);
      if (overrideVersion === undefined && encoded === lastSavedJsonRef.current) return;
      if (!body.trim() && !(draftTitle && draftTitle.trim())) return;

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
              if (typeof parsed.body === "string") {
                remoteBody = parsed.body;
              } else {
                remoteBody = details.serverContent;
              }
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
    ],
  );

  React.useEffect(() => {
    if (!enableAutosave) return;
    if (!dirty && !body) return;
    if (autosaveTimerRef.current !== null) window.clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = window.setTimeout(() => {
      void saveDraftNow();
    }, 2000);
    return () => {
      if (autosaveTimerRef.current !== null) window.clearTimeout(autosaveTimerRef.current);
    };
  }, [body, aiAssisted, assetIds, draftTitle, draftCategoryId, draftTagIds, dirty, enableAutosave, saveDraftNow]);

  const handleUploadFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    if (assetIds.length >= maxImages) {
      push({ tone: "danger", title: `最多上传 ${maxImages} 张图片` });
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
    const nextBody = `${body}${snippet}`;
    setBody(nextBody);
    setDirty(true);
    onChangeBody?.(nextBody);
    push({ tone: "success", title: "图片已上传并插入正文" });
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
    // 严格保护中文输入法组合态：禁止在 IME 组合期间触发快捷提交
    if (
      isComposingRef.current ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    ) {
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void triggerSubmit();
    }
  };

  const insertFormat = (prefix: string, suffix = "", placeholderText = "") => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const selected = body.slice(start, end);
    const inner = selected || placeholderText;
    const nextBody = `${body.slice(0, start)}${prefix}${inner}${suffix}${body.slice(end)}`;
    setBody(nextBody);
    setDirty(true);
    onChangeBody?.(nextBody);
    const cursorStart = start + prefix.length;
    const cursorEnd = cursorStart + inner.length;
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(cursorStart, cursorEnd);
    });
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      push({ tone: "success", title: `已复制${label}` });
    } catch {
      push({ tone: "info", title: "请手动选中文本复制" });
    }
  };

  return (
    <div className="space-y-3">
      {/* 移动端切换标签 + 工具栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-0.5 md:hidden">
          <button
            type="button"
            onClick={() => setMobileTab("write")}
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
            onClick={() => {
              setMobileTab("preview");
              void refreshPreview(body);
            }}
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

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="toolbar"
            aria-label="格式工具栏"
            className="inline-flex flex-wrap items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-0.5"
          >
            <button
              type="button"
              title="加粗"
              aria-label="插入加粗"
              onClick={() => insertFormat("**", "**", "加粗文字")}
              className="of-press of-hover-surface inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer sm:h-7 sm:w-7"
            >
              <Bold className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </button>
            <button
              type="button"
              title="行内代码"
              aria-label="插入行内代码"
              onClick={() => insertFormat("`", "`", "code")}
              className="of-press of-hover-surface inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer sm:h-7 sm:w-7"
            >
              <Code className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </button>
            <button
              type="button"
              title="代码块"
              aria-label="插入代码块"
              onClick={() => insertFormat("\n```ts\n", "\n```\n", "// 在此粘贴代码")}
              className="of-press of-hover-surface inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer sm:h-7 sm:w-7"
            >
              <FileCode2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </button>
            <button
              type="button"
              title="引用"
              aria-label="插入引用"
              onClick={() => insertFormat("\n> ", "\n", "引用内容")}
              className="of-press of-hover-surface inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer sm:h-7 sm:w-7"
            >
              <Quote className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </button>
            <button
              type="button"
              title="链接"
              aria-label="插入链接"
              onClick={() => insertFormat("[", "](https://example.com)", "链接说明")}
              className="of-press of-hover-surface inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer sm:h-7 sm:w-7"
            >
              <Link2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </button>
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
            <span className="of-num">上传图片（{assetIds.length}/{maxImages}）</span>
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
              <span>停止输入 2 秒后自动保存草稿</span>
            )}
          </div>
        ) : null}
      </div>

      {/* 桌面并排预览 / 手机标签切换 */}
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        <div className={cn("min-w-0", mobileTab === "preview" && "hidden md:block")}>
          <Textarea
            ref={textareaRef}
            rows={10}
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
            onChange={(e) => {
              const val = e.target.value;
              setBody(val);
              setDirty(true);
              onChangeBody?.(val);
            }}
            className="min-h-[240px] font-mono text-[15px] leading-6"
          />
        </div>

        <div
          aria-label="正文实时预览"
          className={cn(
            "min-h-[240px] min-w-0 overflow-x-hidden rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3.5",
            mobileTab === "write" && "hidden md:block",
          )}
        >
          <div className="mb-2 flex items-center justify-between text-[12px] text-[var(--muted)]">
            <span>排版预览</span>
            {previewLoading ? <span>更新中…</span> : null}
          </div>
          {previewHtml ? (
            <div
              className="of-prose text-[15px] leading-[1.75] [overflow-wrap:anywhere]"
              dangerouslySetInnerHTML={{ __html: previewHtml }}
            />
          ) : (
            <p className="m-0 text-[14px] text-[var(--muted)]">
              在此实时预览 Markdown 排版与代码高亮效果（仅本人可见）。
            </p>
          )}
        </div>
      </div>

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
              tooLong ? "text-[var(--danger)]" : "text-[var(--muted)]",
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
                setBody(conflict.remoteBody);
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
}
