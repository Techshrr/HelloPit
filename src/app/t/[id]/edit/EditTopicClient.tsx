"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { CategoryItem } from "@/modules/community-read";
import { MarkdownEditor } from "@/ui/editor";
import { apiRequest } from "@/ui/forum";
import { Field, Input, Select, useToast } from "@/ui/primitives";

export function EditTopicClient({
  topicId,
  initialVersion,
  initialTitle,
  initialBody,
  initialCategoryId,
  initialTagIds,
  initialAiAssisted,
  initialDraft,
  categories,
}: {
  topicId: string;
  initialVersion: number;
  initialTitle: string;
  initialBody: string;
  initialCategoryId: string;
  initialTagIds: string[];
  initialAiAssisted: boolean;
  initialDraft?: {
    id: string;
    version: number;
    title: string;
    body: string;
    categoryId: string | null;
    tagIds: string[];
    assetIds: string[];
    aiAssisted: boolean;
  } | null;
  categories: ReadonlyArray<CategoryItem>;
}) {
  const router = useRouter();
  const { push } = useToast();
  const [title, setTitle] = React.useState(initialDraft?.title || initialTitle);
  const [categoryId, setCategoryId] = React.useState(
    initialDraft?.categoryId && categories.some((c) => c.id === initialDraft.categoryId)
      ? initialDraft.categoryId
      : initialCategoryId,
  );
  const [version, setVersion] = React.useState(initialVersion);
  const [submitting, setSubmitting] = React.useState(false);
  const [errorText, setErrorText] = React.useState<string | null>(null);

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_220px]">
        <Field label="主题标题" required id="edit-topic-title" hint="5–120 个字符">
          {(controlProps) => (
            <Input
              {...controlProps}
              value={title}
              maxLength={140}
              onChange={(e) => setTitle(e.target.value)}
            />
          )}
        </Field>
        <Field label="所属分类" required id="edit-topic-cat">
          {(controlProps) => (
            <Select
              {...controlProps}
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
            >
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>

      <MarkdownEditor
        draftContext={`edit-topic:${topicId}`}
        initialBody={initialDraft?.body || initialBody}
        initialAiAssisted={initialDraft ? initialDraft.aiAssisted : initialAiAssisted}
        initialAssetIds={initialDraft?.assetIds ?? []}
        initialDraftId={initialDraft?.id}
        initialDraftVersion={initialDraft?.version ?? 0}
        draftTitle={title}
        draftCategoryId={categoryId}
        draftTagIds={initialTagIds}
        uploadPurpose="topic"
        maxImages={10}
        minLength={10}
        maxLength={50_000}
        submitLabel="保存修改"
        submitting={submitting}
        errorText={errorText}
        onSubmit={async ({ body, aiAssisted, assetIds }) => {
          setErrorText(null);
          setSubmitting(true);
          const res = await apiRequest<{ id: string; version: number; status: string }>(
            `/api/topics/${encodeURIComponent(topicId)}`,
            {
              method: "PATCH",
              ifMatchVersion: version,
              body: {
                title: title.trim(),
                // 正文原样提交，保留首行四空格缩进、Tab 与硬换行
                body,
                categoryId,
                tagIds: initialTagIds,
                aiAssisted,
                ...(assetIds.length > 0 ? { assetIds } : {}),
              },
            },
          );
          setSubmitting(false);

          if (!res.ok) {
            setErrorText(res.message);
            push({ tone: "danger", title: "保存失败", description: res.message });
            return;
          }

          setVersion(res.data.version);
          if (res.data.status === "pending_review") {
            push({
              tone: "info",
              title: "修改已提交复审",
              description: "审核通过前，主题将继续展示原已发布版本。",
            });
            router.push("/me/posts");
            return;
          }

          push({ tone: "success", title: "主题修改已保存" });
          router.push(`/t/${encodeURIComponent(topicId)}`);
          router.refresh();
        }}
      />
    </div>
  );
}
