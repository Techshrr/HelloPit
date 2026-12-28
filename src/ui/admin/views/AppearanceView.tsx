"use client";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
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

const ACCENT_PREVIEW: Record<string, string> = {
  slate: "#334155",
  blue: "#1d4ed8",
  indigo: "#4338ca",
  emerald: "#066347",
  amber: "#8b490c",
  rose: "#be123c",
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
    state: string;
    updatedAt: string | null;
  } | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [mode, setMode] = React.useState<"draft" | "publish" | "revert" | null>(null);
  const [revertRev, setRevertRev] = React.useState("1");
  const [busy, setBusy] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<{
      revision: number;
      version: number;
      publishedVersion?: number;
      state: string;
      updatedAt: string | null;
      values: BrandValues;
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
      state: res.data.state,
      updatedAt: res.data.updatedAt,
    });
    if (res.data.values) setForm(res.data.values);
    setRevertRev(res.data.revision > 1 ? String(res.data.revision - 1) : "1");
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
    toast.push({
      title: mode === "draft" ? "外观草稿已保存" : mode === "publish" ? "外观品牌已发布" : "外观已回退",
      tone: "success",
    });
    setMode(null);
    await load();
  };

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="外观与品牌"
        description="配置默认主题、强调色、字号、版式宽度与品牌 Logo 素材 ID。支持草稿预览、发布与版本回退。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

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
          <section className="of-panel space-y-4 p-5">
            {meta ? (
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <Badge tone={meta.state === "published" ? "good" : "warn"}>{meta.state}</Badge>
                <span className="of-num text-[var(--muted)]">修订 r{meta.revision} · v{meta.version}</span>
                <span className="text-[var(--muted)]">{formatAdminDateTime(meta.updatedAt)}</span>
              </div>
            ) : null}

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
                    <option value="slate">石板灰（slate）</option>
                    <option value="blue">海蓝（blue）</option>
                    <option value="indigo">靛蓝（indigo）</option>
                    <option value="emerald">祖母绿（emerald）</option>
                    <option value="amber">琥珀（amber）</option>
                    <option value="rose">玫红（rose）</option>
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
              <Field id="brand-logo" label="浅色 Logo 素材 ID">
                {(props) => <Input {...props} value={form.logoId ?? ""} onChange={(e) => setForm({ ...form, logoId: e.target.value || null })} placeholder="留空使用站名排字" />}
              </Field>
              <Field id="brand-dark-logo" label="深色 Logo 素材 ID">
                {(props) => <Input {...props} value={form.darkLogoId ?? ""} onChange={(e) => setForm({ ...form, darkLogoId: e.target.value || null })} placeholder="留空优先文字" />}
              </Field>
              <Field id="brand-icon" label="站点图标素材 ID">
                {(props) => <Input {...props} value={form.iconId ?? ""} onChange={(e) => setForm({ ...form, iconId: e.target.value || null })} placeholder="禁上传 SVG，仅 PNG/ICO" />}
              </Field>
              <Field id="brand-og" label="默认分享图 OG 素材 ID">
                {(props) => <Input {...props} value={form.ogId ?? ""} onChange={(e) => setForm({ ...form, ogId: e.target.value || null })} />}
              </Field>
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
                <Button variant="secondary" onClick={() => { setDialogError(null); setMode("draft"); }}>
                  保存草稿
                </Button>
                <Button variant="primary" onClick={() => { setDialogError(null); setMode("publish"); }}>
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
                <Button variant="danger" onClick={() => { setDialogError(null); setMode("revert"); }}>
                  回退
                </Button>
              </div>
            </div>
          </section>

          <aside className="of-panel space-y-3 p-5" aria-label="外观草稿预览">
            <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">草稿即时预览</h2>
            <div
              className="rounded-[var(--radius-control)] border border-[var(--border)] p-4"
              style={{
                backgroundColor: form.theme === "dark" ? "#10161d" : "#f3f5f7",
                color: form.theme === "dark" ? "#ecf1f7" : "#192633",
              }}
            >
              <div
                className="mb-3 flex items-center justify-between rounded-[6px] border px-3 py-2"
                style={{
                  backgroundColor: form.theme === "dark" ? "#19212b" : "#ffffff",
                  borderColor: form.theme === "dark" ? "#354352" : "#dfe5ea",
                }}
              >
                <span className="text-[14px] font-semibold">社区示例</span>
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
                这是当前强调色（{form.accent}）、字号（{form.fontSize}）与版面宽度（{form.width}）的静态预览。
              </p>
            </div>
            <p className="m-0 text-[12px] text-[var(--muted)]">
              访客仍可在页头外观菜单中覆盖个人明暗、字号与宽度偏好。
            </p>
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
