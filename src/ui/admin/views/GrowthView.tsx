"use client";

import * as React from "react";
import { ChevronDown, History, RefreshCw, RotateCcw, Undo2 } from "lucide-react";
import {
  GrowthEventsSchema,
  GrowthLevelsArraySchema,
  GrowthRepairSchema,
} from "@/contracts/settings";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  ErrorState,
  Field,
  Input,
  Textarea,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import { formatAdminDateTime } from "../format";
import { hasAdminRole, type AdminRole } from "../nav";
import {
  GrowthVisualEditor,
  validateGrowthRules,
  type GrowthRulesValue,
} from "../growth/GrowthVisualEditor";

interface GrowthHistoryItem {
  revision: string;
  levelCount: number;
  createdAt: string;
}

interface GrowthPayload {
  revision?: string | number;
  version?: number;
  state?: string;
  values?: GrowthRulesValue;
  levels?: GrowthRulesValue["levels"];
  events?: GrowthRulesValue["events"];
  repair?: GrowthRulesValue["repair"];
  history?: GrowthHistoryItem[];
}

interface GrowthPreviewImpact {
  mode: "preview";
  affectedUsers: number;
  upgrades: number;
  downgrades: number;
  unchanged: number;
  levelDistribution: Array<{ level: number; name: string; count: number }>;
}

const DEFAULT_EVENTS: GrowthRulesValue["events"] = {
  checkin: 5,
  streak: { "7": 10, "30": 30 },
  topic: { xp: 5, cap: 2 },
  like: { xp: 1, cap: 10 },
  accepted: { xp: 15, cap: 2 },
  dailyContributionCap: 40,
  matureHours: 24,
};

const DEFAULT_REPAIR: GrowthRulesValue["repair"] = {
  monthlyQuota: 1,
  lookbackDays: 7,
};

function normalizeGrowthPayload(payload: GrowthPayload): GrowthRulesValue {
  const src = payload.values ?? {
    levels: payload.levels,
    events: payload.events,
    repair: payload.repair,
  };
  return {
    levels: Array.isArray(src.levels) ? src.levels : [],
    events: src.events ?? DEFAULT_EVENTS,
    repair: src.repair ?? DEFAULT_REPAIR,
  };
}

export function GrowthView({ role }: { role: AdminRole }) {
  const toast = useToast();
  const [data, setData] = React.useState<GrowthPayload | null>(null);
  const [rules, setRules] = React.useState<GrowthRulesValue | null>(null);
  const [savedSnapshot, setSavedSnapshot] = React.useState("");
  const [previewImpact, setPreviewImpact] = React.useState<GrowthPreviewImpact | null>(null);
  const [jsonText, setJsonText] = React.useState("");
  const [jsonSyncError, setJsonSyncError] = React.useState<string | null>(null);
  const [revertRev, setRevertRev] = React.useState("1");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [mode, setMode] = React.useState<"preview" | "publish" | "revert" | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  // 所有者独占 XP 手工调账
  const [adjUserId, setAdjUserId] = React.useState("");
  const [adjQuantity, setAdjQuantity] = React.useState("");
  const [adjCaseId, setAdjCaseId] = React.useState("");
  const [adjConfirmOpen, setAdjConfirmOpen] = React.useState(false);
  const [adjError, setAdjError] = React.useState<string | null>(null);

  const currentSnapshot = React.useMemo(() => (rules ? JSON.stringify(rules) : ""), [rules]);
  const isDirty = Boolean(rules) && currentSnapshot !== savedSnapshot;

  const validation = React.useMemo(
    () =>
      rules
        ? validateGrowthRules(rules)
        : { ok: true, errors: [], rowErrors: {} as Record<number, string[]> },
    [rules],
  );

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    setJsonSyncError(null);
    const res = await apiRequest<GrowthPayload>("/api/admin/growth", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setData(res.data);
    const normalized = normalizeGrowthPayload(res.data);
    setRules(normalized);
    setSavedSnapshot(JSON.stringify(normalized));
    setJsonText(JSON.stringify(normalized, null, 2));
    const currentRevNum = Number(res.data.revision ?? 1);
    if (Number.isFinite(currentRevNum) && currentRevNum > 1) {
      setRevertRev(String(currentRevNum - 1));
    } else {
      setRevertRev("1");
    }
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

  React.useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const handleVisualChange = React.useCallback((next: GrowthRulesValue) => {
    setRules(next);
    setJsonText(JSON.stringify(next, null, 2));
    setJsonSyncError(null);
  }, []);

  const handleJsonChange = (raw: string) => {
    setJsonText(raw);
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setJsonSyncError("顶层必须是包含 levels、events、repair 的 JSON 对象");
        return;
      }
      const obj = parsed as Record<string, unknown>;
      const lv = GrowthLevelsArraySchema.safeParse(obj.levels);
      const ev = GrowthEventsSchema.safeParse(obj.events);
      const rp = GrowthRepairSchema.safeParse(obj.repair);
      if (!lv.success || !ev.success || !rp.success) {
        const firstIssue =
          (!lv.success && lv.error.issues[0]?.message) ||
          (!ev.success && ev.error.issues[0]?.message) ||
          (!rp.success && rp.error.issues[0]?.message) ||
          "规则结构未通过契约校验";
        setJsonSyncError(firstIssue);
        return;
      }
      const synced: GrowthRulesValue = { levels: lv.data, events: ev.data, repair: rp.data };
      setJsonSyncError(null);
      setRules(synced);
    } catch {
      setJsonSyncError("JSON 语法无效，修复后将自动同步回可视化编辑器");
    }
  };

  const handleReset = () => {
    if (!data) return;
    const normalized = normalizeGrowthPayload(data);
    setRules(normalized);
    setJsonText(JSON.stringify(normalized, null, 2));
    setJsonSyncError(null);
    toast.push({ title: "已撤销当前未保存修改", tone: "info" });
  };

  const openMode = (nextMode: "preview" | "publish" | "revert") => {
    setDialogError(null);
    if (nextMode !== "revert") {
      if (jsonSyncError) {
        toast.push({ title: `高级 JSON 存在错误：${jsonSyncError}`, tone: "danger" });
        return;
      }
      if (!validation.ok) {
        toast.push({ title: validation.errors[0] ?? "请先修正表单中的校验错误", tone: "danger" });
        return;
      }
    }
    setMode(nextMode);
  };

  const handleRuleConfirm = async (reason: string) => {
    if (!mode) return;
    setDialogError(null);
    let fields: unknown;
    if (mode === "revert") {
      const rev = Number(revertRev);
      if (!Number.isInteger(rev) || rev < 1) {
        setDialogError("请输入有效的历史修订号（正整数）");
        return;
      }
      fields = { revision: rev };
    } else {
      if (!rules || !validation.ok) {
        setDialogError(validation.errors[0] ?? "规则校验未通过");
        return;
      }
      fields = {
        levels: rules.levels,
        events: rules.events,
        repair: rules.repair,
      };
    }

    setBusy(true);
    const res = await apiRequest<GrowthPreviewImpact | GrowthPayload>("/api/admin/growth", {
      method: "PUT",
      body: { mode, reason, fields },
      idempotencyKey: makeIdempotencyKey("growth"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    if (mode === "preview" && res.data && "mode" in res.data && res.data.mode === "preview") {
      setPreviewImpact(res.data);
      toast.push({ title: "影响评估试算完成，未改动线上数据", tone: "success" });
      setMode(null);
      return;
    }
    setPreviewImpact(null);
    toast.push({
      title: mode === "publish" ? "成长规则已正式发布" : "成长规则已回退至指定修订",
      tone: "success",
    });
    setMode(null);
    await load();
  };

  const handleAdjust = async (reason: string) => {
    setAdjError(null);
    const qty = Number(adjQuantity);
    if (!/^\d+$/.test(adjUserId.trim()) || !/^\d+$/.test(adjCaseId.trim())) {
      setAdjError("用户 ID 与关联案件 ID 必须为十进制整数");
      return;
    }
    if (!Number.isInteger(qty) || qty === 0 || qty < -1000 || qty > 1000) {
      setAdjError("XP 调整量须为 -1000 至 1000 之间的非零整数");
      return;
    }
    setBusy(true);
    const res = await apiRequest("/api/admin/growth/adjust", {
      method: "POST",
      body: {
        userId: adjUserId.trim(),
        quantity: qty,
        caseId: adjCaseId.trim(),
        reason,
      },
      idempotencyKey: makeIdempotencyKey("xpadj"),
    });
    setBusy(false);
    if (!res.ok) {
      setAdjError(res.message);
      return;
    }
    toast.push({ title: "XP 调账已入账并写入审计日志", tone: "success" });
    setAdjConfirmOpen(false);
    setAdjUserId("");
    setAdjQuantity("");
    setAdjCaseId("");
  };

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="成长规则"
        description="可视化配置 Lv.1–10 等级门槛与权益、签到与互动奖励分值以及补签配额，支持试算影响评估与版本回退。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isDirty ? (
              <Button variant="ghost" size="sm" onClick={handleReset}>
                <Undo2 className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>撤销更改</span>
              </Button>
            ) : null}
            <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
              <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>刷新</span>
            </Button>
          </div>
        }
      />

      <section className="of-panel space-y-5 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[17px] font-semibold text-[var(--text)]">等级、签到与奖励配置</h2>
            {data?.revision !== undefined ? (
              <Badge tone="good">已发布 · 修订 r{data.revision}</Badge>
            ) : null}
            {isDirty ? <Badge tone="warn">未保存修改</Badge> : null}
          </div>
        </div>

        {error ? (
          <ErrorState
            title="加载成长规则失败"
            reason={error.message}
            requestId={error.requestId}
            action={
              <Button variant="secondary" onClick={() => void load()}>
                重试
              </Button>
            }
          />
        ) : loading && !rules ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载成长规则…</div>
        ) : rules ? (
          <>
            {previewImpact ? (
              <div
                role="status"
                className="space-y-3 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] p-4 text-[13px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--mod-text)]">
                    预览影响评估（仅试算，未改动线上等级或规则）
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => setPreviewImpact(null)}>
                    收起评估
                  </Button>
                </div>
                <div className="flex flex-wrap gap-4 text-[var(--text)]">
                  <span>
                    受影响总人数：<strong className="of-num">{previewImpact.affectedUsers}</strong> 人
                  </span>
                  <span>
                    预计升级：<strong className="of-num text-[var(--good)]">{previewImpact.upgrades}</strong> 人
                  </span>
                  <span>
                    预计降级：<strong className="of-num text-[var(--danger)]">{previewImpact.downgrades}</strong> 人
                  </span>
                  <span>
                    等级不变：<strong className="of-num">{previewImpact.unchanged}</strong> 人
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {previewImpact.levelDistribution.map((d) => (
                    <Badge key={d.level} tone="neutral">
                      Lv.{d.level} {d.name}：{d.count} 人
                    </Badge>
                  ))}
                </div>
              </div>
            ) : null}

            <GrowthVisualEditor
              value={rules}
              validation={validation}
              onChange={handleVisualChange}
            />

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  disabled={!validation.ok || Boolean(jsonSyncError)}
                  onClick={() => openMode("preview")}
                >
                  预览影响评估
                </Button>
                <Button
                  variant="primary"
                  disabled={!validation.ok || Boolean(jsonSyncError)}
                  onClick={() => openMode("publish")}
                >
                  发布规则
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="growth-revert-rev" className="text-[13px] text-[var(--muted)]">
                  回退至修订号
                </label>
                <Input
                  id="growth-revert-rev"
                  aria-label="回退修订号"
                  type="number"
                  min={1}
                  value={revertRev}
                  onChange={(e) => setRevertRev(e.target.value)}
                  className="w-24"
                />
                <Button variant="danger" onClick={() => openMode("revert")}>
                  <RotateCcw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                  <span>回退</span>
                </Button>
              </div>
            </div>

            {data?.history && data.history.length > 0 ? (
              <div className="border-t border-[var(--border)] pt-4">
                <div className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                  <History className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" />
                  <span>历史发布修订</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {data.history.slice(0, 8).map((item) => {
                    const isCurrent = String(data.revision) === String(item.revision);
                    return (
                      <div
                        key={item.revision}
                        className="inline-flex items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/50 px-2.5 py-1.5 text-[12px]"
                      >
                        <span className="of-num font-semibold text-[var(--text)]">r{item.revision}</span>
                        <span className="of-num text-[var(--muted)]">{item.levelCount} 档</span>
                        <span className="text-[var(--muted)]">{formatAdminDateTime(item.createdAt)}</span>
                        {isCurrent ? (
                          <Badge tone="good">当前生效</Badge>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setRevertRev(String(item.revision));
                              openMode("revert");
                            }}
                          >
                            回退到此版
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* 默认折叠的高级 JSON 模式 */}
            <details className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/35 px-4 py-3">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[13px] font-medium text-[var(--muted)] select-none">
                <span>高级模式：原始 JSON（仅供排障）</span>
                <ChevronDown className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
              </summary>
              <div className="mt-3">
                <Field
                  id="growth-rules-json"
                  label="成长规则原始 JSON（包含 levels、events、repair，与上方表格双向同步）"
                  hint="修改后若通过契约校验将自动同步到可视化编辑器。"
                  error={jsonSyncError ?? undefined}
                >
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={14}
                      value={jsonText}
                      onChange={(e) => handleJsonChange(e.target.value)}
                      className="font-mono text-[14px]"
                    />
                  )}
                </Field>
              </div>
            </details>
          </>
        ) : null}
      </section>

      {hasAdminRole(role, "owner") ? (
        <section className="of-panel space-y-4 p-5">
          <div>
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">
              XP 手工调账（仅所有者）
            </h2>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              必须关联真实案件 ID 与书面原因，严格写入不可变成长流水与审计日志；如需更正请再次冲正，不可删改历史流水。
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field id="adj-uid" label="目标用户 ID" required>
              {(props) => (
                <Input
                  {...props}
                  placeholder="例如 10001"
                  value={adjUserId}
                  onChange={(e) => setAdjUserId(e.target.value)}
                />
              )}
            </Field>
            <Field id="adj-qty" label="增减 XP（-1000 至 1000，非零）" required>
              {(props) => (
                <Input
                  {...props}
                  type="number"
                  min={-1000}
                  max={1000}
                  placeholder="正数增加，负数扣减"
                  value={adjQuantity}
                  onChange={(e) => setAdjQuantity(e.target.value)}
                />
              )}
            </Field>
            <Field id="adj-case" label="关联案件 ID" required>
              {(props) => (
                <Input
                  {...props}
                  placeholder="审核或申诉案件编号"
                  value={adjCaseId}
                  onChange={(e) => setAdjCaseId(e.target.value)}
                />
              )}
            </Field>
          </div>
          <div>
            <Button
              variant="danger"
              onClick={() => {
                setAdjError(null);
                setAdjConfirmOpen(true);
              }}
            >
              提交 XP 调账
            </Button>
          </div>
        </section>
      ) : null}

      <ReasonConfirmDialog
        open={Boolean(mode)}
        onOpenChange={(open) => {
          if (!open) setMode(null);
        }}
        title={
          mode === "preview"
            ? "试算成长规则影响评估"
            : mode === "publish"
              ? "发布成长规则"
              : `回退成长规则至修订 r${revertRev}`
        }
        targetSummary={`成长规则（当前修订 r${data?.revision ?? 0}）`}
        impactCount={1}
        reversibleNote={
          mode === "preview"
            ? "仅试算受影响人数与等级分布，不会改动线上数据"
            : "发布后保留历史修订记录，随时可回退"
        }
        destructive={mode !== "preview"}
        loading={busy}
        error={dialogError}
        onConfirm={handleRuleConfirm}
      />

      <ReasonConfirmDialog
        open={adjConfirmOpen}
        onOpenChange={setAdjConfirmOpen}
        title="确认执行 XP 手工调账"
        targetSummary={`用户 #${adjUserId || "?"}（${adjQuantity || "?"} XP，关联案件 #${adjCaseId || "?"}）`}
        impactCount={1}
        reversibleNote="不可直接删除流水，如需修正须再次发起冲正调账"
        destructive
        loading={busy}
        error={adjError}
        onConfirm={handleAdjust}
      />
    </div>
  );
}
