"use client";

import * as React from "react";
import Link from "next/link";
import { Award, CheckCheck, Gift, KeyRound, Lock, ShieldCheck } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { getParticipationStateLabel } from "@/ui/giveaways/labels";
import { Badge, Button, buttonClasses, Dialog, Field, Input } from "@/ui/primitives";

export interface AwardClaimViewModel {
  giveaway: {
    id: string;
    title: string;
    state: string;
  };
  entry: {
    ticketTail: string;
    state: string;
    sourceFloor: number | null;
    sourceUrl: string | null;
  } | null;
  award: {
    id: string;
    status: string;
    round: number;
    kind: string;
    label: string;
    expiresAt: string;
    claimedAt: string | null;
    deliveredAt: string | null;
    hasAddressSubmitted: boolean;
    carrier: string | null;
    trackingNumber: string | null;
  } | null;
}

const STATUS_LABELS: Record<string, { text: string; tone: "neutral" | "good" | "warn" | "danger" | "link" }> = {
  offered: { text: "待领取", tone: "warn" },
  claimed: { text: "已领取待履约", tone: "link" },
  delivered: { text: "已交付", tone: "good" },
  declined: { text: "已放弃", tone: "neutral" },
  expired: { text: "已过期", tone: "danger" },
  unclaimed: { text: "无人领取已关闭", tone: "neutral" },
};

function formatDateTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      dateStyle: "long",
      timeStyle: "short",
      timeZone: "Asia/Shanghai",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function AwardClaimClient({ initialData }: { initialData: AwardClaimViewModel }) {
  const [data, setData] = React.useState<AwardClaimViewModel>(initialData);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [revealedCode, setRevealedCode] = React.useState<string | null>(null);
  const [declineOpen, setDeclineOpen] = React.useState(false);

  // 实物地址表单
  const [recipient, setRecipient] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [region, setRegion] = React.useState("");
  const [postalCode, setPostalCode] = React.useState("");
  const [addressLine, setAddressLine] = React.useState("");

  const award = data.award;
  if (!award) {
    return (
      <section
        className="of-panel p-6"
        data-testid="award-claim-none"
        data-entry-state={data.entry?.state ?? "none"}
      >
        <div className="mb-3 flex items-center gap-2 text-[var(--muted)]">
          <Gift className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
          <span>{data.giveaway.title}</span>
        </div>
        <h1 className="m-0 text-[22px] font-bold">暂无待领取奖品</h1>
        <p className="mt-2 mb-5 text-[14px] text-[var(--muted)]">
          {data.entry
            ? `您的票号尾号为 ${data.entry.ticketTail}，当前状态：${getParticipationStateLabel(data.entry.state)}。如有疑问可从活动详情页发起申诉。`
            : "当前账号未在此活动中获得奖品。"}
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            href={`/giveaways/${encodeURIComponent(data.giveaway.id)}`}
            className={buttonClasses({ variant: "secondary", size: "md" })}
          >
            返回活动详情
          </Link>
          <Link
            href="/me/giveaways?tab=awards"
            className={buttonClasses({ variant: "ghost", size: "md" })}
          >
            查看我的奖品
          </Link>
        </div>
      </section>
    );
  }

  const statusMeta = STATUS_LABELS[award.status] ?? { text: award.status, tone: "neutral" as const };
  const isPhysical = award.kind === "physical";
  const isCode = award.kind === "code";
  const isBadge = award.kind === "badge";

  const handleClaim = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    setNeedsReauth(false);

    const payload = isPhysical
      ? {
          address: {
            recipient: recipient.trim(),
            phone: phone.trim(),
            region: region.trim(),
            postalCode: postalCode.trim(),
            addressLine: addressLine.trim(),
          },
        }
      : {};

    const res = await apiRequest<{
      id: string;
      status: string;
      round: number;
      label?: string;
      expiresAt?: string;
    }>(`/api/awards/${encodeURIComponent(award.id)}/claim`, {
      method: "POST",
      idempotencyKey: makeIdempotencyKey("claim"),
      body: payload,
    });

    setBusy(false);
    if (!res.ok) {
      if (res.code === "REAUTH_REQUIRED") {
        setNeedsReauth(true);
      }
      setError(res.message);
      return;
    }

    setData((prev) =>
      prev.award
        ? {
            ...prev,
            award: {
              ...prev.award,
              status: res.data.status,
              claimedAt: new Date().toISOString(),
              deliveredAt: res.data.status === "delivered" ? new Date().toISOString() : prev.award.deliveredAt,
              hasAddressSubmitted: isPhysical ? true : prev.award.hasAddressSubmitted,
            },
          }
        : prev,
    );
    setNotice(
      isBadge
        ? "领取成功，荣誉徽章已加入您的个人空间。"
        : isCode
          ? "领取成功！请点击下方「查看兑换码」获取您的专属兑换码。"
          : "领取成功！收件信息已加密保存，仅授权履约管理员按需查看。",
    );
  };

  const handleReveal = async () => {
    setBusy(true);
    setError(null);
    setNeedsReauth(false);
    const res = await apiRequest<{ code: string }>(
      `/api/awards/${encodeURIComponent(award.id)}/reveal`,
      {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("reveal"),
        body: {},
      },
    );
    setBusy(false);
    if (!res.ok) {
      if (res.code === "REAUTH_REQUIRED") {
        setNeedsReauth(true);
      }
      setError(res.message);
      return;
    }
    setRevealedCode(res.data.code);
    setNotice("已为您解密专属兑换码，请妥善保存，切勿泄露给他人。");
  };

  const handleDeclineConfirm = async () => {
    setBusy(true);
    setError(null);
    setNeedsReauth(false);
    const res = await apiRequest<{ id: string; status: string }>(
      `/api/awards/${encodeURIComponent(award.id)}/decline`,
      {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("decline"),
        body: { confirm: true },
      },
    );
    setBusy(false);
    setDeclineOpen(false);
    if (!res.ok) {
      if (res.code === "REAUTH_REQUIRED") {
        setNeedsReauth(true);
      }
      setError(res.message);
      return;
    }
    setData((prev) =>
      prev.award ? { ...prev, award: { ...prev.award, status: "declined" } } : prev,
    );
    setNotice("您已主动放弃该奖品，名额将按候补顺序递补。");
  };

  return (
    <section
      className="of-panel p-6 sm:p-7"
      data-testid="award-claim-card"
      data-award-id={award.id}
      data-award-status={award.status}
      data-award-kind={award.kind}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[13px] text-[var(--muted)]">
          <Gift className="h-4 w-4 text-[var(--link)]" strokeWidth={1.8} aria-hidden="true" />
          <span>
            {data.giveaway.title}
            {data.entry ? ` · 票号尾号 ${data.entry.ticketTail}` : ""}
          </span>
        </span>
        <Badge tone={statusMeta.tone}>{statusMeta.text}</Badge>
      </div>

      <h1 className="m-0 flex items-center gap-2 text-[22px] font-bold">
        {isBadge ? (
          <Award className="h-6 w-6 text-[var(--link)]" strokeWidth={1.8} aria-hidden="true" />
        ) : isCode ? (
          <KeyRound className="h-6 w-6 text-[var(--link)]" strokeWidth={1.8} aria-hidden="true" />
        ) : (
          <Gift className="h-6 w-6 text-[var(--link)]" strokeWidth={1.8} aria-hidden="true" />
        )}
        <span>{award.label}</span>
      </h1>

      <p className="mt-2 mb-5 text-[14px] text-[var(--muted)]">
        第 {award.round} 轮中奖 · 领取截止：{formatDateTime(award.expiresAt)}（北京时间）。
        {isPhysical
          ? "实物奖品仅在中奖后按需加密收集收件地址，结案无争议满 30 日自动清理。"
          : "无需支付任何费用或提交收件地址。"}
      </p>

      {error ? (
        <div
          role="alert"
          className="mb-4 rounded-[8px] border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-[14px] text-[var(--danger)]"
        >
          <p className="m-0">{error}</p>
          {needsReauth ? (
            <Link
              href={`/settings/security?returnTo=${encodeURIComponent(`/me/giveaways/${data.giveaway.id}/claim`)}`}
              className="mt-2 inline-block font-semibold underline"
            >
              前往完成近期身份再认证 →
            </Link>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 flex items-start gap-2 rounded-[8px] border border-[var(--mod-border)] bg-[var(--mod-bg)] p-3 text-[14px] text-[var(--mod-text)]"
        >
          <CheckCheck className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
          <span>{notice}</span>
        </div>
      ) : null}

      {award.status === "offered" ? (
        <form onSubmit={handleClaim} className="space-y-4">
          {isPhysical ? (
            <div className="space-y-3 rounded-[8px] border border-[var(--border)] bg-[var(--soft)] p-4">
              <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text)]">
                <Lock className="h-4 w-4 text-[var(--good)]" strokeWidth={1.8} aria-hidden="true" />
                <span>加密收件信息（AES-256-GCM 独立信封加密）</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field id="claim-recipient" label="收件人姓名" required>
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      value={recipient}
                      onChange={(e) => setRecipient(e.target.value)}
                      placeholder="请输入真实姓名"
                      maxLength={60}
                    />
                  )}
                </Field>
                <Field id="claim-phone" label="联系电话" required>
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="用于快递派送联系"
                      maxLength={32}
                    />
                  )}
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field id="claim-region" label="省 / 市 / 区" required>
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      value={region}
                      onChange={(e) => setRegion(e.target.value)}
                      placeholder="如：上海市浦东新区"
                      maxLength={100}
                    />
                  )}
                </Field>
                <Field id="claim-postal" label="邮政编码" required>
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      value={postalCode}
                      onChange={(e) => setPostalCode(e.target.value)}
                      placeholder="如：200120"
                      maxLength={20}
                    />
                  )}
                </Field>
              </div>
              <Field id="claim-address-line" label="详细收件地址" required>
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    value={addressLine}
                    onChange={(e) => setAddressLine(e.target.value)}
                    placeholder="街道、楼栋、门牌号"
                    maxLength={200}
                  />
                )}
              </Field>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={busy} className="min-h-[44px]">
              {busy ? "提交中…" : "确认领取"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setDeclineOpen(true)}
              className="min-h-[44px]"
            >
              放弃奖品
            </Button>
          </div>
        </form>
      ) : null}

      {(award.status === "claimed" || award.status === "delivered") && isCode ? (
        <div className="mt-4 rounded-[8px] border border-[var(--border)] bg-[var(--soft)] p-4">
          <div className="mb-2 flex items-center gap-1.5 text-[14px] font-semibold">
            <KeyRound className="h-4 w-4 text-[var(--link)]" strokeWidth={1.8} aria-hidden="true" />
            <span>数字兑换码（受保护查看）</span>
          </div>
          {revealedCode ? (
            <div className="space-y-2">
              <pre
                data-testid="revealed-code"
                className="m-0 overflow-x-auto rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 font-mono text-[15px] select-all"
              >
                {revealedCode}
              </pre>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                重复查看始终返回同一兑换码；系统日志不记录明文。
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="m-0 text-[13px] text-[var(--muted)]">
                点击下方按钮并校验近期身份认证后即可查看您的专属兑换码。
              </p>
              <Button
                type="button"
                variant="primary"
                disabled={busy}
                onClick={handleReveal}
                className="min-h-[44px]"
              >
                {busy ? "解密中…" : "查看兑换码"}
              </Button>
            </div>
          )}
        </div>
      ) : null}

      {(award.status === "claimed" || award.status === "delivered") && isPhysical ? (
        <div className="mt-4 rounded-[8px] border border-[var(--border)] bg-[var(--soft)] p-4 text-[14px]">
          <div className="mb-1 flex items-center gap-1.5 font-semibold">
            <ShieldCheck className="h-4 w-4 text-[var(--good)]" strokeWidth={1.8} aria-hidden="true" />
            <span>实物履约状态</span>
          </div>
          {award.status === "delivered" && award.trackingNumber ? (
            <p className="m-0 text-[var(--text)]">
              已发货 · 承运商：<strong>{award.carrier ?? "未知"}</strong> · 物流单号：
              <code className="ml-1 rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono">
                {award.trackingNumber}
              </code>
            </p>
          ) : (
            <p className="m-0 text-[var(--muted)]">
              {award.hasAddressSubmitted
                ? "收件资料已加密提交，等待履约管理员安排寄送。结案无争议满 30 日后将自动清理。"
                : "等待履约处理。"}
            </p>
          )}
        </div>
      ) : null}

      <hr className="my-5 border-0 border-t border-[var(--border)]" />

      <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-[var(--muted)]">
        <span>不向任何人提供验证码或兑换码。对结果有疑问时，可从活动详情页提出申诉。</span>
        <Link
          href={`/giveaways/${encodeURIComponent(data.giveaway.id)}`}
          className="text-[var(--link)] hover:underline"
        >
          返回活动详情 →
        </Link>
      </div>

      <Dialog
        open={declineOpen}
        onOpenChange={setDeclineOpen}
        destructive
        title="确认放弃该奖品？"
        description="放弃后名额将立即按固定候补顺序递补给下一位参与者，操作不可撤销。"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDeclineOpen(false)} disabled={busy}>
              取消
            </Button>
            <Button variant="danger" onClick={handleDeclineConfirm} disabled={busy}>
              {busy ? "处理中…" : "确认放弃"}
            </Button>
          </div>
        }
      >
        <p className="m-0 text-[14px] text-[var(--muted)]">
          奖品：<strong>{award.label}</strong>
        </p>
      </Dialog>
    </section>
  );
}
