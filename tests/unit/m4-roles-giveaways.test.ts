import { describe, expect, it } from "vitest";
import { GiveawayWriteRequestSchema } from "@/contracts/giveaways";
import {
  buildEntryPolicyPreviews,
  countEffectiveGraphemes,
  countGraphemes,
  evaluateCommentAgainstPolicy,
  extractNaturalTextFromMarkdown,
  inspectPhraseMarkdown,
  maskDisplayName,
  maskTicket,
  normalizeComparisonText,
  validateEntryPolicyStrict,
} from "@/modules/giveaways";
import { getLocalDayBoundsUtc } from "@/modules/topic-roles";
import { authorizeSync, deriveIsOp } from "@/modules/identity/authorize";

describe("M4 roles & giveaways 单元测试 (R001-R003, R012-R013, R017, R020)", () => {
  it("Markdown AST 自然文本提取排除引用、代码、链接、图片 alt、HTML、自动签名、纯表情", () => {
    const md = [
      "> 引用块里的 开源 关键词",
      "",
      "```ts",
      "const secret = '社区 分享';",
      "```",
      "",
      "行内 `代码词` 和 [链接文字](https://example.com/开源) ![图片alt描述](/api/uploads/1)",
      "<div>raw html 隐藏词</div>",
      "",
      "真正的正文\u200b Hello   WORLD！ 😀 :smile:",
      "-- ",
      "我的自动签名 签名词",
    ].join("\n");

    const natural = extractNaturalTextFromMarkdown(md);
    expect(natural).not.toContain("引用块");
    expect(natural).not.toContain("secret");
    expect(natural).not.toContain("代码词");
    expect(natural).not.toContain("链接文字");
    expect(natural).not.toContain("example.com");
    expect(natural).not.toContain("图片alt");
    expect(natural).not.toContain("raw html");
    expect(natural).not.toContain("签名词");
    expect(natural).not.toContain("\u200b");
    expect(natural).not.toContain("😀");
    expect(natural).not.toContain(":smile:");
    expect(natural).toContain("真正的正文 hello world");
  });

  it("节点剔除后不跨节点拼接关键词（R013）", () => {
    const md = "开`ignored`源";
    const natural = extractNaturalTextFromMarkdown(md);
    expect(natural).toBe("开 源");
    const ev = evaluateCommentAgainstPolicy(md, {
      mode: "keyword",
      keywords: ["开源"],
      match: "any",
      minChars: 1,
      allowOp: false,
      resultVisibility: "masked",
    });
    expect(ev.ok).toBe(false);
    expect(ev.code).toBe("KEYWORD_MISSING");
  });

  it("NFKC、零宽移除、连续空白折叠、英文小写与 Unicode 字素计数", () => {
    expect(normalizeComparisonText("  ＡＢＣ\u200b   Def  ")).toBe("abc def");
    expect(countEffectiveGraphemes("你好！   ，。")).toBe(2);
    expect(countGraphemes("祝社区越来越好！")).toBe(8);
    expect(countEffectiveGraphemes("👨‍👩‍👧‍👦")).toBe(0);
    expect(countEffectiveGraphemes("e\u0301a")).toBe(2);
  });

  it("四种模式严格校验：button 禁传评论条件，phrase 单段纯文本禁格式，keyword 禁正则", () => {
    // button 模式禁传 minChars
    expect(() =>
      validateEntryPolicyStrict({
        mode: "button",
        minChars: 5,
        allowOp: false,
        resultVisibility: "masked",
      }),
    ).toThrow();

    // phrase 模式拒绝图片、链接、加粗、引用、多段
    expect(inspectPhraseMarkdown("祝社区越来越好 ![图](/api/uploads/1)").valid).toBe(false);
    expect(inspectPhraseMarkdown("[祝社区越来越好](https://example.com)").valid).toBe(false);
    expect(inspectPhraseMarkdown("**祝社区越来越好**").valid).toBe(false);
    expect(inspectPhraseMarkdown("> 祝社区越来越好").valid).toBe(false);
    expect(inspectPhraseMarkdown("第一段\n\n第二段").valid).toBe(false);
    expect(inspectPhraseMarkdown("祝社区越来越好！").valid).toBe(true);

    // phrase 长度 2-64 字素
    expect(() =>
      validateEntryPolicyStrict({
        mode: "phrase",
        phrase: "好",
        allowOp: false,
        resultVisibility: "masked",
      }),
    ).toThrow();

    // keyword 禁止正则与重复词
    expect(() =>
      validateEntryPolicyStrict({
        mode: "keyword",
        keywords: ["/open.*/i"],
        match: "any",
        minChars: 5,
        allowOp: false,
        resultVisibility: "masked",
      }),
    ).toThrow();
    expect(() =>
      validateEntryPolicyStrict({
        mode: "keyword",
        keywords: ["开源", "Open", "open"],
        match: "any",
        minChars: 5,
        allowOp: false,
        resultVisibility: "masked",
      }),
    ).toThrow();

    const validKw = validateEntryPolicyStrict({
      mode: "keyword",
      keywords: ["开源", "分享"],
      match: "all",
      minChars: 5,
      allowOp: false,
      resultVisibility: "public_floor",
    });
    expect(validKw.mode).toBe("keyword");
  });

  it("R017 & R020：comment/phrase/keyword 精确错误码与纯口令标志判定", () => {
    const commentEv = evaluateCommentAgainstPolicy("> quote\n\n😀 `abc`", {
      mode: "comment",
      minChars: 5,
      allowOp: false,
      resultVisibility: "masked",
    });
    expect(commentEv.ok).toBe(false);
    expect(commentEv.code).toBe("REPLY_TOO_SHORT");

    const phrasePolicy = {
      mode: "phrase" as const,
      phrase: "祝社区越来越好！",
      allowOp: false,
      resultVisibility: "masked" as const,
    };
    const phraseBad = evaluateCommentAgainstPolicy("祝社区越来越好", phrasePolicy);
    expect(phraseBad.ok).toBe(false);
    expect(phraseBad.code).toBe("PHRASE_MISMATCH");

    const phraseOk = evaluateCommentAgainstPolicy("  祝社区越来越好!\u200b  ", phrasePolicy);
    // NFKC: ！ -> !，保留标点仍等价
    expect(phraseOk.ok).toBe(true);
    expect(phraseOk.isExactPhrase).toBe(true);

    const kwAll = {
      mode: "keyword" as const,
      keywords: ["开源", "分享"],
      match: "all" as const,
      minChars: 4,
      allowOp: false,
      resultVisibility: "masked" as const,
    };
    const kwMissing = evaluateCommentAgainstPolicy("我很喜欢开源社区讨论", kwAll);
    expect(kwMissing.ok).toBe(false);
    expect(kwMissing.code).toBe("KEYWORD_MISSING");
    expect(kwMissing.missingKeywords).toEqual(["分享"]);

    const kwOk = evaluateCommentAgainstPolicy("我很喜欢开源与分享精神", kwAll);
    expect(kwOk.ok).toBe(true);
    expect(kwOk.isExactPhrase).toBe(false);
  });

  it("规则预览返回 3 个示例与规范化结果", () => {
    const previews = buildEntryPolicyPreviews({
      mode: "phrase",
      phrase: "祝社区越来越好",
      allowOp: false,
      resultVisibility: "masked",
    });
    expect(previews).toHaveLength(3);
    expect(previews[0]?.matched).toBe(true);
    expect(previews[2]?.matched).toBe(false);
  });

  it("主题身份与版主权限隔离纯逻辑（R001-R003）", () => {
    expect(deriveIsOp({ id: "10" }, { authorId: "10" })).toBe(true);
    expect(deriveIsOp({ id: "10" }, { authorId: "11" })).toBe(false);

    // 普通楼主不能删除或隐藏他人回复（mod:review 拒绝）
    const opReview = authorizeSync(
      { id: "10", role: "user", status: "active", level: 9 },
      "mod:review",
      { authorId: "10", categoryId: "1" },
    );
    expect(opReview.allowed).toBe(false);

    // 跨区版主无权审他区
    const crossCat = authorizeSync(
      {
        id: "20",
        role: "moderator",
        status: "active",
        mfaEnabled: true,
        moderatorScopes: [
          {
            categoryId: "1",
            state: "active",
            permissions: ["review", "lock", "report"],
            startsAt: new Date(Date.now() - 1000),
            endsAt: new Date(Date.now() + 60_000),
          },
        ],
      },
      "mod:review",
      { authorId: "10", categoryId: "2" },
    );
    expect(crossCat.allowed).toBe(false);
    expect(crossCat.code).toBe("SCOPE_DENIED");
  });

  it("脱敏票号、脱敏昵称与站点自然日边界", () => {
    expect(maskTicket("T-ABCDEFGH23")).toBe("T-AB****23");
    expect(maskDisplayName("张三丰")).toBe("张*丰");
    const bounds = getLocalDayBoundsUtc(new Date("2026-12-26T16:30:00Z"), "Asia/Shanghai");
    expect(bounds.dayKey).toBe("2026-12-27");
    expect(bounds.endUtc.getTime() - bounds.startUtc.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it("POST /api/giveaways 载荷严格校验：仅允许 fields，拒绝顶层多余键 official", () => {
    const validFields = {
      title: "读书会纪念徽章免费抽奖",
      description: "这是一个用于校验载荷格式的免费社区活动说明。",
      startsAt: "2026-12-27T01:00:00.000Z",
      closesAt: "2026-12-30T01:00:00.000Z",
      drawAt: "2026-12-30T02:00:00.000Z",
      limit: 50,
      minimum: 1,
      eligibility: { minLevel: 1, minAccountDays: 0 },
      prizes: [{ kind: "badge", label: "纪念徽章", quantity: 2, badgeSlug: "demo-badge" }],
      contact: "站内信联系",
      rulesText: "每人仅限一次参与机会，免费参与。",
      entryPolicy: { mode: "button", allowOp: false, resultVisibility: "masked" },
    };

    expect(GiveawayWriteRequestSchema.safeParse({ fields: validFields }).success).toBe(true);
    expect(GiveawayWriteRequestSchema.safeParse({ fields: validFields, official: true }).success).toBe(false);
    expect(GiveawayWriteRequestSchema.safeParse({ fields: validFields, official: false }).success).toBe(false);
  });
});
