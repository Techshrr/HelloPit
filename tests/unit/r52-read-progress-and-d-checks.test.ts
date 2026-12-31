import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_CODE_BLOCK_BYTES,
  MAX_HIGHLIGHT_BLOCKS,
  getCodeLanguageLabel,
  renderMarkdown,
  resolveCodeLanguage,
} from "@/modules/community/render";
import {
  createReadProgressController,
  type ReadProgressRequestParams,
  type ReadProgressSendResult,
} from "@/ui/forum/read-progress-controller";
import {
  CODE_LANGUAGES as EDITOR_CODE_LANGUAGES,
  buildSafeFence,
  getCodeLangDisplayName,
} from "@/ui/editor/LanguagePicker";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function unescapeHtmlAttr(val: string): string {
  return val
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("R5.2 04：createReadProgressController 慢请求补发、退避重试与上下文隔离（D03）", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("首次第 2 楼慢请求挂起期间推进到第 5 楼 → 第 2 楼成功后自动补发第 5 楼并确认", async () => {
    const sent: ReadProgressRequestParams[] = [];
    const deferreds: Array<Deferred<ReadProgressSendResult>> = [];
    const keepalives: ReadProgressRequestParams[] = [];

    const controller = createReadProgressController({
      topicId: "topic-1",
      viewerId: "user-1",
      initialLastReadFloor: 0,
      throttleMs: 1500,
      send: (params) => {
        sent.push(params);
        const d = createDeferred<ReadProgressSendResult>();
        deferreds.push(d);
        return d.promise;
      },
      sendKeepalive: (params) => keepalives.push(params),
    });

    // 看到第 2 楼，节流 1.5s 后发出请求
    controller.reportSeen(2);
    expect(controller.getState().maxSeenFloor).toBe(2);
    expect(controller.getState().hasPendingTimer).toBe(true);
    expect(sent).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1500);
    expect(sent).toEqual([
      { topicId: "topic-1", viewerId: "user-1", lastReadFloor: 2, generation: 0 },
    ]);
    expect(controller.getState().inFlight).toBe(true);
    expect(controller.getState().lastSentFloor).toBe(2);
    expect(controller.getState().confirmedFloor).toBe(0);

    // 慢请求挂起期间继续读到第 5 楼
    controller.reportSeen(5);
    expect(controller.getState().maxSeenFloor).toBe(5);
    expect(sent).toHaveLength(1);

    // 第 2 楼慢响应返回后，无需额外滚动/点击/离页，自动调度补发第 5 楼
    deferreds[0]!.resolve({ ok: true, lastReadFloor: 2 });
    await flushMicrotasks();

    expect(controller.getState().inFlight).toBe(false);
    expect(controller.getState().confirmedFloor).toBe(2);
    expect(controller.getState().maxSeenFloor).toBe(5);
    expect(controller.getState().hasPendingTimer).toBe(true);

    await vi.advanceTimersByTimeAsync(1500);
    expect(sent).toEqual([
      { topicId: "topic-1", viewerId: "user-1", lastReadFloor: 2, generation: 0 },
      { topicId: "topic-1", viewerId: "user-1", lastReadFloor: 5, generation: 0 },
    ]);

    deferreds[1]!.resolve({ ok: true, lastReadFloor: 5 });
    await flushMicrotasks();

    expect(controller.getState().confirmedFloor).toBe(5);
    expect(controller.getState().lastSentFloor).toBe(5);
    expect(controller.getState().hasPendingTimer).toBe(false);
    expect(controller.getState().hasRetryTimer).toBe(false);
    expect(keepalives).toHaveLength(0);
  });

  it("请求失败不更新 confirmedFloor，按 500ms / 1s / 2s 指数退避重试并最终恢复确认", async () => {
    const sent: ReadProgressRequestParams[] = [];
    let attempt = 0;

    const controller = createReadProgressController({
      topicId: "topic-2",
      viewerId: "user-1",
      initialLastReadFloor: 1,
      throttleMs: 1500,
      baseRetryDelayMs: 500,
      maxRetries: 3,
      send: async (params) => {
        sent.push(params);
        attempt += 1;
        // 前 2 次失败（第 1 次初次发送、第 2 次 500ms 重试），第 3 次（1000ms 重试）成功
        if (attempt < 3) {
          return { ok: false };
        }
        return { ok: true, lastReadFloor: params.lastReadFloor };
      },
    });

    controller.reportSeen(4);
    await vi.advanceTimersByTimeAsync(1500);
    expect(sent).toHaveLength(1);
    expect(controller.getState().lastSentFloor).toBe(4);
    expect(controller.getState().confirmedFloor).toBe(1);
    expect(controller.getState().retryCount).toBe(1);

    // 未满 500ms 不触发重试
    await vi.advanceTimersByTimeAsync(499);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
    expect(controller.getState().confirmedFloor).toBe(1);
    expect(controller.getState().retryCount).toBe(2);

    // 未满 1000ms 不触发第 2 次重试
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(3);
    expect(controller.getState().confirmedFloor).toBe(4);
    expect(controller.getState().retryCount).toBe(0);
    expect(controller.getState().hasRetryTimer).toBe(false);
  });

  it("连续失败超过 maxRetries=3 次后停止无限重试，新推进或隐藏事件可重置配额", async () => {
    const sent: ReadProgressRequestParams[] = [];
    const keepalives: ReadProgressRequestParams[] = [];

    const controller = createReadProgressController({
      topicId: "topic-3",
      viewerId: "user-1",
      initialLastReadFloor: 0,
      throttleMs: 1500,
      baseRetryDelayMs: 500,
      maxRetries: 3,
      send: async (params) => {
        sent.push(params);
        return { ok: false };
      },
      sendKeepalive: (params) => keepalives.push(params),
    });

    controller.reportSeen(3);
    // 初次请求 @ 1500ms
    await vi.advanceTimersByTimeAsync(1500);
    expect(sent).toHaveLength(1);
    // 重试 #1 @ +500ms
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveLength(2);
    // 重试 #2 @ +1000ms
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(3);
    // 重试 #3 @ +2000ms
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toHaveLength(4);
    expect(controller.getState().confirmedFloor).toBe(0);
    expect(controller.getState().hasRetryTimer).toBe(false);

    // 再经过 60s 绝不再发起无限重试
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(4);

    // 用户推进到更高楼层后重置重试并恢复上报
    controller.reportSeen(6);
    await vi.advanceTimersByTimeAsync(1500);
    expect(sent).toHaveLength(5);
    expect(sent[4]?.lastReadFloor).toBe(6);

    // 触发隐藏事件也应无条件 keepalive 并重置重试计数
    controller.onVisibilityHidden();
    expect(keepalives).toEqual([
      { topicId: "topic-3", viewerId: "user-1", lastReadFloor: 6, generation: 0 },
    ]);
    expect(controller.getState().retryCount).toBe(0);
  });

  it("SPA 切帖与 viewerId 切换：无定时器残留也触发旧上下文 keepalive，迟到响应按 generation 丢弃", async () => {
    const deferreds: Array<Deferred<ReadProgressSendResult>> = [];
    const sent: ReadProgressRequestParams[] = [];
    const keepalives: ReadProgressRequestParams[] = [];

    const controller = createReadProgressController({
      topicId: "topic-A",
      viewerId: "user-1",
      initialLastReadFloor: 0,
      throttleMs: 1500,
      send: (params) => {
        sent.push(params);
        const d = createDeferred<ReadProgressSendResult>();
        deferreds.push(d);
        return d.promise;
      },
      sendKeepalive: (params) => keepalives.push(params),
    });

    // 主题 A 第 8 楼请求已发出（此时 pendingTimer / retryTimer 均为 null！）
    controller.reportSeen(8);
    await vi.advanceTimersByTimeAsync(1500);
    expect(controller.getState().inFlight).toBe(true);
    expect(controller.getState().hasPendingTimer).toBe(false);
    expect(controller.getState().hasRetryTimer).toBe(false);

    // 切帖到主题 B
    controller.resetContext({
      topicId: "topic-B",
      viewerId: "user-1",
      initialLastReadFloor: 0,
    });
    expect(keepalives).toEqual([
      { topicId: "topic-A", viewerId: "user-1", lastReadFloor: 8, generation: 0 },
    ]);
    expect(controller.getState()).toMatchObject({
      topicId: "topic-B",
      viewerId: "user-1",
      maxSeenFloor: 0,
      confirmedFloor: 0,
      lastSentFloor: 0,
      inFlight: false,
      generation: 1,
    });

    // 旧主题 A 的迟到成功响应必须被 generation 丢弃，严禁污染主题 B
    deferreds[0]!.resolve({ ok: true, lastReadFloor: 8 });
    await flushMicrotasks();
    expect(controller.getState().maxSeenFloor).toBe(0);
    expect(controller.getState().confirmedFloor).toBe(0);

    // 在主题 B 推进到第 2 楼并确认后，切换账号 viewerId
    controller.reportSeen(2);
    await vi.advanceTimersByTimeAsync(1500);
    controller.resetContext({
      topicId: "topic-B",
      viewerId: "user-2",
      initialLastReadFloor: 0,
    });
    expect(keepalives).toHaveLength(2);
    expect(keepalives[1]).toEqual({
      topicId: "topic-B",
      viewerId: "user-1",
      lastReadFloor: 2,
      generation: 1,
    });
    expect(controller.getState().generation).toBe(2);
    expect(controller.getState().viewerId).toBe("user-2");

    // user-1 的迟到响应同样被丢弃，不影响 user-2
    deferreds[1]!.resolve({ ok: true, lastReadFloor: 2 });
    await flushMicrotasks();
    expect(controller.getState().confirmedFloor).toBe(0);
    expect(controller.getState().maxSeenFloor).toBe(0);
  });

  it("停留不再滚动（仅 reportSeen 后卸载 destroy）无条件触发 keepalive，且同上下文隐藏+离页不重复发送", async () => {
    const keepalives: ReadProgressRequestParams[] = [];
    const controller = createReadProgressController({
      topicId: "topic-unload",
      viewerId: "user-9",
      initialLastReadFloor: 0,
      throttleMs: 1500,
      send: async () => ({ ok: false }),
      sendKeepalive: (params) => keepalives.push(params),
    });

    controller.reportSeen(7);
    // 手动清空定时器，模拟无定时器残留但 maxSeenFloor > confirmedFloor 的场景
    controller.clearTimers();
    expect(controller.getState().hasPendingTimer).toBe(false);
    expect(controller.getState().hasRetryTimer).toBe(false);

    controller.destroy();
    expect(keepalives).toEqual([
      { topicId: "topic-unload", viewerId: "user-9", lastReadFloor: 7, generation: 0 },
    ]);

    // 另一实例验证隐藏 + flushKeepalive 不重复发送相同楼层
    const dedupeKeepalives: ReadProgressRequestParams[] = [];
    const c2 = createReadProgressController({
      topicId: "topic-dedupe",
      viewerId: "user-9",
      initialLastReadFloor: 0,
      send: async () => ({ ok: false }),
      sendKeepalive: (params) => dedupeKeepalives.push(params),
    });
    c2.reportSeen(4);
    c2.onVisibilityHidden();
    c2.flushKeepalive();
    expect(dedupeKeepalives).toHaveLength(1);
  });

  it("服务端权威裁剪返回值低于 candidate 时不死循环补发", async () => {
    const sent: ReadProgressRequestParams[] = [];
    const controller = createReadProgressController({
      topicId: "topic-cap",
      viewerId: "user-1",
      initialLastReadFloor: 0,
      throttleMs: 1500,
      send: async (params) => {
        sent.push(params);
        return { ok: true, lastReadFloor: 4 };
      },
    });

    controller.reportSeen(5);
    await vi.advanceTimersByTimeAsync(1500);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(sent).toHaveLength(1);
    expect(controller.getState().confirmedFloor).toBe(4);
    expect(controller.getState().lastSentFloor).toBe(5);
  });
});

describe("R5.2 06：严格对齐 11-讨论与排版验收.csv 编号的逻辑层单测（D10 / D12 / D14）", () => {
  it("D10：嵌套围栏（4 个反引号包 3 个反引号）不截断且语言搜索/别名匹配纯文本（选区一步撤销留给浏览器 E2E）", async () => {
    // 1. buildSafeFence：严格大于文本内最长连续反引号长度
    expect(buildSafeFence("const a = 1;")).toBe("```");
    expect(buildSafeFence("```ts\nconst a = 1;\n```")).toBe("````");
    expect(buildSafeFence("````md\n```ts\n```\n````")).toBe("`````");

    // 2. 渲染嵌套围栏：4 个反引号包裹 3 个反引号代码块绝不提前截断
    const nestedMd = [
      "````markdown",
      "外层说明",
      "```ts",
      "const inside = true;",
      "```",
      "外层结尾",
      "````",
      "",
      "围栏外正常段落。",
    ].join("\n");

    const rendered = await renderMarkdown(nestedMd, { isPreview: true });
    expect(rendered.highlightStats.totalBlocks).toBe(1);
    expect(rendered.highlightStats.highlightedBlocks).toBe(1);
    const dataCodes = [...rendered.html.matchAll(/data-code="([^"]+)"/g)].map((m) =>
      unescapeHtmlAttr(m[1]!),
    );
    expect(dataCodes).toHaveLength(1);
    expect(dataCodes[0]).toBe("外层说明\n```ts\nconst inside = true;\n```\n外层结尾");
    expect(rendered.html).toContain("围栏外正常段落。");

    // 3. 语言搜索与别名匹配纯文本（与 LanguagePicker 过滤逻辑对齐）
    const filterEditorLangs = (query: string) => {
      const q = query.trim().toLowerCase();
      return EDITOR_CODE_LANGUAGES.filter(
        (lang) =>
          lang.id.toLowerCase().includes(q) ||
          lang.label.toLowerCase().includes(q) ||
          lang.aliases.some((alias) => alias.toLowerCase().includes(q)),
      );
    };
    expect(filterEditorLangs("纯文本").map((l) => l.id)).toContain("plaintext");
    expect(filterEditorLangs("txt").map((l) => l.id)).toContain("plaintext");
    expect(filterEditorLangs("text").map((l) => l.id)).toContain("plaintext");
    expect(filterEditorLangs("ps1").map((l) => l.id)).toContain("powershell");
    expect(filterEditorLangs("tf").map((l) => l.id)).toContain("terraform");
    expect(filterEditorLangs("gql").map((l) => l.id)).toContain("graphql");

    expect(getCodeLangDisplayName("")).toBe("纯文本");
    expect(getCodeLangDisplayName("txt")).toBe("纯文本");
    expect(resolveCodeLanguage("plaintext")).toBeNull();
    expect(getCodeLanguageLabel("")).toBe("纯文本");

    // 未知语言/纯文本在渲染层安全降级且不破坏源码
    const plainRes = await renderMarkdown("```plaintext\nplain text line\n```", {
      isPreview: true,
    });
    expect(plainRes.highlightStats.plainFallbackBlocks).toBe(1);
    expect(plainRes.highlightStats.highlightedBlocks).toBe(0);
    expect(plainRes.html).toContain("plain text line");
  });

  it("D12：预览渲染无状态且无发布副作用（MarkdownEditor 内联 seq+AbortController 的浏览器乱序由 E2E 补齐）", async () => {
    const mdA = "## 样本A\n\n外链 [示例A](https://example.org/a)\n\n```ts\nconst a = 1;\n```";
    const mdB = "## 样本B\n\n外链 [示例B](https://example.org/b)\n\n```py\nvalue = 2\n```";

    // 并发执行 A 与 B（模拟不同时序完成）断言各自结果严格独立不串扰
    const [resA, resB, resA2] = await Promise.all([
      renderMarkdown(mdA, { isPreview: true, scopePrefix: "prev-a" }),
      renderMarkdown(mdB, { isPreview: true, scopePrefix: "prev-b" }),
      renderMarkdown(mdA, { isPreview: true, scopePrefix: "prev-a" }),
    ]);

    expect(resA.html).toBe(resA2.html);
    expect(resA.toc).toEqual([{ level: 2, text: "样本A", slug: "h-prev-a-样本a" }]);
    expect(resB.toc).toEqual([{ level: 2, text: "样本B", slug: "h-prev-b-样本b" }]);
    expect(resA.outboundLinks.map((l) => l.url)).toEqual(["https://example.org/a"]);
    expect(resB.outboundLinks.map((l) => l.url)).toEqual(["https://example.org/b"]);
    // 预览模式下消毒器剥离 href，绝不签发持久化 /jump/{ref} 短链或直连外链
    expect(resA.html).toContain(`data-outbound-preview="1"`);
    expect(resA.html).toContain(`data-outbound-host="example.org"`);
    expect(resA.html).not.toContain(`href="/jump/`);
    expect(resA.html).not.toContain(`href="https://example.org/`);
    expect(resB.html).toContain(`data-outbound-preview="1"`);
    expect(resB.html).toContain(`data-outbound-host="example.org"`);
    expect(resB.html).not.toContain(`href="/jump/`);
    expect(resB.html).not.toContain(`href="https://example.org/`);
    expect(resA.html).not.toContain("样本B");
    expect(resB.html).not.toContain("样本A");
  });

  it("D14：20 块 vs 21 块代码高亮上限与 20KiB 前后边界完整降级且不影响下一段（highlightStats 精确断言）", async () => {
    expect(MAX_HIGHLIGHT_BLOCKS).toBe(20);
    expect(MAX_CODE_BLOCK_BYTES).toBe(20 * 1024);

    // 恰好 20 块：全部高亮，零降级
    const blocks20 = Array.from(
      { length: 20 },
      (_, i) => `\`\`\`ts\nconst ok${i + 1} = ${i + 1};\n\`\`\``,
    ).join("\n\n");
    const r20 = await renderMarkdown(blocks20, { isPreview: true });
    expect(r20.highlightStats).toEqual({
      totalBlocks: 20,
      highlightedBlocks: 20,
      plainFallbackBlocks: 0,
      mermaidBlocks: 0,
      mathBlocks: 0,
    });
    expect(r20.html).not.toContain("data-highlight-fallback=");

    // 21 块：前 20 块高亮，第 21 块按 block_limit 降级且完整保留源码与后续正文
    const blocks21 = `${blocks20}\n\n\`\`\`ts\nconst over21 = 21;\n\`\`\`\n\n结尾正文正常。`;
    const r21 = await renderMarkdown(blocks21, { isPreview: true });
    expect(r21.highlightStats).toEqual({
      totalBlocks: 21,
      highlightedBlocks: 20,
      plainFallbackBlocks: 1,
      mermaidBlocks: 0,
      mathBlocks: 0,
    });
    expect(r21.html).toContain(`data-block-index="21" data-highlight-fallback="block_limit"`);
    expect(r21.html).toContain("const over21 = 21;");
    expect(r21.html).toContain("结尾正文正常。");

    // 20KiB (20480 UTF-8 字节) 前后边界：含多字节中文字符，超限块后紧跟普通代码块验证不影响下一段
    const makeExactBytesSample = (targetBytes: number) => {
      const prefix = "// 边界中文"; // 3 + 12 = 15 bytes，结尾 LF = 1 byte
      const fillLen = targetBytes - Buffer.byteLength(prefix, "utf8") - 1;
      const code = `${prefix}${"a".repeat(fillLen)}`;
      expect(Buffer.byteLength(`${code}\n`, "utf8")).toBe(targetBytes);
      return `\`\`\`js\n${code}\n\`\`\`\n\n\`\`\`ts\nexport const afterBoundary = 1;\n\`\`\`\n\n边界后段落。`;
    };

    const r20479 = await renderMarkdown(makeExactBytesSample(20479), { isPreview: true });
    expect(r20479.highlightStats).toEqual({
      totalBlocks: 2,
      highlightedBlocks: 2,
      plainFallbackBlocks: 0,
      mermaidBlocks: 0,
      mathBlocks: 0,
    });

    const r20480 = await renderMarkdown(makeExactBytesSample(20480), { isPreview: true });
    expect(r20480.highlightStats).toEqual({
      totalBlocks: 2,
      highlightedBlocks: 2,
      plainFallbackBlocks: 0,
      mermaidBlocks: 0,
      mathBlocks: 0,
    });

    const r20481 = await renderMarkdown(makeExactBytesSample(20481), { isPreview: true });
    expect(r20481.highlightStats).toEqual({
      totalBlocks: 2,
      highlightedBlocks: 1,
      plainFallbackBlocks: 1,
      mermaidBlocks: 0,
      mathBlocks: 0,
    });
    expect(r20481.html).toContain(`data-block-index="1" data-highlight-fallback="size_limit"`);
    // 紧随超限块之后的第 2 块仍然正常高亮，且后续段落完整
    expect(r20481.html).toContain(`data-block-index="2"`);
    expect(r20481.html).toContain("afterBoundary");
    expect(r20481.html).toMatch(/\btok-(?:kw|str|cmt|num|fn|var|tag|del|plain)\b/);
    expect(r20481.html).toContain("边界后段落。");
  });
});
