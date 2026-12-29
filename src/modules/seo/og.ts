import fs from "node:fs";
import path from "node:path";
import satori from "satori";
import sharp from "sharp";
import type { Pool } from "pg";
import { logger } from "@/lib/logger";

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

export interface OgTopicCardData {
  title: string;
  categoryName: string;
  categoryColor: string;
  authorName: string;
  siteName: string;
}

const FONT_CANDIDATES = [
  process.env.OG_FONT_PATH,
  "C:\\Windows\\Fonts\\Noto Sans SC (TrueType).otf",
  "C:\\Windows\\Fonts\\Noto Sans SC Medium (TrueType).otf",
  "C:\\Windows\\Fonts\\simhei.ttf",
  "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
  // Alpine font-droid-nonlatin 精确路径（已在 alpine:3.21 与 node:24-alpine 实测核验）
  "/usr/share/fonts/droid-nonlatin/DroidSansFallbackFull.ttf",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.otf",
  "/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf",
  "/usr/share/fonts/noto/NotoSansSC-Regular.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/ttf-dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
  "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
  "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
  "C:\\Windows\\Fonts\\arial.ttf",
].filter((p): p is string => Boolean(p && p.trim().length > 0));

let cachedFont: { name: string; data: Buffer } | null | undefined;
let cachedFallbackPng: Buffer | null = null;

function loadLocalFont(): { name: string; data: Buffer } | null {
  if (cachedFont !== undefined) return cachedFont;
  for (const candidate of FONT_CANDIDATES) {
    try {
      if (candidate.toLowerCase().endsWith(".ttc")) continue; // satori 不支持 TTC 集合
      if (fs.existsSync(candidate)) {
        const data = fs.readFileSync(candidate);
        if (data.byteLength > 1024) {
          cachedFont = { name: "OpenForumSans", data };
          return cachedFont;
        }
      }
    } catch {
      // 忽略单个字体探测异常，继续尝试下一个
    }
  }
  cachedFont = null;
  return null;
}

function truncateTitle(title: string, maxChars = 44): string {
  const cleaned = title.replace(/[\r\n\t]+/g, " ").trim();
  const chars = [...cleaned];
  if (chars.length <= maxChars) return cleaned;
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

/**
 * 安全回退 PNG：优先合成 `public/icon-512.png` 到 1200×630 品牌底色画布，
 * 若静态图标不可读则生成纯色 1200×630 PNG，保证绝不抛出 500。
 */
export async function generateFallbackOgPng(): Promise<Buffer> {
  if (cachedFallbackPng) return cachedFallbackPng;
  try {
    const iconPath = path.join(process.cwd(), "public", "icon-512.png");
    const base = sharp({
      create: {
        width: OG_WIDTH,
        height: OG_HEIGHT,
        channels: 4,
        background: { r: 51, g: 65, b: 85, alpha: 1 },
      },
    });

    if (fs.existsSync(iconPath)) {
      const iconBuf = await sharp(iconPath).resize(180, 180).png().toBuffer();
      cachedFallbackPng = await base
        .composite([{ input: iconBuf, left: Math.floor((OG_WIDTH - 180) / 2), top: Math.floor((OG_HEIGHT - 180) / 2) }])
        .png()
        .toBuffer();
      return cachedFallbackPng;
    }

    cachedFallbackPng = await base.png().toBuffer();
    return cachedFallbackPng;
  } catch {
    cachedFallbackPng = await sharp({
      create: {
        width: OG_WIDTH,
        height: OG_HEIGHT,
        channels: 4,
        background: { r: 51, g: 65, b: 85, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    return cachedFallbackPng;
  }
}

/**
 * 使用 `satori` + `sharp` 渲染 1200×630 主题分享图 PNG。
 * 若本地无可用字体或渲染失败，安全回退至静态品牌 PNG，绝不 500。
 */
export async function renderTopicOgPng(card: OgTopicCardData): Promise<Buffer> {
  const font = loadLocalFont();
  if (!font) {
    return generateFallbackOgPng();
  }

  try {
    const safeTitle = truncateTitle(card.title, 44);
    const safeColor = /^#[0-9a-fA-F]{6}$/.test(card.categoryColor)
      ? card.categoryColor
      : "#334155";
    const siteInitial = [...card.siteName.trim()][0] || "O";

    const element = {
      type: "div",
      props: {
        style: {
          width: "100%",
          height: "100%",
          boxSizing: "border-box",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: "#f3f5f7",
          padding: "56px 64px",
          fontFamily: font.name,
        },
        children: [
          // 顶部：站标 + 分类徽章
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              },
              children: [
                {
                  type: "div",
                  props: {
                    style: { display: "flex", alignItems: "center", gap: "16px" },
                    children: [
                      {
                        type: "div",
                        props: {
                          style: {
                            width: "48px",
                            height: "48px",
                            borderRadius: "12px",
                            backgroundColor: "#334155",
                            color: "#ffffff",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: "24px",
                            fontWeight: 700,
                          },
                          children: siteInitial,
                        },
                      },
                      {
                        type: "div",
                        props: {
                          style: {
                            fontSize: "26px",
                            fontWeight: 600,
                            color: "#0f172a",
                          },
                          children: card.siteName,
                        },
                      },
                    ],
                  },
                },
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      alignItems: "center",
                      gap: "10px",
                      backgroundColor: "#ffffff",
                      border: "1px solid #d9e0e7",
                      borderRadius: "999px",
                      padding: "10px 20px",
                      fontSize: "22px",
                      color: "#334155",
                    },
                    children: [
                      {
                        type: "div",
                        props: {
                          style: {
                            width: "12px",
                            height: "12px",
                            borderRadius: "999px",
                            backgroundColor: safeColor,
                          },
                        },
                      },
                      card.categoryName,
                    ],
                  },
                },
              ],
            },
          },
          // 中部：最多两行标题
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                flexDirection: "column",
                backgroundColor: "#ffffff",
                border: "1px solid #d9e0e7",
                borderRadius: "20px",
                padding: "48px",
                flex: 1,
                marginTop: "32px",
                marginBottom: "32px",
                justifyContent: "center",
              },
              children: {
                type: "div",
                props: {
                  style: {
                    fontSize: "48px",
                    fontWeight: 700,
                    lineHeight: 1.35,
                    color: "#0f172a",
                    overflow: "hidden",
                  },
                  children: safeTitle,
                },
              },
            },
          },
          // 底部：作者 + 站点域名标识
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: "24px",
                color: "#475569",
              },
              children: [
                {
                  type: "span",
                  props: { children: `作者：${card.authorName}` },
                },
                {
                  type: "span",
                  props: { children: card.siteName },
                },
              ],
            },
          },
        ],
      },
    };

    const svg = await satori(element as unknown as Parameters<typeof satori>[0], {
      width: OG_WIDTH,
      height: OG_HEIGHT,
      fonts: [
        {
          name: font.name,
          data: font.data,
          weight: 400,
          style: "normal",
        },
      ],
    });

    return await sharp(Buffer.from(svg)).resize(OG_WIDTH, OG_HEIGHT).png().toBuffer();
  } catch (err) {
    logger.warn("seo.og_render_fallback", {
      errorName: err instanceof Error ? err.name : "Unknown",
    });
    return generateFallbackOgPng();
  }
}

/**
 * 实时核验主题公开可见性并渲染 1200×630 OG PNG；隐藏/不存在/非公开分类/私密站点返回 null（调用方返 404）。
 */
export async function loadAndRenderTopicOgPng(params: {
  pool: Pool;
  topicId: string;
  siteName: string;
  sitePublic: boolean;
}): Promise<Buffer | null> {
  if (!params.sitePublic) return null;
  if (!/^[1-9][0-9]*$/.test(params.topicId)) return null;

  const res = await params.pool.query<{
    title: string;
    cat_name: string;
    cat_color: string;
    au_display_name: string;
  }>(
    `SELECT
       t."title",
       c."name" AS cat_name,
       c."color" AS cat_color,
       u."display_name" AS au_display_name
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = t."author_id"
     WHERE t."id" = $1
       AND t."status" IN ('published', 'locked')
       AND c."status" = 'active'
     LIMIT 1`,
    [params.topicId],
  );

  const row = res.rows[0];
  if (!row) return null;

  return renderTopicOgPng({
    title: row.title,
    categoryName: row.cat_name,
    categoryColor: row.cat_color,
    authorName: row.au_display_name,
    siteName: params.siteName,
  });
}
