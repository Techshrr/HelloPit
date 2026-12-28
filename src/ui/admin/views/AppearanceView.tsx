"use client";

import * as React from "react";
import { History, ImagePlus, RefreshCw, RotateCcw, Trash2, Upload } from "lucide-react";
import { apiRequest, getCsrfToken, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  ErrorState,
  Field,
  Input,
  Select,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import { formatAdminDateTime } from "../format";

interface BrandValues {
  logoId: string | null;
  darkLogoId: string | null;
  iconId: string | null;
  ogId: string | null;
  theme: "system" | "light" | "dark";
  accent: "slate" | "blue" | "indigo" | "emerald" | "amber" | "rose";
  fontSize: "sm" | "md" | "lg";
  width: "compact" | "default" | "wide";
  leftNav: boolean;
}

interface BrandHistoryItem {
  revision: number;
  state: string;
  updatedAt: string;
  values: Partial<BrandValues>;
}

type BrandSlotKey = "logoId" | "darkLogoId" | "iconId" | "ogId";

interface BrandSlotMeta {
  key: BrandSlotKey;
  label: string;
  hint: string;
  accept: string;
  previewSurface: "light" | "dark" | "checker";
}

const BRAND_SLOTS: ReadonlyArray<BrandSlotMeta> = [
  {
    key: "logoId",
    label: "浅色 Logo",
    hint: "建议透明背景横向 PNG/WebP，高度 32–128px",
    accept: "image/png,image/jpeg,image/webp",
    previewSurface: "light",
  },
  {
    key: "darkLogoId",
    label: "深色 Logo",
    hint: "深色模式专用标识；留空则自动展示默认几何标与站名文字",
    accept: "image/png,image/jpeg,image/webp",
    previewSurface: "dark",
  },
  {
    key: "iconId",
    label: "站点图标",
    hint: "正方形 PNG/WebP（≥64×64px），禁上传 SVG",
    accept: "image/png,image/jpeg,image/webp",
    previewSurface: "checker",
  },
  {
    key: "ogId",
    label: "默认分享图（OG）",
    hint: "社交分享卡片预览图，推荐 1200×630 PNG/JPEG/WebP",
    accept: "image/png,image/jpeg,image/webp",
    previewSurface: "checker",
  },
];

const ACCENT_PREVIEW: Record<string, string> = {
  slate: "#334155",
  blue: "#1d4ed8",
  indigo: "#4338ca",
  emerald: "#066347",
  amber: "#8b490c",
  rose: "#be123c",
};

const STATE_LABELS: Record<string, string> = {
  published: "已发布",
  draft: "草稿（访客不可见）",
  archived: "已归档",
  default: "系统默认",
};

export function AppearanceView() {
  const toast = useToast();
  const [form, setForm] = React.useState<BrandValues>({
    logoId: null,
    darkLogoId: null,
    iconId: null,
    ogId: null,
    theme: "system",
    accent: "slate",
    fontSize: "md",
    width: "default",
    leftNav: true,
  });
  const [meta, setMeta] = React.useState<{
    revision: number;
    version: number;
    publishedVersion?: number;
    publishedRevision?: number;
    state: string;
    updatedAt: string | null;
  } | null>(null);
  const [history, setHistory] = React.useState<BrandHistoryItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [mode, setMode] = React.useState<"draft" | "publish" | "revert" | null>(null);
  const [revertRev, setRevertRev] = React.useState("1");
  const [busy, setBusy] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const [uploadingSlot, setUploadingSlot] = React.useState<BrandSlotKey | null>(null);
  const [uploadErrors, setUploadErrors] = React.useState<Partial<Record<BrandSlotKey, string>>>({});
  const [showAdvancedIds, setShowAdvancedIds] = React.useState(false);
  const fileInputRefs = React.useRef<Partial<Record<BrandSlotKey, HTMLInputElement | null>>>({});

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<{
      revision: number;
      version: number;
      publishedVersion?: number;
      publishedRevision?: number;
      state: string;
      updatedAt: string | null;
      values: BrandValues;
      history?: BrandHistoryItem[];
    }>("/api/admin/settings?section=brand", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setMeta({
      revision: res.data.revision,
      version: res.data.version,
      publishedVersion: res.data.publishedVersion,
      publishedRevision: res.data.publishedRevision,
      state: res.data.state,
      updatedAt: res.data.updatedAt,
    });
    if (res.data.values) setForm(res.data.values);
    setHistory(Array.isArray(res.data.history) ? res.data.history : []);
    const pubRev = res.data.publishedRevision ?? res.data.revision;
    const fallbackRev =
      res.data.history?.find((h) => h.state === "archived")?.revision ??
      (pubRev > 1 ? pubRev - 1 : 1);
    setRevertRev(String(fallbackRev));
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const handleUploadSlot = async (slot: BrandSlotMeta, file: File) => {
    setUploadErrors((prev) => ({ ...prev, [slot.key]: undefined }));
    setUploadingSlot(slot.key);
    try {
      const csrf = await getCsrfToken();
      const fd = new FormData();
      fd.set("file", file);
      fd.set("purpose", "brand");
      fd.set("alt", slot.label);

      const response = await fetch("/api/uploads", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
          "Idempotency-Key": makeIdempotencyKey(`brand-upload-${slot.key}`),
        },
        body: fd,
      });
      const json = (await response.json().catch(() => null)) as
        | { ok: true; data: { id: string; url: string; width: number; height: number } }
        | { ok: false; error?: { message?: string } }
        | null;

      if (!response.ok || !json || !json.ok) {
        const message =
          json && !json.ok && json.error?.message
            ? json.error.message
            : `上传失败（HTTP ${response.status}）`;
        setUploadErrors((prev) => ({ ...prev, [slot.key]: message }));
        return;
      }

      setForm((prev) => ({ ...prev, [slot.key]: json.data.id }));
      toast.push({
        title: `${slot.label}已上传`,
        description: `素材编号 #${json.data.id}（${json.data.width}×${json.data.height}），点击「发布外观」后对访客生效。`,
        tone: "success",
      });
    } catch {
      setUploadErrors((prev) => ({ ...prev, [slot.key]: "网络异常，图片上传失败，请重试" }));
    } finally {
      setUploadingSlot(null);
      const input = fileInputRefs.current[slot.key];
      if (input) input.value = "";
    }
  };

  const handleConfirm = async (reason: string) => {
    if (!mode) return;
    setBusy(true);
    setDialogError(null);
    const fields =
      mode === "revert"
        ? { revision: Math.max(1, Number(revertRev) || 1) }
        : {
            ...form,
            logoId: form.logoId?.trim() || null,
            darkLogoId: form.darkLogoId?.trim() || null,
            iconId: form.iconId?.trim() || null,
            ogId: form.ogId?.trim() || null,
          };
    const ifMatchVersion =
      mode === "draft"
        ? meta?.version
        : (meta?.publishedVersion ?? meta?.version);
    const res = await apiRequest<{
      id: string;
      version: number;
      revision: number;
      status: string;
    }>("/api/admin/settings", {
      method: "PUT",
      body: { section: "brand", mode, fields, reason },
      ifMatchVersion,
      idempotencyKey: makeIdempotencyKey("brand"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    setMode(null);
    await load();
    toast.push({
      title:
        mode === "draft"
          ? "外观草稿已保存（访客暂不可见）"
          : mode === "publish"
            ? "外观品牌已发布并对访客生效"
            : `外观已回退至修订 r${revertRev}`,
      tone: "success",
    });
  };

  const activePreviewLogo =
    form.theme === "dark" ? (form.darkLogoId ?? null) : (form.logoId ?? null);

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="外观与品牌"
        description="上传并管理浅色 Logo、深色 Logo、站点图标与分享图（OG），支持草稿预览、一键发布与历史版本回退。已发布素材仅绑定至当前公开修订，草稿与归档不对访客开放。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      {meta?.state === "draft" ? (
        <div
          role="status"
          className="rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)]"
        >
          当前存在未发布的品牌草稿（修订 r{meta.revision}）。草稿中的新上传素材仅管理员可见，访客端仍显示已发布版本（r{meta.publishedRevision ?? 0}）。点击「发布外观」后才对访客生效。
        </div>
      ) : null}

      {error ? (
        <div className="of-panel">
          <ErrorState
            title="加载外观配置失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <section className="of-panel space-y-5 p-5">
            {meta ? (
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <Badge tone={meta.state === "published" ? "good" : "warn"}>
                  {STATE_LABELS[meta.state] ?? meta.state}
                </Badge>
                <span className="of-num text-[var(--muted)]">
                  修订 r{meta.revision} · 版本 v{meta.version}
                </span>
                <span className="text-[var(--muted)]">{formatAdminDateTime(meta.updatedAt)}</span>
              </div>
            ) : null}

            {/* 主题基础参数 */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="brand-theme" label="默认明暗模式">
                {(props) => (
                  <Select
                    {...props}
                    value={form.theme}
                    onChange={(e) => setForm({ ...form, theme: e.target.value as BrandValues["theme"] })}
                  >
                    <option value="system">跟随系统</option>
                    <option value="light">浅色</option>
                    <option value="dark">深色</option>
                  </Select>
                )}
              </Field>
              <Field id="brand-accent" label="默认强调色">
                {(props) => (
                  <Select
                    {...props}
                    value={form.accent}
                    onChange={(e) => setForm({ ...form, accent: e.target.value as BrandValues["accent"] })}
                  >
                    <option value="slate">石板灰</option>
                    <option value="blue">海蓝</option>
                    <option value="indigo">靛蓝</option>
                    <option value="emerald">祖母绿</option>
                    <option value="amber">琥珀</option>
                    <option value="rose">玫红</option>
                  </Select>
                )}
              </Field>
              <Field id="brand-font" label="默认正文字号">
                {(props) => (
                  <Select
                    {...props}
                    value={form.fontSize}
                    onChange={(e) => setForm({ ...form, fontSize: e.target.value as BrandValues["fontSize"] })}
                  >
                    <option value="sm">紧凑（15px）</option>
                    <option value="md">标准（16px）</option>
                    <option value="lg">大号（18px）</option>
                  </Select>
                )}
              </Field>
              <Field id="brand-width" label="默认版面宽度">
                {(props) => (
                  <Select
                    {...props}
                    value={form.width}
                    onChange={(e) => setForm({ ...form, width: e.target.value as BrandValues["width"] })}
                  >
                    <option value="compact">紧凑（1060px）</option>
                    <option value="default">标准（1240px）</option>
                    <option value="wide">宽屏（1460px）</option>
                  </Select>
                )}
              </Field>
            </div>

            {/* 4 槽位品牌素材上传与管理 */}
            <div className="space-y-3 border-t border-[var(--border)] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">品牌视觉素材</h2>
                  <p className="m-0 text-[12px] text-[var(--muted)]">
                    支持 PNG / JPEG / WebP（单图 ≤ 5 MiB），上传后自动去 EXIF 并受权限保护。移除单槽不影响其他槽位。
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowAdvancedIds((v) => !v)}
                >
                  {showAdvancedIds ? "隐藏素材编号" : "高级：查看/填写编号"}
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {BRAND_SLOTS.map((slot) => {
                  const assetId = form[slot.key];
                  const isUploading = uploadingSlot === slot.key;
                  const slotError = uploadErrors[slot.key];
                  const previewUrl = assetId
                    ? `/api/uploads/${encodeURIComponent(assetId)}?v=${meta?.revision ?? 0}`
                    : null;

                  return (
                    <div
                      key={slot.key}
                      data-brand-slot={slot.key}
                      className="flex flex-col gap-2.5 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--bg)]/50 p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[14px] font-semibold text-[var(--text)]">
                            {slot.label}
                          </div>
                          <p className="m-0 text-[12px] leading-5 text-[var(--muted)]">
                            {slot.hint}
                          </p>
                        </div>
                        {assetId ? (
                          <Badge tone="neutral">#{assetId}</Badge>
                        ) : (
                          <Badge tone="neutral">未设置</Badge>
                        )}
                      </div>

                      {/* 预览衬底 */}
                      <div
                        className="flex h-20 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] px-3"
                        style={{
                          backgroundColor:
                            slot.previewSurface === "dark"
                              ? "#10161d"
                              : slot.previewSurface === "light"
                                ? "#ffffff"
                                : "var(--soft)",
                        }}
                      >
                        {previewUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={previewUrl}
                            alt={`${slot.label}预览`}
                            className="max-h-14 max-w-full object-contain"
                          />
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
                            <ImagePlus className="h-4 w-4" aria-hidden="true" />
                            尚未上传
                          </span>
                        )}
                      </div>

                      {slotError ? (
                        <p role="alert" className="m-0 text-[12px] text-[var(--danger)]">
                          {slotError}
                        </p>
                      ) : null}

                      <input
                        ref={(el) => {
                          fileInputRefs.current[slot.key] = el;
                        }}
                        type="file"
                        accept={slot.accept}
                        aria-label={`选择${slot.label}文件`}
                        data-testid={`upload-${slot.key}`}
                        className="sr-only"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleUploadSlot(slot, f);
                        }}
                      />

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          loading={isUploading}
                          disabled={Boolean(uploadingSlot) && !isUploading}
                          onClick={() => fileInputRefs.current[slot.key]?.click()}
                        >
                          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{assetId ? "替换图片" : "上传图片"}</span>
                        </Button>
                        {assetId ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={isUploading}
                            onClick={() => setForm((prev) => ({ ...prev, [slot.key]: null }))}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>移除</span>
                          </Button>
                        ) : null}
                      </div>

                      {showAdvancedIds ? (
                        <Input
                          aria-label={`${slot.label}素材编号`}
                          value={assetId ?? ""}
                          onChange={(e) =>
                            setForm((prev) => ({
                              ...prev,
                              [slot.key]: e.target.value.trim() || null,
                            }))
                          }
                          placeholder="留空使用默认"
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-[14px] cursor-pointer">
              <input
                type="checkbox"
                checked={form.leftNav}
                onChange={(e) => setForm({ ...form, leftNav: e.target.checked })}
                className="h-4 w-4"
              />
              <span>首页桌面端显示左侧分区导航栏</span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={Boolean(uploadingSlot)}
                  onClick={() => { setDialogError(null); setMode("draft"); }}
                >
                  保存草稿
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={Boolean(uploadingSlot)}
                  onClick={() => { setDialogError(null); setMode("publish"); }}
                >
                  发布外观
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  aria-label="回退修订号"
                  type="number"
                  min={1}
                  value={revertRev}
                  onChange={(e) => setRevertRev(e.target.value)}
                  className="w-24"
                />
                <Button
                  type="button"
                  variant="danger"
                  disabled={Boolean(uploadingSlot)}
                  onClick={() => { setDialogError(null); setMode("revert"); }}
                >
                  回退
                </Button>
              </div>
            </div>
          </section>

          <aside className="space-y-4">
            <div className="of-panel space-y-3 p-5" aria-label="外观草稿预览">
              <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">即时预览</h2>
              <div
                className="rounded-[var(--radius-control)] border border-[var(--border)] p-4"
                style={{
                  backgroundColor: form.theme === "dark" ? "#10161d" : "#f3f5f7",
                  color: form.theme === "dark" ? "#ecf1f7" : "#192633",
                }}
              >
                <div
                  className="mb-3 flex items-center justify-between gap-2 rounded-[6px] border px-3 py-2"
                  style={{
                    backgroundColor: form.theme === "dark" ? "#19212b" : "#ffffff",
                    borderColor: form.theme === "dark" ? "#354352" : "#dfe5ea",
                  }}
                >
                  {activePreviewLogo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`/api/uploads/${encodeURIComponent(activePreviewLogo)}?v=${meta?.revision ?? 0}`}
                      alt="预览 Logo"
                      className="h-6 max-w-[140px] object-contain"
                    />
                  ) : (
                    <span className="text-[14px] font-semibold">社区示例</span>
                  )}
                  <span
                    className="rounded-[4px] px-2 py-0.5 text-[12px] text-white"
                    style={{ backgroundColor: ACCENT_PREVIEW[form.accent] ?? "#334155" }}
                  >
                    发布
                  </span>
                </div>
                <p
                  className="m-0 leading-6"
                  style={{
                    fontSize: form.fontSize === "sm" ? "13px" : form.fontSize === "lg" ? "16px" : "14px",
                  }}
                >
                  预览当前默认主题、强调色与字号。访客仍可在顶栏「显示偏好」中覆盖个人设置。
                </p>
              </div>
            </div>

            {history.length > 0 ? (
              <div className="of-panel space-y-2.5 p-5" aria-label="历史修订">
                <h2 className="m-0 flex items-center gap-1.5 text-[15px] font-semibold text-[var(--text)]">
                  <History className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" />
                  <span>发布历史</span>
                </h2>
                <ul className="m-0 list-none divide-y divide-[var(--border)] p-0 text-[12px]">
                  {history.slice(0, 6).map((item) => {
                    const summaryParts: string[] = [];
                    if (item.values.logoId) summaryParts.push(`Logo #${item.values.logoId}`);
                    if (item.values.darkLogoId) summaryParts.push(`深色 #${item.values.darkLogoId}`);
                    if (item.values.iconId) summaryParts.push(`图标 #${item.values.iconId}`);
                    if (item.values.ogId) summaryParts.push(`OG #${item.values.ogId}`);
                    const assetSummary = summaryParts.length > 0 ? summaryParts.join(" · ") : "默认文字标";
                    return (
                    <li key={item.revision} data-history-revision={item.revision} className="flex items-center justify-between gap-2 py-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="of-num font-semibold text-[var(--text)]">r{item.revision}</span>
                          <Badge tone={item.state === "published" ? "good" : "neutral"}>
                            {STATE_LABELS[item.state] ?? item.state}
                          </Badge>
                        </div>
                        <div className="truncate text-[var(--text)]/80">{assetSummary}</div>
                        <div className="truncate text-[var(--muted)]">
                          {formatAdminDateTime(item.updatedAt)}
                        </div>
                      </div>
                      {item.state !== "published" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setRevertRev(String(item.revision));
                            setDialogError(null);
                            setMode("revert");
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>回退</span>
                        </Button>
                      ) : null}
                    </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </aside>
        </div>
      )}

      <ReasonConfirmDialog
        open={Boolean(mode)}
        onOpenChange={(open) => {
          if (!open) setMode(null);
        }}
        title={mode === "draft" ? "保存外观草稿" : mode === "publish" ? "发布外观与品牌配置" : `回退外观至 r${revertRev}`}
        targetSummary="brand 配置分区"
        impactCount={1}
        reversibleNote="历史修订随时可回退"
        destructive={mode !== "draft"}
        loading={busy}
        error={dialogError}
        onConfirm={handleConfirm}
      />
    </div>
  );
}
