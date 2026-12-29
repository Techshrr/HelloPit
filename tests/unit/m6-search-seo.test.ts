import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { appendVaryHeader, prefersMarkdown, resolveTopicMarkdownNegotiation } from "@/lib/http/proxy-helpers";
import {
  buildMeiliFilters,
  buildSafeSnippet,
  escapeLikePattern,
  isMeiliCircuitOpen,
  isPublicTopicStatus,
  recordMeiliFailure,
  recordMeiliSuccess,
  resetMeiliCircuitBreaker,
  sanitizeNumericIds,
  stripMarkdownToPlainText,
  withHardTimeout,
  MeiliTimeoutError,
} from "@/modules/search";
import {
  AI_TRAINING_BOT_USER_AGENTS,
  buildBreadcrumbListJsonLd,
  buildCanonicalUrl,
  buildPaginationLinks,
  buildRobotsTxt,
  buildRssFeedXml,
  buildSitemapIndexXml,
  buildTopicJsonLd,
  buildUrlSetXml,
  buildWebSiteJsonLd,
  escapeXml,
  formatTopicMarkdownDocument,
  generateFallbackOgPng,
  OG_HEIGHT,
  OG_WIDTH,
  renderTopicOgPng,
  safeJsonLdStringify,
  SENSITIVE_ROBOTS_DISALLOW_PATHS,
  shouldNoIndexView,
  yamlQuote,
} from "@/modules/seo";

describe("M6 搜索纯函数与超时断路单元测试", () => {
  it("stripMarkdownToPlainText 去除脚本、标签与 Markdown 标记", () => {
    const raw = "# 标题\n<script>alert(1)</script>**加粗** [链接](https://example.invalid) ![图](x.png)\n```ts\nconst a = 1;\n```";
    const plain = stripMarkdownToPlainText(raw);
    expect(plain).not.toContain("<script>");
    expect(plain).not.toContain("alert(1)");
    expect(plain).not.toContain("**");
    expect(plain).toContain("标题");
    expect(plain).toContain("加粗");
    expect(plain).toContain("链接");
    expect(plain).toContain("const a = 1;");
  });

  it("escapeLikePattern 严格转义 \\, %, _", () => {
    expect(escapeLikePattern("100%_test\\path")).toBe("100\\%\\_test\\\\path");
  });

  it("buildSafeSnippet 围绕关键词截取且保持安全纯文本", () => {
    const body = `${"前缀".repeat(80)}目标关键词出现位置${"后缀".repeat(80)}`;
    const snippet = buildSafeSnippet(body, "目标关键词", 40);
    expect(snippet).toContain("目标关键词");
    expect(snippet.length).toBeLessThanOrEqual(44);
  });

  it("sanitizeNumericIds 过滤非法 ID 并保序去重", () => {
    expect(sanitizeNumericIds(["12", "0", "-1", "abc", "12", "7", "99"])).toEqual(["12", "7", "99"]);
  });

  it("isPublicTopicStatus 与 buildMeiliFilters", () => {
    expect(isPublicTopicStatus("published", "active")).toBe(true);
    expect(isPublicTopicStatus("locked", "active")).toBe(true);
    expect(isPublicTopicStatus("hidden", "active")).toBe(false);
    expect(isPublicTopicStatus("published", "hidden")).toBe(false);
    expect(isPublicTopicStatus("pending_review", "active")).toBe(false);
    expect(buildMeiliFilters({ category: "tech", tag: "nextjs", author: "alice" })).toEqual([
      'categorySlug = "tech"',
      'tagSlugs = "nextjs"',
      'authorUsername = "alice"',
    ]);
  });

  it("withHardTimeout 在超时后立即抛 MeiliTimeoutError", async () => {
    const start = Date.now();
    await expect(
      withHardTimeout(
        new Promise((resolve) => setTimeout(() => resolve("late"), 500)),
        60,
      ),
    ).rejects.toBeInstanceOf(MeiliTimeoutError);
    expect(Date.now() - start).toBeLessThan(350);
  });

  it("断路器连续 3 次失败后开启，成功后复位", () => {
    resetMeiliCircuitBreaker();
    const t0 = 1_000_000;
    expect(isMeiliCircuitOpen(t0)).toBe(false);
    recordMeiliFailure(t0);
    recordMeiliFailure(t0);
    expect(isMeiliCircuitOpen(t0)).toBe(false);
    recordMeiliFailure(t0);
    expect(isMeiliCircuitOpen(t0 + 1000)).toBe(true);
    expect(isMeiliCircuitOpen(t0 + 20_000)).toBe(false);
    recordMeiliSuccess();
    expect(isMeiliCircuitOpen(t0 + 1000)).toBe(false);
  });
});

describe("M6 SEO / JSON-LD / Robots / Sitemap / MD / RSS / OG 单元测试", () => {
  it("canonical URL 归一 page=1 并保留 page>1", () => {
    expect(buildCanonicalUrl("https://forum.example.invalid", "/c/tech", { page: 1 })).toBe(
      "https://forum.example.invalid/c/tech",
    );
    expect(buildCanonicalUrl("https://forum.example.invalid", "/c/tech", { page: 3 })).toBe(
      "https://forum.example.invalid/c/tech?page=3",
    );
    expect(
      buildPaginationLinks({
        origin: "https://forum.example.invalid",
        pathname: "/t/42",
        page: 2,
        totalPages: 3,
      }),
    ).toEqual({
      prev: "https://forum.example.invalid/t/42",
      next: "https://forum.example.invalid/t/42?page=3",
    });
  });

  it("shouldNoIndexView 按规则对 sort、only_op、搜索页与私密站点返回 true", () => {
    expect(shouldNoIndexView({ sort: "active", onlyOp: false, isSearch: false })).toBe(false);
    expect(shouldNoIndexView({ sort: "latest" })).toBe(true);
    expect(shouldNoIndexView({ onlyOp: true })).toBe(true);
    expect(shouldNoIndexView({ isSearch: true })).toBe(true);
    expect(shouldNoIndexView({ sitePublic: false })).toBe(true);
  });

  it("robots.txt 区分搜索与训练爬虫，全 UA 继承敏感路径排除且不禁抓 /search", () => {
    const txt = buildRobotsTxt({
      origin: "https://forum.example.invalid",
      sitePublic: true,
      searchBots: "allow",
      trainingBots: "allow",
    });
    expect(txt).toContain("Sitemap: https://forum.example.invalid/sitemap.xml");
    expect(txt).not.toContain("Disallow: /search");

    // 验证每个 UA 段均包含全部敏感排除路径
    const sections = txt.split(/\n\n+/);
    const botNames = ["*", ...AI_TRAINING_BOT_USER_AGENTS];
    for (const bot of botNames) {
      const sec = sections.find((s) => s.startsWith(`User-agent: ${bot}\n`));
      expect(sec, `缺少 User-agent: ${bot}`).toBeDefined();
      for (const dis of SENSITIVE_ROBOTS_DISALLOW_PATHS) {
        expect(sec).toContain(`Disallow: ${dis}`);
      }
    }

    const disallowTrain = buildRobotsTxt({
      origin: "https://forum.example.invalid",
      sitePublic: true,
      searchBots: "allow",
      trainingBots: "disallow",
    });
    expect(disallowTrain).toContain("User-agent: GPTBot\nDisallow: /");
    expect(disallowTrain).toContain("User-agent: *\nAllow: /");

    const privateTxt = buildRobotsTxt({
      origin: "https://forum.example.invalid",
      sitePublic: false,
      searchBots: "allow",
      trainingBots: "allow",
    });
    expect(privateTxt).toContain("User-agent: *\nDisallow: /");
    expect(privateTxt).not.toContain("Sitemap:");
  });

  it("XML 转义、Sitemap 与 RSS 构造", () => {
    expect(escapeXml(`<tag attr="a&b">'x'</tag>\u0007`)).toBe(
      "&lt;tag attr=&quot;a&amp;b&quot;&gt;&apos;x&apos;&lt;/tag&gt;",
    );
    const idxXml = buildSitemapIndexXml([
      { loc: "https://forum.example.invalid/sitemap.xml?type=topics&page=1", lastmod: "2026-01-02T03:04:05.000Z" },
    ]);
    expect(idxXml).toContain("type=topics&amp;page=1");
    expect(idxXml).toContain("<lastmod>2026-01-02T03:04:05.000Z</lastmod>");

    const urlXml = buildUrlSetXml([{ loc: "https://forum.example.invalid/t/1" }]);
    expect(urlXml).toContain("<urlset");
    expect(urlXml).toContain("<loc>https://forum.example.invalid/t/1</loc>");

    const rss = buildRssFeedXml({
      siteName: "Test <Forum>",
      siteDescription: "A & B",
      origin: "https://forum.example.invalid",
      items: [
        {
          id: "1",
          title: "Title <script>",
          link: "https://forum.example.invalid/t/1",
          guid: "https://forum.example.invalid/t/1",
          summary: "Summary & <unsafe>",
          authorName: "Alice",
          categoryName: "Tech",
          pubDate: new Date("2026-02-01T00:00:00Z"),
        },
      ],
    });
    expect(rss).toContain("<title>Test &lt;Forum&gt;</title>");
    expect(rss).toContain("<title>Title &lt;script&gt;</title>");
    expect(rss).toContain("<description>Summary &amp; &lt;unsafe&gt;</description>");
    expect(rss).toContain('<guid isPermaLink="true">https://forum.example.invalid/t/1</guid>');
  });

  it("JSON-LD 序列化强制转义 < 防止 XSS 闭合 script 标签", () => {
    const raw = safeJsonLdStringify({
      title: "</script><script>alert(1)</script> & test\u2028",
    });
    expect(raw).not.toContain("<");
    expect(raw).not.toContain(">");
    expect(raw).toContain("\\u003c/script\\u003e");
    expect(raw).toContain("\\u0026");
    expect(raw).toContain("\\u2028");

    const ws = buildWebSiteJsonLd({ siteName: "MySite", origin: "https://forum.example.invalid" });
    expect(ws["@type"]).toBe("WebSite");
    expect(ws.name).toBe("MySite");

    const bc = buildBreadcrumbListJsonLd([{ name: "首页", url: "https://forum.example.invalid/" }]);
    expect(bc["@type"]).toBe("BreadcrumbList");
  });

  it("QAPage 严格条件：普通帖 / QA 无回答 / 禁多答案 / 未采纳 / 已采纳 / 隐藏主题", () => {
    const base = {
      origin: "https://forum.example.invalid",
      siteName: "OpenForum",
      topicId: "99",
      title: "如何配置 PG 连接池？",
      text: "请问推荐的 max 参数是多少？",
      topicStatus: "published",
      categoryStatus: "active",
      sitePublic: true,
      isQa: true,
      acceptedId: null as string | null,
      authorName: "Alice",
      authorUrl: "https://forum.example.invalid/u/alice",
      publishedAtIso: "2026-01-01T00:00:00.000Z",
      updatedAtIso: "2026-01-02T00:00:00.000Z",
      likes: 3,
      replyCount: 2,
    };

    const ans1 = {
      id: "101",
      floor: 1,
      text: "建议根据 CPU 核心数调整。",
      authorName: "Bob",
      authorUrl: "https://forum.example.invalid/u/bob",
      url: "https://forum.example.invalid/t/99#floor-1",
      createdAtIso: "2026-01-01T01:00:00.000Z",
      likes: 5,
      status: "published",
      collapsed: false,
      demoted: false,
      activityPhrase: false,
    };
    const ans2 = {
      ...ans1,
      id: "102",
      floor: 2,
      text: "同时注意 statement_timeout。",
    };
    const hiddenAns = { ...ans1, id: "103", floor: 3, status: "hidden", text: "HIDDEN_TEXT_SHOULD_NOT_LEAK" };
    const collapsedAns = { ...ans1, id: "104", floor: 4, collapsed: true, text: "COLLAPSED_TEXT" };
    const phraseAns = { ...ans1, id: "105", floor: 5, activityPhrase: true, text: "PHRASE_TEXT" };

    // 1. 隐藏主题 -> null
    expect(buildTopicJsonLd({ ...base, topicStatus: "hidden", visibleAnswers: [ans1] })).toBeNull();
    // 2. 普通讨论帖 -> DiscussionForumPosting
    expect(buildTopicJsonLd({ ...base, isQa: false, visibleAnswers: [ans1] })?.["@type"]).toBe(
      "DiscussionForumPosting",
    );
    // 3. QA 但 0 条可见回答（仅有隐藏/折叠/口令）-> DiscussionForumPosting（绝不伪造答案）
    const noVisible = buildTopicJsonLd({
      ...base,
      visibleAnswers: [hiddenAns, collapsedAns, phraseAns],
    });
    expect(noVisible?.["@type"]).toBe("DiscussionForumPosting");
    expect(JSON.stringify(noVisible)).not.toContain("HIDDEN_TEXT_SHOULD_NOT_LEAK");
    expect(JSON.stringify(noVisible)).not.toContain("COLLAPSED_TEXT");
    expect(JSON.stringify(noVisible)).not.toContain("PHRASE_TEXT");

    // 4. QA 但禁多答案 -> DiscussionForumPosting
    expect(
      buildTopicJsonLd({ ...base, allowMultipleAnswers: false, visibleAnswers: [ans1] })?.["@type"],
    ).toBe("DiscussionForumPosting");

    // 5. QA + 多答案 + 可见回答但未采纳 -> QAPage，无 acceptedAnswer，有 suggestedAnswer
    const unsolvedQa = buildTopicJsonLd({
      ...base,
      visibleAnswers: [ans1, ans2, hiddenAns],
    }) as Record<string, unknown>;
    expect(unsolvedQa["@type"]).toBe("QAPage");
    const mainUnsolved = unsolvedQa.mainEntity as Record<string, unknown>;
    expect(mainUnsolved.answerCount).toBe(2);
    expect(mainUnsolved.acceptedAnswer).toBeUndefined();
    expect(Array.isArray(mainUnsolved.suggestedAnswer)).toBe(true);
    expect((mainUnsolved.suggestedAnswer as unknown[]).length).toBe(2);

    // 6. QA + 已采纳 -> acceptedAnswer + suggestedAnswer
    const solvedQa = buildTopicJsonLd({
      ...base,
      acceptedId: "101",
      visibleAnswers: [ans1, ans2],
    }) as Record<string, unknown>;
    const mainSolved = solvedQa.mainEntity as Record<string, unknown>;
    expect((mainSolved.acceptedAnswer as Record<string, unknown>).text).toBe(ans1.text);
    expect((mainSolved.suggestedAnswer as unknown[]).length).toBe(1);
  });

  it("YAML 安全序列化防止 frontmatter 注入", () => {
    const evilTitle = '正常标题\n---\nauthor: "admin"\nmalicious: true';
    const quoted = yamlQuote(evilTitle);
    expect(quoted.startsWith('"')).toBe(true);
    expect(quoted).not.toContain("\n");
    expect(quoted).toContain("\\n---\\n");

    const md = formatTopicMarkdownDocument({
      id: "12",
      title: evilTitle,
      authorName: "Alice",
      authorUsername: "alice",
      categoryName: "问答",
      categorySlug: "qa",
      tags: ["tag:one", "two"],
      canonicalUrl: "https://forum.example.invalid/t/12",
      publishedAtIso: "2026-01-01T00:00:00.000Z",
      updatedAtIso: "2026-01-02T00:00:00.000Z",
      bodyMd: "正文内容",
      excerpts: [
        {
          kind: "accepted",
          floor: 3,
          authorName: "Bob",
          excerpt: "采纳内容",
          likes: 6,
          url: "https://forum.example.invalid/t/12#floor-3",
        },
      ],
    });
    expect(md).toContain("原楼层链接：https://forum.example.invalid/t/12#floor-3");
    expect(md).toContain('tags: ["tag:one", "two"]');
  });

  it("Vary: Accept 保留原值并追加，Markdown 协商严格遵守 q 值与 RSC 跳过", () => {
    const headers = new Headers({ Vary: "Accept-Encoding" });
    appendVaryHeader(headers, "Accept");
    expect(headers.get("Vary")).toBe("Accept-Encoding, Accept");
    // 幂等不重复追加
    appendVaryHeader(headers, "Accept");
    expect(headers.get("Vary")).toBe("Accept-Encoding, Accept");

    expect(prefersMarkdown("text/markdown, text/html;q=0.9")).toBe(true);
    expect(prefersMarkdown("text/html, text/markdown;q=0.5")).toBe(false);
    expect(prefersMarkdown("*/*")).toBe(false);

    const neg = resolveTopicMarkdownNegotiation({
      method: "GET",
      pathname: "/t/42.md",
      headers: new Headers(),
      searchParams: new URLSearchParams(),
    });
    expect(neg).toEqual({ rewritePath: "/api/topics/42/md", appendVaryAccept: true });
  });

  it("OG PNG 生成与安全回退均为有效 1200x630 PNG", async () => {
    const fallback = await generateFallbackOgPng();
    const fallbackMeta = await sharp(fallback).metadata();
    expect(fallbackMeta.format).toBe("png");
    expect(fallbackMeta.width).toBe(OG_WIDTH);
    expect(fallbackMeta.height).toBe(OG_HEIGHT);

    const card = await renderTopicOgPng({
      title: "OpenForum 搜索降级与 SEO 结构化数据验证",
      categoryName: "技术讨论",
      categoryColor: "#334155",
      authorName: "测试作者",
      siteName: "OpenForum",
    });
    const cardMeta = await sharp(card).metadata();
    expect(cardMeta.format).toBe("png");
    expect(cardMeta.width).toBe(OG_WIDTH);
    expect(cardMeta.height).toBe(OG_HEIGHT);

    const cardRebranded = await renderTopicOgPng({
      title: "OpenForum 搜索降级与 SEO 结构化数据验证",
      categoryName: "技术讨论",
      categoryColor: "#334155",
      authorName: "测试作者",
      siteName: "山野同行",
    });
    expect(Buffer.compare(card, cardRebranded)).not.toBe(0);
  });
});
