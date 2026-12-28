"use client";

import * as React from "react";
import Link from "next/link";
import type { PublicGiveawayDetail } from "@/modules/giveaways/service";
import type { ParticipationDto } from "@/contracts/roles";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Badge, Button, Dialog, Field, Input, Textarea } from "@/ui/primitives";

export interface GiveawayDetailClientProps {
  detail: PublicGiveawayDetail;
  initialParticipation: ParticipationDto | null;
  currentUserId: string | null;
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
 * 活动详情客户端交互区（报名、退出、草稿提审、楼主授权回应）。
 */
export function GiveawayDetailClient({
  detail,
  initialParticipation,
  currentUserId,
  results,
}: GiveawayDetailClientProps) {
  const [participation, setParticipation] = React.useState(initialParticipation);
  const [state, setState] = React.useState(detail.state);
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
            rulesRevision: detail.rulesRevision ?? 1,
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
      setMsg({ tone: "ok", text: `报名成功！您的私有票号：${res.data.ticket}` });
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
            rulesRevision: detail.rulesRevision ?? 1,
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
      {/* 官方活动关联他人主题授权面板 */}
      {detail.topicPermission.required && isTopicAuthor ? (
        <section className="of-panel border-[var(--warn-border)] bg-[var(--warn-bg)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-[15px] font-semibold text-[var(--warn-text)]">
                楼主关联授权请求（规则版本 v{detail.rulesRevision}）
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
              当前状态：{state === "draft" ? "草稿" : "已退回"}（规则版本 v{rulesRevision}）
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
              <p className="m-0">评论待审，暂未报名（不承诺留位）。</p>
            ) : (
              <p className="m-0">
                您已成功参与 · 私有票号：<strong>{participation.ticket}</strong>
                {participation.sourceFloor ? ` · 第 ${participation.sourceFloor} 楼` : ""}
                {participation.sourceUrl ? (
                  <>
                    {" "}
                    <Link href={participation.sourceUrl} className="underline">
                      查看原回复
                    </Link>
                  </>
                ) : null}
              </p>
            )}
            {state === "open" ? (
              <div className="mt-2">
                <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void handleWithdraw()}>
                  退出报名
                </Button>
              </div>
            ) : null}
          </div>
        ) : state === "open" ? (
          mode === "button" ? (
            currentUserId ? (
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-[14px]">
                  <input
                    type="checkbox"
                    checked={accepted}
                    onChange={(e) => setAccepted(e.target.checked)}
                    className="h-4 w-4"
                  />
                  <span>我已阅读本次活动规则（v{detail.rulesRevision}）并确认符合参与资格</span>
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
                本活动采用<strong>评论同步报名</strong>，请在关联主题下发表合规回复并勾选参加抽奖。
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
            当前活动状态为「{state}」，暂未开放报名。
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
                  <Badge tone="neutral">{r.status}</Badge>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
