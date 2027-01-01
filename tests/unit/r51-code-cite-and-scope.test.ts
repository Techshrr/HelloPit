import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  buildCodeCiteHash,
  buildCodeCiteHref,
  buildCodeCiteToken,
  codeCiteKindLabel,
  isSafeCodeCiteHref,
  parseCodeCiteHash,
  parseCodeCiteToken,
} from "@/lib/code-cite";
import {
  CODE_LANGUAGES,
  MAX_CODE_BLOCK_BYTES,
  MAX_HIGHLIGHT_BLOCKS,
  ensureHtmlAnchorScope,
  extractMentionedUsernamesFromMarkdown,
  renderMarkdown,
  type SupportedCodeLanguageId,
} from "@/modules/community/render";
import { isFloorRectVisible } from "@/ui/forum/TopicReadTracker";

function unescapeHtmlAttr(val: string): string {
  return val
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function extractMermaidPng(html: string, index = 0): Buffer {
  const matches = [
    ...html.matchAll(
      /<img class="of-mermaid-img" src="data:image\/png;base64,([A-Za-z0-9+/=]+)"/g,
    ),
  ];
  const hit = matches[index];
  if (!hit) {
    throw new Error(`未找到第 ${index + 1} 个静态 Mermaid PNG`);
  }
  return Buffer.from(hit[1]!, "base64");
}

/** 覆盖全部 45 种受支持语言（44 种 Shiki 高亮语言 + mermaid）的真实语法样本。 */
const ALL_45_LANG_SAMPLES: Record<SupportedCodeLanguageId, string> = {
  typescript: `export async function fetchUser(id: number): Promise<string> { return "ok"; }`,
  javascript: `const total = [1, 2, 3].reduce((acc, n) => acc + n, 0); // sum`,
  tsx: `export function Card({ title }: { title: string }) { return <div className="box">{title}</div>; }`,
  jsx: `function Hello({ name }) { return <span className="hi">Hello {name}</span>; }`,
  json: `{"name": "openforum", "version": 2, "enabled": true}`,
  bash: `#!/usr/bin/env bash\nfor f in *.ts; do echo "$f"; done`,
  shellscript: `if [ -f "package.json" ]; then echo "found"; fi`,
  sql: `SELECT id, title FROM topics WHERE status = 'published' ORDER BY id DESC LIMIT 10;`,
  python: `def greet(name: str) -> str:\n    # greeting\n    return f"hello {name}"`,
  go: `package main\nfunc add(a int, b int) int { return a + b }`,
  rust: `fn main() { let count: usize = 42; println!("ok {}", count); }`,
  html: `<!doctype html><section class="card"><h2>Title</h2></section>`,
  css: `.panel { color: #1f2328; display: flex; gap: 12px; }`,
  yaml: `service:\n  name: openforum\n  port: 3000 # default`,
  markdown: `# Heading\n\n**bold** and [link](https://example.org) and \`code\``,
  diff: `--- a/app.ts\n+++ b/app.ts\n-const a = 1;\n+const a = 2;`,
  xml: `<?xml version="1.0"?><config><item id="1">ok</item></config>`,
  toml: `[server]\nhost = "127.0.0.1"\nport = 3000`,
  ini: `[database]\n; connection\nhost=localhost\nport=5432`,
  c: `#include <stdio.h>\nint main(void) { printf("hi\\n"); return 0; }`,
  cpp: `#include <vector>\nint sum(const std::vector<int>& v) { return (int)v.size(); }`,
  java: `public class App { public static void main(String[] args) { int x = 1; } }`,
  dockerfile: `FROM node:22-alpine\nWORKDIR /app\nRUN pnpm build`,
  php: `<?php function hi(string $name): string { return "ok " . $name; }`,
  csharp: `public class Demo { public int Run() => 42; }`,
  kotlin: `fun main() { val x: Int = 1; println("ok") }`,
  swift: `struct User { let id: Int; var name = "alice" }`,
  dart: `void main() { final title = 'hello'; print(title); }`,
  vue: `<template><div class="box">{{ msg }}</div></template><script setup>const msg = "hi";</script>`,
  powershell: `Get-Process | Where-Object { $_.CPU -gt 1 } | Select-Object -First 5`,
  nginx: `server {\n  listen 80;\n  location /api/ { proxy_pass http://127.0.0.1:3000; }\n}`,
  terraform: `resource "aws_s3_bucket" "assets" {\n  bucket = "demo"\n}`,
  properties: `# server config\nserver.port=8080\napp.name=openforum`,
  graphql: `query GetTopic($id: ID!) { topic(id: $id) { id title } }`,
  prisma: `model Topic { id BigInt @id @default(autoincrement()) title String }`,
  proto: `syntax = "proto3";\nmessage Ping { string id = 1; }`,
  ruby: `def greet(name)\n  puts "hello #{name}"\nend`,
  scala: `object Main { def main(args: Array[String]): Unit = println(1) }`,
  lua: `local function add(a, b) return a + b end`,
  makefile: `build:\n\tpnpm build`,
  dotenv: `# env\nPORT=3000\nAPP_URL="http://127.0.0.1:3000"`,
  http: `GET /api/topics HTTP/1.1\nHost: 127.0.0.1:3000`,
  log: `2026-12-30T10:00:00Z INFO server started port=3000`,
  latex: `\\frac{a}{b} + \\sum_{i=1}^{n} x_i`,
  mermaid: `flowchart LR\n  A[开始] --> B[结束]`,
};

describe("R5.1 01：新/旧代码引用解析与安全链接校验（D04 / D16）", () => {
  it("新格式 token / hash / href 构建、解析与中文来源标签完整准确", () => {
    const params = {
      kind: "c" as const,
      contentId: "456",
      revision: 3,
      blockIndex: 2,
      startLine: 10,
      endLine: 15,
    };
    const token = buildCodeCiteToken(params);
    const hash = buildCodeCiteHash(params);
    const href = buildCodeCiteHref({ ...params, topicId: "123" });

    expect(token).toBe("c-456-r3-b2-L10-L15");
    expect(hash).toBe("#code-c-456-r3-b2-L10-L15");
    expect(href).toBe("/t/123?cite=c-456-r3-b2-L10-L15#code-c-456-r3-b2-L10-L15");

    expect(parseCodeCiteToken(token)).toEqual({
      format: "scoped",
      ...params,
    });
    expect(parseCodeCiteHash(hash)).toEqual({
      format: "scoped",
      ...params,
    });

    expect(codeCiteKindLabel("t")).toBe("主楼");
    expect(codeCiteKindLabel("u")).toBe("追加");
    expect(codeCiteKindLabel("c")).toBe("回复");
  });

  it("旧格式 hash 可被明确识别为 legacy，越界与非法链接全部拒绝", () => {
    expect(parseCodeCiteHash("#code-r2-b1-L4-L9")).toEqual({
      format: "legacy",
      revision: 2,
      blockIndex: 1,
      startLine: 4,
      endLine: 9,
    });
    expect(parseCodeCiteHash("#code-r2-b1-L4")).toEqual({
      format: "legacy",
      revision: 2,
      blockIndex: 1,
      startLine: 4,
      endLine: 4,
    });
    // start > end 或 0 值或非法 kind 必须拒绝
    expect(parseCodeCiteHash("#code-r2-b1-L9-L4")).toBeNull();
    expect(parseCodeCiteToken("x-12-r1-b1-L1-L2")).toBeNull();
    expect(parseCodeCiteToken("c-0-r1-b1-L1-L2")).toBeNull();

    // 安全链接校验
    expect(isSafeCodeCiteHref("#code-c-45-r2-b1-L3-L5")).toBe(true);
    expect(isSafeCodeCiteHref("#code-r1-b1-L2-L3")).toBe(true);
    expect(
      isSafeCodeCiteHref("/t/100?cite=u-77-r1-b2-L1-L4#code-u-77-r1-b2-L1-L4"),
    ).toBe(true);
    expect(isSafeCodeCiteHref("/t/100?cite=t-100-r2-b1-L3-L3")).toBe(true);

    // token 与 hash 不一致、开放重定向、危险协议均必须拒绝
    expect(
      isSafeCodeCiteHref("/t/100?cite=u-77-r1-b2-L1-L4#code-u-88-r1-b2-L1-L4"),
    ).toBe(false);
    expect(isSafeCodeCiteHref("//evil.example/t/1?cite=t-1-r1-b1-L1-L1")).toBe(false);
    expect(isSafeCodeCiteHref("javascript:alert(1)")).toBe(false);
    expect(isSafeCodeCiteHref("/jump/abc?cite=t-1-r1-b1-L1-L1")).toBe(false);
  });

  it("Markdown 渲染消毒放行合法站内代码引用链接且不放宽危险链接", async () => {
    const md = [
      `[引用回复代码](/t/108?cite=c-901-r2-b1-L5-L8#code-c-901-r2-b1-L5-L8)`,
      `[引用本楼代码](#code-t-108-r1-b1-L1-L2)`,
      `[非法脚本](javascript:alert(1))`,
      `[伪造协议](vbscript:msgbox(1))`,
      `[嵌套跳转](/jump/evil)`,
      `[协议相对](//evil.example/phish)`,
    ].join("\n\n");

    const res = await renderMarkdown(md, { isPreview: true });
    expect(res.html).toContain(
      `href="/t/108?cite=c-901-r2-b1-L5-L8#code-c-901-r2-b1-L5-L8"`,
    );
    expect(res.html).toContain(`href="#code-t-108-r1-b1-L1-L2"`);
    expect(res.html).not.toMatch(/<a\b[^>]*href="javascript:/i);
    expect(res.html).not.toMatch(/<a\b[^>]*href="vbscript:/i);
    expect(res.html).not.toContain(`href="/jump/evil"`);
    expect(res.html).not.toContain(`href="//evil.example/phish"`);
    expect(res.html).toContain(`class="unsafe-link-removed"`);
  });
});

describe("R5.1 02：标题、脚注和返回链接跨楼层隔离（D06 / D09）", () => {
  it("同一脚注被多次引用时生成唯一 fnref ID 与独立往返链接（↩¹ ↩² ↩³），单次仍为 ↩", async () => {
    const md = [
      "第一处[^shared]，第二处[^shared]，第三处[^shared]，以及单独脚注[^single]。",
      "",
      "[^shared]: 多次引用的说明。",
      "[^single]: 仅引用一次的说明。",
    ].join("\n");

    const res = await renderMarkdown(md, { isPreview: true, scopePrefix: "c-42" });

    // 3 次引用 ID 互不重复
    expect(res.html).toContain(`id="fnref-c-42-shared-1"`);
    expect(res.html).toContain(`id="fnref-c-42-shared-1-2"`);
    expect(res.html).toContain(`id="fnref-c-42-shared-1-3"`);
    expect(res.html).toContain(`id="fn-c-42-shared-1"`);

    // 多次引用脚注底端生成 ↩¹ ↩² ↩³ 分别回指三处
    expect(res.html).toContain(`href="#fnref-c-42-shared-1"`);
    expect(res.html).toContain(`href="#fnref-c-42-shared-1-2"`);
    expect(res.html).toContain(`href="#fnref-c-42-shared-1-3"`);
    expect(res.html).toContain(">↩¹</a>");
    expect(res.html).toContain(">↩²</a>");
    expect(res.html).toContain(">↩³</a>");

    // 单次引用仍保持简洁 ↩
    expect(res.html).toContain(`id="fnref-c-42-single-2"`);
    expect(res.html).toContain(`id="fn-c-42-single-2"`);
    expect(res.html).toContain(`href="#fnref-c-42-single-2"`);
    expect(res.html).toContain(">↩</a>");

    // 验证全文档不存在重复 id
    const allIds = [...res.html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it("跨楼层同名标题与同编号脚注隔离：主楼无前缀，追加与回复各自作用域隔离", async () => {
    const sharedMd = [
      "## 配置说明",
      "",
      "### 环境变量",
      "",
      "参考脚注[^1]与再次引用[^1]。",
      "",
      "[^1]: 同编号局部说明。",
    ].join("\n");

    const [opRes, updRes, cmRes] = await Promise.all([
      renderMarkdown(sharedMd, { isPreview: true }),
      renderMarkdown(sharedMd, { isPreview: true, scopePrefix: "u-9" }),
      renderMarkdown(sharedMd, { isPreview: true, scopePrefix: "c-15" }),
    ]);

    // 主楼保持无前缀兼容历史锚点
    expect(opRes.toc.map((t) => t.slug)).toEqual(["h-配置说明", "h-环境变量"]);
    expect(opRes.html).toContain(`id="h-配置说明"`);
    expect(opRes.html).toContain(`id="fn-1-1"`);
    expect(opRes.html).toContain(`id="fnref-1-1"`);
    expect(opRes.html).toContain(`id="fnref-1-1-2"`);

    // 追加说明带 u-9 前缀
    expect(updRes.toc.map((t) => t.slug)).toEqual(["h-u-9-配置说明", "h-u-9-环境变量"]);
    expect(updRes.html).toContain(`id="h-u-9-配置说明"`);
    expect(updRes.html).toContain(`id="fn-u-9-1-1"`);
    expect(updRes.html).toContain(`id="fnref-u-9-1-1"`);
    expect(updRes.html).toContain(`id="fnref-u-9-1-1-2"`);

    // 回复带 c-15 前缀
    expect(cmRes.toc.map((t) => t.slug)).toEqual(["h-c-15-配置说明", "h-c-15-环境变量"]);
    expect(cmRes.html).toContain(`id="h-c-15-配置说明"`);
    expect(cmRes.html).toContain(`id="fn-c-15-1-1"`);
    expect(cmRes.html).toContain(`id="fnref-c-15-1-1"`);
    expect(cmRes.html).toContain(`id="fnref-c-15-1-1-2"`);

    // 合并同页 HTML 检查全部 id 严格全局唯一
    const combined = `${opRes.html}\n${updRes.html}\n${cmRes.html}`;
    const ids = [...combined.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("ensureHtmlAnchorScope 幂等、支持历史无前缀旧 HTML 隔离、且绝不误伤 #code- / #floor- / 外链", async () => {
    const legacyHtml = [
      `<h2 id="h-安装步骤">安装步骤</h2>`,
      `<h3 id="h-注意事项">注意事项</h3>`,
      `<p>跳到<a href="#h-安装步骤">安装</a>，跳到<a href="#h-注意事项">注意</a>，`,
      `引用代码<a href="#code-c-88-r1-b1-L1-L2">L1-L2</a>，`,
      `旧代码<a href="#code-r1-b1-L3-L4">L3-L4</a>，`,
      `楼层<a href="#floor-12">#12</a>，`,
      `外链<a href="/jump/abc123">外链</a>，`,
      `其他锚点<a href="#h-主楼章节">主楼</a>。`,
      `<sup class="fn-ref"><a id="fnref-note-1" href="#fn-note-1">[1]</a></sup>`,
      `<sup class="fn-ref"><a id="fnref-note-1-2" href="#fn-note-1">[1]</a></sup></p>`,
      `<section class="footnotes"><ol class="fn-list">`,
      `<li id="fn-note-1"><p>说明 <a class="fn-backref" href="#fnref-note-1">↩¹</a> <a class="fn-backref" href="#fnref-note-1-2">↩²</a></p></li>`,
      `</ol></section>`,
    ].join("");

    const scopedOnce = ensureHtmlAnchorScope(legacyHtml, "c-88");
    expect(scopedOnce).toContain(`id="h-c-88-安装步骤"`);
    expect(scopedOnce).toContain(`id="h-c-88-注意事项"`);
    expect(scopedOnce).toContain(`href="#h-c-88-安装步骤"`);
    expect(scopedOnce).toContain(`href="#h-c-88-注意事项"`);
    expect(scopedOnce).toContain(`id="fnref-c-88-note-1"`);
    expect(scopedOnce).toContain(`id="fnref-c-88-note-1-2"`);
    expect(scopedOnce).toContain(`id="fn-c-88-note-1"`);
    expect(scopedOnce).toContain(`href="#fn-c-88-note-1"`);
    expect(scopedOnce).toContain(`href="#fnref-c-88-note-1"`);
    expect(scopedOnce).toContain(`href="#fnref-c-88-note-1-2"`);

    // 绝不改写 #code- / #floor- / 外链 / 外部章节锚点
    expect(scopedOnce).toContain(`href="#code-c-88-r1-b1-L1-L2"`);
    expect(scopedOnce).toContain(`href="#code-r1-b1-L3-L4"`);
    expect(scopedOnce).toContain(`href="#floor-12"`);
    expect(scopedOnce).toContain(`href="/jump/abc123"`);
    expect(scopedOnce).toContain(`href="#h-主楼章节"`);

    // 幂等性：再次执行完全不变，无双前缀
    const scopedTwice = ensureHtmlAnchorScope(scopedOnce, "c-88");
    expect(scopedTwice).toBe(scopedOnce);
    expect(scopedTwice).not.toContain("c-88-c-88");

    // 对已带 scopePrefix 渲染的 HTML 再调用也严格幂等
    const fresh = await renderMarkdown("## 标题\n\n正文[^a]\n\n[^a]: 注释", {
      isPreview: true,
      scopePrefix: "u-31",
    });
    expect(ensureHtmlAnchorScope(fresh.html, "u-31")).toBe(fresh.html);
  });

  it("sanitizeRenderedHtml 放行长达 120 字符的 fn-/fnref- 作用域 ID", async () => {
    const longLabel = "a".repeat(48);
    const md = `测试[^${longLabel}]与[^${longLabel}]。\n\n[^${longLabel}]: 长标签说明。`;
    const res = await renderMarkdown(md, {
      isPreview: true,
      scopePrefix: "c-9876543210123456",
    });
    expect(res.html).toContain(`id="fn-c-9876543210123456-${longLabel}-1"`);
    expect(res.html).toContain(`id="fnref-c-9876543210123456-${longLabel}-1"`);
    expect(res.html).toContain(`id="fnref-c-9876543210123456-${longLabel}-1-2"`);
  });
});

describe("R5.1 03：超长回复阅读进度自适应可见判定（D03）", () => {
  it("4000px+ 超长回复在中段 intersectionRatio < 0.25 仍判定可见，仅露出边角则不计读", () => {
    // 900px 视口，4500px 超长回复，中段可见 810px（ratio=0.18 < 0.25，但 >= 200px）
    expect(
      isFloorRectVisible({
        elementHeight: 4500,
        visibleHeight: 810,
        viewportHeight: 900,
        intersectionRatio: 810 / 4500,
      }),
    ).toBe(true);

    // 仅刚露头 120px（< 200px）不判定可见
    expect(
      isFloorRectVisible({
        elementHeight: 4500,
        visibleHeight: 120,
        viewportHeight: 900,
        intersectionRatio: 120 / 4500,
      }),
    ).toBe(false);

    // 矮屏（500px 视口），minVisiblePx = min(200, round(175)) = 175px
    expect(
      isFloorRectVisible({
        elementHeight: 2000,
        visibleHeight: 180,
        viewportHeight: 500,
        intersectionRatio: 180 / 2000,
      }),
    ).toBe(true);

    // 普通短楼层（300px）仍遵循 >= 0.25 比例
    expect(
      isFloorRectVisible({
        elementHeight: 300,
        visibleHeight: 80,
        viewportHeight: 900,
        intersectionRatio: 80 / 300,
      }),
    ).toBe(true);
    expect(
      isFloorRectVisible({
        elementHeight: 300,
        visibleHeight: 60,
        viewportHeight: 900,
        intersectionRatio: 60 / 300,
      }),
    ).toBe(false);
  });
});

describe("R5.1 D07–D18：正文保真、45 语言真实分词、预算边界与公式/Mermaid 零 SVG", () => {
  it("D07–D08：源文逐字比对（首行四空格缩进、Tab、末尾硬换行与纯净 data-code）", async () => {
    const raw =
      "    indented_line_1()\n    indented_line_2()\n\n```python\nif ok:\n\tprint(\"tab\t与中文\")\n```\n\n硬换行第一行  \n第二行保留  \n";
    const res = await renderMarkdown(raw, { isPreview: true });
    expect(res.html).toContain("<br />");

    const dataCodes = [...res.html.matchAll(/data-code="([^"]+)"/g)].map((m) =>
      unescapeHtmlAttr(m[1]!),
    );
    expect(dataCodes[0]).toBe("indented_line_1()\nindented_line_2()");
    expect(dataCodes[1]).toBe('if ok:\n\tprint("tab\t与中文")');
    // 行号仅存在 data-line 属性中，不污染 data-code 源文
    expect(dataCodes[1]).not.toMatch(/^1\s/);
  });

  it("D09–D11：全部 45 种语言样本真实渲染与 tok-* 分词验证（零内联 style / 零 SVG）", async () => {
    expect(CODE_LANGUAGES.length).toBe(45);

    for (const spec of CODE_LANGUAGES) {
      const sample = ALL_45_LANG_SAMPLES[spec.id];
      expect(sample, `缺少语言样本: ${spec.id}`).toBeTruthy();

      const res = await renderMarkdown(`\`\`\`${spec.id}\n${sample}\n\`\`\``, {
        isPreview: true,
      });

      expect(res.html.toLowerCase(), `禁止 SVG: ${spec.id}`).not.toContain("<svg");
      expect(res.html, `禁止内联 style: ${spec.id}`).not.toMatch(/style\s*=/i);

      if (spec.id === "mermaid") {
        expect(res.highlightStats.mermaidBlocks).toBe(1);
        const pngMeta = await sharp(extractMermaidPng(res.html)).metadata();
        expect(pngMeta.format).toBe("png");
      } else {
        expect(res.highlightStats.highlightedBlocks, `未高亮: ${spec.id}`).toBe(1);
        expect(res.html, `缺少语言属性: ${spec.id}`).toContain(`data-lang="${spec.id}"`);
        expect(res.html, `缺少 tok-* 分词类: ${spec.id}`).toMatch(
          /\btok-(?:kw|str|cmt|num|fn|var|tag|del|plain)\b/,
        );
      }
    }
  }, 60_000);

  it("D12–D13：20 块上限与 20479 / 20480 / 20481 UTF-8 字节精确边界", async () => {
    expect(MAX_HIGHLIGHT_BLOCKS).toBe(20);
    expect(MAX_CODE_BLOCK_BYTES).toBe(20480);

    const blocks21 = [
      ...Array.from({ length: 21 }, (_, i) => `\`\`\`ts\nconst n${i + 1} = ${i + 1};\n\`\`\``),
      "收尾段落。",
    ].join("\n\n");
    const r21 = await renderMarkdown(blocks21, { isPreview: true });
    expect(r21.highlightStats.highlightedBlocks).toBe(20);
    expect(r21.highlightStats.plainFallbackBlocks).toBe(1);
    expect(r21.html).toContain(`data-block-index="21" data-highlight-fallback="block_limit"`);
    expect(r21.html).toContain("收尾段落。");

    // 精确构造含多字节 UTF-8 字符的 20479 / 20480 / 20481 字节块（token.content 含结尾 \n）
    const makeExactBytesBlock = (targetBytes: number) => {
      const prefix = "// 边界"; // "// " = 3 bytes, "边界" = 6 bytes => 9 bytes; 结尾 "\n" = 1 byte
      const fillLen = targetBytes - Buffer.byteLength(prefix, "utf8") - 1;
      const code = `${prefix}${"x".repeat(fillLen)}`;
      expect(Buffer.byteLength(`${code}\n`, "utf8")).toBe(targetBytes);
      return `\`\`\`js\n${code}\n\`\`\`\n\n后续正常。`;
    };

    const r20479 = await renderMarkdown(makeExactBytesBlock(20479), { isPreview: true });
    const r20480 = await renderMarkdown(makeExactBytesBlock(20480), { isPreview: true });
    const r20481 = await renderMarkdown(makeExactBytesBlock(20481), { isPreview: true });

    expect(r20479.highlightStats.highlightedBlocks).toBe(1);
    expect(r20480.highlightStats.highlightedBlocks).toBe(1);
    expect(r20481.highlightStats.highlightedBlocks).toBe(0);
    expect(r20481.highlightStats.plainFallbackBlocks).toBe(1);
    expect(r20481.html).toContain(`data-highlight-fallback="size_limit"`);
    expect(r20481.html).toContain("后续正常。");
  });

  it("D14–D18：公式、静态 Mermaid PNG 零 SVG、嵌套围栏不误提 @提及与外链", async () => {
    const md = [
      "公式 $\\alpha + \\beta = \\gamma$，价格 \\$20 与 $30 不误判。",
      "",
      "$$",
      "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
      "$$",
      "",
      "```mermaid",
      "sequenceDiagram",
      "  participant C as 客户端",
      "  participant S as 服务端",
      "  C->>S: 提交",
      "  S-->>C: 返回",
      "```",
      "",
      "~~~~markdown",
      "```text",
      "@ghost https://evil.example/",
      "```",
      "~~~~",
      "",
      "正常提及 @alice。",
    ].join("\n");

    const res = await renderMarkdown(md, { isPreview: true });
    expect(res.html.toLowerCase()).not.toContain("<svg");
    expect(res.html).not.toMatch(/style\s*=/i);
    expect(res.html).toContain(`class="of-math-inline"`);
    expect(res.html).toContain(`class="of-math-block"`);
    expect(res.html).toContain("$20");

    const seqPng = extractMermaidPng(res.html, 0);
    const meta = await sharp(seqPng).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width ?? 0).toBeGreaterThan(100);

    expect(res.outboundLinks).toEqual([]);
    expect(extractMentionedUsernamesFromMarkdown(md)).toEqual(["alice"]);
    expect(res.plainText).not.toContain("data:image/png;base64");
  });
});
