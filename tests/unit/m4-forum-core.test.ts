import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import type { S3Client } from "@aws-sdk/client-s3";
import {
  MAX_CODE_BLOCK_BYTES,
  MAX_HIGHLIGHT_BLOCKS,
  buildFloorLocation,
  countCodePoints,
  createHeadingSlugger,
  escapeLikePattern,
  floorToPage,
  normalizeOutboundUrl,
  normalizeTagLabel,
  renderMarkdown,
  validateTopicBody,
  validateTopicTitle,
} from "@/modules/community";
import {
  LocalStorageAdapter,
  MAX_UPLOAD_BYTES,
  S3StorageAdapter,
  assertSafeObjectKey,
  processAndSanitizeImage,
  sniffImageFormat,
} from "@/modules/media";

describe("M4 forum-core 单元测试 (Q024–Q028)", () => {
  describe("M4-02 Markdown 渲染、XSS 防护、Shiki 与 TOC", () => {
    it("拦截原始 HTML、脚本、iframe、SVG、内联事件、危险协议与远端图片", async () => {
      const md = [
        `<script>alert("xss")</script>`,
        `<iframe src="https://evil.example/frame"></iframe>`,
        `<svg onload="alert(1)"><circle /></svg>`,
        `<div style="color:red" onclick="alert(1)">hello</div>`,
        `[bad-js](javascript:alert(1))`,
        `[bad-data](data:text/html,<script>alert(1)</script>)`,
        `![remote](https://evil.example/tracker.png)`,
        `![valid](/api/uploads/42)`,
      ].join("\n\n");

      const res = await renderMarkdown(md, {
        appUrl: "http://127.0.0.1:3000",
        isPreview: true,
      });

      expect(res.html).not.toContain("<script");
      expect(res.html).not.toContain("<iframe");
      expect(res.html).not.toContain("<svg");
      expect(res.html).not.toMatch(/<[^>]*\bonclick\s*=/i);
      expect(res.html).not.toMatch(/<[^>]*\bonload\s*=/i);
      expect(res.html).not.toMatch(/<[^>]*\bstyle\s*=/i);
      expect(res.html).not.toMatch(/href\s*=\s*["']javascript:/i);
      expect(res.html).not.toMatch(/href\s*=\s*["']data:/i);
      expect(res.html).not.toMatch(/src\s*=\s*["']https:\/\/evil\.example/i);
      expect(res.html).toContain(`src="/api/uploads/42"`);
    });

    it("Shiki 双主题高亮使用受控 class、无内联 style、复制源文放 data-code 且行号不入文本", async () => {
      const md = "```ts\nconst answer: number = 42;\nconsole.log(answer);\n```";
      const res = await renderMarkdown(md, { isPreview: true });

      expect(res.highlightStats.highlightedBlocks).toBe(1);
      expect(res.html).toContain(`class="code-block"`);
      expect(res.html).toContain(`data-code="const answer: number = 42;\nconsole.log(answer);"`);
      expect(res.html).toContain(`data-line="1"`);
      expect(res.html).toContain(`data-line="2"`);
      expect(res.html).toContain(`tok-`);
      expect(res.html).not.toContain("style=");
      // 纯文本内容不应混入行号前缀
      expect(res.plainText).toContain("const answer: number = 42;");
      expect(res.plainText).not.toMatch(/\b1\s+const answer/);
    });

    it("单块超过 20 KiB 或全文超过 20 块时安全降级为纯文本", async () => {
      const oversized = "const a = 1;\n".repeat(Math.ceil((MAX_CODE_BLOCK_BYTES + 2048) / 13));
      const resBig = await renderMarkdown(`\`\`\`ts\n${oversized}\n\`\`\``, { isPreview: true });
      expect(resBig.highlightStats.highlightedBlocks).toBe(0);
      expect(resBig.highlightStats.plainFallbackBlocks).toBe(1);
      expect(resBig.html).toContain(`data-highlight-fallback="size_limit"`);

      const manyBlocks = Array.from(
        { length: MAX_HIGHLIGHT_BLOCKS + 3 },
        (_, i) => `\`\`\`js\nconst v${i} = ${i};\n\`\`\``,
      ).join("\n\n");
      const resMany = await renderMarkdown(manyBlocks, { isPreview: true });
      expect(resMany.highlightStats.highlightedBlocks).toBe(MAX_HIGHLIGHT_BLOCKS);
      expect(resMany.highlightStats.plainFallbackBlocks).toBe(3);
      expect(resMany.html).toContain(`data-highlight-fallback="block_limit"`);
    });

    it("重复 H2/H3 标题生成唯一锚点并防 DOM clobbering", async () => {
      const md = [
        "## 介绍",
        "## 介绍",
        "### constructor",
        "### location",
        "### toString",
      ].join("\n\n");
      const res = await renderMarkdown(md, { isPreview: true });

      const slugs = res.toc.map((item) => item.slug);
      expect(new Set(slugs).size).toBe(slugs.length);
      expect(slugs.every((s) => s.startsWith("h-"))).toBe(true);
      expect(slugs).not.toContain("constructor");
      expect(slugs).not.toContain("location");
      expect(slugs).not.toContain("toString");
      expect(slugs[0]).toBe("h-介绍");
      expect(slugs[1]).toBe("h-介绍-2");

      const slugger = createHeadingSlugger();
      expect(slugger("constructor")).toBe("h-sec-constructor");
    });

    it("外链规范化拒绝危险/异常地址，站内同源直连，合法外链标记为确认页", async () => {
      const appUrl = "http://127.0.0.1:3000";
      expect(normalizeOutboundUrl("/t/12?page=2#floor-3", appUrl)).toEqual({
        kind: "internal",
        href: "/t/12?page=2#floor-3",
      });
      expect(normalizeOutboundUrl("http://127.0.0.1:3000/c/general", appUrl)).toEqual({
        kind: "internal",
        href: "/c/general",
      });

      const ok = normalizeOutboundUrl("https://Example.COM./docs?page=2", appUrl);
      expect(ok.kind).toBe("outbound");
      if (ok.kind === "outbound") {
        expect(ok.hostAscii).toBe("example.com");
      }

      const rejectedUrls = [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "//evil.com/path",
        "https://user:pass@example.com/",
        "https://example.com:8443/",
        "http://127.0.0.1/",
        "http://2130706433/",
        "http://0x7f000001/",
        "http://[::1]/",
        "http://localhost/admin",
        "http://intranet.local/",
        "http://singelabel/",
        "https://example.com/?token=secret",
        "https://example.com/?password=abc",
        "https://example.com/?code=12345",
        "https://example.com/\\evil",
        "https://example.com/a\u202eb",
        `https://example.com/${"a".repeat(2100)}`,
        "/jump/abc123",
      ];
      for (const bad of rejectedUrls) {
        const result = normalizeOutboundUrl(bad, appUrl);
        expect(result.kind, `应当拒绝: ${bad}`).toBe("rejected");
      }

      const rendered = await renderMarkdown(
        `看 [官网](https://example.org/guide) 与 [内链](/t/7)`,
        { appUrl, isPreview: true },
      );
      expect(rendered.outboundLinks).toHaveLength(1);
      expect(rendered.html).toContain(`rel="ugc nofollow noopener noreferrer"`);
      expect(rendered.html).toContain(`referrerpolicy="no-referrer"`);
      expect(rendered.html).toContain(`href="/t/7"`);
    });
  });

  describe("M4-03 存储适配器与 Sharp 图片安全校验", () => {
    it("LocalStorageAdapter 防路径穿越且正常读写删", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "of-media-unit-"));
      try {
        const adapter = new LocalStorageAdapter(tmpDir);
        const key = "uploads/2026/12/abcdef123456.webp";
        await adapter.put(key, Buffer.from("hello"), "image/webp");
        expect((await adapter.get(key))?.toString()).toBe("hello");
        await adapter.delete(key);
        expect(await adapter.get(key)).toBeNull();

        expect(() => assertSafeObjectKey("../etc/passwd.png")).toThrow();
        expect(() => assertSafeObjectKey("/abs/path.png")).toThrow();
        expect(() => assertSafeObjectKey("a\\b.webp")).toThrow();
        expect(() => assertSafeObjectKey("a/b.svg")).toThrow();
        await expect(adapter.get("../../secret.webp")).rejects.toThrow();
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("S3StorageAdapter 使用私有桶且绝不设置 public ACL", async () => {
      const sentCommands: Array<{ input: Record<string, unknown> }> = [];
      const mockClient = {
        send: vi.fn(async (cmd: { input: Record<string, unknown> }) => {
          sentCommands.push(cmd);
          if (cmd.constructor.name === "GetObjectCommand") {
            const err = new Error("NotFound") as Error & { name: string };
            err.name = "NoSuchKey";
            throw err;
          }
          return {};
        }),
      } as unknown as S3Client;

      const s3 = new S3StorageAdapter(
        {
          endpoint: "https://r2.example.invalid",
          region: "auto",
          bucket: "private-bucket",
          accessKeyId: "test-ak",
          secretAccessKey: "test-sk",
        },
        mockClient,
      );

      await s3.put("uploads/2026/12/test1234.webp", Buffer.from("bytes"), "image/webp");
      expect(sentCommands[0]?.input.ACL).toBeUndefined();
      expect(sentCommands[0]?.input.CacheControl).toBe("private, no-store");
      expect(await s3.get("uploads/2026/12/missing.webp")).toBeNull();
    });

    it("Sharp 校验拒绝假图/GIF/SVG/动图WebP/超大图，接受合法图并去 EXIF 缩放", async () => {
      // 伪造 PNG / SVG / GIF / 超 5 MiB
      expect(sniffImageFormat(Buffer.from("not an image"))).toBeNull();
      await expect(
        processAndSanitizeImage(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`), "topic"),
      ).rejects.toThrow();
      await expect(
        processAndSanitizeImage(Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;"), "topic"),
      ).rejects.toThrow();
      await expect(
        processAndSanitizeImage(Buffer.alloc(MAX_UPLOAD_BYTES + 10, 0x11), "topic"),
      ).rejects.toThrow();

      // 构造含 ANIM 标记的伪动画 WebP
      const animWebp = Buffer.alloc(40, 0);
      animWebp.write("RIFF", 0, "ascii");
      animWebp.write("WEBP", 8, "ascii");
      animWebp.write("VP8X", 12, "ascii");
      animWebp[20] = 0x02; // animation bit
      animWebp.write("ANIM", 24, "ascii");
      await expect(processAndSanitizeImage(animWebp, "topic")).rejects.toThrow();

      // 合法 2400x1200 PNG -> 缩放长边至 2048 且输出 WebP
      const bigPng = await sharp({
        create: { width: 2400, height: 1200, channels: 3, background: { r: 20, g: 120, b: 200 } },
      })
        .png()
        .toBuffer();
      const postImg = await processAndSanitizeImage(bigPng, "topic");
      expect(postImg.primary.mime).toBe("image/webp");
      expect(postImg.primary.width).toBe(2048);
      expect(postImg.primary.height).toBe(1024);

      // 校验输出中无 EXIF metadata
      const outMeta = await sharp(postImg.primary.buffer).metadata();
      expect(outMeta.exif).toBeUndefined();

      // 合法 JPEG 头像 -> 生成 256 与 64 两档
      const avatarJpeg = await sharp({
        create: { width: 600, height: 400, channels: 3, background: { r: 200, g: 100, b: 50 } },
      })
        .jpeg()
        .toBuffer();
      const avatarOut = await processAndSanitizeImage(avatarJpeg, "avatar");
      expect(avatarOut.primary.width).toBe(256);
      expect(avatarOut.primary.height).toBe(256);
      expect(avatarOut.avatarSmall?.width).toBe(64);
      expect(avatarOut.avatarSmall?.height).toBe(64);

      // 单边超 8192 拒绝
      const wideHeader = await sharp({
        create: { width: 8200, height: 10, channels: 3, background: { r: 0, g: 0, b: 0 } },
      })
        .png()
        .toBuffer();
      await expect(processAndSanitizeImage(wideHeader, "topic")).rejects.toThrow();
    });
  });

  describe("M4-04 / M4-06 纯函数边界校验", () => {
    it("标签 NFKC 归一、LIKE 转义、码点计数与楼层分页计算", () => {
      expect(normalizeTagLabel("  ＴｙｐｅＳｃｒｉｐｔ   语言  ")).toBe("typescript 语言");
      expect(escapeLikePattern("100%_a\\b")).toBe("100\\%\\_a\\\\b");
      expect(countCodePoints("你好🚀world")).toBe(8);
      expect(() => validateTopicTitle("   短   ")).toThrow();
      expect(() => validateTopicBody("  太短了 ")).toThrow();
      expect(floorToPage(1)).toBe(1);
      expect(floorToPage(30)).toBe(1);
      expect(floorToPage(31)).toBe(2);
      expect(buildFloorLocation("42", 31)).toBe("/t/42?page=2#floor-31");
    });
  });
});
