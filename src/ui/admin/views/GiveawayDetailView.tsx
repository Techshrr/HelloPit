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
import {
  awardStatusLabel,
  awardStatusTone,
  formatAdminDateTime,
  formatShortDate,
  giveawayEntryModeLabel,
  giveawayStateLabel,
  giveawayStateTone,
  type AdminBadgeTone,
} from "../format";
import { hasAdminRole, type AdminRole } from "../nav";

const ENTRY_STATE_LABELS: Record<string, { label: string; tone: AdminBadgeTone }> = {
  entered: { label: "有效参与", tone: "good" },
  eligible: { label: "符合资格", tone: "good" },
  pending: { label: "待审", tone: "warn" },
  disputed: { label: "争议中", tone: "warn" },
  withdrawn: { label: "已退出", tone: "neutral" },
  cancelled: { label: "已取消", tone: "danger" },
  excluded: { label: "已排除", tone: "danger" },
  invalid: { label: "无效", tone: "danger" },
  ineligible: { label: "不符合资格", tone: "neutral" },
};

const AWARD_EXTRA_LABELS: Record<string, { label: string; tone: AdminBadgeTone }> = {
  declined: { label: "已放弃", tone: "neutral" },
  unclaimed: { label: "无人领取", tone: "neutral" },
};

const SNAPSHOT_STATUS_META: Record<string, { label: string; tone: AdminBadgeTone }> = {
  active: { label: "当前生效", tone: "good" },
  frozen: { label: "已冻结", tone: "warn" },
  superseded: { label: "已替代", tone: "neutral" },
  invalidated: { label: "已作废", tone: "danger" },
};

const DRAW_STATE_LABELS: Record<string, string> = {
  frozen: "已冻结",
  drawing: "开奖中",
  committed: "已开奖",
  completed: "已完成",
  failed: "异常",
};

const REVIEW_DECISION_LABELS: Record<ReviewDecision, string> = {
  approve: "审核通过",
  return: "退回修改",
  pause: "暂停活动",
  resume: "恢复活动",
  cancel: "取消活动",
};

const FULFILMENT_STATUS_LABELS: Record<string, string> = {
  awaiting_claim: "待中奖者填写",
  awaiting_address: "待提交地址",
  claimed: "已提交待发货",
  delivered: "已发放",
  shipped: "已发货",
  purged: "已按期清除",
  cancelled: "已取消",
};

interface RevealedAddressData {
  awardId?: string;
  status?: string;
  address?: {
    recipient?: string;
    phone?: string;
    region?: string;
    postalCode?: string;
    addressLine?: string;
    note?: string;
  };
  recipient?: string;
  phone?: string;
  region?: string;
  postalCode?: string;
  addressLine?: string;
  note?: string;
}

function normalizeAddressFields(raw: RevealedAddressData) {
  const addr = raw.address ?? raw;
  return {
    awardId: raw.awardId,
    status: raw.status,
    recipient: addr.recipient ?? "—",
    phone: addr.phone ?? "—",
    region: addr.region ?? "—",
    postalCode: addr.postalCode ?? "—",
    addressLine: addr.addressLine ?? "—",
    note: addr.note,
  };
}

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
  const [revealedAddress, setRevealedAddress] = React.useState<RevealedAddressData | null>(null);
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
      const res = await apiRequest<RevealedAddressData>(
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
              <Badge tone={giveawayStateTone(detail.state)}>
                {giveawayStateLabel(detail.state)}
              </Badge>
              {detail.official ? <Badge tone="link">官方活动</Badge> : null}
              <Badge tone="neutral">规则 r{detail.rulesRevision}</Badge>
              <Badge tone="neutral">版本 v{detail.version}</Badge>
              <Badge tone="neutral">参与方式：{giveawayEntryModeLabel(detail.entryMode)}</Badge>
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
              <div className="sm:col-span-2 lg:col-span-3">
                <dt className="mb-1.5 text-[var(--muted)]">报名统计</dt>
                <dd className="m-0 flex flex-wrap gap-2">
                  {Object.keys(detail.entryCounts).length === 0 ? (
                    <span className="text-[13px] text-[var(--muted)]">暂无报名记录</span>
                  ) : (
                    Object.entries(detail.entryCounts).map(([key, count]) => {
                      const meta = ENTRY_STATE_LABELS[key] ?? { label: key, tone: "neutral" as AdminBadgeTone };
                      return (
                        <Badge key={key} tone={meta.tone}>
                          {meta.label}：<span className="of-num font-semibold">{count}</span>
                        </Badge>
                      );
                    })
                  )}
                </dd>
              </div>
              <div className="sm:col-span-2 lg:col-span-3">
                <dt className="mb-1.5 text-[var(--muted)]">履约统计</dt>
                <dd className="m-0 flex flex-wrap gap-2">
                  {Object.keys(detail.awardCounts).length === 0 ? (
                    <span className="text-[13px] text-[var(--muted)]">尚未生成领奖记录</span>
                  ) : (
                    Object.entries(detail.awardCounts).map(([key, count]) => {
                      const extra = AWARD_EXTRA_LABELS[key];
                      return (
                        <Badge key={key} tone={extra?.tone ?? awardStatusTone(key)}>
                          {extra?.label ?? awardStatusLabel(key)}：<span className="of-num font-semibold">{count}</span>
                        </Badge>
                      );
                    })
                  )}
                </dd>
              </div>
            </dl>
            {detail.draw ? (
              <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-3.5 text-[13px]">
                <div className="mb-2 flex flex-wrap items-center gap-2 font-medium text-[var(--text)]">
                  <span>开奖执行记录</span>
                  <Badge tone={detail.draw.state === "failed" ? "danger" : detail.draw.committedAt ? "good" : "warn"}>
                    {DRAW_STATE_LABELS[detail.draw.state] ?? detail.draw.state}
                  </Badge>
                </div>
                <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <dt className="text-[12px] text-[var(--muted)]">合格候选人数</dt>
                    <dd className="of-num m-0 font-medium">{detail.draw.eligibleCount} 人</dd>
                  </div>
                  <div>
                    <dt className="text-[12px] text-[var(--muted)]">候选快照</dt>
                    <dd className="of-num m-0">#{detail.draw.snapshotId}</dd>
                  </div>
                  <div>
                    <dt className="text-[12px] text-[var(--muted)]">名单冻结时间</dt>
                    <dd className="m-0">{formatShortDate(detail.draw.frozenAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-[12px] text-[var(--muted)]">结果提交时间</dt>
                    <dd className="m-0">{formatShortDate(detail.draw.committedAt)}</dd>
                  </div>
                </dl>
              </div>
            ) : null}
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
                  {REVIEW_DECISION_LABELS[d]}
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
                  {detail.snapshots.map((s) => {
                    const meta = SNAPSHOT_STATUS_META[s.status] ?? { label: s.status, tone: "neutral" as AdminBadgeTone };
                    return (
                      <TableRow key={s.id}>
                        <TableCell numeric>r{s.revision}</TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                        </TableCell>
                        <TableCell numeric>{s.candidateCount}</TableCell>
                        <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">{formatShortDate(s.cutoffAt)}</TableCell>
                        <TableCell className="text-[13px]">{s.reason ?? "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </section>

          <section className="of-panel space-y-4 p-5">
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">争议资格复核（生成新快照版本）</h2>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-48">
                <Field id="ga-case-id" label="争议案件 ID">
                  {(props) => <Input {...props} value={entryCaseId} onChange={(e) => setEntryCaseId(e.target.value)} placeholder="请输入案件编号" />}
                </Field>
              </div>
              <div className="w-44">
                <Field id="ga-entry-dec" label="复核结论">
                  {(props) => (
                    <Select {...props} value={entryDecision} onChange={(e) => setEntryDecision(e.target.value as "reinstate" | "exclude")}>
                      <option value="reinstate">恢复资格</option>
                      <option value="exclude">排除资格</option>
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
                <Field id="aw-id" label="奖品发放 ID">
                  {(props) => <Input {...props} value={awardIdInput} onChange={(e) => setAwardIdInput(e.target.value)} placeholder="请输入发放记录编号" />}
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
              {revealedAddress ? (() => {
                const info = normalizeAddressFields(revealedAddress);
                return (
                  <div className="space-y-3 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-4 text-[13px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="m-0 font-medium text-[var(--warn-text)]">
                        以下收件信息已记录查看审计，请仅用于寄送奖品，切勿截图或外传
                      </p>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setRevealedAddress(null)}
                      >
                        隐藏收件信息
                      </Button>
                    </div>
                    <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-3.5 sm:grid-cols-2">
                      {info.awardId ? (
                        <div>
                          <dt className="text-[12px] text-[var(--muted)]">奖品发放单号</dt>
                          <dd className="of-num m-0 font-medium text-[var(--text)]">#{info.awardId}</dd>
                        </div>
                      ) : null}
                      {info.status ? (
                        <div>
                          <dt className="text-[12px] text-[var(--muted)]">履约状态</dt>
                          <dd className="m-0 font-medium text-[var(--text)]">
                            {FULFILMENT_STATUS_LABELS[info.status] ?? info.status}
                          </dd>
                        </div>
                      ) : null}
                      <div>
                        <dt className="text-[12px] text-[var(--muted)]">收件人</dt>
                        <dd className="m-0 font-medium text-[var(--text)]">{info.recipient}</dd>
                      </div>
                      <div>
                        <dt className="text-[12px] text-[var(--muted)]">联系电话</dt>
                        <dd className="of-num m-0 font-mono text-[var(--text)]">{info.phone}</dd>
                      </div>
                      <div>
                        <dt className="text-[12px] text-[var(--muted)]">所在地区</dt>
                        <dd className="m-0 text-[var(--text)]">{info.region}</dd>
                      </div>
                      <div>
                        <dt className="text-[12px] text-[var(--muted)]">邮政编码</dt>
                        <dd className="of-num m-0 font-mono text-[var(--text)]">{info.postalCode}</dd>
                      </div>
                      <div className="sm:col-span-2">
                        <dt className="text-[12px] text-[var(--muted)]">详细地址</dt>
                        <dd className="m-0 break-words text-[var(--text)]">{info.addressLine}</dd>
                      </div>
                      {info.note ? (
                        <div className="sm:col-span-2">
                          <dt className="text-[12px] text-[var(--muted)]">备注</dt>
                          <dd className="m-0 break-words text-[var(--text)]">{info.note}</dd>
                        </div>
                      ) : null}
                    </dl>
                  </div>
                );
              })() : null}
            </section>
          ) : null}
        </>
      )}

      <ReasonConfirmDialog
        open={Boolean(reviewAction)}
        onOpenChange={(open) => {
          if (!open) setReviewAction(null);
        }}
        title={`审核活动 · ${reviewAction ? REVIEW_DECISION_LABELS[reviewAction] : ""}`}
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
        reversibleNote="将生成新的候选快照版本，旧快照保留为「已替代」历史记录"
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
