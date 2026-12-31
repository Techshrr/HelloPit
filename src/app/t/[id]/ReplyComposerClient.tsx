"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MarkdownEditor } from "@/ui/editor";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum";
import { buttonClasses, useToast } from "@/ui/primitives";
import { buildCodeCiteHref, codeCiteKindLabel, type CodeCiteKind } from "@/lib/code-cite";
import { ExperienceCitationBar, type ExperienceSnapshot } from "@/ui/works";

export interface CiteCodeEventDetail {
  topicId: string;
  sourceKind?: CodeCiteKind;
  sourceId?: string;
  floor?: number | null;
  revision: number;
  blockIndex: number;
  startLine: number;
  endLine: number;
  lang?: string;
  snippet?: string;
}

export function ReplyFloorButton({
  topicId,
  commentId,
  floor,
}: {
  topicId: string;
  commentId: string;
  floor: number;
}) {
  return (
    <button
      type="button"
      onClick={() => {
        window.dispatchEvent(
          new CustomEvent("openforum:reply-to", {
            detail: { topicId, commentId, floor },
          }),
        );
      }}
      className="of-press inline-flex min-h-[34px] items-center rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[13px] text-[var(--muted)] of-hover-surface cursor-pointer"
    >
      回复
    </button>
  );
}

export function ReplyComposerClient({
  topicId,
  isAuthenticated,
  viewerId = null,
  locked,
  registrationAvailable = false,
  parentId,
  parentFloor,
  onClearParent,
}: {
  topicId: string;
  isAuthenticated: boolean;
  viewerId?: string | null;
  locked: boolean;
  registrationAvailable?: boolean;
  parentId?: string;
  parentFloor?: number;
  onClearParent?: () => void;
}) {
  const router = useRouter();
  const { push } = useToast();
  const [submitting, setSubmitting] = React.useState(false);
  const [errorText, setErrorText] = React.useState<string | null>(null);
  const [activeParent, setActiveParent] = React.useState<{
    id: string;
    floor: number;
  } | null>(() => (parentId && parentFloor ? { id: parentId, floor: parentFloor } : null));
  const [insertRequest, setInsertRequest] = React.useState<{ seq: number; text: string } | null>(
    null,
  );
  const [citedExperience, setCitedExperience] = React.useState<ExperienceSnapshot | null>(null);
  const insertSeqRef = React.useRef(0);
  const prevViewerIdRef = React.useRef<string | null>(viewerId);

  // 切换登录账号时清空待发体验引用，避免跨账号串显
  React.useEffect(() => {
    if (prevViewerIdRef.current !== viewerId) {
      prevViewerIdRef.current = viewerId;
      setCitedExperience(null);
    }
  }, [viewerId]);

  // 监听楼层卡片触发的「回复 #N」自定义事件，避免将整页改为 Client Component
  React.useEffect(() => {
    const onSelectParent = (event: Event) => {
      const custom = event as CustomEvent<{ topicId: string; commentId: string; floor: number }>;
      if (custom.detail?.topicId !== topicId) return;
      setActiveParent({ id: custom.detail.commentId, floor: custom.detail.floor });
      const el = document.getElementById("reply-editor");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        const textarea = el.querySelector("textarea");
        if (textarea) textarea.focus();
      }
    };

    // 监听代码阅读器派发的「引用选中行到回复」自定义事件
    const onCiteCode = (event: Event) => {
      const custom = event as CustomEvent<CiteCodeEventDetail>;
      const detail = custom.detail;
      if (!detail || detail.topicId !== topicId) return;
      if (!isAuthenticated || locked) {
        push({
          tone: "info",
          title: locked ? "当前主题已锁定，无法引用回复" : "请先登录后再引用代码回复",
        });
        return;
      }

      const lineRangeLabel =
        detail.startLine === detail.endLine
          ? `L${detail.startLine}`
          : `L${detail.startLine}-L${detail.endLine}`;
      const sourceKind: CodeCiteKind = detail.sourceKind ?? "t";
      const sourceId = detail.sourceId ?? topicId;
      const sourceLabel =
        sourceKind === "c" && detail.floor
          ? `#${detail.floor} 楼`
          : codeCiteKindLabel(sourceKind);
      const citeHref = buildCodeCiteHref({
        topicId,
        kind: sourceKind,
        contentId: sourceId,
        revision: detail.revision,
        blockIndex: detail.blockIndex,
        startLine: detail.startLine,
        endLine: detail.endLine,
      });
      const snippetPreview = detail.snippet
        ? detail.snippet
            .split("\n")
            .slice(0, 4)
            .map((line) => `> \`${line.replaceAll("`", "\\`").slice(0, 120)}\``)
            .join("\n")
        : "";
      const citationText = [
        `> [引用${sourceLabel}代码 r${detail.revision} · 块 ${detail.blockIndex} · ${lineRangeLabel}](${citeHref})`,
        ...(snippetPreview ? [snippetPreview] : []),
      ].join("\n");

      insertSeqRef.current += 1;
      setInsertRequest({ seq: insertSeqRef.current, text: citationText });

      const el = document.getElementById("reply-editor");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    };

    // 监听作品体验记录派发的「引用到回复」自定义事件（冻结快照，不随新一局变化）
    const onCiteExperience = (event: Event) => {
      const custom = event as CustomEvent<{ topicId: string; snapshot: ExperienceSnapshot }>;
      if (!custom.detail || custom.detail.topicId !== topicId) return;
      if (!isAuthenticated || locked) {
        push({
          tone: "info",
          title: locked
            ? "当前主题已锁定，无法附加体验引用"
            : "请先登录后再附加体验引用（登录后请重新选择本地记录）",
        });
        return;
      }
      setCitedExperience(custom.detail.snapshot);
      push({ tone: "success", title: "已附加体验参数快照，回复正文不会被覆盖" });
    };

    // 清空该作品本地体验记录时同步撤销待发体验引用（保留回复正文与已发回复）
    const onClearExperience = (event: Event) => {
      const custom = event as CustomEvent<{ topicId?: string; workId?: string }>;
      if (!custom.detail || custom.detail.topicId !== topicId) return;
      setCitedExperience((prev) => {
        if (!prev) return null;
        if (custom.detail.workId && prev.workId !== custom.detail.workId) return prev;
        return null;
      });
    };

    window.addEventListener("openforum:reply-to", onSelectParent);
    window.addEventListener("openforum:cite-code", onCiteCode);
    window.addEventListener("openforum:cite-experience", onCiteExperience);
    window.addEventListener("openforum:clear-experience", onClearExperience);
    return () => {
      window.removeEventListener("openforum:reply-to", onSelectParent);
      window.removeEventListener("openforum:cite-code", onCiteCode);
      window.removeEventListener("openforum:cite-experience", onCiteExperience);
      window.removeEventListener("openforum:clear-experience", onClearExperience);
    };
  }, [topicId, isAuthenticated, locked, push]);

  if (locked) {
    return (
      <div className="of-panel p-5 text-[14px] text-[var(--muted)]">
        当前主题已锁定，可读但暂不接受新回复。
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="of-panel flex flex-wrap items-center justify-between gap-3 p-5">
        <p className="m-0 text-[14px] text-[var(--muted)]">登录后即可参与回复与讨论。</p>
        <div className="flex items-center gap-2">
          <Link
            href={`/login?returnTo=${encodeURIComponent(`/t/${topicId}`)}`}
            className={buttonClasses({ variant: "primary", size: "sm" })}
          >
            登录回复
          </Link>
          {registrationAvailable ? (
            <Link
              href="/register"
              className={buttonClasses({ variant: "secondary", size: "sm" })}
            >
              注册账号
            </Link>
          ) : null}
        </div>
      </div>
    );
  }

  const effectiveParentId = activeParent?.id ?? parentId;
  const effectiveParentFloor = activeParent?.floor ?? parentFloor;
  const draftContext = effectiveParentId
    ? `reply:${topicId}:p:${effectiveParentId}`
    : `reply:${topicId}`;

  return (
    <section id="reply-editor" aria-label="发表回复" className="of-panel p-4 sm:p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">
          {effectiveParentFloor ? `回复 #${effectiveParentFloor}` : "发表回复"}
        </h2>
        {effectiveParentFloor ? (
          <button
            type="button"
            onClick={() => {
              setActiveParent(null);
              onClearParent?.();
            }}
            className="text-[12px] text-[var(--link)] hover:underline cursor-pointer"
          >
            取消引用
          </button>
        ) : null}
      </div>

      <ExperienceCitationBar
        citation={citedExperience}
        onRemove={() => setCitedExperience(null)}
        disabled={submitting}
      />

      <MarkdownEditor
        key={draftContext}
        draftContext={draftContext}
        scopePrefix={`c-${effectiveParentFloor ?? "new"}`}
        compact
        uploadPurpose="comment"
        maxImages={4}
        minLength={1}
        maxLength={10_000}
        submitLabel="发表回复"
        submitting={submitting}
        errorText={errorText}
        insertRequest={insertRequest}
        onClearInsertRequest={() => setInsertRequest(null)}
        placeholder="写下你的观点或解答（支持 Markdown、Ctrl/⌘+K 插链接、Ctrl/⌘+Enter 发布，中文输入法组合态禁用快捷键）…"
        onSubmit={async ({ body, aiAssisted, assetIds, draftId, draftVersion }) => {
          setErrorText(null);
          setSubmitting(true);
          const res = await apiRequest<{
            id: string;
            version: number;
            status: string;
            floor?: number;
            location?: string;
          }>(`/api/topics/${encodeURIComponent(topicId)}/comments`, {
            method: "POST",
            idempotencyKey: makeIdempotencyKey("reply"),
            body: {
              // 正文原样提交，不做 trim()
              body,
              aiAssisted,
              assetIds,
              ...(effectiveParentId ? { parentId: effectiveParentId } : {}),
              ...(citedExperience ? { experience: citedExperience.input } : {}),
              ...(draftId ? { draftId } : {}),
              ...(draftVersion > 0 ? { draftVersion } : {}),
            },
          });
          setSubmitting(false);

          if (!res.ok) {
            setErrorText(res.message);
            push({ tone: "danger", title: "回复未能提交", description: res.message });
            return;
          }

          setActiveParent(null);
          setCitedExperience(null);
          if (res.data.status === "pending_review") {
            push({
              tone: "info",
              title: "回复已进入审核",
              description: "审核通过后将自动分配楼号并公开展示。",
            });
            router.push("/me/posts");
            return;
          }

          push({
            tone: "success",
            title: res.data.floor ? `已发布到 #${res.data.floor}` : "回复已发布",
          });

          if (res.data.location) {
            router.push(res.data.location);
          }
          router.refresh();
        }}
      />
    </section>
  );
}
