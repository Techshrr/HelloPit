"use client";

import * as React from "react";
import Link from "next/link";
import {
  Gift,
  MessageSquarePlus,
  Send,
  Star,
  Undo2,
  AlertCircle,
} from "lucide-react";
import type { ActionsDto, TopicAction } from "@/contracts/roles";
import { apiRequest } from "@/ui/forum/api-client";
import { Badge, Button, Field, Select, Textarea } from "@/ui/primitives";

export interface TopicAuthorToolbarProps {
  topicId: string;
  topicVersion: number;
  recommendedId?: string | null;
  categories?: ReadonlyArray<{ id: string; name: string }>;
  initialActions?: ActionsDto;
  onVersionChange?: (nextVersion: number) => void;
  onRecommendedChange?: (recommendedId: string | null) => void;
  onUpdatePublished?: () => void;
}

const REQUEST_KIND_LABELS: Record<
  "lock" | "unlock" | "remove" | "move" | "pin" | "feature",
  string
> = {
  lock: "申请锁定",
  unlock: "申请解锁",
  remove: "申请移除",
  move: "申请移区",
  pin: "申请置顶",
  feature: "申请加精",
};

/**
 * 可复用楼主工具栏（对应 design/preview.html #20 楼主工具，docs/21）。
 * 严禁由前端自行推测授权：所有可执行动作均取自 GET /api/topics/[id]/actions。
 */
export function TopicAuthorToolbar({
  topicId,
  topicVersion,
  recommendedId = null,
  categories = [],
  initialActions,
  onVersionChange,
  onRecommendedChange,
  onUpdatePublished,
}: TopicAuthorToolbarProps) {
  const [actionsState, setActionsState] = React.useState<ActionsDto | null>(
    initialActions ?? null,
  );
  const [localVersion, setLocalVersion] = React.useState<number | null>(null);
  const [localRecommended, setLocalRecommended] = React.useState<string | null | undefined>(
    undefined,
  );
  const version = localVersion ?? topicVersion;
  const currentRecommended =
    localRecommended === undefined ? recommendedId : localRecommended;

  // 追加说明表单
  const [appendOpen, setAppendOpen] = React.useState(false);
  const [appendBody, setAppendBody] = React.useState("");
  const [appendBusy, setAppendBusy] = React.useState(false);

  // 管理申请表单
  const [requestOpen, setRequestOpen] = React.useState(false);
  const [reqKind, setReqKind] = React.useState<
    "lock" | "unlock" | "remove" | "move" | "pin" | "feature"
  >("lock");
  const [reqTargetCat, setReqTargetCat] = React.useState("");
  const [reqReason, setReqReason] = React.useState("");
  const [reqBusy, setReqBusy] = React.useState(false);

  // 提示消息
  const [notice, setNotice] = React.useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  React.useEffect(() => {
    if (initialActions) return;
    let active = true;
    void (async () => {
      const res = await apiRequest<ActionsDto>(`/api/topics/${topicId}/actions`, {
        method: "GET",
      });
      if (active && res.ok) {
        setActionsState(res.data);
        setLocalVersion(res.data.version);
      }
    })();
    return () => {
      active = false;
    };
  }, [topicId, initialActions]);

  const hasAction = (a: TopicAction) =>
    Boolean(actionsState?.actions.includes(a));

  if (!actionsState || (!actionsState.isOp && !actionsState.recusal)) {
    return null;
  }

  const handleAppendSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    if (!appendBody.trim()) {
      setNotice({ tone: "error", text: "追加说明不能为空" });
      return;
    }
    setAppendBusy(true);
    try {
      const res = await apiRequest<{
        id: string;
        remainingToday: number;
      }>(`/api/topics/${topicId}/updates`, {
        method: "POST",
        // 正文原样提交，保留首行缩进、Tab 与硬换行
        body: { body: appendBody },
      });
      if (!res.ok) {
        // 失败保留用户输入（R006）
        setNotice({ tone: "error", text: res.message });
        return;
      }
      setAppendBody("");
      setAppendOpen(false);
      setNotice({
        tone: "ok",
        text: `已追加说明（今日还可追加 ${res.data.remainingToday} 条，原文不变、不顶帖）。`,
      });
      onUpdatePublished?.();
    } finally {
      setAppendBusy(false);
    }
  };

  const handleClearRecommend = async () => {
    setNotice(null);
    const res = await apiRequest<{
      version: number;
      recommendedId: string | null;
    }>(`/api/topics/${topicId}/recommend`, {
      method: "PUT",
      body: {},
      ifMatchVersion: version,
    });
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    setLocalVersion(res.data.version);
    setLocalRecommended(res.data.recommendedId);
    onVersionChange?.(res.data.version);
    onRecommendedChange?.(res.data.recommendedId);
    setNotice({ tone: "ok", text: "已取消楼主推荐，原楼内容不受影响。" });
  };

  const handleRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    if (reqReason.trim().length < 5) {
      setNotice({ tone: "error", text: "申请原因至少 5 个字符" });
      return;
    }
    if (reqKind === "move" && !reqTargetCat) {
      setNotice({ tone: "error", text: "移区申请必须选择目标分类" });
      return;
    }
    setReqBusy(true);
    try {
      const res = await apiRequest<{ id: string; status: string }>(
        `/api/topics/${topicId}/requests`,
        {
          method: "POST",
          body: {
            kind: reqKind,
            reason: reqReason.trim(),
            ...(reqKind === "move" ? { targetCategoryId: reqTargetCat } : {}),
          },
        },
      );
      if (!res.ok) {
        setNotice({ tone: "error", text: res.message });
        return;
      }
      setReqReason("");
      setReqTargetCat("");
      setRequestOpen(false);
      setNotice({
        tone: "ok",
        text: `已提交「${REQUEST_KIND_LABELS[reqKind]}」，等待其他版主或管理员复核。`,
      });
    } finally {
      setReqBusy(false);
    }
  };

  return (
    <section
      aria-label="管理我的主题"
      className="of-panel mb-4 border-[var(--op-border)] bg-[var(--surface)] p-4"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Badge tone="link">楼主工具</Badge>
          {actionsState.recusal ? (
            <Badge tone="warn">利益相关 · 已触发回避</Badge>
          ) : null}
          <span className="text-[13px] text-[var(--muted)]">
            楼主可举报他人回复，但不能删除或隐藏他人楼层。
          </span>
        </div>
        <Link
          href="/me/posts"
          className="text-[13px] font-medium text-[var(--link)] hover:underline"
        >
          查看我的主题与申请 →
        </Link>
      </div>

      <div className="flex flex-wrap gap-2">
        {hasAction("append") ? (
          <Button
            type="button"
            variant={appendOpen ? "primary" : "secondary"}
            size="sm"
            onClick={() => {
              setAppendOpen((v) => !v);
              setRequestOpen(false);
            }}
          >
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            追加说明
          </Button>
        ) : null}

        {hasAction("recommend") && currentRecommended ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleClearRecommend()}
          >
            <Undo2 className="h-4 w-4" aria-hidden="true" />
            取消推荐回复
          </Button>
        ) : null}

        {hasAction("request") ? (
          <Button
            type="button"
            variant={requestOpen ? "primary" : "secondary"}
            size="sm"
            onClick={() => {
              setRequestOpen((v) => !v);
              setAppendOpen(false);
            }}
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            管理申请
          </Button>
        ) : null}

        {hasAction("hostGiveaway") ? (
          <Link
            href={`/giveaways/new?topicId=${encodeURIComponent(topicId)}`}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--soft)] px-3 text-[13px] font-medium text-[var(--text)] hover:border-[var(--link)]"
          >
            <Gift className="h-4 w-4 text-[var(--link)]" aria-hidden="true" />
            发起抽奖
          </Link>
        ) : null}

        {actionsState.recusal && hasAction("transfer") ? (
          <span className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--warn-bg)] px-2.5 py-1.5 text-[12px] text-[var(--warn-text)]">
            <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
            本人主题仅保留楼主工具与移交入口，不可行使版主权
          </span>
        ) : null}
      </div>

      {currentRecommended ? (
        <p className="mt-2.5 mb-0 flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
          <Star className="h-3.5 w-3.5 text-[var(--link)]" aria-hidden="true" />
          当前推荐回复 ID：{currentRecommended}（仅影响摘要，不改变排序、热分或中奖率）
        </p>
      ) : null}

      {appendOpen ? (
        <form onSubmit={handleAppendSubmit} className="mt-3 space-y-2.5 border-t border-[var(--border)] pt-3">
          <Field
            id={`topic-append-${topicId}`}
            label="追加说明（1–1000 字，每日最多 3 条，不顶帖）"
            required
          >
            {(controlProps) => (
              <Textarea
                {...controlProps}
                rows={3}
                maxLength={1000}
                value={appendBody}
                onChange={(e) => setAppendBody(e.target.value)}
                placeholder="补充最新进展或勘误说明..."
              />
            )}
          </Field>
          <div className="flex items-center gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={appendBusy}>
              {appendBusy ? "提交中..." : "发布追加说明"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setAppendOpen(false)}
            >
              收起
            </Button>
          </div>
        </form>
      ) : null}

      {requestOpen ? (
        <form onSubmit={handleRequestSubmit} className="mt-3 space-y-2.5 border-t border-[var(--border)] pt-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`topic-req-kind-${topicId}`} label="申请类型">
              {(controlProps) => (
                <Select
                  {...controlProps}
                  value={reqKind}
                  onChange={(e) =>
                    setReqKind(
                      e.target.value as
                        | "lock"
                        | "unlock"
                        | "remove"
                        | "move"
                        | "pin"
                        | "feature",
                    )
                  }
                >
                  {Object.entries(REQUEST_KIND_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {reqKind === "move" ? (
              <Field id={`topic-req-cat-${topicId}`} label="目标分类" required>
                {(controlProps) => (
                  <Select
                    {...controlProps}
                    value={reqTargetCat}
                    onChange={(e) => setReqTargetCat(e.target.value)}
                  >
                    <option value="">请选择目标分类</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ) : null}
          </div>
          <Field
            id={`topic-req-reason-${topicId}`}
            label="申请原因（5–500 字）"
            required
          >
            {(controlProps) => (
              <Textarea
                {...controlProps}
                rows={2}
                maxLength={500}
                value={reqReason}
                onChange={(e) => setReqReason(e.target.value)}
                placeholder="请说明申请理由，便于其他版主或管理员复核"
              />
            )}
          </Field>
          <div className="flex items-center gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={reqBusy}>
              {reqBusy ? "提交中..." : "提交申请"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setRequestOpen(false)}
            >
              取消
            </Button>
          </div>
        </form>
      ) : null}

      {notice ? (
        <p
          role="status"
          className={`mt-3 mb-0 text-[13px] ${
            notice.tone === "error" ? "text-[var(--danger)]" : "text-[var(--good)]"
          }`}
        >
          {notice.text}
        </p>
      ) : null}
    </section>
  );
}
