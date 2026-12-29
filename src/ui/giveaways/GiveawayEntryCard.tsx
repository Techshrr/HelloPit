"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Copy, Gift, Ticket } from "lucide-react";
import type { GiveawayDto } from "@/contracts/giveaways";
import type { ParticipationDto } from "@/contracts/roles";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Badge, Button, Textarea } from "@/ui/primitives";
import { getEntryModeLabel } from "./labels";

export interface GiveawayEntryCardProps {
  giveaway: GiveawayDto;
  topicId: string;
  initialParticipation?: ParticipationDto | null;
  isAuthenticated: boolean;
  timezone?: string;
}

/**
 * 可复用活动卡片与评论同步报名表单（对应 design/preview.html #23 评论报名，docs/22）。
 * - 勾选框默认未预选
 * - 提供「复制/填入」口令快捷操作
 * - 明确提供「回复并参加抽奖」与「仅回复」双按钮，失败保留草稿
 */
export function GiveawayEntryCard({
  giveaway,
  topicId,
  initialParticipation = null,
  isAuthenticated,
  timezone = "Asia/Shanghai",
}: GiveawayEntryCardProps) {
  const router = useRouter();
  const policy = giveaway.entryPolicy;
  const mode = policy?.mode ?? "button";
  const isOpen = giveaway.state === "open";
  const [entryCount, setEntryCount] = React.useState<number>(giveaway.entryCount ?? 0);
  const [participation, setParticipation] = React.useState<ParticipationDto | null>(
    initialParticipation,
  );
  const [replyBody, setReplyBody] = React.useState("");
  const [accepted, setAccepted] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [statusMsg, setStatusMsg] = React.useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  const formattedClose = React.useMemo(() => {
    if (!giveaway.closesAt) return "";
    try {
      return new Intl.DateTimeFormat("zh-CN", {
        timeZone: timezone,
        month: "long",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(giveaway.closesAt));
    } catch {
      return giveaway.closesAt;
    }
  }, [giveaway.closesAt, timezone]);

  const handleCopyPhrase = async () => {
    if (policy?.mode !== "phrase") return;
    try {
      await navigator.clipboard.writeText(policy.phrase);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleFillPhrase = () => {
    if (policy?.mode !== "phrase") return;
    setReplyBody(policy.phrase);
  };

  const syncEntryCount = React.useCallback(async () => {
    const res = await apiRequest<GiveawayDto>(`/api/giveaways/${giveaway.id}`, { method: "GET" });
    if (res.ok && typeof res.data.entryCount === "number") {
      setEntryCount(res.data.entryCount);
    }
    React.startTransition(() => {
      router.refresh();
    });
  }, [giveaway.id, router]);

  const handleButtonEnter = async () => {
    setStatusMsg(null);
    if (!accepted) {
      setStatusMsg({ tone: "error", text: "请先勾选「我已阅读规则并符合参与条件」" });
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{
        ticket: string;
        state: string;
        enteredAt: string;
      }>(`/api/giveaways/${giveaway.id}/enter`, {
        method: "POST",
        body: {
          rulesRevision: giveaway.rulesRevision ?? 1,
          accept: true,
          eligible: true,
        },
      });
      if (!res.ok) {
        setStatusMsg({ tone: "error", text: res.message });
        return;
      }
      setParticipation({
        state: "entered",
        ticket: res.data.ticket,
        canReenter: false,
      });
      await syncEntryCount();
      setStatusMsg({ tone: "ok", text: "报名成功，已计入本次活动抽奖池。" });
    } finally {
      setBusy(false);
    }
  };

  const handleReplySubmit = async (joinGiveaway: boolean) => {
    setStatusMsg(null);
    const trimmed = replyBody.trim();
    if (!trimmed) {
      setStatusMsg({ tone: "error", text: "请先填写回复内容" });
      return;
    }
    if (joinGiveaway && !accepted) {
      setStatusMsg({ tone: "error", text: "请先勾选「我已阅读规则并符合参与条件」" });
      return;
    }
    setBusy(true);
    try {
      const payload = {
        body: trimmed,
        aiAssisted: false,
        ...(joinGiveaway
          ? {
              participation: {
                giveawayId: giveaway.id,
                rulesRevision: giveaway.rulesRevision ?? 1,
                accept: true as const,
                eligible: true as const,
              },
            }
          : {}),
      };
      const res = await apiRequest<{
        id: string;
        status: string;
        floor?: number;
        location?: string;
        participation?: ParticipationDto;
      }>(`/api/topics/${topicId}/comments`, {
        method: "POST",
        body: payload,
        idempotencyKey: makeIdempotencyKey("reply"),
      });
      if (!res.ok) {
        // 业务错误保留草稿（docs/22）
        setStatusMsg({ tone: "error", text: `${res.message}（草稿已保留）` });
        return;
      }
      setReplyBody("");
      if (!joinGiveaway) {
        setStatusMsg({
          tone: "ok",
          text: res.data.floor
            ? `已发表普通回复（第 ${res.data.floor} 楼），未参加抽奖。`
            : "已发表普通回复，未参加抽奖。",
        });
        return;
      }
      if (res.data.participation) {
        setParticipation(res.data.participation);
        await syncEntryCount();
        if (res.data.participation.state === "pending") {
          setStatusMsg({
            tone: "ok",
            text: "评论待审，暂未报名。审核通过且在有效期内将自动入池。",
          });
        } else {
          setStatusMsg({
            tone: "ok",
            text: res.data.participation.sourceFloor
              ? `已发表第 ${res.data.participation.sourceFloor} 楼回复并成功报名。`
              : "回复成功，已计入本次活动抽奖池。",
          });
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async () => {
    setStatusMsg(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ ok: boolean }>(`/api/giveaways/${giveaway.id}/enter`, {
        method: "DELETE",
      });
      if (!res.ok) {
        setStatusMsg({ tone: "error", text: res.message });
        return;
      }
      setParticipation({ state: "withdrawn", canReenter: isOpen });
      setAccepted(false);
      await syncEntryCount();
      setStatusMsg({
        tone: "ok",
        text: "已退出报名并取消全部待审意图，您的已发布评论不会被删除。",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label={`抽奖活动：${giveaway.title}`}
      data-testid="giveaway-entry-card"
      data-giveaway-id={giveaway.id}
      className="of-panel mb-6 border-[var(--border)] p-4 sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Gift className="h-4 w-4 text-[var(--link)]" aria-hidden="true" />
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">
              {giveaway.title}
            </h2>
            <Badge tone={giveaway.official ? "accent" : "neutral"}>
              {giveaway.official ? "官方活动" : "会员活动"}
            </Badge>
            <Badge tone={isOpen ? "good" : "neutral"}>
              {getEntryModeLabel(mode)}
            </Badge>
          </div>
          <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
            {(giveaway.prizes ?? []).map((p) => `${p.label} × ${p.quantity}`).join("、") || "奖品见详情"}
            {formattedClose ? ` · 截止 ${formattedClose}（${timezone}）` : ""}
            {` · `}
            <span className="of-num" data-testid="giveaway-card-entry-count">
              已参与 {entryCount} / {giveaway.limit ?? 0}
            </span>
          </p>
        </div>
        <Link
          href={`/giveaways/${encodeURIComponent(giveaway.id)}`}
          className="text-[13px] font-medium text-[var(--link)] hover:underline whitespace-nowrap"
        >
          查看完整规则 →
        </Link>
      </div>

      {/* 参与条件提示 */}
      <div className="mb-3 rounded-[6px] bg-[var(--soft)] p-3 text-[13px] text-[var(--text)]">
        {policy?.mode === "phrase" ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              指定口令：<strong className="font-mono">{policy.phrase}</strong>
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => void handleCopyPhrase()}>
                {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                {copied ? "已复制" : "复制口令"}
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={handleFillPhrase}>
                填入回复框
              </Button>
            </div>
          </div>
        ) : null}
        {policy?.mode === "keyword" ? (
          <p className="m-0">
            须包含{policy.match === "all" ? "全部" : "任一"}关键词：
            <strong>{policy.keywords.join("、")}</strong>，且有效自然文字不少于 {policy.minChars} 字素。
          </p>
        ) : null}
        {policy?.mode === "comment" ? (
          <p className="m-0">
            在本主题发表有效评论（排除引用、代码、链接、图片与纯表情后不少于 {policy.minChars} 字素）。
          </p>
        ) : null}
        {policy?.mode === "button" ? (
          <p className="m-0">点击报名即可参与免费抽奖，评论不会自动报名。</p>
        ) : null}
        <p className="mt-1 mb-0 text-[12px] text-[var(--muted)]">
          结果公示方式：{policy?.resultVisibility === "public_floor" ? "公开原楼链接与脱敏票号（链接可能识别账号）" : "仅公示脱敏昵称与票号"}
          {" · "}每人一次机会，免费参加。
        </p>
      </div>

      {/* 本人当前参与状态 */}
      {participation && (participation.state === "entered" || participation.state === "pending") ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3 py-2 text-[13px] text-[var(--mod-text)]">
          <div className="flex flex-wrap items-center gap-2">
            <Ticket className="h-4 w-4" aria-hidden="true" />
            {participation.state === "pending" ? (
              <span>评论待审，暂未报名（不承诺留位）</span>
            ) : (
              <span>
                已参与
                {participation.sourceFloor ? ` · 第 ${participation.sourceFloor} 楼` : ""}
                {participation.ticket ? ` · 私有票号 ${participation.ticket}` : ""}
              </span>
            )}
            {participation.sourceUrl ? (
              <Link href={participation.sourceUrl} className="underline">
                查看原回复
              </Link>
            ) : null}
          </div>
          {isOpen ? (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void handleWithdraw()}>
              退出报名
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* 参与操作区 */}
      {isOpen && isAuthenticated ? (
        <div className="space-y-2.5">
          {mode !== "button" ? (
            <Textarea
              data-testid="giveaway-reply-textarea"
              rows={3}
              value={replyBody}
              onChange={(e) => setReplyBody(e.target.value)}
              placeholder={
                policy?.mode === "phrase"
                  ? `请输入指定口令：${policy.phrase}`
                  : "写下你的有效回复..."
              }
              aria-label="你的回复"
            />
          ) : null}

          <label className="flex min-h-[32px] cursor-pointer items-center gap-2 text-[13px] text-[var(--text)]">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
              className="h-4 w-4"
            />
            <span>我已阅读活动规则并符合参与条件（未勾选不自动报名）</span>
          </label>

          <div className="flex flex-wrap items-center gap-2">
            {mode === "button" ? (
              <Button type="button" variant="primary" disabled={busy} onClick={() => void handleButtonEnter()}>
                {busy ? "提交中..." : "免费报名"}
              </Button>
            ) : (
              <>
                <Button type="button" variant="primary" disabled={busy} onClick={() => void handleReplySubmit(true)}>
                  {busy ? "提交中..." : "回复并参加抽奖"}
                </Button>
                <Button type="button" variant="secondary" disabled={busy} onClick={() => void handleReplySubmit(false)}>
                  仅回复
                </Button>
              </>
            )}
          </div>
        </div>
      ) : isOpen && !isAuthenticated ? (
        <div className="text-[13px] text-[var(--muted)]">
          请先{" "}
          <Link href="/login" className="text-[var(--link)] underline">
            登录
          </Link>{" "}
          后参加抽奖。
        </div>
      ) : null}

      {statusMsg ? (
        <p
          role="status"
          className={`mt-2.5 mb-0 text-[13px] ${
            statusMsg.tone === "error" ? "text-[var(--danger)]" : "text-[var(--good)]"
          }`}
        >
          {statusMsg.text}
        </p>
      ) : null}
    </section>
  );
}
