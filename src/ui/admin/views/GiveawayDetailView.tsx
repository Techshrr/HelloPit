"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import { getEntryModeLabel } from "@/ui/giveaways/labels";
import {
  GIVEAWAY_STATE_LABELS,
  GIVEAWAY_STATE_TONES,
  formatAdminDateTime,
  formatShortDate,
} from "../format";
import { hasAdminRole, type AdminRole } from "../nav";

interface GiveawayDetail {
  id: string;
  title: string;
  description: string;
  state: string;
  reason: string | null;
  official: boolean;
  entryMode: string;
  allowOp: boolean;
  resultVisibility: string;
  ownerId: string;
  ownerUsername: string;
  reviewerId: string | null;
  topicId: string | null;
  startsAt: string;
  closesAt: string;
  drawAt: string;
  maxEntries: number;
  minimum: number;
  rulesRevision: number;
  version: number;
  stock: Record<string, unknown>;
  entryCounts: Record<string, number>;
  awardCounts: Record<string, number>;
  draw: {
    id: string;
    snapshotId: string;
    eligibleCount: number;
    state: string;
    frozenAt: string;
    committedAt: string | null;
    nextPosition: number;
  } | null;
  snapshots: Array<{
    id: string;
    revision: number;
    status: string;
    cutoffAt: string;
    reason: string | null;
    candidateCount: number;
  }>;
}

type ReviewDecision = "approve" | "return" | "pause" | "resume" | "cancel";

export function GiveawayDetailView({
  giveawayId,
  actorRole,
}: {
  giveawayId: string;
  actorRole: AdminRole;
}) {
  const toast = useToast();
  const [detail, setDetail] = React.useState<GiveawayDetail | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [reviewAction, setReviewAction] = React.useState<ReviewDecision | null>(null);
  const [confirmSoloOfficial, setConfirmSoloOfficial] = React.useState(false);
  const [retryOpen, setRetryOpen] = React.useState(false);

  // 资格复核（基于争议案件）
  const [entryCaseId, setEntryCaseId] = React.useState("");
  const [entryDecision, setEntryDecision] = React.useState<"reinstate" | "exclude">("reinstate");
  const [entryConfirmOpen, setEntryConfirmOpen] = React.useState(false);

  // owner 履约与查看地址
  const [awardIdInput, setAwardIdInput] = React.useState("");
  const [carrier, setCarrier] = React.useState("");
  const [tracking, setTracking] = React.useState("");
  const [awardAction, setAwardAction] = React.useState<"address" | "deliver" | null>(null);
  const [revealedAddress, setRevealedAddress] = React.useState<Record<string, unknown> | null>(null);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<GiveawayDetail>(`/api/admin/giveaways/${giveawayId}`, {
      method: "GET",
    });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setDetail(res.data);
  }, [giveawayId]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const handleReview = async (reason: string) => {
    if (!reviewAction || !detail) return;
    setBusy(true);
    setDialogError(null);
    const res = await apiRequest(`/api/admin/giveaways/${detail.id}/review`, {
      method: "POST",
      body: {
        decision: reviewAction,
        reason,
        ...(confirmSoloOfficial ? { confirmSoloOfficial: true } : {}),
      },
      ifMatchVersion: detail.version,
      idempotencyKey: makeIdempotencyKey("garev"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    toast.push({ title: "活动状态已更新", tone: "success" });
    setReviewAction(null);
    setConfirmSoloOfficial(false);
    await load();
  };

  const handleRetryDraw = async (reason: string) => {
    if (!detail) return;
    setBusy(true);
    setDialogError(null);
    const res = await apiRequest(`/api/admin/giveaways/${detail.id}/retry`, {
      method: "POST",
      body: { reason },
      idempotencyKey: makeIdempotencyKey("garetry"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    toast.push({ title: "开奖作业重试已提交", tone: "success" });
    setRetryOpen(false);
    await load();
  };

  const handleReviewEntry = async (reason: string) => {
    if (!detail) return;
    if (!/^\d+$/.test(entryCaseId.trim())) {
      setDialogError("请输入有效的争议案件 ID（十进制整数）");
      return;
    }
    setBusy(true);
    setDialogError(null);
    const res = await apiRequest(`/api/admin/giveaways/${detail.id}/review-entry`, {
      method: "POST",
      body: {
        caseId: entryCaseId.trim(),
        decision: entryDecision,
        reason,
      },
      idempotencyKey: makeIdempotencyKey("gaent"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    toast.push({ title: "争议资格复核完成并生成新快照版本", tone: "success" });
    setEntryConfirmOpen(false);
    setEntryCaseId("");
    await load();
  };

  const handleAwardConfirm = async (reason: string) => {
    if (!awardAction || !/^\d+$/.test(awardIdInput.trim())) {
      setDialogError("请输入有效的奖品发放 ID（十进制整数）");
      return;
    }
    setBusy(true);
    setDialogError(null);
    if (awardAction === "address") {
      const res = await apiRequest<Record<string, unknown>>(
        `/api/admin/awards/${awardIdInput.trim()}/address`,
        {
          method: "POST",
          body: { reason },
          idempotencyKey: makeIdempotencyKey("awaddr"),
        },
      );
      setBusy(false);
      if (!res.ok) {
        setDialogError(res.message);
        return;
      }
      setRevealedAddress(res.data);
      toast.push({ title: "已按需解密收件信息并记录审计", tone: "warn" });
      setAwardAction(null);
    } else {
      if (!carrier.trim() || !tracking.trim()) {
        setBusy(false);
        setDialogError("请填写承运商与运单号");
        return;
      }
      const res = await apiRequest(`/api/admin/awards/${awardIdInput.trim()}/deliver`, {
        method: "POST",
        body: {
          payload: { carrier: carrier.trim(), tracking: tracking.trim() },
          reason,
        },
        idempotencyKey: makeIdempotencyKey("awdel"),
      });
      setBusy(false);
      if (!res.ok) {
        setDialogError(res.message);
        return;
      }
      toast.push({ title: "已记录奖品发放", tone: "success" });
      setAwardAction(null);
      setCarrier("");
      setTracking("");
      await load();
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2 text-[13px]">
        <Link href="/admin/giveaways" className="inline-flex items-center gap-1 text-[var(--link)] hover:underline">
          <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          <span>返回活动列表</span>
        </Link>
      </div>

      <AdminPageHeader
        title={detail ? `${detail.title}（#${detail.id}）` : `活动 #${giveawayId}`}
        description="永不回显数字码明文或未授权收件资料。所有审核与履约操作须已完成近期二步认证。"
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
            title="加载活动详情失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        </div>
      ) : loading && !detail ? (
        <div className="of-panel p-8 text-center text-[14px] text-[var(--muted)]">正在加载活动详情…</div>
      ) : !detail ? (
        <div className="of-panel">
          <EmptyState title="活动不存在" />
        </div>
      ) : (
        <>
          <section className="of-panel space-y-4 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={GIVEAWAY_STATE_TONES[detail.state] ?? "neutral"}>
                {GIVEAWAY_STATE_LABELS[detail.state] ?? detail.state}
              </Badge>
              {detail.official ? <Badge tone="link">官方活动</Badge> : null}
              <Badge tone="neutral">规则 r{detail.rulesRevision}</Badge>
              <Badge tone="neutral">版本 v{detail.version}</Badge>
              <Badge tone="neutral">参与方式：{getEntryModeLabel(detail.entryMode)}</Badge>
            </div>
            <dl className="grid grid-cols-1 gap-3 text-[13px] sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <dt className="text-[var(--muted)]">主办方</dt>
                <dd className="m-0">@{detail.ownerUsername}（#{detail.ownerId}）</dd>
              </div>
              <div>
                <dt className="text-[var(--muted)]">报名起止</dt>
                <dd className="m-0">{formatShortDate(detail.startsAt)} ~ {formatShortDate(detail.closesAt)}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted)]">计划开奖</dt>
                <dd className="m-0">{formatAdminDateTime(detail.drawAt)}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted)]">人数要求</dt>
                <dd className="of-num m-0">最低 {detail.minimum} / 上限 {detail.maxEntries}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted)]">报名统计</dt>
                <dd className="m-0 font-mono text-[12px]">{JSON.stringify(detail.entryCounts)}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted)]">履约统计</dt>
                <dd className="m-0 font-mono text-[12px]">{JSON.stringify(detail.awardCounts)}</dd>
              </div>
            </dl>
            <div className="flex flex-wrap gap-2 border-t border-[var(--border)] pt-4">
              {(["approve", "return", "pause", "resume", "cancel"] as ReviewDecision[]).map((d) => (
                <Button
                  key={d}
                  variant={d === "approve" ? "primary" : d === "cancel" || d === "return" ? "danger" : "secondary"}
                  size="sm"
                  onClick={() => {
                    setDialogError(null);
                    setConfirmSoloOfficial(false);
                    setReviewAction(d);
                  }}
                >
                  {d === "approve"
                    ? "审核通过"
                    : d === "return"
                      ? "退回修改"
                      : d === "pause"
                        ? "暂停活动"
                        : d === "resume"
                          ? "恢复活动"
                          : "取消活动"}
                </Button>
              ))}
              {hasAdminRole(actorRole, "owner") ? (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => {
                    setDialogError(null);
                    setRetryOpen(true);
                  }}
                >
                  异常开奖重试（所有者）
                </Button>
              ) : null}
            </div>
          </section>

          <section className="of-panel space-y-3 p-5">
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">截止快照审计记录</h2>
            {detail.snapshots.length === 0 ? (
              <p className="m-0 text-[13px] text-[var(--muted)]">尚未生成截止候选快照。</p>
            ) : (
              <Table>
                <TableHeader>
                  <tr>
                    <TableHead numeric>版本</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead numeric>候选人数</TableHead>
                    <TableHead>截止时间</TableHead>
                    <TableHead>说明</TableHead>
                  </tr>
                </TableHeader>
                <TableBody>
                  {detail.snapshots.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell numeric>r{s.revision}</TableCell>
                      <TableCell>
                        <Badge tone={s.status === "active" ? "good" : "neutral"}>
                          {s.status === "active" ? "当前生效" : s.status === "superseded" ? "已替代" : s.status === "invalidated" ? "已作废" : s.status}
                        </Badge>
                      </TableCell>
                      <TableCell numeric>{s.candidateCount}</TableCell>
                      <TableCell className="text-[12px] text-[var(--muted)]">{formatShortDate(s.cutoffAt)}</TableCell>
                      <TableCell className="text-[13px]">{s.reason ?? "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </section>

          <section className="of-panel space-y-4 p-5">
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">争议资格复核（生成新快照版本）</h2>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-48">
                <Field id="ga-case-id" label="争议案件 ID">
                  {(props) => <Input {...props} value={entryCaseId} onChange={(e) => setEntryCaseId(e.target.value)} placeholder="十进制案件 ID" />}
                </Field>
              </div>
              <div className="w-44">
                <Field id="ga-entry-dec" label="复核结论">
                  {(props) => (
                    <Select {...props} value={entryDecision} onChange={(e) => setEntryDecision(e.target.value as "reinstate" | "exclude")}>
                      <option value="reinstate">恢复资格（reinstate）</option>
                      <option value="exclude">排除资格（exclude）</option>
                    </Select>
                  )}
                </Field>
              </div>
              <Button
                variant="secondary"
                onClick={() => {
                  setDialogError(null);
                  setEntryConfirmOpen(true);
                }}
              >
                提交资格复核
              </Button>
            </div>
          </section>

          {hasAdminRole(actorRole, "owner") ? (
            <section className="of-panel space-y-4 p-5">
              <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">
                收件信息查看与实物发放（仅所有者）
              </h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Field id="aw-id" label="奖品发放 ID（awardId）">
                  {(props) => <Input {...props} value={awardIdInput} onChange={(e) => setAwardIdInput(e.target.value)} />}
                </Field>
                <Field id="aw-carrier" label="承运商（发放时必填）">
                  {(props) => <Input {...props} value={carrier} onChange={(e) => setCarrier(e.target.value)} placeholder="如 顺丰速运" />}
                </Field>
                <Field id="aw-tracking" label="运单号（发放时必填）">
                  {(props) => <Input {...props} value={tracking} onChange={(e) => setTracking(e.target.value)} />}
                </Field>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setDialogError(null);
                    setRevealedAddress(null);
                    setAwardAction("address");
                  }}
                >
                  按需解密查看收件地址
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    setDialogError(null);
                    setAwardAction("deliver");
                  }}
                >
                  记录已发放
                </Button>
              </div>
              {revealedAddress ? (
                <div className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3 text-[13px]">
                  <p className="mt-0 mb-1 font-medium text-[var(--warn-text)]">
                    以下信息已记录查看审计，请勿截图或外传：
                  </p>
                  <pre className="m-0 whitespace-pre-wrap break-all font-mono text-[12px] text-[var(--text)]">
                    {JSON.stringify(revealedAddress, null, 2)}
                  </pre>
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      )}

      <ReasonConfirmDialog
        open={Boolean(reviewAction)}
        onOpenChange={(open) => {
          if (!open) setReviewAction(null);
        }}
        title={`审核活动 · ${reviewAction ?? ""}`}
        targetSummary={detail ? `活动 #${detail.id}（v${detail.version}）` : undefined}
        impactCount={1}
        destructive={reviewAction === "cancel" || reviewAction === "return" || reviewAction === "pause"}
        loading={busy}
        error={dialogError}
        extraFields={
          reviewAction === "approve" && detail?.official ? (
            <label className="inline-flex items-start gap-2 text-[13px] cursor-pointer">
              <input
                type="checkbox"
                checked={confirmSoloOfficial}
                onChange={(e) => setConfirmSoloOfficial(e.target.checked)}
                className="mt-0.5 h-4 w-4"
              />
              <span>单人站点官方活动例外确认：仅在无其他活跃管理员时允许公开标注自审发布。</span>
            </label>
          ) : null
        }
        onConfirm={handleReview}
      />

      <ReasonConfirmDialog
        open={retryOpen}
        onOpenChange={setRetryOpen}
        title="异常开奖作业重试（仅所有者）"
        targetSummary={detail ? `活动 #${detail.id}` : undefined}
        impactCount={1}
        reversibleNote="已提交的开奖结果严禁重抽，仅用于恢复未完成作业"
        loading={busy}
        error={dialogError}
        onConfirm={handleRetryDraw}
      />

      <ReasonConfirmDialog
        open={entryConfirmOpen}
        onOpenChange={setEntryConfirmOpen}
        title={`确认资格复核（${entryDecision === "reinstate" ? "恢复" : "排除"}）`}
        targetSummary={`活动 #${detail?.id ?? ""} · 案件 #${entryCaseId}`}
        impactCount={1}
        reversibleNote="将生成新的候选快照版本，旧快照保留为 superseded"
        destructive={entryDecision === "exclude"}
        loading={busy}
        error={dialogError}
        onConfirm={handleReviewEntry}
      />

      <ReasonConfirmDialog
        open={Boolean(awardAction)}
        onOpenChange={(open) => {
          if (!open) setAwardAction(null);
        }}
        title={awardAction === "address" ? "解密查看收件地址" : "记录奖品发放"}
        targetSummary={`奖品发放 #${awardIdInput}`}
        impactCount={1}
        reversibleNote={awardAction === "address" ? "本次查看将写入不可变审计日志" : "发放后将通知中奖者"}
        destructive={awardAction === "address"}
        loading={busy}
        error={dialogError}
        onConfirm={handleAwardConfirm}
      />
    </div>
  );
}
