"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ChevronDown, History, RefreshCw, RotateCcw, Undo2 } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Textarea,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import {
  formatAdminDateTime,
  settingsStateLabel,
  settingsStateTone,
} from "../format";
import { SectionForm } from "../settings/SectionForm";
import {
  formatDiffValue,
  isEditableSettingsSection,
  SETTINGS_SECTIONS,
  settingsFieldLabel,
  validateSectionValues,
  type EditableSettingsSection,
} from "../settings/section-meta";

interface SettingsHistoryItem {
  revision: number;
  state: string;
  updatedAt: string | null;
}

interface SettingsPayload {
  section: string;
  revision: number;
  version: number;
  publishedVersion?: number;
  publishedRevision?: number;
  state: string;
  values: Record<string, unknown>;
  updatedAt: string | null;
  diffPreview?: Array<{ field: string; before: string; after: string }>;
  history?: SettingsHistoryItem[];
}

interface SettingsUpdateResponse {
  id: string;
  version: number;
  revision: number;
  status: string;
  diffPreview?: Array<{ field: string; before: string; after: string }>;
}

export function SettingsView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  const rawSection = searchParams.get("section") ?? "site";
  const section: EditableSettingsSection = isEditableSettingsSection(rawSection) ? rawSection : "site";

  const [data, setData] = React.useState<SettingsPayload | null>(null);
  const [formValues, setFormValues] = React.useState<Record<string, unknown> | null>(null);
  const [savedSnapshot, setSavedSnapshot] = React.useState<string>("");
  const [jsonText, setJsonText] = React.useState("");
  const [jsonSyncError, setJsonSyncError] = React.useState<string | null>(null);
  const [revertRev, setRevertRev] = React.useState("1");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [confirmMode, setConfirmMode] = React.useState<"draft" | "publish" | "revert" | null>(null);
  const [dialogError, setDialogError] = React.useState<string | null>(null);
  const [pendingSwitchSection, setPendingSwitchSection] =
    React.useState<EditableSettingsSection | null>(null);

  const currentSnapshot = React.useMemo(
    () => (formValues ? JSON.stringify(formValues) : ""),
    [formValues],
  );
  const isDirty = Boolean(formValues) && currentSnapshot !== savedSnapshot;

  const validation = React.useMemo(() => {
    if (!formValues) return { ok: true as const, errors: [] as string[] };
    const result = validateSectionValues(section, formValues);
    if (result.ok) return { ok: true as const, errors: [] as string[] };
    return { ok: false as const, errors: result.errors };
  }, [formValues, section]);

  const load = React.useCallback(async (sec: EditableSettingsSection) => {
    setLoading(true);
    setError(null);
    setJsonSyncError(null);
    const res = await apiRequest<SettingsPayload>(
      `/api/admin/settings?section=${encodeURIComponent(sec)}`,
      { method: "GET" },
    );
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    const vals = res.data.values ?? {};
    setData(res.data);
    setFormValues(vals);
    setSavedSnapshot(JSON.stringify(vals));
    setJsonText(JSON.stringify(vals, null, 2));
    const fallbackRev =
      res.data.history?.find((h) => h.state === "archived")?.revision ??
      (res.data.revision > 1 ? res.data.revision - 1 : 1);
    setRevertRev(String(fallbackRev));
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load(section);
    });
    return () => {
      cancelled = true;
    };
  }, [load, section]);

  // 页面存在未保存更改时，拦截关闭或刷新
  React.useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const handleVisualChange = React.useCallback((next: Record<string, unknown>) => {
    setFormValues(next);
    setJsonText(JSON.stringify(next, null, 2));
    setJsonSyncError(null);
  }, []);

  const handleJsonChange = (raw: string) => {
    setJsonText(raw);
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setJsonSyncError("顶层必须是 JSON 对象");
        return;
      }
      const checked = validateSectionValues(section, parsed);
      if (!checked.ok) {
        setJsonSyncError(checked.errors[0] ?? "配置字段未通过契约校验");
        return;
      }
      setJsonSyncError(null);
      setFormValues(checked.data);
    } catch {
      setJsonSyncError("JSON 语法无效，修复后将自动同步回可视化表单");
    }
  };

  const handleResetChanges = () => {
    if (!data?.values) return;
    setFormValues(data.values);
    setJsonText(JSON.stringify(data.values, null, 2));
    setJsonSyncError(null);
    toast.push({ title: "已还原当前分区的未保存更改", tone: "info" });
  };

  const handleSelectSection = (target: EditableSettingsSection) => {
    if (target === section) return;
    if (isDirty) {
      setPendingSwitchSection(target);
      return;
    }
    router.replace(`/admin/settings?section=${target}`);
  };

  const openConfirm = (mode: "draft" | "publish" | "revert") => {
    setDialogError(null);
    if (mode !== "revert") {
      if (jsonSyncError) {
        toast.push({ title: `高级 JSON 存在错误：${jsonSyncError}`, tone: "danger" });
        return;
      }
      if (!validation.ok) {
        toast.push({ title: validation.errors[0] ?? "请先修正表单中的校验错误", tone: "danger" });
        return;
      }
    }
    setConfirmMode(mode);
  };

  const handleConfirm = async (reason: string) => {
    if (!confirmMode) return;
    setDialogError(null);
    let fields: unknown;

    if (confirmMode === "revert") {
      const rev = Number(revertRev);
      if (!Number.isInteger(rev) || rev < 1) {
        setDialogError("请输入有效的历史修订版本号（正整数）");
        return;
      }
      fields = { revision: rev };
    } else {
      if (!formValues) {
        setDialogError("配置数据尚未就绪");
        return;
      }
      const checked = validateSectionValues(section, formValues);
      if (!checked.ok) {
        setDialogError(checked.errors[0] ?? "表单校验未通过，请检查字段值");
        return;
      }
      fields = checked.data;
    }

    setBusy(true);
    const ifMatchVersion =
      confirmMode === "draft"
        ? data?.version
        : (data?.publishedVersion ?? data?.version);
    const res = await apiRequest<SettingsUpdateResponse>("/api/admin/settings", {
      method: "PUT",
      body: {
        section,
        mode: confirmMode,
        fields,
        reason,
      },
      ifMatchVersion,
      idempotencyKey: makeIdempotencyKey("cfg"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    const diffPreview = res.data.diffPreview;
    toast.push({
      title:
        confirmMode === "draft"
          ? "草稿已校验并保存"
          : confirmMode === "publish"
            ? "配置已正式发布"
            : "已回退至指定修订版本",
      tone: "success",
    });
    setConfirmMode(null);
    await load(section);
    if (diffPreview && diffPreview.length > 0) {
      setData((prev) => (prev ? { ...prev, diffPreview } : prev));
    }
  };

  const activeMeta = SETTINGS_SECTIONS.find((s) => s.key === section) ?? SETTINGS_SECTIONS[0]!;
  const pendingMeta = pendingSwitchSection
    ? SETTINGS_SECTIONS.find((s) => s.key === pendingSwitchSection)
    : null;

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="站点设置"
        description="按业务分区可视化管理全站配置，支持草稿校验、中文差异预览、正式发布与历史修订回退。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isDirty ? (
              <Button variant="ghost" size="sm" onClick={handleResetChanges}>
                <Undo2 className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>撤销更改</span>
              </Button>
            ) : null}
            <Button variant="secondary" size="sm" onClick={() => void load(section)} loading={loading}>
              <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>刷新</span>
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="设置分区">
        {SETTINGS_SECTIONS.map((s) => (
          <Button
            key={s.key}
            role="tab"
            aria-selected={s.key === section}
            variant={s.key === section ? "primary" : "secondary"}
            size="sm"
            onClick={() => handleSelectSection(s.key)}
          >
            {s.label}
          </Button>
        ))}
      </div>

      <section className="of-panel space-y-5 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="m-0 text-[17px] font-semibold text-[var(--text)]">{activeMeta.label}</h2>
              {data ? (
                <Badge tone={settingsStateTone(data.state)}>{settingsStateLabel(data.state)}</Badge>
              ) : null}
              {isDirty ? <Badge tone="warn">未保存修改</Badge> : null}
            </div>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">{activeMeta.description}</p>
          </div>
          {data ? (
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
              <span className="of-num">
                修订 r{data.revision} · 版本 v{data.version}
              </span>
              {data.updatedAt ? <span>{formatAdminDateTime(data.updatedAt)}</span> : null}
            </div>
          ) : null}
        </div>

        {error ? (
          <ErrorState
            title="加载配置失败"
            reason={error.message}
            requestId={error.requestId}
            action={
              <Button variant="secondary" onClick={() => void load(section)}>
                重试
              </Button>
            }
          />
        ) : loading && !data ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载配置…</div>
        ) : !data || !formValues ? (
          <EmptyState title="暂无配置数据" description="请尝试刷新或检查服务端配置存储。" />
        ) : (
          <>
            {data.diffPreview && data.diffPreview.length > 0 ? (
              <div
                role="status"
                className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3.5 text-[13px]"
              >
                <p className="mt-0 mb-2 font-semibold text-[var(--warn-text)]">
                  草稿差异预览（共变更 {data.diffPreview.length} 项）
                </p>
                <ul className="m-0 list-none space-y-1.5 p-0 text-[13px] text-[var(--text)]">
                  {data.diffPreview.map((d) => (
                    <li key={d.field} className="flex flex-wrap items-baseline gap-1.5">
                      <span className="font-medium">{settingsFieldLabel(section, d.field)}：</span>
                      <span className="rounded bg-[var(--surface)]/80 px-1.5 py-0.5 font-mono text-[12px] text-[var(--muted)] line-through">
                        {formatDiffValue(d.before)}
                      </span>
                      <span aria-hidden="true">→</span>
                      <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[12px] font-semibold text-[var(--text)]">
                        {formatDiffValue(d.after)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {!validation.ok ? (
              <div
                role="alert"
                className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3.5 text-[13px] text-[var(--danger)]"
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>当前表单存在 {validation.errors.length} 项待修正问题</span>
                </div>
                <ul className="mt-1.5 mb-0 list-disc space-y-0.5 pl-5">
                  {validation.errors.slice(0, 6).map((msg) => (
                    <li key={msg}>{msg}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            <SectionForm section={section} value={formValues} onChange={handleVisualChange} />

            {/* 操作工具条：草稿校验、发布与回退 */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  disabled={!validation.ok || Boolean(jsonSyncError)}
                  onClick={() => openConfirm("draft")}
                >
                  校验并存为草稿
                </Button>
                <Button
                  variant="primary"
                  disabled={!validation.ok || Boolean(jsonSyncError)}
                  onClick={() => openConfirm("publish")}
                >
                  发布配置
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="settings-revert-rev" className="text-[13px] text-[var(--muted)]">
                  回退至修订号
                </label>
                <Input
                  id="settings-revert-rev"
                  aria-label="回退目标修订号"
                  type="number"
                  min={1}
                  value={revertRev}
                  onChange={(e) => setRevertRev(e.target.value)}
                  className="w-24"
                />
                <Button variant="danger" onClick={() => openConfirm("revert")}>
                  <RotateCcw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                  <span>回退</span>
                </Button>
              </div>
            </div>

            {data.history && data.history.length > 0 ? (
              <div className="border-t border-[var(--border)] pt-4">
                <div className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                  <History className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" />
                  <span>最近发布修订</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {data.history.slice(0, 6).map((item) => (
                    <div
                      key={item.revision}
                      className="inline-flex items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/50 px-2.5 py-1.5 text-[12px]"
                    >
                      <span className="of-num font-semibold text-[var(--text)]">r{item.revision}</span>
                      <Badge tone={settingsStateTone(item.state)}>
                        {settingsStateLabel(item.state)}
                      </Badge>
                      {item.updatedAt ? (
                        <span className="text-[var(--muted)]">{formatAdminDateTime(item.updatedAt)}</span>
                      ) : null}
                      {item.state !== "published" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setRevertRev(String(item.revision));
                            openConfirm("revert");
                          }}
                        >
                          回退到此版
                        </Button>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* 默认折叠的高级 JSON 模式（仅供排障） */}
            <details className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/35 px-4 py-3">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[13px] font-medium text-[var(--muted)] select-none">
                <span>高级模式：原始 JSON（仅供排障）</span>
                <ChevronDown className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
              </summary>
              <div className="mt-3 space-y-2">
                <Field
                  id="settings-json-editor"
                  label="分区原始 JSON（与上方表单双向同步）"
                  hint="仅建议在批量核对或排障时使用；严禁在任何配置中写入密码或密钥。"
                  error={jsonSyncError ?? undefined}
                >
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={12}
                      value={jsonText}
                      onChange={(e) => handleJsonChange(e.target.value)}
                      className="font-mono text-[14px]"
                    />
                  )}
                </Field>
              </div>
            </details>
          </>
        )}
      </section>

      <ReasonConfirmDialog
        open={Boolean(confirmMode)}
        onOpenChange={(open) => {
          if (!open) setConfirmMode(null);
        }}
        title={
          confirmMode === "draft"
            ? `保存「${activeMeta.label}」草稿`
            : confirmMode === "publish"
              ? `发布「${activeMeta.label}」配置`
              : `回退「${activeMeta.label}」至修订 r${revertRev}`
        }
        targetSummary={`站点设置 · ${activeMeta.label}（当前修订 r${data?.revision ?? 0}）`}
        impactCount={1}
        reversibleNote="所有发布均保留历史修订记录，随时可回退"
        destructive={confirmMode === "revert" || confirmMode === "publish"}
        loading={busy}
        error={dialogError}
        onConfirm={handleConfirm}
      />

      <Dialog
        open={Boolean(pendingSwitchSection)}
        onOpenChange={(open) => {
          if (!open) setPendingSwitchSection(null);
        }}
        title="放弃当前未保存的修改？"
        description={`「${activeMeta.label}」存在尚未保存或发布的变更。切换到「${pendingMeta?.label ?? ""}」后，当前未保存修改将会丢失。`}
        destructive
        cancelLabel="留在本页"
        footer={
          <Button
            variant="danger"
            onClick={() => {
              const target = pendingSwitchSection;
              setPendingSwitchSection(null);
              if (target) router.replace(`/admin/settings?section=${target}`);
            }}
          >
            放弃修改并切换
          </Button>
        }
      >
        <p className="m-0 text-[13px] text-[var(--muted)]">
          如需保留本次调整，请先点击「留在本页」，再执行「校验并存为草稿」或「发布配置」。
        </p>
      </Dialog>
    </div>
  );
}
