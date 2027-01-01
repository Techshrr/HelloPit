import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  CODE_LANGUAGES,
  HIGHLIGHT_LANG_WHITELIST,
  RENDER_VERSION,
  UNSUPPORTED_REQUESTED_LANGS,
  extractMentionedUsernamesFromMarkdown,
  getCodeLanguageLabel,
  isShikiInitialized,
  renderMarkdown,
  resolveCodeLanguage,
} from "@/modules/community/render";
import {
  MAX_MERMAID_BYTES,
  renderStaticMermaid,
} from "@/modules/community/mermaid-static";
import { renderMathExpression } from "@/modules/community/math-render";
import { countCodePoints, validateTopicBody } from "@/modules/community/topics";

const R5_ROOT = process.env.R5_SPEC_DIR?.trim() || "";
const SAMPLE_12_PATH = R5_ROOT ? path.join(R5_ROOT, "12-技术帖样本.md") : "";
const FIXTURES_DIR = R5_ROOT ? path.join(R5_ROOT, "fixtures") : "";

function extractDataUriPngBuffer(html: string, index = 0): Buffer {
  const matches = [...html.matchAll(/<img class="of-mermaid-img" src="data:image\/png;base64,([A-Za-z0-9+/=]+)"/g)];
  const target = matches[index];
  if (!target) {
    throw new Error(`未找到第 ${index + 1} 个 Mermaid PNG data URI`);
  }
  return Buffer.from(target[1]!, "base64");
}

function unescapeHtmlAttr(val: string): string {
  return val
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function loadSample12(): string {
  if (SAMPLE_12_PATH && fs.existsSync(SAMPLE_12_PATH)) {
    return fs.readFileSync(SAMPLE_12_PATH, "utf8");
  }
  return [
    "# 为什么预览会突然倒退",
    "",
    "本帖复现 **新版** 覆盖 ~~旧版~~ 时的 *请求顺序* 问题，规范详见 [CommonMark][cm]。",
    "",
    "[cm]: https://spec.commonmark.org/",
    "",
    "> 提示引用",
    "> > 嵌套引用说明",
    "",
    "## 处理方式",
    "",
    "3. 先记录序号",
    "4. 仅应用最新响应",
    "",
    "- [x] 核对响应序号",
    "- [ ] 补充取消信号",
    "",
    "| 左对齐 | 居中 | 右对齐 |",
    "| :--- | :---: | ---: |",
    "| A \\| 旧稿 | 1 | 2 |",
    "",
    "> [!NOTE]",
    "> 清空输入也要让旧请求失效。",
    "",
    "## 处理方式",
    "",
    "```ts",
    "async function preview(revision: number) {",
    "  return revision;",
    "}",
    "```",
    "",
    "```diff",
    "- showPreview(html)",
    "+ if (revision === latest) showPreview(html)",
    "```",
    "",
    "~~~~markdown",
    "```text",
    "@example https://example.org/",
    "```",
    "~~~~",
    "",
    "```mysterylang",
    "<section>、&、中文以及   连续空格。",
    "```",
    "",
    "## 表达与复核",
    "",
    "金额 \\$20 与公式 $a + b = c$ 互不冲突[^timing]。",
    "",
    "$$",
    "E = mc^2",
    "$$",
    "",
    "```mermaid",
    "flowchart LR",
    "  A[编辑] --> B[渲染]",
    "```",
    "",
    "```mermaid",
    "sequenceDiagram",
    "  participant E as 编辑器",
    "  participant S as 服务端",
    "  E->>S: 发送草稿",
    "  S-->>E: 返回预览",
    "  E->>S: 取消旧请求",
    "  S-->>E: 确认中断",
    "```",
    "",
    "[^timing]: 仅按响应序号确认先后。",
  ].join("\n");
}

function loadWhitespaceFixture(): string {
  const p = FIXTURES_DIR ? path.join(FIXTURES_DIR, "whitespace.md") : "";
  if (p && fs.existsSync(p)) return fs.readFileSync(p, "utf8");
  return "    first()\n    second()\n\n```python\nif ready:\n\tprint(\"你好 👋\")\n```\n\n硬换行第一行  \n末尾保留  \n";
}

function loadBlocks21Fixture(): string {
  const p = FIXTURES_DIR ? path.join(FIXTURES_DIR, "blocks21.md") : "";
  if (p && fs.existsSync(p)) return fs.readFileSync(p, "utf8");
  const blocks = Array.from({ length: 21 }, (_, i) => `\`\`\`js\nconst value = ${i + 1};\n\`\`\``);
  return `${blocks.join("\n\n")}\n\n第 21 段之后仍能正常阅读。\n`;
}

function loadBytesFixture(targetBytes: number, fileName: string): string {
  const p = FIXTURES_DIR ? path.join(FIXTURES_DIR, fileName) : "";
  if (p && fs.existsSync(p)) return fs.readFileSync(p, "utf8");
  // token.content 含结尾 \n，使用可高亮语言 js 精确构造 UTF-8 字节数
  const body = `// ${"a".repeat(targetBytes - 4)}`;
  return `\`\`\`js\n${body}\n\`\`\`\n\n末段应保留。\n`;
}

describe("R5 Wave 1A：技术讨论 Markdown 引擎与正文保真", () => {
  it("普通无代码纯文本帖不触发 Shiki 初始化（验证按需懒加载）", async () => {
    const before = isShikiInitialized();
    const res = await renderMarkdown("这是一篇不含任何代码块的普通讨论帖，支持 **加粗** 与 ~~删除线~~。", {
      isPreview: true,
    });
    expect(res.renderVersion).toBe(2);
    expect(RENDER_VERSION).toBe(2);
    expect(res.highlightStats.highlightedBlocks).toBe(0);
    // 仅在尚未被其他用例初始化时严格断言仍为 false
    if (!before) {
      expect(isShikiInitialized()).toBe(false);
    }
    expect(res.html).toContain("<strong>加粗</strong>");
    expect(res.html).toContain("<s>删除线</s>");
  });

  it("12-技术帖样本.md 全元素保真、双主题高亮、公式、静态 Mermaid PNG 与零 SVG 泄漏", async () => {
    const source = loadSample12();

    const coldStart = performance.now();
    const memBefore = process.memoryUsage().rss;
    const coldRes = await renderMarkdown(source, { isPreview: true, scopePrefix: "t" });
    const coldMs = performance.now() - coldStart;

    const warmStart = performance.now();
    const warmRes = await renderMarkdown(source, { isPreview: true, scopePrefix: "t" });
    const warmMs = performance.now() - warmStart;
    const memAfter = process.memoryUsage().rss;

    console.info(
      `[r5-bench] 12-技术帖样本冷/热渲染: cold=${coldMs.toFixed(1)}ms warm=${warmMs.toFixed(1)}ms ` +
        `rssBefore=${(memBefore / 1024 / 1024).toFixed(1)}MB rssAfter=${(memAfter / 1024 / 1024).toFixed(1)}MB ` +
        `blocks=${coldRes.highlightStats.totalBlocks} hl=${coldRes.highlightStats.highlightedBlocks} mermaid=${coldRes.highlightStats.mermaidBlocks} math=${coldRes.highlightStats.mathBlocks}`,
    );

    const html = warmRes.html;
    // 严禁任何 SVG / script / 内联 style 泄漏
    expect(html.toLowerCase()).not.toContain("<svg");
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html).not.toMatch(/<[^>]*\bstyle\s*=/i);
    expect(html).not.toMatch(/<input\b/i);

    // 粗体 / 斜体 / 删除线 / 引用式外链 / 嵌套引用
    expect(html).toContain("<strong>新版</strong>");
    expect(html).toContain("<s>旧版</s>");
    expect(html).toContain("<em>请求顺序</em>");
    expect(html).toContain(`data-outbound-host="spec.commonmark.org"`);
    expect(html).toContain("<blockquote>");

    // 重复标题唯一锚点且带 scopePrefix t
    expect(warmRes.toc.map((t) => t.slug)).toEqual([
      "h-t-为什么预览会突然倒退",
      "h-t-处理方式",
      "h-t-处理方式-2",
      "h-t-表达与复核",
    ]);

    // 非 1 起点有序列表
    expect(html).toContain(`<ol start="3">`);

    // 只读任务清单（兼容标签间换行）
    expect(html).toMatch(/<li class="task-list-item" data-task="checked">\s*<span class="of-task-box" aria-hidden="true">✓<\/span>/);
    expect(html).toMatch(/<li class="task-list-item" data-task="unchecked">\s*<span class="of-task-box" aria-hidden="true"><\/span>/);

    // 管道表格、列对齐受控类与转义竖线
    expect(html).toContain(`class="of-align-left"`);
    expect(html).toContain(`class="of-align-center"`);
    expect(html).toContain(`class="of-align-right"`);
    expect(html).toContain("A | 旧稿");

    // GFM 提示块
    expect(html).toContain(`class="of-callout of-callout-note"`);
    expect(html).toContain("清空输入也要让旧请求失效。");

    // TS 块真实双主题着色（验证修复 Shiki 4.8.2 htmlStyle.color 读取）
    expect(html).toContain(`data-lang="typescript"`);
    expect(html).toContain(`data-block-index="1"`);
    expect(html).toContain("tok-kw");
    expect(html).toContain("tok-d-kw");

    // Diff 块增删行标注并保留 +/- 符号
    expect(html).toContain("code-line-del");
    expect(html).toContain("code-line-add");
    expect(html).toContain("- showPreview(html)");
    expect(html).toContain("+ if (revision === latest) showPreview(html)");

    // 嵌套围栏 markdown 内不解析 URL / @example
    expect(warmRes.outboundLinks.map((l) => l.hostAscii)).toEqual(["spec.commonmark.org"]);
    expect(html).toContain("@example https://example.org/");
    expect(extractMentionedUsernamesFromMarkdown(source)).not.toContain("example");

    // 未知语言 mysterylang 完整保留特殊字符与连续空格
    expect(html).toContain(`data-lang="mysterylang"`);
    expect(html).toContain(`data-highlight-fallback="unsupported_lang"`);
    expect(html).toContain("&lt;section&gt;、&amp;、中文以及   连续空格。");

    // 行内与块级公式成功，普通货币 \$20 不误解析
    expect(html).toContain(`class="of-math-inline"`);
    expect(html).toContain(`class="of-math-block"`);
    expect(html).not.toContain(`data-math-error="1"`);
    expect(html).toContain("$20");

    // 两个静态 Mermaid 图表均为有效 PNG data URI
    const flowPng = extractDataUriPngBuffer(html, 0);
    const seqPng = extractDataUriPngBuffer(html, 1);
    const flowMeta = await sharp(flowPng).metadata();
    const seqMeta = await sharp(seqPng).metadata();
    expect(flowMeta.format).toBe("png");
    expect((flowMeta.width ?? 0)).toBeGreaterThan(100);
    expect(seqMeta.format).toBe("png");
    expect((seqMeta.width ?? 0)).toBeGreaterThan(100);
    expect(html).toContain("流程图（LR）");
    expect(html).toContain(`<figcaption>时序图：编辑器、服务端，共 4 条消息</figcaption>`);
    expect(html).not.toContain("S-，");
    expect(html).toContain(`<pre class="of-mermaid-source"`);

    // 脚注往返链接
    expect(html).toContain(`class="fn-ref"`);
    expect(html).toContain(`id="fnref-t-timing-1"`);
    expect(html).toContain(`href="#fn-t-timing-1"`);
    expect(html).toContain(`<section class="footnotes"`);
    expect(html).toContain(`id="fn-t-timing-1"`);
    expect(html).toContain(`href="#fnref-t-timing-1"`);
    expect(html).toContain("fn-backref");

    // 纯文本摘要不应包含 base64 data URI 且保留代码可读
    expect(warmRes.plainText).not.toContain("data:image/png;base64");
    expect(warmRes.plainText).toContain("async function preview");
    expect(warmRes.plainText).toContain("流程图（LR）");
  });

  it("fixtures/whitespace.md 原样保存（首行四空格、Tab、末尾硬换行与 emoji 计数）", async () => {
    const raw = loadWhitespaceFixture();
    const saved = validateTopicBody(raw);

    // 仅允许 CRLF → LF，首行四空格、Tab 与末尾硬换行完整保留
    expect(saved.startsWith("    first()\n    second()\n")).toBe(true);
    expect(saved).toContain("\tprint(\"你好 👋\")");
    expect(saved.endsWith("末尾保留  \n")).toBe(true);
    expect(saved).not.toContain("\r\n");

    // 验证码点计数与 emoji 一致
    expect(countCodePoints("你好 👋")).toBe(4);
    expect([...saved].length).toBe(countCodePoints(saved));

    const res = await renderMarkdown(saved, { isPreview: true });
    expect(res.html).toContain("<br />");
    const codeMatches = [...res.html.matchAll(/data-code="([^"]+)"/g)].map((m) => unescapeHtmlAttr(m[1]!));
    // 第 1 块：首行四空格缩进代码块；第 2 块：Python 围栏代码块（含 Tab 与 emoji）
    expect(codeMatches[0]).toBe("first()\nsecond()");
    expect(codeMatches[1]).toBe("if ready:\n\tprint(\"你好 👋\")");
  });

  it("fixtures/blocks21.md：前 20 块高亮，第 21 块降级 plain 且后续正文正常", async () => {
    const raw = loadBlocks21Fixture();
    const res = await renderMarkdown(raw, { isPreview: true });

    expect(res.highlightStats.totalBlocks).toBe(21);
    expect(res.highlightStats.highlightedBlocks).toBe(20);
    expect(res.highlightStats.plainFallbackBlocks).toBe(1);
    expect(res.html).toContain(`data-block-index="20"`);
    expect(res.html).toContain(`data-block-index="21" data-highlight-fallback="block_limit"`);
    expect(res.html).toContain("const value = 21");
    expect(res.html).toContain("第 21 段之后仍能正常阅读。");
  });

  it("fixtures/bytes-20479/20480/20481.md：精确按 token.content UTF-8 字节数（含结尾 LF）判定预算", async () => {
    const b20479 = loadBytesFixture(20479, "bytes-20479.md");
    const b20480 = loadBytesFixture(20480, "bytes-20480.md");
    const b20481 = loadBytesFixture(20481, "bytes-20481.md");

    const r79 = await renderMarkdown(b20479, { isPreview: true });
    expect(r79.highlightStats.highlightedBlocks).toBe(1);
    expect(r79.highlightStats.plainFallbackBlocks).toBe(0);
    expect(r79.html).toContain("末段应保留。");

    const r80 = await renderMarkdown(b20480, { isPreview: true });
    expect(r80.highlightStats.highlightedBlocks).toBe(1);
    expect(r80.highlightStats.plainFallbackBlocks).toBe(0);
    expect(r80.html).toContain("末段应保留。");

    const r81 = await renderMarkdown(b20481, { isPreview: true });
    expect(r81.highlightStats.highlightedBlocks).toBe(0);
    expect(r81.highlightStats.plainFallbackBlocks).toBe(1);
    expect(r81.html).toContain(`data-highlight-fallback="size_limit"`);
    expect(r81.html).toContain("末段应保留。");
  });

  it("全部新增语言与别名真实分词断言（含 Nginx 配置与 PowerShell 终端示例）", async () => {
    expect(UNSUPPORTED_REQUESTED_LANGS).toEqual(["caddy"]);
    expect(resolveCodeLanguage("caddy")).toBeNull();
    expect(getCodeLanguageLabel("ts")).toBe("TypeScript");
    expect(getCodeLanguageLabel("c#")).toBe("C#");
    expect(getCodeLanguageLabel("ps1")).toBe("PowerShell");
    expect(getCodeLanguageLabel("nginxconf")).toBe("Nginx");
    expect(HIGHLIGHT_LANG_WHITELIST.length).toBe(CODE_LANGUAGES.length);

    const cases: Array<[string, string, string]> = [
      ["php", "php", `<?php function hi(string $name): string { return "ok"; }`],
      ["cs", "csharp", `public class Demo { public int Run() => 42; }`],
      ["c#", "csharp", `using System; var msg = "hello";`],
      ["kt", "kotlin", `fun main() { val x: Int = 1; println("ok") }`],
      ["swift", "swift", `struct User { let id: Int; var name = "a" }`],
      ["dart", "dart", `void main() { final title = 'hi'; }`],
      ["vue", "vue", `<template><div class="box">{{ msg }}</div></template>`],
      ["ps1", "powershell", `Get-Process | Where-Object { $_.CPU -gt 1 } | Select-Object -First 5`],
      ["pwsh", "powershell", `$env:NODE_ENV = "production"; Write-Output $env:NODE_ENV`],
      ["nginx", "nginx", `server {\n  listen 80;\n  server_name forum.example.com;\n  location /api/ {\n    proxy_pass http://127.0.0.1:3000;\n  }\n}`],
      ["nginxconf", "nginx", `worker_processes auto;`],
      ["tf", "terraform", `resource "aws_s3_bucket" "assets" {\n  bucket = "demo"\n}`],
      ["hcl", "terraform", `variable "region" { default = "ap-east-1" }`],
      ["properties", "properties", `# 服务端口\nserver.port=8080`],
      ["java-properties", "properties", `spring.application.name=openforum`],
      ["gql", "graphql", `query GetTopic($id: ID!) { topic(id: $id) { title } }`],
      ["prisma", "prisma", `model Topic { id BigInt @id @default(autoincrement()) }`],
      ["proto", "proto", `syntax = "proto3";\nmessage Ping { string id = 1; }`],
      ["protobuf", "proto", `service Health { rpc Check(Ping) returns (Ping); }`],
      ["rb", "ruby", `def greet(name)\n  puts "hello #{name}"\nend`],
      ["scala", "scala", `object Main { def main(args: Array[String]): Unit = println(1) }`],
      ["lua", "lua", `local function add(a, b) return a + b end`],
      ["make", "makefile", `build:\n\tpnpm build`],
      ["env", "dotenv", `# 本地配置\nPORT=3000\nAPP_URL="http://127.0.0.1:3000"`],
      ["http", "http", `GET /api/topics HTTP/1.1\nHost: 127.0.0.1:3000`],
      ["log", "log", `2026-12-30T10:00:00Z INFO server started port=3000`],
      ["tex", "latex", `\\frac{a}{b} + \\sum_{i=1}^{n} x_i`],
    ];

    for (const [alias, expectedLang, sample] of cases) {
      expect(resolveCodeLanguage(alias), `别名映射失败: ${alias}`).toBe(expectedLang);
      const res = await renderMarkdown(`\`\`\`${alias}\n${sample}\n\`\`\``, { isPreview: true });
      expect(res.highlightStats.highlightedBlocks, `未高亮: ${alias}`).toBe(1);
      expect(res.html, `语言标识错误: ${alias}`).toContain(`data-lang="${expectedLang}"`);
      // 必须产出至少一个非纯文本着色 token（真实分词而非纯文本回退）
      expect(res.html, `无着色 token: ${alias}`).toMatch(/tok-(?:kw|str|cmt|num|fn|var|tag|del)\b/);
      expect(res.html).not.toMatch(/style\s*=/i);
    }

    // 未支持语言 caddy 安全降级保留纯文本
    const caddyRes = await renderMarkdown("```caddy\nexample.com {\n  reverse_proxy 127.0.0.1:3000\n}\n```", {
      isPreview: true,
    });
    expect(caddyRes.highlightStats.highlightedBlocks).toBe(0);
    expect(caddyRes.html).toContain(`data-highlight-fallback="unsupported_lang"`);
    expect(caddyRes.html).toContain("reverse_proxy 127.0.0.1:3000");
  });

  it("数学公式：正常渲染、金额防误解析、代码内 $ 不解析、错误保源码", async () => {
    const md = [
      "行内公式 $E = mc^2$ 正常。",
      "转义价格 \\$20 与区间 $20 和 $30、($20-$30) 以及单独价格 $99 均不应成为公式。",
      "行内代码 `$a + b$` 内的美元符号不解析。",
      "```sh\necho $HOME $PATH\n```",
      "跨段 $a\n\nb$ 不解析。",
      "错误公式 $\\frac{1}{$ 不阻断正文。",
      "$$\n\\sqrt{x^2 + 1}\n$$",
    ].join("\n\n");

    const res = await renderMarkdown(md, { isPreview: true });
    expect(res.html).toContain(`class="of-math-inline"`);
    expect(res.html).toContain(`class="of-math-block"`);
    expect(res.html).toContain("$20 和 $30");
    expect(res.html).toContain("($20-$30)");
    expect(res.html).toContain("$99");
    expect(res.html).toContain("<code>$a + b$</code>");
    expect(res.html).toContain(`data-math-error="1"`);
    expect(res.html).toContain(`data-code="\\frac{1}{"`);
    expect(res.html).toContain("不阻断正文。");
    expect(res.html.toLowerCase()).not.toContain("<svg");
    expect(res.html).not.toMatch(/style\s*=/i);

    const errRes = renderMathExpression("\\unknowncommand{", true);
    expect(errRes.ok).toBe(false);
    expect(errRes.html).toContain(`data-math-error="1"`);
    expect(errRes.html).toContain(`data-code="\\unknowncommand{"`);
  });

  it("安全静态 Mermaid：形状/中文/Note 渲染 PNG，危险指令与超限全部拦截降级且无 SVG 泄漏", async () => {
    const richFlow = [
      "flowchart TD",
      "  A((开始)) --> B[提交草稿]",
      "  B -->|校验| C{通过?}",
      "  C -->|是| D(发布主题)",
      "  C -->|否| B",
    ].join("\n");
    const flowRes = await renderStaticMermaid(richFlow);
    expect(flowRes.ok).toBe(true);
    expect(flowRes.html).not.toContain("<svg");
    const flowMeta = await sharp(extractDataUriPngBuffer(flowRes.html)).metadata();
    expect(flowMeta.format).toBe("png");

    const richSeq = [
      "sequenceDiagram",
      "  actor U as 用户",
      "  participant S as 服务端",
      "  U->>S: 保存草稿",
      "  Note over U,S: 乐观锁校验",
      "  S-->>U: 返回版本",
    ].join("\n");
    const seqRes = await renderStaticMermaid(richSeq);
    expect(seqRes.ok).toBe(true);
    expect(seqRes.html).not.toContain("<svg");
    const seqMeta = await sharp(extractDataUriPngBuffer(seqRes.html)).metadata();
    expect(seqMeta.format).toBe("png");

    const dangerousCases = [
      `flowchart LR\n  A[hi] --> B[ok]\n  click A "javascript:alert(1)"`,
      `%%{init: {"theme": "dark"}}%%\nflowchart LR\n  A --> B`,
      `flowchart LR\n  A[<script>alert(1)</script>] --> B`,
      `flowchart LR\n  A[访问 https://evil.example] --> B`,
      `flowchart LR\n  A[点我] --> B\n  href=javascript:alert(1)`,
      `gantt\n  title 不支持图表`,
      `flowchart LR\n  A --> ${"B".repeat(MAX_MERMAID_BYTES + 10)}`,
    ];

    for (const src of dangerousCases) {
      const r = await renderStaticMermaid(src);
      expect(r.ok, `应拦截危险/非法 Mermaid: ${src.slice(0, 40)}`).toBe(false);
      expect(r.html).toContain("图表暂无法渲染，以下为原始源码");
      expect(r.html).toContain(`data-mermaid-error="1"`);
      expect(r.html.toLowerCase()).not.toContain("<svg");
    }

    // 超 50 节点上限
    const tooManyNodes = ["flowchart LR", ...Array.from({ length: 52 }, (_, i) => `N${i}[节点${i}]`)].join("\n");
    const manyRes = await renderStaticMermaid(tooManyNodes);
    expect(manyRes.ok).toBe(false);
    expect(manyRes.reason).toBe("node_limit_exceeded");
  });

  it("XSS 阻断（含普通 img 伪造 PNG data URI）、不同 scopePrefix 锚点/脚注隔离、提及提取跳过代码与引用", async () => {
    const xssMd = [
      `<script>alert(1)</script>`,
      `<svg onload="alert(1)"></svg>`,
      `<style>body{display:none}</style>`,
      `![evil](data:image/png;base64,iVBORw0KGgo=)`,
      `![ok](/api/uploads/99)`,
      `[bad](javascript:alert(1))`,
    ].join("\n\n");
    const xssRes = await renderMarkdown(xssMd, { isPreview: true });
    expect(xssRes.html).not.toContain("<script");
    expect(xssRes.html).not.toContain("<svg");
    expect(xssRes.html).not.toContain("<style");
    expect(xssRes.html).not.toContain("data:image/png;base64");
    expect(xssRes.html).toContain("remote-img-blocked");
    expect(xssRes.html).toContain(`src="/api/uploads/99"`);

    // 不同 scopePrefix 隔离同名中文标题与脚注
    const shared = "## 安装步骤\n\n参考这里。[^note]\n\n[^note]: 局部说明。";
    const tRes = await renderMarkdown(shared, { isPreview: true, scopePrefix: "t" });
    const cRes = await renderMarkdown(shared, { isPreview: true, scopePrefix: "c-4" });
    const uRes = await renderMarkdown(shared, { isPreview: true, scopePrefix: "u-9" });
    expect(tRes.toc[0]?.slug).toBe("h-t-安装步骤");
    expect(cRes.toc[0]?.slug).toBe("h-c-4-安装步骤");
    expect(uRes.toc[0]?.slug).toBe("h-u-9-安装步骤");
    expect(tRes.html).toContain(`id="fn-t-note-1"`);
    expect(cRes.html).toContain(`id="fn-c-4-note-1"`);
    expect(uRes.html).toContain(`id="fn-u-9-note-1"`);

    // at-mention 提取严格跳过 fenced code、嵌套围栏、inline code、math 和 blockquote
    const mentionMd = [
      "你好 @alice 和 @bob_2！",
      "行内代码 `@codeuser` 不该通知。",
      "> 引用里的 @quoteduser 也不该通知。",
      "```ts\nconst x = '@fenceuser';\n```",
      "~~~~markdown\n~~~js\nconst y = '@nesteduser';\n~~~\n~~~~",
      "    indented('@indentuser')",
      "公式 $@mathuser$ 不该通知。",
    ].join("\n\n");
    expect(extractMentionedUsernamesFromMarkdown(mentionMd)).toEqual(["alice", "bob_2"]);

    // 确认 validateTopicBody 与普通短文本校验
    expect(() => validateTopicBody("   \t\n  ")).toThrow();
    expect(countCodePoints("a🚀b")).toBe(3);
  });
});
