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
  Textarea,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import { hasAdminRole, type AdminRole } from "../nav";

interface GrowthPayload {
  revision?: number;
  version?: number;
  state?: string;
  values?: {
    levels?: unknown;
    events?: unknown;
    repair?: unknown;
  };
  levels?: unknown;
  events?: unknown;
  repair?: unknown;
}

interface GrowthPreviewImpact {
  mode: "preview";
  affectedUsers: number;
  upgrades: number;
  downgrades: number;
  unchanged: number;
  levelDistribution: Array<{ level: number; name: string; count: number }>;
}

export function GrowthView({ role }: { role: AdminRole }) {
  const toast = useToast();
  const [data, setData] = React.useState<GrowthPayload | null>(null);
  const [previewImpact, setPreviewImpact] = React.useState<GrowthPreviewImpact | null>(null);
  const [jsonText, setJsonText] = React.useState("");
  const [revertRev, setRevertRev] = React.useState("1");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [mode, setMode] = React.useState<"preview" | "publish" | "revert" | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  // owner 独占 XP 手工调账
  const [adjUserId, setAdjUserId] = React.useState("");
  const [adjQuantity, setAdjQuantity] = React.useState("");
  const [adjCaseId, setAdjCaseId] = React.useState("");
  const [adjConfirmOpen, setAdjConfirmOpen] = React.useState(false);
  const [adjError, setAdjError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<GrowthPayload>("/api/admin/growth", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setData(res.data);
    const ruleObj = res.data.values ?? {
      levels: res.data.levels ?? [],
      events: res.data.events ?? {},
      repair: res.data.repair ?? {},
    };
    setJsonText(JSON.stringify(ruleObj, null, 2));
    if (res.data.revision && res.data.revision > 1) {
      setRevertRev(String(res.data.revision - 1));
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

  const handleRuleConfirm = async (reason: string) => {
    if (!mode) return;
    setDialogError(null);
    let fields: unknown;
    if (mode === "revert") {
      fields = { revision: Math.max(1, Number(revertRev) || 1) };
    } else {
      try {
        fields = JSON.parse(jsonText);
      } catch {
        setDialogError("JSON 格式无效，请检查语法");
        return;
      }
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
      toast.push({ title: "规则预览已完成，未改动线上数据", tone: "success" });
      setMode(null);
      return;
    }
    setPreviewImpact(null);
    toast.push({
      title: mode === "publish" ? "成长规则已发布" : "规则已回退",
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
    toast.push({ title: "XP 调账已入账并写入审计", tone: "success" });
    setAdjConfirmOpen(false);
    setAdjUserId("");
    setAdjQuantity("");
    setAdjCaseId("");
  };

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="成长规则"
        description="管理 Lv.1–10 等级门槛与权益、获取事件分值与补签配额。不得把成长值等同钱包，亦不得按等级分配后台角色。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      <section className="of-panel space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">等级与事件配置（JSON）</h2>
          {data?.revision !== undefined ? (
            <Badge tone="neutral">当前修订 r{data.revision}</Badge>
          ) : null}
        </div>

        {error ? (
          <ErrorState
            title="加载成长规则失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && !data ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载规则…</div>
        ) : (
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
                    关闭
                  </Button>
                </div>
                <div className="flex flex-wrap gap-3 text-[var(--text)]">
                  <span>受影响：<strong className="of-num">{previewImpact.affectedUsers}</strong> 人</span>
                  <span>升级：<strong className="of-num text-[var(--good)]">{previewImpact.upgrades}</strong></span>
                  <span>降级：<strong className="of-num text-[var(--danger)]">{previewImpact.downgrades}</strong></span>
                  <span>不变：<strong className="of-num">{previewImpact.unchanged}</strong></span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {previewImpact.levelDistribution.map((d) => (
                    <Badge key={d.level} tone="neutral">
                      Lv.{d.level} {d.name}：{d.count}
                    </Badge>
                  ))}
                </div>
              </div>
            ) : null}

            <Field
              id="growth-rules-json"
              label="rules（包含 levels、events、repair）"
              hint="等级编号须连续递增、首档 Lv.1 minXp=0、后续 minXp 严格递增且权益单调不降。"
            >
              {(props) => (
                <Textarea
                  {...props}
                  rows={16}
                  value={jsonText}
                  onChange={(e) => setJsonText(e.target.value)}
                  className="font-mono text-[14px]"
                />
              )}
            </Field>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => { setDialogError(null); setMode("preview"); }}>
                  校验预览
                </Button>
                <Button variant="primary" onClick={() => { setDialogError(null); setMode("publish"); }}>
                  发布规则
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
          </>
        )}
      </section>

      {hasAdminRole(role, "owner") ? (
        <section className="of-panel space-y-4 p-5">
          <div>
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">
              XP 手工调账（仅所有者）
            </h2>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              必须关联真实案件 ID 与书面原因，严格写入不可变成长流水与审计日志。
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field id="adj-uid" label="目标用户 ID" required>
              {(props) => <Input {...props} value={adjUserId} onChange={(e) => setAdjUserId(e.target.value)} />}
            </Field>
            <Field id="adj-qty" label="增减 XP（-1000~1000 非零）" required>
              {(props) => <Input {...props} type="number" min={-1000} max={1000} value={adjQuantity} onChange={(e) => setAdjQuantity(e.target.value)} />}
            </Field>
            <Field id="adj-case" label="关联案件 ID" required>
              {(props) => <Input {...props} value={adjCaseId} onChange={(e) => setAdjCaseId(e.target.value)} />}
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
        title={mode === "preview" ? "预览成长规则变更" : mode === "publish" ? "发布成长规则" : `回退成长规则至 r${revertRev}`}
        targetSummary="growth 规则配置"
        impactCount={1}
        reversibleNote="发布后保留历史修订，随时可回退"
        destructive={mode !== "preview"}
        loading={busy}
        error={dialogError}
        onConfirm={handleRuleConfirm}
      />

      <ReasonConfirmDialog
        open={adjConfirmOpen}
        onOpenChange={setAdjConfirmOpen}
        title="确认执行 XP 手工调账"
        targetSummary={`用户 #${adjUserId || "?"}（${adjQuantity || "?"} XP，案件 #${adjCaseId || "?"}）`}
        impactCount={1}
        reversibleNote="不可直接删除流水，如需修正须再次冲正调账"
        destructive
        loading={busy}
        error={adjError}
        onConfirm={handleAdjust}
      />
    </div>
  );
}
