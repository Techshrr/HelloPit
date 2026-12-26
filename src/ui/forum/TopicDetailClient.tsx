"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { Button, Dialog, Field, Textarea, useToast } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
import { apiRequest, makeIdempotencyKey } from "./api-client";

/**
 * 增强 .of-prose 内代码块：添加常驻「复制」按钮，剪贴板失败时选中文本供手动复制。
 */
export function ProseWithCopy({
  html,
  collapsible = false,
  className,
}: {
  html: string;
  collapsible?: boolean;
  className?: string;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = React.useState(false);
  const [collapsed, setCollapsed] = React.useState(false);

  React.useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    if (collapsible) {
      setOverflowing(root.scrollHeight > 600);
    }

    const pres = Array.from(root.querySelectorAll("pre"));
    for (const pre of pres) {
      if (pre.dataset.copyEnhanced === "true") continue;
      pre.dataset.copyEnhanced = "true";

      const wrapper = document.createElement("div");
      wrapper.className = "relative my-3";
      pre.parentNode?.insertBefore(wrapper, pre);
      wrapper.appendChild(pre);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "复制";
      btn.setAttribute("aria-label", "复制代码块");
      btn.className =
        "of-press absolute top-2 right-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[12px] font-medium text-[var(--muted)] hover:text-[var(--text)] cursor-pointer";

      btn.addEventListener("click", async () => {
        const codeEl = pre.querySelector("code");
        const rawText =
          pre.getAttribute("data-code") ??
          codeEl?.getAttribute("data-code") ??
          codeEl?.textContent ??
          pre.textContent ??
          "";
        try {
          if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(rawText);
          } else {
            throw new Error("clipboard unavailable");
          }
          btn.textContent = "已复制";
          window.setTimeout(() => {
            btn.textContent = "复制";
          }, 1600);
        } catch {
          // 回退：自动选中代码块文本，提示手动复制
          try {
            const range = document.createRange();
            range.selectNodeContents(codeEl ?? pre);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
          } catch {
            // ignore selection error
          }
          btn.textContent = "请按 Ctrl+C 复制";
          window.setTimeout(() => {
            btn.textContent = "复制";
          }, 2600);
        }
      });
      wrapper.appendChild(btn);
    }
  }, [html, collapsible]);

  return (
    <div>
      <div
        ref={containerRef}
        className={cn(
          "of-prose text-[var(--base)] leading-[1.8] [overflow-wrap:anywhere]",
          collapsible && collapsed && "max-h-[420px] overflow-hidden relative",
          className,
        )}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {collapsible && overflowing ? (
        <div className="mt-3 flex justify-center border-t border-[var(--border)] pt-2.5">
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            className="of-press inline-flex items-center gap-1 rounded-[6px] px-3 py-1.5 text-[13px] font-medium text-[var(--link)] of-hover-surface cursor-pointer"
          >
            {collapsed ? (
              <>
                <ChevronDown className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>展开全文</span>
              </>
            ) : (
              <>
                <ChevronUp className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>收起长文</span>
              </>
            )}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export interface ReactionActionBarProps {
  targetType: "topic" | "comment";
  targetId: string;
  initialLikes: number;
  initialDislikes: number;
  initialAwards: number;
  initialVote: "like" | "dislike" | "none";
  initialBookmarked: boolean;
  initialTipped: boolean;
  isSelf: boolean;
  isAuthenticated: boolean;
  compact?: boolean;
}

export function ReactionActionBar({
  targetType,
  targetId,
  initialLikes,
  initialDislikes,
  initialAwards,
  initialVote,
  initialBookmarked,
  initialTipped,
  isSelf,
  isAuthenticated,
  compact = false,
}: ReactionActionBarProps) {
  const router = useRouter();
  const { push } = useToast();
  const [vote, setVote] = React.useState<"like" | "dislike" | "none">(initialVote);
  const [likes, setLikes] = React.useState(initialLikes);
  const [dislikes, setDislikes] = React.useState(initialDislikes);
  const [awards, setAwards] = React.useState(initialAwards);
  const [bookmarked, setBookmarked] = React.useState(initialBookmarked);
  const [tipped, setTipped] = React.useState(initialTipped);
  const [busy, setBusy] = React.useState<"vote" | "bookmark" | "tip" | null>(null);
  const [tipDialogOpen, setTipDialogOpen] = React.useState(false);

  const requireAuthRedirect = () => {
    router.push(`/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  };

  const handleVote = async (clicked: "like" | "dislike") => {
    if (!isAuthenticated) {
      requireAuthRedirect();
      return;
    }
    if (isSelf) {
      push({ tone: "info", title: "不能为自己的内容投票" });
      return;
    }
    const next: "like" | "dislike" | "none" = vote === clicked ? "none" : clicked;
    setBusy("vote");
    const res = await apiRequest<{ ok: boolean }>("/api/reactions", {
      method: "PUT",
      body: { targetType, targetId, value: next },
    });
    setBusy(null);
    if (!res.ok) {
      push({ tone: "danger", title: "投票失败", description: res.message });
      return;
    }
    // 同步本地计数
    if (vote === "like") setLikes((v) => Math.max(0, v - 1));
    if (vote === "dislike") setDislikes((v) => Math.max(0, v - 1));
    if (next === "like") setLikes((v) => v + 1);
    if (next === "dislike") setDislikes((v) => v + 1);
    setVote(next);
  };

  const handleBookmark = async () => {
    if (!isAuthenticated) {
      requireAuthRedirect();
      return;
    }
    const next = !bookmarked;
    setBusy("bookmark");
    const res = await apiRequest<{ ok: boolean }>("/api/bookmarks", {
      method: "PUT",
      body: { targetType, targetId, enabled: next },
    });
    setBusy(null);
    if (!res.ok) {
      push({ tone: "danger", title: "收藏失败", description: res.message });
      return;
    }
    setBookmarked(next);
    push({ tone: "success", title: next ? "已加入私人收藏" : "已取消收藏" });
  };

  const handleConfirmTip = async () => {
    setBusy("tip");
    const res = await apiRequest<{ id: string; version: number; status: string }>(
      "/api/awards",
      {
        method: "POST",
        body: { targetType, targetId },
        idempotencyKey: makeIdempotencyKey("tip"),
      },
    );
    setBusy(null);
    setTipDialogOpen(false);
    if (!res.ok) {
      push({ tone: "danger", title: "打赏未完成", description: res.message });
      return;
    }
    setTipped(true);
    setAwards((v) => v + 1);
    push({ tone: "success", title: "已打赏 1 点积分", description: "感谢对优质内容的鼓励。" });
  };

  const btnCls = cn(
    "of-press inline-flex items-center gap-1 rounded-[6px] border text-[13px] cursor-pointer",
    compact ? "min-h-[34px] px-2 py-1" : "min-h-[38px] px-2.5 py-1.5",
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="内容互动操作">
        <button
          type="button"
          disabled={busy === "vote" || isSelf}
          aria-pressed={vote === "like"}
          title={isSelf ? "不能给自己点赞" : vote === "like" ? "取消点赞" : "点赞"}
          onClick={() => handleVote("like")}
          className={cn(
            btnCls,
            vote === "like"
              ? "border-[var(--op-border)] bg-[var(--op-bg)] font-medium text-[var(--op-text)]"
              : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
            isSelf && "opacity-60 cursor-not-allowed",
          )}
        >
          <ThumbsUp className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
          <span className="of-num">{likes}</span>
        </button>

        <button
          type="button"
          disabled={busy === "vote" || isSelf}
          aria-pressed={vote === "dislike"}
          title={isSelf ? "不能给自己反对" : vote === "dislike" ? "取消反对" : "反对"}
          onClick={() => handleVote("dislike")}
          className={cn(
            btnCls,
            vote === "dislike"
              ? "border-[var(--danger-border)] bg-[var(--danger-soft)] font-medium text-[var(--danger)]"
              : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
            isSelf && "opacity-60 cursor-not-allowed",
          )}
        >
          <ThumbsDown className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
          {dislikes > 0 ? <span className="of-num">{dislikes}</span> : null}
        </button>

        <button
          type="button"
          disabled={busy === "bookmark"}
          aria-pressed={bookmarked}
          onClick={handleBookmark}
          className={cn(
            btnCls,
            bookmarked
              ? "border-[var(--warn-border)] bg-[var(--warn-bg)] font-medium text-[var(--warn-text)]"
              : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
          )}
        >
          <Bookmark className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
          <span>{bookmarked ? "已收藏" : "收藏"}</span>
        </button>

        {!isSelf ? (
          <button
            type="button"
            disabled={busy === "tip" || tipped}
            onClick={() => {
              if (!isAuthenticated) {
                requireAuthRedirect();
                return;
              }
              setTipDialogOpen(true);
            }}
            className={cn(
              btnCls,
              tipped
                ? "border-[var(--mod-border)] bg-[var(--mod-bg)] font-medium text-[var(--mod-text)] cursor-default"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
            )}
          >
            <Coins className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span className="of-num">
              {tipped ? `已打赏${awards > 0 ? ` · ${awards}` : ""}` : `打赏${awards > 0 ? ` ${awards}` : ""}`}
            </span>
          </button>
        ) : awards > 0 ? (
          <span className="of-num inline-flex items-center gap-1 px-2 text-[12px] text-[var(--muted)]">
            <Coins className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span>收到 {awards} 次打赏</span>
          </span>
        ) : null}
      </div>

      <Dialog
        open={tipDialogOpen}
        onOpenChange={setTipDialogOpen}
        title="确认打赏 1 点积分"
        description="将以你本人账号向该内容作者转出 1 点不可撤回的积分。每人每条内容限一次，每日最多 5 点。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setTipDialogOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={busy === "tip"} onClick={handleConfirmTip}>
              确认打赏 1 点
            </Button>
          </>
        }
      >
        <p className="m-0 text-[14px] leading-6 text-[var(--muted)]">
          沙盒期账号无法打赏；余额不足时不会扣减或产生负数。
        </p>
      </Dialog>
    </>
  );
}

/**
 * 问答帖采纳/撤销回答操作按钮（楼主免理由，版主须填写原因并写明操作身份与范围）。
 */
export function AcceptAnswerButton({
  topicId,
  topicVersion,
  commentId,
  isAccepted,
  isOp,
}: {
  topicId: string;
  topicVersion: number;
  commentId: string;
  isAccepted: boolean;
  isOp: boolean;
}) {
  const router = useRouter();
  const { push } = useToast();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const submit = async () => {
    setBusy(true);
    const body = isAccepted
      ? isOp
        ? {}
        : { reason: reason.trim() }
      : isOp
        ? { commentId }
        : { commentId, reason: reason.trim() };

    const res = await apiRequest<{ id: string; version: number; status: string }>(
      `/api/topics/${encodeURIComponent(topicId)}/accept`,
      {
        method: "POST",
        body,
        idempotencyKey: makeIdempotencyKey("accept"),
        ifMatchVersion: topicVersion,
      },
    );
    setBusy(false);
    setOpen(false);
    if (!res.ok) {
      push({ tone: "danger", title: "操作失败", description: res.message });
      return;
    }
    push({
      tone: "success",
      title: isAccepted ? "已撤销采纳" : "已设为采纳回答",
    });
    router.refresh();
  };

  if (isOp) {
    return (
      <Button
        type="button"
        variant={isAccepted ? "secondary" : "ghost"}
        size="sm"
        loading={busy}
        onClick={submit}
        className="border border-[var(--border)]"
      >
        <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
        <span>{isAccepted ? "取消采纳" : "采纳回答"}</span>
      </Button>
    );
  }

  return (
    <>
      <Button
        type="button"
        variant={isAccepted ? "secondary" : "ghost"}
        size="sm"
        onClick={() => setOpen(true)}
        className="border border-[var(--mod-border)] text-[var(--mod-text)]"
      >
        <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
        <span>{isAccepted ? "版主撤销采纳" : "版主采纳"}</span>
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={isAccepted ? "以版主身份撤销采纳" : "以版主身份采纳此回答"}
        description="作用范围：本问答主题。此操作将记入治理审计，并联动更新回答者信誉分。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={reason.trim().length < 5}
              onClick={submit}
            >
              确认执行
            </Button>
          </>
        }
      >
        <Field label="操作原因（必填，至少 5 字）" required id={`accept-reason-${commentId}`}>
          {(controlProps) => (
            <Textarea
              {...controlProps}
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="请说明采纳或撤销该回答的具体依据…"
            />
          )}
        </Field>
      </Dialog>
    </>
  );
}
