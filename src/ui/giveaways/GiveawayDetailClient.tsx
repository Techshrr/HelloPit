"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { GiveawayState } from "@/contracts/giveaways";
import type { PublicGiveawayDetail } from "@/modules/giveaways/service";
import type { ParticipationDto } from "@/contracts/roles";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Badge, Button, Dialog, Field, Input, Textarea } from "@/ui/primitives";
import {
  getAwardStatusLabel,
  getEntryModeLabel,
  getGiveawayStateLabel,
  getGiveawayStateTone,
} from "./labels";

export interface GiveawayDetailClientProps {
  detail: PublicGiveawayDetail;
  initialParticipation: ParticipationDto | null;
  currentUserId: string | null;
  giveawaysEnabled?: boolean;
  results: ReadonlyArray<{
    maskedTicket: string;
    maskedName?: string;
    label: string;
    round: number;
    status: string;
    floor?: number;
    sourceUrl?: string;
    drawnAt?: string;
  }>;
}

/**
 * 活动详情受控头部 + 客户端交互区（报名、退出、草稿提审、楼主授权回应）。
 * - 顶部状态与参与计数均使用服务端权威数据，报名/退出后即时同步并刷新 RSC 缓存
 * - 私有票号仅在本人参与状态卡片区展示一次，操作反馈不再重复拼接票号
 */
export function GiveawayDetailClient({
  detail,
  initialParticipation,
  currentUserId,
  giveawaysEnabled = true,
  results,
}: GiveawayDetailClientProps) {
  const router = useRouter();
  const [participation, setParticipation] = React.useState(initialParticipation);
  const [state, setState] = React.useState<GiveawayState>(detail.state);
  const [entryCount, setEntryCount] = React.useState<number>(detail.entryCount ?? 0);
  const [version, setVersion] = React.useState(detail.version ?? 0);
  const [permDecision, setPermDecision] = React.useState(detail.topicPermission.decision);
  const [accepted, setAccepted] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [titleText, setTitleText] = React.useState(detail.title);
  const [descText, setDescText] = React.useState(detail.description ?? "");
  const [rulesText, setRulesText] = React.useState(detail.rulesText);
  const [contactText, setContactText] = React.useState(detail.contact);
  const [editOpen, setEditOpen] = React.useState(false);
  const [stockOpen, setStockOpen] = React.useState(false);
  const [stockInput, setStockInput] = React.useState("");
  const [rulesRevision, setRulesRevision] = React.useState(detail.rulesRevision ?? 1);

  const hasCodePrize = (detail.prizes ?? []).some((p) => p.kind === "code");
  const isOwner = Boolean(currentUserId && currentUserId === detail.organizer.id);
  const isTopicAuthor = Boolean(
    currentUserId && detail.topic && currentUserId === detail.topic.authorId,
  );
  const mode = detail.entryPolicy?.mode ?? "button";

  const formatTime = React.useCallback(
    (iso?: string) => {
      if (!iso) return "—";
      try {
        return new Intl.DateTimeFormat("zh-CN", {
          timeZone: detail.timezone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(new Date(iso));
      } catch {
        return iso;
      }
    },
    [detail.timezone],
  );

  const syncAuthoritativeState = React.useCallback(async () => {
    const [detailRes, partRes] = await Promise.all([
      apiRequest<PublicGiveawayDetail>(`/api/giveaways/${detail.id}`, {
        method: "GET",
      }),
      currentUserId
        ? apiRequest<ParticipationDto>(`/api/giveaways/${detail.id}/participation`, {
            method: "GET",
          })
        : Promise.resolve(null),
    ]);

    if (detailRes.ok) {
      setState(detailRes.data.state);
      setEntryCount(detailRes.data.entryCount ?? 0);
      if (typeof detailRes.data.version === "number") setVersion(detailRes.data.version);
      if (typeof detailRes.data.rulesRevision === "number") {
        setRulesRevision(detailRes.data.rulesRevision);
      }
    }
    if (partRes && partRes.ok) {
      setParticipation(partRes.data);
    }
    React.startTransition(() => {
      router.refresh();
    });
  }, [currentUserId, detail.id, router]);

  const handleEnterButton = async () => {
    setMsg(null);
    if (!accepted) {
      setMsg({ tone: "error", text: "请先勾选确认阅读活动规则与资格声明" });
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ ticket: string; state: string; enteredAt: string }>(
        `/api/giveaways/${detail.id}/enter`,
        {
          method: "POST",
          body: {
            rulesRevision,
            accept: true,
            eligible: true,
          },
        },
      );
      if (!res.ok) {
        setMsg({ tone: "error", text: res.message });
        return;
      }
      setParticipation({ state: "entered", ticket: res.data.ticket, canReenter: false });
      await syncAuthoritativeState();
      setMsg({ tone: "ok", text: "报名成功，已计入本次活动抽奖池。" });
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async () => {
    setMsg(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ ok: boolean }>(`/api/giveaways/${detail.id}/enter`, {
        method: "DELETE",
      });
      if (!res.ok) {
        setMsg({ tone: "error", text: res.message });
        return;
      }
      setParticipation({ state: "withdrawn", canReenter: state === "open" });
      setAccepted(false);
      await syncAuthoritativeState();
      setMsg({ tone: "ok", text: "已退出报名并取消全部待审意图，不会删除已发布评论。" });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDraft = async () => {
    setMsg(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ version: number; rulesRevision: number }>(
        `/api/giveaways/${detail.id}`,
        {
          method: "PATCH",
          ifMatchVersion: version,
          body: {
            fields: {
              title: titleText.trim(),
              description: (descText ?? "").trim(),
              ...(detail.topicId ? { topicId: detail.topicId } : {}),
              startsAt: detail.startsAt,
              closesAt: detail.closesAt,
              drawAt: detail.drawAt,
              limit: detail.limit,
              minimum: detail.minimum,
              eligibility: detail.eligibility,
              prizes: detail.prizes,
              contact: contactText.trim(),
              rulesText: rulesText.trim(),
              entryPolicy: detail.entryPolicy,
            },
          },
        },
      );
      if (!res.ok) {
        setMsg({ tone: "error", text: res.message });
        return;
      }
      setVersion(res.data.version);
      setRulesRevision(res.data.rulesRevision);
      setEditOpen(false);
      setMsg({
        tone: "ok",
        text: `草稿已保存（新规则版本 v${res.data.rulesRevision}）。如关联他人主题，请等待楼主重新授权。`,
      });
      React.startTransition(() => {
        router.refresh();
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUploadStock = async () => {
    setMsg(null);
    const codes = stockInput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (codes.length === 0) {
      setMsg({ tone: "error", text: "请至少输入 1 个兑换码（每行一个）" });
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ ok: boolean }>(`/api/giveaways/${detail.id}/stock`, {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("ga-stock"),
        body: { codes },
      });
      if (!res.ok) {
        setMsg({ tone: "error", text: res.message });
        return;
      }
      setStockInput("");
      setStockOpen(false);
      setMsg({ tone: "ok", text: `已成功加密录入 ${codes.length} 个数字兑换码库存。` });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitDraft = async () => {
    setMsg(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ version: number; status: "submitted" }>(
        `/api/giveaways/${detail.id}/submit`,
        {
          method: "POST",
          ifMatchVersion: version,
        },
      );
      if (!res.ok) {
        setMsg({ tone: "error", text: res.message });
        return;
      }
      setState("submitted");
      setVersion(res.data.version);
      setMsg({ tone: "ok", text: "已提交审核，等待无冲突管理员复核。" });
      React.startTransition(() => {
        router.refresh();
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTopicPermission = async (accept: boolean) => {
    setMsg(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ decision: "accepted" | "rejected" }>(
        `/api/giveaways/${detail.id}/topic-permission`,
        {
          method: "POST",
          body: {
            rulesRevision,
            accept,
          },
        },
      );
      if (!res.ok) {
        setMsg({ tone: "error", text: res.message });
        return;
      }
      setPermDecision(res.data.decision);
      setMsg({
        tone: "ok",
        text: accept ? "已授权该活动按当前规则版本关联您的主题。" : "已拒绝关联请求。",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* 顶部受控活动概览（报名/退出后同步权威人数与状态） */}
      <header className="of-panel p-5">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <Badge tone={detail.official ? "accent" : "neutral"}>
            {detail.official ? "官方活动" : "会员活动"}
          </Badge>
          <Badge tone={getGiveawayStateTone(state)}>
            {getGiveawayStateLabel(state)}
          </Badge>
          <Badge tone="link">{getEntryModeLabel(mode)}</Badge>
        </div>
        <h1 className="m-0 text-[24px] font-bold text-[var(--text)] [overflow-wrap:anywhere]">
          {titleText}
        </h1>
        <p className="mt-2 mb-0 text-[14px] text-[var(--muted)]">
          发起人：{detail.organizer.displayName} ·{" "}
          <span className="of-num" data-testid="giveaway-entry-count">
            已参与 {entryCount} / {detail.limit ?? 0}
          </span>
          {detail.topic ? (
            <>
              {" · 关联主题："}
              <Link
                href={`/t/${encodeURIComponent(detail.topic.id)}`}
                className="text-[var(--link)] hover:underline"
              >
                {detail.topic.title}
              </Link>
            </>
          ) : null}
        </p>
        <dl className="mt-4 mb-0 grid gap-3 border-t border-[var(--border)] pt-3 text-[13px] sm:grid-cols-3">
          <div>
            <dt className="text-[var(--muted)]">开始时间</dt>
            <dd className="m-0 of-num font-medium">{formatTime(detail.startsAt)}</dd>
          </div>
          <div>
            <dt className="text-[var(--muted)]">截止时间（{detail.timezone}）</dt>
            <dd className="m-0 of-num font-medium">{formatTime(detail.closesAt)}</dd>
          </div>
          <div>
            <dt className="text-[var(--muted)]">预计开奖</dt>
            <dd className="m-0 of-num font-medium">{formatTime(detail.drawAt)}</dd>
          </div>
        </dl>
      </header>

      {/* 官方活动关联他人主题授权面板 */}
      {detail.topicPermission.required && isTopicAuthor ? (
        <section className="of-panel border-[var(--warn-border)] bg-[var(--warn-bg)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-[15px] font-semibold text-[var(--warn-text)]">
                楼主关联授权请求（规则版本 v{rulesRevision}）
              </h2>
              <p className="mt-1 mb-0 text-[13px] text-[var(--warn-text)]">
                官方活动申请关联您的主题《{detail.topic?.title}》，当前授权状态：
                <strong>
                  {permDecision === "accepted"
                    ? "已同意"
                    : permDecision === "rejected"
                      ? "已拒绝"
                      : "待回应"}
                </strong>
                。规则修改后需重新确认。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="primary" size="sm" disabled={busy} onClick={() => void handleTopicPermission(true)}>
                同意关联
              </Button>
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void handleTopicPermission(false)}>
                拒绝
              </Button>
            </div>
          </div>
        </section>
      ) : null}

      {/* 发起人草稿提审栏 */}
      {isOwner && (state === "draft" || state === "rejected") ? (
        <section className="of-panel flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="text-[14px]">
            <Badge tone="neutral">发起人操作</Badge>
            <span className="ml-2">
              当前状态：{getGiveawayStateLabel(state)}（规则版本 v{rulesRevision}）
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setEditOpen(true)}>
              编辑草稿
            </Button>
            {hasCodePrize ? (
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setStockOpen(true)}>
                录入数字码
              </Button>
            ) : null}
            <Button type="button" variant="primary" size="sm" disabled={busy} onClick={() => void handleSubmitDraft()}>
              {busy ? "提交中..." : "提交审核"}
            </Button>
          </div>
        </section>
      ) : null}

      <Dialog
        open={editOpen}
        onOpenChange={setEditOpen}
        title="编辑活动草稿"
        description="保存后规则版本会自动递增；若为关联他人主题的官方活动，需楼主按新版本重新确认。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void handleSaveDraft()}>
              保存草稿
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="活动标题" required id={`ga-edit-title-${detail.id}`}>
            {(props) => <Input {...props} value={titleText} onChange={(e) => setTitleText(e.target.value)} />}
          </Field>
          <Field label="活动简介" required id={`ga-edit-desc-${detail.id}`}>
            {(props) => <Textarea {...props} rows={3} value={descText} onChange={(e) => setDescText(e.target.value)} />}
          </Field>
          <Field label="规则说明" required id={`ga-edit-rules-${detail.id}`}>
            {(props) => <Textarea {...props} rows={4} value={rulesText} onChange={(e) => setRulesText(e.target.value)} />}
          </Field>
          <Field label="联系方式" required id={`ga-edit-contact-${detail.id}`}>
            {(props) => <Input {...props} value={contactText} onChange={(e) => setContactText(e.target.value)} />}
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={stockOpen}
        onOpenChange={setStockOpen}
        title="录入数字兑换码库存"
        description="每行输入 1 个兑换码（单批最多 100 个），将使用 AES-256-GCM 加密入库，仅中奖者可单次查看。提交需要完成近期身份再认证。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setStockOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void handleUploadStock()}>
              加密入库
            </Button>
          </>
        }
      >
        <Field label="兑换码列表（每行一个）" required id={`ga-stock-${detail.id}`}>
          {(props) => (
            <Textarea
              {...props}
              rows={6}
              value={stockInput}
              onChange={(e) => setStockInput(e.target.value)}
              placeholder={"CODE-XXXX-0001\nCODE-XXXX-0002"}
            />
          )}
        </Field>
      </Dialog>

      {/* 主操作区 */}
      <section className="of-panel p-5">
        <h2 className="mt-0 mb-3 text-[16px] font-semibold">参与报名</h2>
        {participation && (participation.state === "entered" || participation.state === "pending") ? (
          <div className="mb-3 rounded-[6px] border border-[var(--mod-border)] bg-[var(--mod-bg)] p-3 text-[14px] text-[var(--mod-text)]">
            {participation.state === "pending" ? (
              <p className="m-0">评论待审，暂未入池（不承诺留位）。审核通过且在有效期内将自动计入。</p>
            ) : (
              <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>您已成功参与本次活动</span>
                {participation.ticket ? (
                  <span data-testid="my-private-ticket">
                    · 私有票号（仅本人可见）：<strong className="of-num font-mono">{participation.ticket}</strong>
                  </span>
                ) : null}
                {participation.sourceFloor ? <span>· 第 {participation.sourceFloor} 楼</span> : null}
                {participation.sourceUrl ? (
                  <Link href={participation.sourceUrl} className="underline">
                    查看原回复
                  </Link>
                ) : null}
              </p>
            )}
            {state === "open" ? (
              <div className="mt-2.5">
                <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void handleWithdraw()}>
                  退出报名
                </Button>
              </div>
            ) : null}
          </div>
        ) : state === "open" && !giveawaysEnabled ? (
          <p className="m-0 text-[14px] text-[var(--muted)]">
            站点当前暂停抽奖报名，历史开奖公示与已中奖用户的领奖权益不受影响。
          </p>
        ) : state === "open" ? (
          mode === "button" ? (
            currentUserId ? (
              <div className="space-y-3">
                <label className="flex min-h-[36px] cursor-pointer items-center gap-2 text-[14px]">
                  <input
                    type="checkbox"
                    checked={accepted}
                    onChange={(e) => setAccepted(e.target.checked)}
                    className="h-4 w-4"
                  />
                  <span>我已阅读本次活动规则（v{rulesRevision}）并确认符合参与资格</span>
                </label>
                <Button type="button" variant="primary" disabled={busy} onClick={() => void handleEnterButton()}>
                  {busy ? "报名中..." : "免费报名"}
                </Button>
              </div>
            ) : (
              <p className="m-0 text-[14px] text-[var(--muted)]">
                请先 <Link href="/login" className="text-[var(--link)] underline">登录</Link> 后参与报名。
              </p>
            )
          ) : (
            <div className="space-y-2 text-[14px]">
              <p className="m-0">
                本活动采用<strong>{getEntryModeLabel(mode)}</strong>，请在关联主题下发表合规回复并勾选参加抽奖。
              </p>
              {detail.topic ? (
                <Link
                  href={`/t/${encodeURIComponent(detail.topic.id)}`}
                  className="inline-flex min-h-[40px] items-center rounded-[6px] bg-[var(--accent)] px-4 text-[14px] font-medium text-[var(--on)]"
                >
                  前往主题参与回复报名 →
                </Link>
              ) : null}
            </div>
          )
        ) : (
          <p className="m-0 text-[14px] text-[var(--muted)]">
            当前活动状态为「{getGiveawayStateLabel(state)}」，暂未开放报名。
          </p>
        )}

        {msg ? (
          <p
            role="status"
            className={`mt-3 mb-0 text-[13px] ${
              msg.tone === "error" ? "text-[var(--danger)]" : "text-[var(--good)]"
            }`}
          >
            {msg.text}
          </p>
        ) : null}
      </section>

      {/* 结果公示 */}
      {results.length > 0 ? (
        <section className="of-panel p-5">
          <h2 className="mt-0 mb-3 text-[16px] font-semibold">开奖结果公示</h2>
          <p className="mt-0 mb-3 text-[12px] text-[var(--muted)]">
            随机抽取由站方按系统安全随机源执行（无放回 Fisher–Yates 抽样），不宣称外部可验证或绝对公平。
          </p>
          <ul className="m-0 list-none divide-y divide-[var(--border)] p-0">
            {results.map((r, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[14px]">
                <div>
                  <strong>{r.label}</strong>
                  <span className="ml-2 text-[var(--muted)]">
                    {r.maskedName ?? "—"} · 票号 {r.maskedTicket} · 第 {r.round} 轮
                  </span>
                </div>
                {r.sourceUrl && r.floor ? (
                  <Link href={r.sourceUrl} className="text-[13px] text-[var(--link)] hover:underline">
                    原回复 #{r.floor}
                  </Link>
                ) : (
                  <Badge tone="neutral">{getAwardStatusLabel(r.status)}</Badge>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
