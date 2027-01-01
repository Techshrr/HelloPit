import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildCodeCiteDirective,
  computeCodeCiteDigest,
  decodeCodeCiteDataAttr,
  encodeCodeCiteDataAttr,
  isSafeCodeCiteDataAttr,
  parseCodeCiteDirectiveLine,
  stripCodeCiteDirectives,
} from "@/lib/code-cite";
import {
  extractMentionedUsernamesFromMarkdown,
  renderMarkdown,
} from "@/modules/community/render";
import {
  extractCodeBlocksFromMarkdown,
  resolveCodeCitationsPure,
  type CodeCiteSourceRecord,
  type CodeCiteSourceStore,
} from "@/modules/community-read";
import {
  buildSafeSnippet,
  stripMarkdownToPlainText,
} from "@/modules/search/text";
import { classifyLegacyCodeCiteMarkdown } from "../../scripts/audit-legacy-code-cites";

function makeStore(overrides?: {
  topics?: CodeCiteSourceRecord[];
  comments?: CodeCiteSourceRecord[];
  updates?: CodeCiteSourceRecord[];
  blockedAuthorIds?: string[];
}): CodeCiteSourceStore {
  return {
    topics: new Map((overrides?.topics ?? []).map((r) => [r.contentId, r])),
    comments: new Map((overrides?.comments ?? []).map((r) => [r.contentId, r])),
    updates: new Map((overrides?.updates ?? []).map((r) => [r.contentId, r])),
    blockedAuthorIds: new Set(overrides?.blockedAuthorIds ?? []),
  };
}

describe("R5.2 02：结构化代码引用序列化、解析、摘要与 XSS 防护", () => {
  it("纯 TS computeCodeCiteDigest 与 node:crypto SHA-256 前 32 位严格一致", () => {
    const samples = [
      "",
      "const a = 1;",
      "  indented()\r\n\tprint('中文测试 🚀')\n",
      "x".repeat(200),
      "a".repeat(64),
      "b".repeat(55),
      "c".repeat(56),
    ];
    for (const sample of samples) {
      const normalized = sample.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      const expected = crypto
        .createHash("sha256")
        .update(normalized, "utf8")
        .digest("hex")
        .slice(0, 32);
      expect(computeCodeCiteDigest(sample)).toBe(expected);
    }
    // 缩进变化必须导致摘要变化
    expect(computeCodeCiteDigest("const x = 1;")).not.toBe(computeCodeCiteDigest("  const x = 1;"));
  });

  it("buildCodeCiteDirective / parseCodeCiteDirectiveLine / data-code-cite 编解码严格往返", () => {
    const digest = computeCodeCiteDigest("line2\nline3");
    const commentDirective = {
      topicId: "100",
      kind: "c" as const,
      contentId: "456",
      revision: 2,
      blockIndex: 1,
      startLine: 2,
      endLine: 3,
      floor: 31,
      digest,
    };

    const line = buildCodeCiteDirective(commentDirective);
    expect(line).toBe(
      `> [引用#31 楼代码 r2 · 块 1 · L2-L3](/t/100?cite=c-456-r2-b1-L2-L3#code-c-456-r2-b1-L2-L3 "h:${digest}")`,
    );
    expect(line).not.toContain("line2");
    expect(line).not.toContain("line3");

    expect(parseCodeCiteDirectiveLine(line)).toEqual(commentDirective);

    const encoded = encodeCodeCiteDataAttr(commentDirective);
    expect(encoded).toBe(`v1:t100:c-456-r2-b1-L2-L3:f31:h${digest}`);
    expect(isSafeCodeCiteDataAttr(encoded)).toBe(true);
    expect(decodeCodeCiteDataAttr(encoded)).toEqual(commentDirective);

    // 主楼单行无 digest 也能往返
    const topicDirective = {
      topicId: "100",
      kind: "t" as const,
      contentId: "100",
      revision: 1,
      blockIndex: 3,
      startLine: 7,
      endLine: 7,
    };
    const topicLine = buildCodeCiteDirective(topicDirective);
    expect(topicLine).toBe(
      "> [引用主楼代码 r1 · 块 3 · L7](/t/100?cite=t-100-r1-b3-L7-L7#code-t-100-r1-b3-L7-L7)",
    );
    expect(parseCodeCiteDirectiveLine(topicLine)).toEqual(topicDirective);

    // 追加说明
    const updDirective = {
      topicId: "100",
      kind: "u" as const,
      contentId: "88",
      revision: 4,
      blockIndex: 1,
      startLine: 1,
      endLine: 2,
    };
    expect(parseCodeCiteDirectiveLine(buildCodeCiteDirective(updDirective))).toEqual(updDirective);

    // 兼容无 "h:..." 摘要的既有引用头行
    expect(
      parseCodeCiteDirectiveLine(
        "> [引用#5 楼代码 r1 · 块 1 · L2-L4](/t/100?cite=c-99-r1-b1-L2-L4#code-c-99-r1-b1-L2-L4)",
      ),
    ).toEqual({
      topicId: "100",
      kind: "c",
      contentId: "99",
      revision: 1,
      blockIndex: 1,
      startLine: 2,
      endLine: 4,
      floor: 5,
    });
  });

  it("严格拒绝 XSS、伪造标签、换行、越界与来源错配", () => {
    const validHref = "/t/100?cite=c-456-r2-b1-L2-L3#code-c-456-r2-b1-L2-L3";
    // 展示文案与 href 令牌不一致
    expect(
      parseCodeCiteDirectiveLine(`> [引用主楼代码 r2 · 块 1 · L2-L3](${validHref})`),
    ).toBeNull();
    expect(
      parseCodeCiteDirectiveLine(`> [引用#31 楼代码 r9 · 块 1 · L2-L3](${validHref})`),
    ).toBeNull();
    expect(
      parseCodeCiteDirectiveLine(`> [引用#31 楼代码 r2 · 块 2 · L2-L3](${validHref})`),
    ).toBeNull();
    expect(
      parseCodeCiteDirectiveLine(`> [引用#31 楼代码 r2 · 块 1 · L1-L2](${validHref})`),
    ).toBeNull();
    // 危险协议/XSS/换行注入
    expect(
      parseCodeCiteDirectiveLine(
        `> [引用#31 楼代码 r2 · 块 1 · L2-L3](javascript:alert(1))`,
      ),
    ).toBeNull();
    expect(
      parseCodeCiteDirectiveLine(
        `> [引用#31 楼代码 r2 · 块 1 · L2-L3](${validHref} "h:<script>alert(1)</script>")`,
      ),
    ).toBeNull();
    expect(
      parseCodeCiteDirectiveLine(
        `> [引用#31 楼代码 r2 · 块 1 · L2-L3](${validHref})\n> extra`,
      ),
    ).toBeNull();
    // t 类型 contentId 必须等于 topicId
    expect(
      decodeCodeCiteDataAttr("v1:t100:t-200-r1-b1-L1-L2"),
    ).toBeNull();
    // 非 c 类型不允许 f{floor}
    expect(
      decodeCodeCiteDataAttr("v1:t100:t-100-r1-b1-L1-L2:f12"),
    ).toBeNull();
    // XSS 属性值全部拒绝
    expect(isSafeCodeCiteDataAttr(`v1:t100:c-456-r2-b1-L2-L3" onclick="alert(1)`)).toBe(false);
    expect(isSafeCodeCiteDataAttr("v1:t100:c-456-r2-b1-L2-L3:hXYZ")).toBe(false);
    expect(isSafeCodeCiteDataAttr("v1:t100:c-456-r2-b1-L5-L2")).toBe(false);
    // 构造器对非法参数 fail-closed
    expect(() =>
      buildCodeCiteDirective({
        topicId: "100",
        kind: "t",
        contentId: "999",
        revision: 1,
        blockIndex: 1,
        startLine: 1,
        endLine: 2,
      }),
    ).toThrow(RangeError);
  });

  it("renderMarkdown 输出结构化占位 blockquote，不吞并紧随正文，且消毒预解析片段", async () => {
    const digest = computeCodeCiteDigest("SECRET_LINE_2\nSECRET_LINE_3");
    const directive = {
      topicId: "100",
      kind: "c" as const,
      contentId: "456",
      revision: 1,
      blockIndex: 1,
      startLine: 2,
      endLine: 3,
      floor: 31,
      digest,
    };
    const line = buildCodeCiteDirective(directive);
    const md = [
      line,
      "紧随其后的手写回复不能被吞并 @alice",
      "",
      "```markdown",
      line,
      "```",
    ].join("\n");

    const rendered = await renderMarkdown(md, { isPreview: true });
    const encoded = encodeCodeCiteDataAttr(directive);

    expect(rendered.html).toContain(`<blockquote class="of-code-cite-ref" data-code-cite="${encoded}" data-code-cite-state="pending">`);
    expect(rendered.html).toContain(`data-code-cite-state="pending"`);
    expect(rendered.html).not.toContain("SECRET_LINE_2");
    expect(rendered.html).toContain("<p>紧随其后的手写回复不能被吞并 @alice</p>");
    // 只有一个顶层引用块（围栏代码块内的指令不得解析为引用块）
    expect(rendered.html.match(/class="of-code-cite-ref"/g)?.length).toBe(1);
    expect(rendered.plainText).not.toContain("SECRET_LINE_2");
    expect(rendered.plainText).not.toContain("原楼代码引用将在展示时");
    expect(rendered.plainText).toContain("紧随其后的手写回复不能被吞并");
    expect(extractMentionedUsernamesFromMarkdown(md)).toEqual(["alice"]);

    // 预解析映射也必须经过 sanitizeRenderedHtml 严格消毒，且 plainText 仍不展开
    const preResolvedMap = new Map<string, string>([
      [
        encoded,
        `<blockquote class="of-code-cite-ref" data-code-cite="${encoded}" data-code-cite-state="resolved" onclick="alert(1)"><div class="of-code-cite-header"><a href="/t/100?cite=c-456-r1-b1-L2-L3#code-c-456-r1-b1-L2-L3">引用</a></div><pre class="of-code-cite-snippet" data-lang="ts" data-block-index="1" data-line-start="2" data-line-end="3" data-code="PRE_RESOLVED_SECRET"><code class="language-ts"><span class="code-line" data-line="2"><script>alert(1)</script>PRE_RESOLVED_SECRET</span></code></pre></blockquote>`,
      ],
    ]);
    const withPre = await renderMarkdown(`${line}\n\n手写说明`, {
      isPreview: true,
      resolvedCodeCitations: preResolvedMap,
    });
    expect(withPre.html).toContain("of-code-cite-snippet");
    expect(withPre.html).not.toContain("onclick=");
    expect(withPre.html).not.toContain("<script>");
    expect(withPre.plainText).not.toContain("PRE_RESOLVED_SECRET");
    expect(withPre.plainText).toContain("手写说明");
  });

  it("stripCodeCiteDirectives / stripMarkdownToPlainText / buildSafeSnippet 剥离引用指令不泄漏", () => {
    const digest = computeCodeCiteDigest("alpha\nbeta");
    const line = buildCodeCiteDirective({
      topicId: "100",
      kind: "c",
      contentId: "456",
      revision: 2,
      blockIndex: 1,
      startLine: 1,
      endLine: 2,
      floor: 12,
      digest,
    });
    const body = `${line}\n\n这是用户手写的核心观点关键词。`;

    expect(stripCodeCiteDirectives(body)).not.toContain("?cite=");
    expect(stripCodeCiteDirectives(body)).toContain("这是用户手写的核心观点关键词。");

    // 围栏代码内示例指令不被误删
    const fenced = `\`\`\`md\n${line}\n\`\`\``;
    expect(stripCodeCiteDirectives(fenced)).toBe(fenced);

    const plain = stripMarkdownToPlainText(body);
    expect(plain).not.toContain("c-456");
    expect(plain).not.toContain(digest);
    expect(plain).not.toContain("引用#12 楼");
    expect(plain).toContain("这是用户手写的核心观点关键词。");

    const snippet = buildSafeSnippet(body, "核心观点关键词", 80);
    expect(snippet).toContain("核心观点关键词");
    expect(snippet).not.toContain(digest);
    expect(snippet).not.toContain("?cite=");
  });
});

describe("R5.2 02：resolveCodeCitationsPure 实时权限、修订、屏蔽与恢复", () => {
  it("覆盖可见复用高亮、隐藏、恢复、删除、访客/未公开、屏蔽、跨帖、修订变更不回填与保留手写正文", async () => {
    const sourceMd = [
      "说明段落",
      "",
      "```ts",
      "const first = 1;",
      "const FLOOR31_LINE_2 = 'secret-2';",
      "const FLOOR31_LINE_3 = 'secret-3';",
      "const last = 4;",
      "```",
    ].join("\n");
    const renderedSource = await renderMarkdown(sourceMd, { isPreview: true });
    const blocks = extractCodeBlocksFromMarkdown(sourceMd);
    expect(blocks.length).toBe(1);
    const snippet = blocks[0]!.lines.slice(1, 3).join("\n");
    const digest = computeCodeCiteDigest(snippet);

    const directive = {
      topicId: "100",
      kind: "c" as const,
      contentId: "310",
      revision: 1,
      blockIndex: 1,
      startLine: 2,
      endLine: 3,
      floor: 31,
      digest,
    };
    const replyMd = [
      buildCodeCiteDirective(directive),
      "",
      "> 用户的普通手写引用",
      "",
      "MY_HANDWRITTEN_REPLY_TEXT",
    ].join("\n");
    const replyHtml = (await renderMarkdown(replyMd, { isPreview: true })).html;

    const baseSource: CodeCiteSourceRecord = {
      kind: "c",
      contentId: "310",
      topicId: "100",
      authorId: "11",
      topicAuthorId: "10",
      status: "published",
      topicStatus: "published",
      categoryStatus: "active",
      version: 1,
      bodyMd: sourceMd,
      bodyHtml: renderedSource.html,
    };

    const assertPreservesUserContent = (html: string) => {
      expect(html).toContain("MY_HANDWRITTEN_REPLY_TEXT");
      expect(html).toContain("<blockquote>\n<p>用户的普通手写引用</p>\n</blockquote>");
    };

    // 1. 正常可见：复用 Shiki 高亮并保留原行号 2、3
    const resolved = resolveCodeCitationsPure(replyHtml, makeStore({ comments: [baseSource] }), {
      topicId: "100",
      viewerId: "22",
      viewerRole: "user",
      sitePublic: true,
    });
    expect(resolved).toContain(`data-code-cite-state="resolved"`);
    expect(resolved).toContain(`class="of-code-cite-snippet"`);
    expect(resolved).toContain(`data-line="2"`);
    expect(resolved).toContain(`data-line="3"`);
    expect(resolved).toContain("FLOOR31_LINE_2");
    expect(resolved).toContain("FLOOR31_LINE_3");
    expect(resolved).not.toContain("const first = 1;");
    expect(resolved).toContain("tok-kw");
    assertPreservesUserContent(resolved);

    // 2. 访客在 sitePublic=false 下不可见
    const guestPrivate = resolveCodeCitationsPure(replyHtml, makeStore({ comments: [baseSource] }), {
      topicId: "100",
      viewerId: null,
      viewerRole: "guest",
      sitePublic: false,
    });
    expect(guestPrivate).toContain(`data-code-cite-state="unavailable"`);
    expect(guestPrivate).not.toContain("FLOOR31_LINE_2");
    assertPreservesUserContent(guestPrivate);

    // 3. 宿主主题待审对访客不可见
    const pendingTopic = resolveCodeCitationsPure(
      replyHtml,
      makeStore({ comments: [{ ...baseSource, topicStatus: "pending_review" }] }),
      { topicId: "100", viewerId: null, viewerRole: "guest", sitePublic: true },
    );
    expect(pendingTopic).toContain(`data-code-cite-state="unavailable"`);
    expect(pendingTopic).not.toContain("FLOOR31_LINE_2");
    assertPreservesUserContent(pendingTopic);

    // 4. 隐藏后不可见（成员与访客均不可见）
    const hidden = resolveCodeCitationsPure(
      replyHtml,
      makeStore({ comments: [{ ...baseSource, status: "hidden" }] }),
      { topicId: "100", viewerId: "22", viewerRole: "user", sitePublic: true },
    );
    expect(hidden).toContain(`data-code-cite-state="unavailable"`);
    expect(hidden).not.toContain("FLOOR31_LINE_2");
    expect(hidden).not.toContain("FLOOR31_LINE_3");
    assertPreservesUserContent(hidden);

    // 5. 隐藏后恢复（版本与摘要一致）：自动重新展示高亮代码
    const restored = resolveCodeCitationsPure(replyHtml, makeStore({ comments: [baseSource] }), {
      topicId: "100",
      viewerId: "22",
      viewerRole: "user",
      sitePublic: true,
    });
    expect(restored).toContain(`data-code-cite-state="resolved"`);
    expect(restored).toContain("FLOOR31_LINE_2");
    assertPreservesUserContent(restored);

    // 6. 删除后不可见
    const deleted = resolveCodeCitationsPure(
      replyHtml,
      makeStore({ comments: [{ ...baseSource, status: "deleted" }] }),
      { topicId: "100", viewerId: "22", viewerRole: "user", sitePublic: true },
    );
    expect(deleted).toContain(`data-code-cite-state="unavailable"`);
    expect(deleted).not.toContain("FLOOR31_LINE_2");
    assertPreservesUserContent(deleted);

    // 7. 被查看者屏蔽作者
    const blocked = resolveCodeCitationsPure(
      replyHtml,
      makeStore({ comments: [baseSource], blockedAuthorIds: ["11"] }),
      { topicId: "100", viewerId: "22", viewerRole: "user", sitePublic: true },
    );
    expect(blocked).toContain(`data-code-cite-state="unavailable"`);
    expect(blocked).not.toContain("FLOOR31_LINE_2");
    assertPreservesUserContent(blocked);

    // 8. 跨帖无权（host topicId 不同且未授权跨帖）
    const crossDenied = resolveCodeCitationsPure(replyHtml, makeStore({ comments: [baseSource] }), {
      topicId: "999",
      viewerId: "22",
      viewerRole: "user",
      sitePublic: true,
    });
    expect(crossDenied).toContain(`data-code-cite-state="unavailable"`);
    expect(crossDenied).not.toContain("FLOOR31_LINE_2");
    assertPreservesUserContent(crossDenied);

    // 9. 伪造 topicId 拼接其他帖评论：即便管理员也拒绝
    const spoofed = resolveCodeCitationsPure(
      replyHtml,
      makeStore({ comments: [{ ...baseSource, topicId: "777" }] }),
      { topicId: "100", viewerId: "1", viewerRole: "admin", sitePublic: true, allowCrossTopic: true },
    );
    expect(spoofed).toContain(`data-code-cite-state="unavailable"`);
    expect(spoofed).not.toContain("FLOOR31_LINE_2");

    // 10. 修订版本变更：失效占位，严禁回填新版同号行代码
    const editedMd = sourceMd
      .replace("FLOOR31_LINE_2 = 'secret-2'", "NEW_V2_LINE_2 = 'do-not-backfill'")
      .replace("FLOOR31_LINE_3 = 'secret-3'", "NEW_V2_LINE_3 = 'do-not-backfill'");
    const staleVersion = resolveCodeCitationsPure(
      replyHtml,
      makeStore({
        comments: [{ ...baseSource, version: 2, bodyMd: editedMd, bodyHtml: "" }],
      }),
      { topicId: "100", viewerId: "22", viewerRole: "user", sitePublic: true },
    );
    expect(staleVersion).toContain(`data-code-cite-state="stale"`);
    expect(staleVersion).not.toContain("FLOOR31_LINE_2");
    expect(staleVersion).not.toContain("NEW_V2_LINE_2");
    expect(staleVersion).not.toContain("do-not-backfill");
    assertPreservesUserContent(staleVersion);

    // 11. 版本号未变但代码内容被原地改写：digest 校验拦截，严禁回填
    const staleDigest = resolveCodeCitationsPure(
      replyHtml,
      makeStore({
        comments: [{ ...baseSource, version: 1, bodyMd: editedMd, bodyHtml: "" }],
      }),
      { topicId: "100", viewerId: "22", viewerRole: "user", sitePublic: true },
    );
    expect(staleDigest).toContain(`data-code-cite-state="stale"`);
    expect(staleDigest).not.toContain("NEW_V2_LINE_2");
    assertPreservesUserContent(staleDigest);

    // 12. 损坏/恶意 data-code-cite 标记 fail-closed
    const tampered = resolveCodeCitationsPure(
      `<blockquote class="of-code-cite-ref" data-code-cite="bad:payload">x</blockquote><p>KEEP</p>`,
      makeStore({ comments: [baseSource] }),
      { topicId: "100", viewerId: "22", viewerRole: "user", sitePublic: true },
    );
    expect(tampered).toContain(`data-code-cite-state="unavailable"`);
    expect(tampered).toContain("<p>KEEP</p>");
  });
});

describe("R5.2 02：历史存量只读盘点分类器", () => {
  it("精确区分纯净新指令、高置信度旧系统自动引用与混含人工文本条目", () => {
    const cleanDirective = buildCodeCiteDirective({
      topicId: "10",
      kind: "c",
      contentId: "31",
      revision: 1,
      blockIndex: 1,
      startLine: 2,
      endLine: 3,
      floor: 31,
      digest: computeCodeCiteDigest("a\nb"),
    });

    expect(classifyLegacyCodeCiteMarkdown(`${cleanDirective}\n\n我的补充说明`)).toEqual({
      confidence: "none",
      structuredDirectiveCount: 1,
      locations: [],
    });

    // 围栏代码内示例不误报
    const inFence = [
      "```markdown",
      "> [引用#31 楼代码 r1 · 块 1 · L2-L3](/t/10?cite=c-31-r1-b1-L2-L3#code-c-31-r1-b1-L2-L3)",
      "> `const secret = 1;`",
      "```",
    ].join("\n");
    expect(classifyLegacyCodeCiteMarkdown(inFence).confidence).toBe("none");

    // 高置信度旧版自动粘贴（头行 + 1–4 行 `...`）
    const highLegacy = [
      "> [引用#31 楼代码 r1 · 块 1 · L2-L3](/t/10?cite=c-31-r1-b1-L2-L3#code-c-31-r1-b1-L2-L3)",
      "> `const line2 = 2;`",
      "> `const line3 = 3;`",
      "",
      "手写回复",
    ].join("\n");
    const highRes = classifyLegacyCodeCiteMarkdown(highLegacy);
    expect(highRes.confidence).toBe("high_confidence_legacy");
    expect(highRes.locations[0]?.startLine).toBe(1);
    expect(highRes.locations[0]?.endLine).toBe(3);

    // 人工混排：?cite= 后跟 fenced 代码块
    const mixedFence = [
      "参考 [这个位置](/t/10?cite=c-31-r1-b1-L2-L3#code-c-31-r1-b1-L2-L3)",
      "```ts",
      "const manual = 123;",
      "```",
    ].join("\n");
    expect(classifyLegacyCodeCiteMarkdown(mixedFence).confidence).toBe("ambiguous_manual_mixed");

    // 人工混排：旧头行 + 引用代码后紧跟额外手写引用说明
    const mixedQuote = [
      "> [引用#31 楼代码 r1 · 块 1 · L2-L3](/t/10?cite=c-31-r1-b1-L2-L3#code-c-31-r1-b1-L2-L3)",
      "> `const line2 = 2;`",
      "> 我顺手摘录了另一段文字",
    ].join("\n");
    expect(classifyLegacyCodeCiteMarkdown(mixedQuote).confidence).toBe("ambiguous_manual_mixed");
  });
});
