"use client";

import * as React from "react";
import { useDropzone, type FileRejection } from "react-dropzone";
import {
  AlertTriangle,
  CheckCircle2,
  FileImage,
  Info,
  Loader2,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { getCsrfToken, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Badge, Button, Input } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export type WorkMediaUiStatus =
  | "uploading"
  | "pending_scan"
  | "scanning"
  | "processing"
  | "pending_review"
  | "ready"
  | "rejected_format"
  | "infected"
  | "scan_failed"
  | "scan_unavailable"
  | "disabled"
  | "error"
  | "cancelled";

export interface WorkMediaItemState {
  localId: string;
  assetId?: string;
  filename: string;
  bytes: number;
  mimeType: string;
  alt: string;
  purpose: "cover" | "step";
  status: WorkMediaUiStatus;
  message?: string;
  derivedPreviewUrl?: string;
}

export interface WorkMediaDropzoneProps {
  uploadEnabled: boolean;
  items: WorkMediaItemState[];
  onChange: (next: WorkMediaItemState[]) => void;
  maxFiles?: number;
  maxSizeBytes?: number;
  workId?: string;
  purpose?: "cover" | "step";
  csrfToken?: string;
  disabled?: boolean;
  className?: string;
}

const DEFAULT_MAX_FILES = 9;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DECIMAL_ID_RE = /^[1-9][0-9]*$/;

const ACCEPTED_MIME: Record<string, string[]> = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
};

const STATUS_META: Record<
  WorkMediaUiStatus,
  { label: string; tone: "neutral" | "link" | "good" | "warn" | "danger"; hint?: string }
> = {
  uploading: { label: "上传中", tone: "link" },
  pending_scan: { label: "扫描中", tone: "link", hint: "文件已写入隔离区，等待安全扫描。" },
  scanning: { label: "扫描中", tone: "link", hint: "正在执行病毒与特征校验。" },
  processing: { label: "处理中", tone: "link", hint: "正在剔除元数据并生成安全派生图。" },
  pending_review: {
    label: "待人工复核",
    tone: "warn",
    hint: "技术检测未发现已知威胁，等待审核员确认内容合规。",
  },
  ready: { label: "可用", tone: "good", hint: "图片检测未发现已知威胁。" },
  rejected_format: {
    label: "需要更换文件",
    tone: "danger",
    hint: "仅支持静态 JPEG / PNG / WebP（≤ 5 MiB）。",
  },
  infected: {
    label: "需要更换文件",
    tone: "danger",
    hint: "文件未通过安全检测，请更换素材。",
  },
  scan_failed: {
    label: "需要更换文件",
    tone: "danger",
    hint: "文件解码或安全校验失败，请重新导出静态图片后再试。",
  },
  scan_unavailable: {
    label: "暂时无法检测",
    tone: "warn",
    hint: "安全扫描服务暂不可用或病毒库已过期，请稍后重试或改用纯文字步骤。",
  },
  disabled: { label: "已停用", tone: "neutral" },
  error: { label: "上传失败", tone: "danger" },
  cancelled: { label: "已取消", tone: "neutral" },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function mapServerStatus(raw: unknown): WorkMediaUiStatus {
  switch (raw) {
    case "pending_scan":
      return "pending_scan";
    case "scanning":
      return "scanning";
    case "processing":
      return "processing";
    case "pending_review":
      return "pending_review";
    case "ready":
      return "ready";
    case "rejected_format":
      return "rejected_format";
    case "infected":
      return "infected";
    case "scan_failed":
      return "scan_failed";
    case "scan_unavailable":
      return "scan_unavailable";
    case "disabled":
      return "disabled";
    default:
      return "pending_scan";
  }
}

export function WorkMediaDropzone({
  uploadEnabled,
  items,
  onChange,
  maxFiles = DEFAULT_MAX_FILES,
  maxSizeBytes = DEFAULT_MAX_BYTES,
  workId,
  purpose = "step",
  csrfToken,
  disabled = false,
  className,
}: WorkMediaDropzoneProps) {
  const [liveMsg, setLiveMsg] = React.useState("");
  const [rejectError, setRejectError] = React.useState<string | null>(null);

  const itemsRef = React.useRef<WorkMediaItemState[]>(items);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const controllersRef = React.useRef<Map<string, AbortController>>(new Map());
  const filesMapRef = React.useRef<Map<string, File>>(new Map());
  const [retryableIds, setRetryableIds] = React.useState<Set<string>>(() => new Set());
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    const controllers = controllersRef.current;
    return () => {
      mountedRef.current = false;
      for (const ctrl of controllers.values()) ctrl.abort();
      controllers.clear();
    };
  }, []);

  const patchItem = React.useCallback(
    (localId: string, patch: Partial<WorkMediaItemState>) => {
      if (!mountedRef.current) return;
      const next = itemsRef.current.map((item) =>
        item.localId === localId ? { ...item, ...patch } : item,
      );
      itemsRef.current = next;
      onChange(next);
    },
    [onChange],
  );

  const startUpload = React.useCallback(
    async (localId: string, file: File, itemPurpose: "cover" | "step", alt: string) => {
      const controller = new AbortController();
      controllersRef.current.set(localId, controller);
      patchItem(localId, { status: "uploading", message: "正在安全上传至隔离暂存区…" });
      setLiveMsg(`正在上传 ${file.name}`);

      let token = csrfToken?.trim() || "";
      if (!token) {
        try {
          token = await getCsrfToken();
        } catch (err) {
          if (controller.signal.aborted || !mountedRef.current) return;
          controllersRef.current.delete(localId);
          patchItem(localId, {
            status: "error",
            message: err instanceof Error ? err.message : "无法获取安全校验令牌",
          });
          return;
        }
      }

      if (controller.signal.aborted || !mountedRef.current) return;

      const formData = new FormData();
      formData.append("file", file);
      formData.append("purpose", itemPurpose);
      formData.append("alt", alt.slice(0, 120));
      if (workId && DECIMAL_ID_RE.test(workId)) {
        formData.append("workId", workId);
      }

      try {
        const res = await fetch("/api/work-media", {
          method: "POST",
          headers: {
            "X-CSRF-Token": token,
            // 仓库 security.ts 强制统一使用 Idempotency-Key
            "Idempotency-Key": makeIdempotencyKey("wmd"),
          },
          body: formData,
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });

        // 取消或卸载后严格忽略迟到响应
        if (controller.signal.aborted || !mountedRef.current) return;

        interface UploadResponseBody {
          ok?: boolean;
          data?: {
            id?: string;
            assetId?: string;
            status?: string;
            message?: string;
            derivedUrl?: string;
            asset?: { id?: string; status?: string; failureReason?: string };
          };
          error?: { code?: string; message?: string };
        }
        let payload: UploadResponseBody | null = null;
        try {
          payload = (await res.json()) as UploadResponseBody;
        } catch {
          payload = null;
        }

        if (controller.signal.aborted || !mountedRef.current) return;

        if (!res.ok || !payload?.ok) {
          const errCode = payload?.error?.code;
          const mappedStatus: WorkMediaUiStatus =
            res.status === 415 || errCode === "UNSUPPORTED_MEDIA_TYPE" || errCode === "INVALID_IMAGE"
              ? "rejected_format"
              : res.status === 503 || errCode === "SCAN_UNAVAILABLE"
                ? "scan_unavailable"
                : "error";
          const errMessage =
            payload?.error?.message ||
            (res.status === 401
              ? "登录状态已失效，请重新登录后上传。"
              : res.status === 413
                ? "图片体积超过 5 MiB 上限。"
                : `上传失败（HTTP ${res.status}）`);
          patchItem(localId, { status: mappedStatus, message: errMessage });
          setLiveMsg(`${file.name}：${errMessage}`);
          return;
        }

        const rawId = payload.data?.assetId ?? payload.data?.id ?? payload.data?.asset?.id;
        const safeId = rawId && DECIMAL_ID_RE.test(rawId) ? rawId : undefined;
        const nextStatus = mapServerStatus(
          payload.data?.status ?? payload.data?.asset?.status,
        );
        const derivedPreviewUrl =
          nextStatus === "ready" && safeId
            ? `/api/work-media/${encodeURIComponent(safeId)}`
            : undefined;
        const msg =
          payload.data?.message ||
          payload.data?.asset?.failureReason ||
          STATUS_META[nextStatus].hint;

        patchItem(localId, {
          assetId: safeId,
          status: nextStatus,
          message: msg,
          derivedPreviewUrl,
        });
        setLiveMsg(`${file.name} 状态已更新为：${STATUS_META[nextStatus].label}`);
      } catch (err) {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        patchItem(localId, {
          status: "error",
          message: "网络连接中断，请点击重试。",
        });
        setLiveMsg(`${file.name} 上传中断`);
      } finally {
        controllersRef.current.delete(localId);
      }
    },
    [csrfToken, patchItem, workId],
  );

  const handleDrop = React.useCallback(
    (acceptedFiles: File[], fileRejections: FileRejection[]) => {
      setRejectError(null);
      if (!uploadEnabled || disabled) return;

      if (fileRejections.length > 0) {
        const first = fileRejections[0]!;
        const errCode = first.errors[0]?.code;
        if (errCode === "file-too-large") {
          setRejectError(`文件「${first.file.name}」超过 ${formatBytes(maxSizeBytes)} 上限。`);
        } else if (errCode === "file-invalid-type") {
          setRejectError(`文件「${first.file.name}」格式不受支持，仅接受静态 JPEG / PNG / WebP。`);
        } else if (errCode === "too-many-files") {
          setRejectError(`最多可上传 ${maxFiles} 张图片（含封面）。`);
        } else {
          setRejectError(`无法添加「${first.file.name}」，请更换图片后重试。`);
        }
      }

      const activeCount = itemsRef.current.filter((i) => i.status !== "cancelled").length;
      const room = Math.max(0, maxFiles - activeCount);
      if (room === 0 && acceptedFiles.length > 0) {
        setRejectError(`已达到 ${maxFiles} 张图片上限，请先移除部分图片。`);
        return;
      }

      const slice = acceptedFiles.slice(0, room);
      if (slice.length === 0) return;

      const added: WorkMediaItemState[] = slice.map((file, idx) => {
        const localId = `wm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${idx}`;
        filesMapRef.current.set(localId, file);
        return {
          localId,
          filename: file.name,
          bytes: file.size,
          mimeType: file.type || "unknown",
          alt: "",
          purpose,
          status: "uploading",
          message: "准备上传…",
        };
      });

      setRetryableIds((prev) => {
        const next = new Set(prev);
        for (const entry of added) next.add(entry.localId);
        return next;
      });

      const nextList = [...itemsRef.current, ...added];
      itemsRef.current = nextList;
      onChange(nextList);

      for (const entry of added) {
        const file = filesMapRef.current.get(entry.localId);
        if (file) {
          void startUpload(entry.localId, file, entry.purpose, entry.alt);
        }
      }
    },
    [disabled, maxFiles, maxSizeBytes, onChange, purpose, startUpload, uploadEnabled],
  );

  const isLocked = !uploadEnabled || disabled;

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    onDrop: handleDrop,
    accept: ACCEPTED_MIME,
    maxSize: maxSizeBytes,
    maxFiles,
    multiple: true,
    disabled: isLocked,
    // 禁用整块自动弹窗，避免与显式“选择图片”按钮重复触发
    noClick: true,
  });

  const handleCancel = (localId: string) => {
    const ctrl = controllersRef.current.get(localId);
    if (ctrl) {
      ctrl.abort();
      controllersRef.current.delete(localId);
    }
    patchItem(localId, { status: "cancelled", message: "已取消上传。" });
    setLiveMsg("已取消图片上传");
  };

  const handleRemove = (localId: string) => {
    const ctrl = controllersRef.current.get(localId);
    if (ctrl) {
      ctrl.abort();
      controllersRef.current.delete(localId);
    }
    filesMapRef.current.delete(localId);
    setRetryableIds((prev) => {
      if (!prev.has(localId)) return prev;
      const next = new Set(prev);
      next.delete(localId);
      return next;
    });
    const next = itemsRef.current.filter((i) => i.localId !== localId);
    itemsRef.current = next;
    onChange(next);
  };

  const handleRetry = (item: WorkMediaItemState) => {
    const file = filesMapRef.current.get(item.localId);
    if (!file || isLocked) return;
    void startUpload(item.localId, file, item.purpose, item.alt);
  };

  return (
    <div className={cn("space-y-3", className)}>
      {!uploadEnabled ? (
        <div
          role="note"
          className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3.5 py-3 text-[13px] leading-6 text-[var(--text)]"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--muted)]" aria-hidden="true" />
          <div className="space-y-1">
            <p className="m-0 font-medium">
              图片安全扫描服务暂未开启，本轮可先使用纯文字步骤演示或官方受控模块发布
            </p>
            <p className="m-0 text-[12px] text-[var(--muted)]">
              为防止未检原件进入公共路径，未开启扫描服务时暂停接收新图片，不会伪造上传成功状态。
            </p>
          </div>
        </div>
      ) : (
        <div
          {...getRootProps()}
          className={cn(
            "flex flex-col items-center justify-center gap-2 rounded-[var(--radius-control)] border border-dashed px-4 py-5 text-center transition-colors",
            isDragActive
              ? "border-[var(--accent)] bg-[var(--accent-soft)]"
              : "border-[var(--border-strong)] bg-[var(--bg)]",
            disabled && "opacity-60",
          )}
        >
          <input {...getInputProps()} aria-label="上传作品图片文件" />
          <Upload className="h-5 w-5 text-[var(--muted)]" aria-hidden="true" />
          <p className="m-0 text-[14px] font-medium text-[var(--text)]">
            {isDragActive ? "松开以添加图片" : "拖放静态图片到此处，或点击选择"}
          </p>
          <p className="of-num m-0 text-[12px] text-[var(--muted)]">
            仅支持静态 JPEG / PNG / WebP · 单张 ≤ {formatBytes(maxSizeBytes)} · 最多 {maxFiles} 张（含封面）
          </p>
          <Button
            variant="secondary"
            size="sm"
            touch
            disabled={isLocked}
            onClick={open}
            className="mt-1"
          >
            <FileImage className="h-4 w-4" aria-hidden="true" />
            <span>选择图片</span>
          </Button>
        </div>
      )}

      {rejectError ? (
        <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
          {rejectError}
        </p>
      ) : null}

      {/* 分段诚实状态提示（无假百分比） */}
      {uploadEnabled ? (
        <p className="m-0 text-[12px] text-[var(--muted)]">
          处理流程：上传中 → 扫描中 → 处理中 → 待人工复核 → 可用（浏览器不预览未检原件，仅显示通过检测后的派生图）。
        </p>
      ) : null}

      {items.length > 0 ? (
        <ul className="m-0 list-none space-y-2 p-0">
          {items.map((item) => {
            const meta = STATUS_META[item.status];
            const isUploading = item.status === "uploading";
            const canRetry =
              uploadEnabled &&
              (item.status === "error" ||
                item.status === "scan_unavailable" ||
                item.status === "cancelled") &&
              retryableIds.has(item.localId);
            return (
              <li
                key={item.localId}
                className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  {/* 仅当 status === ready 且具备受控派生 URL 时渲染缩略图 */}
                  {item.status === "ready" && item.derivedPreviewUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={item.derivedPreviewUrl}
                      alt={item.alt || item.filename}
                      className="h-12 w-12 shrink-0 rounded-[4px] border border-[var(--border)] object-cover"
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[4px] border border-[var(--border)] bg-[var(--soft)] text-[var(--muted)]"
                    >
                      {isUploading || item.status === "scanning" || item.status === "processing" ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : item.status === "ready" ? (
                        <CheckCircle2 className="h-4 w-4 text-[var(--good)]" />
                      ) : item.status === "rejected_format" ||
                        item.status === "infected" ||
                        item.status === "scan_failed" ||
                        item.status === "error" ? (
                        <AlertTriangle className="h-4 w-4 text-[var(--danger)]" />
                      ) : (
                        <FileImage className="h-4 w-4" />
                      )}
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="max-w-full truncate text-[13px] font-medium text-[var(--text)]">
                        {item.filename}
                      </span>
                      <span className="of-num text-[12px] text-[var(--muted)]">
                        {formatBytes(item.bytes)}
                      </span>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </div>
                    {item.message || meta.hint ? (
                      <p className="m-0 text-[12px] leading-5 text-[var(--muted)]">
                        {item.message || meta.hint}
                      </p>
                    ) : null}
                    <div className="pt-0.5">
                      <Input
                        value={item.alt}
                        maxLength={120}
                        disabled={disabled}
                        aria-label={`${item.filename} 替代文字`}
                        onChange={(e) => patchItem(item.localId, { alt: e.target.value })}
                        placeholder="图片替代文字（Alt，描述图片内容）"
                        className="h-9 text-[13px]"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-center">
                  {isUploading ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      touch
                      onClick={() => handleCancel(item.localId)}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>取消</span>
                    </Button>
                  ) : null}
                  {canRetry ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      touch
                      onClick={() => handleRetry(item)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>重试</span>
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    touch
                    disabled={disabled}
                    onClick={() => handleRemove(item.localId)}
                    aria-label={`移除 ${item.filename}`}
                    className="text-[var(--danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      <div aria-live="polite" className="sr-only">
        {liveMsg}
      </div>
    </div>
  );
}
