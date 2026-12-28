/**
 * 结构化数据 JSON-LD 构建器与安全序列化（docs/09）。
 * - 序列化强制转义 `<`、`>`、`&`、`\u2028`、`\u2029`，杜绝 `</script>` XSS 注入
 * - 仅在满足「单一真实问题 + 允许提交多答案 + ≥1 条可见回答」时输出 QAPage/Question
 * - 隐藏/折叠/口令内容严禁出现在 JSON-LD 中
 */

export function safeJsonLdStringify(data: unknown): string {
  return JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function buildWebSiteJsonLd(params: {
  siteName: string;
  origin: string;
  description?: string;
}): Record<string, unknown> {
  const origin = params.origin.replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: params.siteName,
    url: `${origin}/`,
    ...(params.description ? { description: params.description } : {}),
    potentialAction: {
      "@type": "SearchAction",
      target: `${origin}/search?q={search_term_string}`,
      "query-input": "required name=search_term_string",
    },
  };
}

export interface BreadcrumbItem {
  name: string;
  url: string;
}

export function buildBreadcrumbListJsonLd(
  items: readonly BreadcrumbItem[],
): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

export interface JsonLdAnswerInput {
  id: string;
  floor: number;
  text: string;
  authorName: string;
  authorUrl: string;
  url: string;
  createdAtIso: string;
  likes: number;
  status: string;
  collapsed: boolean;
  demoted: boolean;
  activityPhrase: boolean;
}

export interface TopicJsonLdInput {
  origin: string;
  siteName: string;
  topicId: string;
  title: string;
  text: string;
  topicStatus: string;
  categoryStatus: string;
  sitePublic: boolean;
  isQa: boolean;
  /** 是否允许提交多个答案（仅当明确为 true 或未禁止时才满足 QAPage） */
  allowMultipleAnswers?: boolean;
  acceptedId: string | null;
  authorName: string;
  authorUrl: string;
  publishedAtIso: string;
  updatedAtIso: string;
  likes: number;
  replyCount: number;
  visibleAnswers: readonly JsonLdAnswerInput[];
}

function isPublicJsonLdAnswer(a: JsonLdAnswerInput): boolean {
  return (
    a.status === "published" &&
    !a.collapsed &&
    !a.demoted &&
    !a.activityPhrase &&
    a.text.trim().length > 0
  );
}

/**
 * 构建主题 JSON-LD（QAPage 或 DiscussionForumPosting）。
 * 若主题或分类非公开、或站点非公开，直接返回 null（零泄漏）。
 */
export function buildTopicJsonLd(
  input: TopicJsonLdInput,
): Record<string, unknown> | null {
  if (!input.sitePublic) return null;
  if (
    (input.topicStatus !== "published" && input.topicStatus !== "locked") ||
    input.categoryStatus !== "active"
  ) {
    return null;
  }

  const origin = input.origin.replace(/\/+$/, "");
  const topicUrl = `${origin}/t/${encodeURIComponent(input.topicId)}`;
  const publicAnswers = input.visibleAnswers.filter(isPublicJsonLdAnswer);

  // 严格条件：单一真实问题 + 允许提交多答案 + ≥1 条可见回答
  const qualifiesForQaPage =
    input.isQa &&
    input.allowMultipleAnswers !== false &&
    publicAnswers.length >= 1;

  if (qualifiesForQaPage) {
    const accepted = input.acceptedId
      ? publicAnswers.find((a) => a.id === input.acceptedId) ?? null
      : null;
    const suggested = publicAnswers.filter((a) => !accepted || a.id !== accepted.id);

    const mapAnswer = (a: JsonLdAnswerInput) => ({
      "@type": "Answer",
      text: a.text,
      dateCreated: a.createdAtIso,
      upvoteCount: Math.max(0, Math.trunc(a.likes)),
      url: a.url,
      author: {
        "@type": "Person",
        name: a.authorName,
        url: a.authorUrl,
      },
    });

    const questionNode: Record<string, unknown> = {
      "@type": "Question",
      name: input.title,
      text: input.text,
      dateCreated: input.publishedAtIso,
      dateModified: input.updatedAtIso,
      answerCount: publicAnswers.length,
      upvoteCount: Math.max(0, Math.trunc(input.likes)),
      author: {
        "@type": "Person",
        name: input.authorName,
        url: input.authorUrl,
      },
    };

    if (accepted) {
      questionNode.acceptedAnswer = mapAnswer(accepted);
    }
    if (suggested.length > 0) {
      questionNode.suggestedAnswer = suggested.map(mapAnswer);
    }

    return {
      "@context": "https://schema.org",
      "@type": "QAPage",
      mainEntity: questionNode,
    };
  }

  // 默认输出 DiscussionForumPosting
  const posting: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "DiscussionForumPosting",
    headline: input.title,
    text: input.text,
    url: topicUrl,
    datePublished: input.publishedAtIso,
    dateModified: input.updatedAtIso,
    author: {
      "@type": "Person",
      name: input.authorName,
      url: input.authorUrl,
    },
    publisher: {
      "@type": "Organization",
      name: input.siteName,
      url: `${origin}/`,
    },
    interactionStatistic: [
      {
        "@type": "InteractionCounter",
        interactionType: "https://schema.org/LikeAction",
        userInteractionCount: Math.max(0, Math.trunc(input.likes)),
      },
      {
        "@type": "InteractionCounter",
        interactionType: "https://schema.org/CommentAction",
        userInteractionCount: Math.max(0, Math.trunc(input.replyCount)),
      },
    ],
  };

  if (publicAnswers.length > 0) {
    posting.comment = publicAnswers.map((a) => ({
      "@type": "Comment",
      text: a.text,
      datePublished: a.createdAtIso,
      upvoteCount: Math.max(0, Math.trunc(a.likes)),
      url: a.url,
      author: {
        "@type": "Person",
        name: a.authorName,
        url: a.authorUrl,
      },
    }));
  }

  return posting;
}
