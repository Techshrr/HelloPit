"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Info, Tag, X } from "lucide-react";
import { TopicWorkDraftPartialSchema, type TopicWorkDraftPartial } from "@/contracts/works";
import type { CategoryItem, TagItem } from "@/modules/community-read";
import { MarkdownEditor } from "@/ui/editor";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum";
import { Button, Field, Input, Select, useToast } from "@/ui/primitives";
import {
  WorkPublishSection,
  createDefaultWorkDraft,
  type WorkPublishDraftValue,
} from "@/ui/works";

export function NewTopicClient({
  categories,
  initialCategorySlug,
  unavailableCategorySlug,
  popularTags,
  initialDraft,
  workSubmissionsEnabled = false,
  workImageUploadEnabled = false,
  initialWorkMode = false,
}: {
  categories: ReadonlyArray<CategoryItem>;
  initialCategorySlug?: string;
  unavailableCategorySlug?: string;
  popularTags: ReadonlyArray<TagItem>;
  initialDraft?: {
    id: string;
    version: number;
    title: string;
    body: string;
    categoryId: string | null;
    tagIds: string[];
    assetIds: string[];
    aiAssisted: boolean;
    publishMode?: "discussion" | "work";
    workDraft?: TopicWorkDraftPartial | null;
  } | null;
  workSubmissionsEnabled?: boolean;
  workImageUploadEnabled?: boolean;
  initialWorkMode?: boolean;
}) {
  const router = useRouter();
  const { push } = useToast();

  const requestedCat = initialCategorySlug
    ? categories.find((c) => c.slug === initialCategorySlug)
    : undefined;
  const draftCat =
    initialDraft?.categoryId
      ? categories.find((c) => c.id === initialDraft.categoryId)
      : undefined;
  const hasMeaningfulDraft = Boolean(
    initialDraft &&
      (initialDraft.title.trim().length > 0 ||
        initialDraft.body.trim().length > 0 ||
        initialDraft.tagIds.length > 0 ||
        initialDraft.assetIds.length > 0 ||
        initialDraft.publishMode === "work" ||
        Boolean(initialDraft.workDraft)),
  );
  const hasCategoryConflict = Boolean(
    requestedCat && draftCat && hasMeaningfulDraft && requestedCat.id !== draftCat.id,
  );

  // 存在分类冲突时默认保留草稿原分类，等待用户显式选择，绝不静默覆盖
  const defaultCat =
    draftCat?.id ??
    requestedCat?.id ??
    categories[0]?.id ??
    "";

  const [title, setTitle] = React.useState(initialDraft?.title ?? "");
  const [categoryId, setCategoryId] = React.useState(defaultCat);
  const [conflictDismissed, setConflictDismissed] = React.useState(false);
  const [selectedTags, setSelectedTags] = React.useState<Array<{ id: string; name: string }>>(() => {
    if (!initialDraft?.tagIds?.length) return [];
    const byId = new Map(popularTags.map((t) => [t.id, t]));
    return initialDraft.tagIds
      .map((id) => byId.get(id))
      .filter((t): t is TagItem => Boolean(t))
      .map((t) => ({ id: t.id, name: t.name }));
  });
  const [tagQuery, setTagQuery] = React.useState("");
  const [tagSuggestions, setTagSuggestions] = React.useState<Array<{ id: string; name: string }>>([]);
  const [publishMode, setPublishMode] = React.useState<"discussion" | "work">(() => {
    if (!workSubmissionsEnabled) return "discussion";
    if (initialWorkMode) return "work";
    if (initialDraft?.publishMode === "work" || initialDraft?.workDraft) return "work";
    return "discussion";
  });
  const [workDraft, setWorkDraft] = React.useState<WorkPublishDraftValue>(() => {
    const base = createDefaultWorkDraft();
    const restored = initialDraft?.workDraft;
    if (!restored) return base;
    return {
      ...base,
      ...restored,
      label: restored.label ?? base.label,
      tagline: restored.tagline ?? base.tagline,
      ask: restored.ask ?? "",
      changeNote: restored.changeNote ?? "",
      privacyNote: restored.privacyNote ?? "",
      runtimeNote: restored.runtimeNote ?? "",
      moduleKey: restored.moduleKey ?? null,
      externalUrl: restored.externalUrl ?? null,
      externalRequiresLogin: Boolean(restored.externalRequiresLogin),
      manifest: restored.manifest ?? base.manifest,
      coverAssetId: restored.coverAssetId ?? null,
      coverAlt: restored.coverAlt ?? "",
      mediaAssetIds: restored.mediaAssetIds ?? [],
      rightsConfirmed: Boolean(restored.rightsConfirmed),
    };
  });
  const [submitting, setSubmitting] = React.useState(false);
  const [errorText, setErrorText] = React.useState<string | null>(null);

  const sanitizedExtraDraftPayload = React.useMemo(() => {
    if (!workSubmissionsEnabled) return undefined;
    if (publishMode !== "work") {
      return {
        publishMode: "discussion" as const,
        workDraft: null,
      };
    }
    const candidate = {
      kind: workDraft.kind,
      label: workDraft.label,
      tagline: workDraft.tagline,
      ...(workDraft.ask !== undefined ? { ask: workDraft.ask } : {}),
      ...(workDraft.changeNote !== undefined ? { changeNote: workDraft.changeNote } : {}),
      ...(workDraft.privacyNote !== undefined ? { privacyNote: workDraft.privacyNote } : {}),
      ...(workDraft.runtimeNote !== undefined ? { runtimeNote: workDraft.runtimeNote } : {}),
      delivery: workDraft.delivery,
      moduleKey: workDraft.moduleKey ?? null,
      externalUrl: workDraft.externalUrl ?? null,
      externalRequiresLogin: Boolean(workDraft.externalRequiresLogin),
      ...(workDraft.manifest ? { manifest: workDraft.manifest } : {}),
      coverAssetId: workDraft.coverAssetId ?? null,
      ...(workDraft.coverAlt !== undefined ? { coverAlt: workDraft.coverAlt } : {}),
      ...(workDraft.mediaAssetIds ? { mediaAssetIds: workDraft.mediaAssetIds } : {}),
      rightsConfirmed: Boolean(workDraft.rightsConfirmed),
    };
    const parsed = TopicWorkDraftPartialSchema.safeParse(candidate);
    if (parsed.success) {
      return {
        publishMode: "work" as const,
        workDraft: parsed.data,
      };
    }
    return {
      publishMode: "work" as const,
    };
  }, [publishMode, workDraft, workSubmissionsEnabled]);

  React.useEffect(() => {
    const q = tagQuery.trim();
    if (!q) return;
    const timer = window.setTimeout(async () => {
      const res = await apiRequest<{ items: Array<{ id: string; name: string }> }>(
        `/api/tags/suggest?q=${encodeURIComponent(q)}`,
        { method: "GET" },
      );
      if (res.ok) {
        setTagSuggestions(res.data.items.slice(0, 8));
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [tagQuery]);

  const addTag = (tag: { id: string; name: string }) => {
    if (selectedTags.some((t) => t.id === tag.id)) return;
    if (selectedTags.length >= 3) {
      push({ tone: "info", title: "每篇主题最多选择 3 个标签" });
      return;
    }
    setSelectedTags((prev) => [...prev, tag]);
    setTagQuery("");
    setTagSuggestions([]);
  };

  const proposeTag = async () => {
    const label = tagQuery.trim();
    if (!label) return;
    const res = await apiRequest<{ ok: boolean }>("/api/tags/suggest", {
      method: "POST",
      idempotencyKey: makeIdempotencyKey("tag"),
      body: { label },
    });
    if (!res.ok) {
      push({ tone: "danger", title: "提议失败", description: res.message });
      return;
    }
    setTagQuery("");
    push({ tone: "success", title: "已提交标签建议", description: "审核通过后即可使用。" });
  };

  const titleLen = [...title.trim()].length;
  const titleError =
    title.length > 0 && (titleLen < 5 || titleLen > 120)
      ? "标题长度须为 5–120 个字符"
      : undefined;

  const fallbackCategoryName =
    categories.find((c) => c.id === defaultCat)?.name ?? categories[0]?.name ?? "";

  return (
    <div className="space-y-5">
      {/* 指定分类不存在或已停用提示 */}
      {unavailableCategorySlug ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--op-border)] bg-[var(--op-bg)] px-4 py-3 text-[13px] text-[var(--op-text)]"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
          <p className="m-0 leading-5">
            指定的分类「{unavailableCategorySlug}」不存在或已停用，已为你安全回退至「{fallbackCategoryName}」。
          </p>
        </div>
      ) : null}

      {/* 草稿分类与 URL 指定分类冲突横幅 */}
      {hasCategoryConflict && !conflictDismissed && draftCat && requestedCat ? (
        <div
          role="alert"
          className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)] space-y-2.5"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
            <p className="m-0 leading-5">
              检测到你有一份「<strong>{draftCat.name}</strong>」分类的未发布草稿，当前入口指定发帖分类为「
              <strong>{requestedCat.name}</strong>」。请选择本次要使用的分类（系统不会自动覆盖）：
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 pl-6">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setCategoryId(draftCat.id);
                setConflictDismissed(true);
              }}
            >
              保留草稿原分类（{draftCat.name}）
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                setCategoryId(requestedCat.id);
                setConflictDismissed(true);
              }}
            >
              切换为当前分类（{requestedCat.name}）
            </Button>
          </div>
        </div>
      ) : null}

      {workSubmissionsEnabled ? (
        <div
          role="radiogroup"
          aria-label="发布类型"
          className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] pb-3"
        >
          <button
            type="button"
            role="radio"
            aria-checked={publishMode === "discussion"}
            onClick={() => setPublishMode("discussion")}
            className={`of-press inline-flex min-h-[38px] items-center rounded-[var(--radius-control)] border px-3.5 text-[13.5px] font-medium cursor-pointer ${
              publishMode === "discussion"
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface"
            }`}
          >
            普通讨论
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={publishMode === "work"}
            onClick={() => setPublishMode("work")}
            className={`of-press inline-flex min-h-[38px] items-center rounded-[var(--radius-control)] border px-3.5 text-[13.5px] font-medium cursor-pointer ${
              publishMode === "work"
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface"
            }`}
          >
            发布作品（附互动演示或受控模块）
          </button>
          <span className="text-[12px] text-[var(--muted)]">
            切换模式会完整保留已输入标题、正文、分类与标签。
          </span>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_220px]">
        <Field
          label="主题标题"
          required
          id="topic-title"
          hint="5–120 个字符"
          error={titleError}
        >
          {(controlProps) => (
            <Input
              {...controlProps}
              value={title}
              maxLength={140}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="简明描述你想讨论的问题或分享的主题"
            />
          )}
        </Field>

        <Field label="所属分类" required id="topic-category">
          {(controlProps) => (
            <Select
              {...controlProps}
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setConflictDismissed(true);
              }}
            >
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}{cat.isQa ? "（问答）" : ""}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>

      {/* 标签选择器（0–3 个） */}
      <div className="space-y-2">
        <label htmlFor="topic-tag-input" className="block text-[14px] font-medium text-[var(--text)]">
          标签（可选，最多 3 个）
        </label>
        <div className="flex flex-wrap items-center gap-1.5">
          {selectedTags.map((tg) => (
            <span
              key={tg.id}
              className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--soft)] px-2 py-0.5 text-[13px] text-[var(--text)]"
            >
              <span>#{tg.name}</span>
              <button
                type="button"
                aria-label={`移除标签 ${tg.name}`}
                onClick={() => setSelectedTags((prev) => prev.filter((item) => item.id !== tg.id))}
                className="text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>

        <div className="relative flex items-center gap-2">
          <Input
            id="topic-tag-input"
            value={tagQuery}
            onChange={(e) => {
              const val = e.target.value;
              setTagQuery(val);
              if (!val.trim()) setTagSuggestions([]);
            }}
            placeholder="输入关键词联想标签…"
            disabled={selectedTags.length >= 3}
          />
          {tagQuery.trim() && tagSuggestions.length === 0 ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => void proposeTag()}>
              提议新标签
            </Button>
          ) : null}
          {tagSuggestions.length > 0 ? (
            <div className="absolute top-[calc(100%+4px)] left-0 z-20 w-full max-w-[360px] rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] py-1 shadow-md">
              {tagSuggestions.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => addTag(item)}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[14px] text-[var(--text)] of-hover-surface cursor-pointer"
                >
                  <Tag className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                  <span>#{item.name}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {popularTags.length > 0 && selectedTags.length < 3 ? (
          <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--muted)]">
            <span>常用：</span>
            {popularTags.slice(0, 8).map((tg) => (
              <button
                key={tg.id}
                type="button"
                onClick={() => addTag({ id: tg.id, name: tg.name })}
                className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-[var(--muted)] of-hover-link cursor-pointer"
              >
                #{tg.name}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {workSubmissionsEnabled && publishMode === "work" ? (
        <WorkPublishSection
          enabled
          value={workDraft}
          onChange={setWorkDraft}
          imageUploadEnabled={workImageUploadEnabled}
          disabled={submitting}
        />
      ) : null}

      <MarkdownEditor
        draftContext="new-topic"
        scopePrefix="t"
        initialBody={initialDraft?.body ?? ""}
        initialAiAssisted={initialDraft?.aiAssisted ?? false}
        initialAssetIds={initialDraft?.assetIds ?? []}
        initialDraftId={initialDraft?.id}
        initialDraftVersion={initialDraft?.version ?? 0}
        draftTitle={title}
        draftCategoryId={categoryId}
        draftTagIds={selectedTags.map((t) => t.id)}
        extraDraftPayload={sanitizedExtraDraftPayload}
        uploadPurpose="topic"
        maxImages={10}
        minLength={10}
        maxLength={50_000}
        submitLabel="发布主题"
        submitting={submitting}
        errorText={errorText}
        onSubmit={async ({ body, aiAssisted, assetIds, draftId, draftVersion }) => {
          setErrorText(null);
          const trimmedTitle = title.trim();
          const tLen = [...trimmedTitle].length;
          if (tLen < 5 || tLen > 120) {
            setErrorText("标题长度须为 5–120 个字符");
            return;
          }
          if (!categoryId) {
            setErrorText("请选择所属分类");
            return;
          }

          const workPayload =
            workSubmissionsEnabled && publishMode === "work"
              ? {
                  kind: workDraft.kind,
                  label: workDraft.label,
                  tagline: workDraft.tagline,
                  ...(workDraft.ask ? { ask: workDraft.ask } : {}),
                  ...(workDraft.changeNote ? { changeNote: workDraft.changeNote } : {}),
                  ...(workDraft.privacyNote ? { privacyNote: workDraft.privacyNote } : {}),
                  ...(workDraft.runtimeNote ? { runtimeNote: workDraft.runtimeNote } : {}),
                  delivery: workDraft.delivery,
                  ...(workDraft.moduleKey ? { moduleKey: workDraft.moduleKey } : {}),
                  ...(workDraft.externalUrl ? { externalUrl: workDraft.externalUrl } : {}),
                  ...(workDraft.externalRequiresLogin !== undefined
                    ? { externalRequiresLogin: workDraft.externalRequiresLogin }
                    : {}),
                  ...(workDraft.manifest ? { manifest: workDraft.manifest } : {}),
                  ...(workDraft.coverAssetId ? { coverAssetId: workDraft.coverAssetId } : {}),
                  ...(workDraft.coverAlt ? { coverAlt: workDraft.coverAlt } : {}),
                  ...(workDraft.mediaAssetIds?.length
                    ? { mediaAssetIds: workDraft.mediaAssetIds }
                    : {}),
                  rightsConfirmed: Boolean(workDraft.rightsConfirmed),
                }
              : undefined;

          if (workPayload && workPayload.tagline.trim().length < 2) {
            setErrorText("请填写作品简介（至少 2 个字符）");
            return;
          }

          setSubmitting(true);
          const res = await apiRequest<{
            id: string;
            version: number;
            status: string;
            location?: string;
          }>("/api/topics", {
            method: "POST",
            idempotencyKey: makeIdempotencyKey("topic"),
            body: {
              title: trimmedTitle,
              // 正文原样提交，不做 trim()，保留缩进、Tab 与硬换行
              body,
              categoryId,
              tagIds: selectedTags.map((t) => t.id),
              assetIds,
              aiAssisted,
              ...(draftId ? { draftId } : {}),
              ...(draftVersion > 0 ? { draftVersion } : {}),
              ...(workPayload ? { work: workPayload } : {}),
            },
          });
          setSubmitting(false);

          if (!res.ok) {
            setErrorText(res.message);
            push({ tone: "danger", title: "发布失败", description: res.message });
            return;
          }

          if (res.data.status === "pending_review") {
            push({
              tone: "info",
              title: "主题已提交审核",
              description: "审核通过后将在社区列表公开展示。",
            });
            router.push("/me/posts");
            return;
          }

          push({ tone: "success", title: "主题已发布" });
          router.push(res.data.location ?? `/t/${res.data.id}`);
          router.refresh();
        }}
      />
    </div>
  );
}
