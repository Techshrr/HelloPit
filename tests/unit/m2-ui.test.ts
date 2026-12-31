import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  APPEARANCE_INIT_SCRIPT,
  APPEARANCE_STORAGE_KEY,
  DEFAULT_APPEARANCE,
  parseAppearance,
  readAppearanceFromStorage,
  resolveEffectiveTheme,
  serializeAppearance,
  writeAppearanceToStorage,
  type StorageLike,
} from "@/ui/appearance/preferences";
import { SiteBrand } from "@/ui/brand/SiteBrand";
import {
  DEFAULT_FORUM_CATEGORIES,
  ForumShell,
  PLUGIN_SLOT_NAMES,
  PluginSlot,
  SlotErrorBoundary,
  getSortedSlotEntries,
  type PluginSlotRegistry,
} from "@/ui/layout";
import {
  Badge,
  Button,
  DualPagination,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LevelBadge,
  RoleTag,
  buildPageHref,
} from "@/ui/primitives";
import { buildBrandViewModel, withAssetVersion } from "@/ui/site-brand-data";
import { loadDefaultSettings, projectPublicSiteConfig } from "@/modules/site";
import { GET as getManifest } from "@/app/site.webmanifest/route";

describe("M2-01/M2-02 外观偏好白名单解析与容错", () => {
  it("合法偏好应原样保留", () => {
    const raw = JSON.stringify({
      theme: "dark",
      accent: "emerald",
      fontSize: "lg",
      width: "wide",
    });
    expect(parseAppearance(raw)).toEqual({
      theme: "dark",
      accent: "emerald",
      fontSize: "lg",
      width: "wide",
    });
  });

  it("损坏 JSON、越界枚举、多余键与原型污染应回退默认值", () => {
    expect(parseAppearance("{not-valid-json")).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance("[]")).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance(123)).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance("x".repeat(2048))).toEqual(DEFAULT_APPEARANCE);

    const poisoned = JSON.parse(
      '{"theme":"neon","accent":"indigo","fontSize":"huge","width":"compact","__proto__":{"polluted":true}}',
    ) as unknown;
    expect(parseAppearance(poisoned)).toEqual({
      theme: "system",
      accent: "indigo",
      fontSize: "md",
      width: "compact",
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    expect(
      serializeAppearance({
        theme: "light",
        accent: "amber",
        fontSize: "sm",
        width: "default",
      }),
    ).toBe('{"theme":"light","accent":"amber","fontSize":"sm","width":"default"}');
  });

  it("system 主题跟随系统 prefers-color-scheme", () => {
    expect(resolveEffectiveTheme("system", true)).toBe("dark");
    expect(resolveEffectiveTheme("system", false)).toBe("light");
    expect(resolveEffectiveTheme("light", true)).toBe("light");
    expect(resolveEffectiveTheme("dark", false)).toBe("dark");
  });

  it("localStorage 不可用或抛错时静默回退默认且不抛异常", () => {
    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(readAppearanceFromStorage(null)).toEqual(DEFAULT_APPEARANCE);
    expect(readAppearanceFromStorage(throwingStorage)).toEqual(DEFAULT_APPEARANCE);
    expect(writeAppearanceToStorage(DEFAULT_APPEARANCE, null)).toBe(false);
    expect(writeAppearanceToStorage(DEFAULT_APPEARANCE, throwingStorage)).toBe(false);

    const memory = new Map<string, string>();
    const okStorage: StorageLike = {
      getItem: (k) => memory.get(k) ?? null,
      setItem: (k, v) => {
        memory.set(k, v);
      },
    };
    expect(
      writeAppearanceToStorage(
        { theme: "dark", accent: "slate", fontSize: "md", width: "compact" },
        okStorage,
      ),
    ).toBe(true);
    expect(memory.has(APPEARANCE_STORAGE_KEY)).toBe(true);
    expect(readAppearanceFromStorage(okStorage)).toEqual({
      theme: "dark",
      accent: "slate",
      fontSize: "md",
      width: "compact",
    });
  });

  it("首屏防白屏内联脚本包含存储键、白名单校验、matchMedia 与异常保护", () => {
    expect(APPEARANCE_INIT_SCRIPT).toContain(APPEARANCE_STORAGE_KEY);
    expect(APPEARANCE_INIT_SCRIPT).toContain("prefers-color-scheme: dark");
    expect(APPEARANCE_INIT_SCRIPT).toContain("try{");
    expect(APPEARANCE_INIT_SCRIPT).toContain("catch(_){}");
    expect(APPEARANCE_INIT_SCRIPT).toContain("hasOwnProperty");
    expect(APPEARANCE_INIT_SCRIPT).toContain("slate");
    expect(APPEARANCE_INIT_SCRIPT).toContain("indigo");
    expect(APPEARANCE_INIT_SCRIPT).toContain("emerald");
    expect(APPEARANCE_INIT_SCRIPT).toContain("amber");
  });
});

describe("M2-02 PluginSlot 静态白名单、空槽零 DOM 与异常隔离", () => {
  it("暴露规定的 5 个静态槽位", () => {
    expect(PLUGIN_SLOT_NAMES).toEqual([
      "header.after",
      "home.sidebar",
      "topic.afterBody",
      "editor.beforeSubmit",
      "footer.before",
    ]);
  });

  it("空槽严格输出空字符串（零 DOM 节点）", () => {
    for (const slot of PLUGIN_SLOT_NAMES) {
      const html = renderToStaticMarkup(React.createElement(PluginSlot, { name: slot }));
      expect(html).toBe("");
    }
  });

  it("按优先级再按唯一 ID 排序渲染注册项", () => {
    const registry: PluginSlotRegistry = {
      "home.sidebar": [
        { id: "zeta", priority: 20, render: () => React.createElement("span", null, "Z") },
        { id: "beta", priority: 10, render: () => React.createElement("span", null, "B") },
        { id: "alpha", priority: 10, render: () => React.createElement("span", null, "A") },
      ],
    };
    expect(getSortedSlotEntries("home.sidebar", registry).map((e) => e.id)).toEqual([
      "alpha",
      "beta",
      "zeta",
    ]);
    const html = renderToStaticMarkup(
      React.createElement(PluginSlot, { name: "home.sidebar", registry }),
    );
    expect(html).toBe("<span>A</span><span>B</span><span>Z</span>");
  });

  it("SlotErrorBoundary 捕获异常后隔离为 null 且触发回调", () => {
    const onError = vi.fn();
    const boundary = new SlotErrorBoundary({
      slotName: "topic.afterBody",
      entryId: "broken-widget",
      onError,
      children: React.createElement("div", null, "normal"),
    });
    expect(renderToStaticMarkup(boundary.render() as React.ReactElement)).toBe(
      "<div>normal</div>",
    );

    boundary.state = SlotErrorBoundary.getDerivedStateFromError();
    const err = new Error("boom");
    boundary.componentDidCatch(err);
    expect(onError).toHaveBeenCalledWith(err, {
      slotName: "topic.afterBody",
      entryId: "broken-widget",
    });
    expect(boundary.render()).toBeNull();
  });
});

describe("M2-01 SiteBrand 长站名、无图标回退、深色回退与版本参数", () => {
  it("40 字超长站名使用实时文字排字与安全换行，保留完整无障碍名称", () => {
    const longName = "山野同行户外徒步骑行摄影读书与生活经验交流互助长期社区讨论与问答平台甲乙丙丁戊己";
    expect(longName.length).toBe(40);
    const html = renderToStaticMarkup(
      React.createElement(SiteBrand, { name: longName }),
    );
    expect(html).toContain(longName);
    expect(html).toContain("overflow-wrap:anywhere");
    expect(html).toContain('data-brand-mark="default"');
    expect(html).toContain(`aria-label="${longName} 首页"`);
    expect(html).not.toContain("<img");
  });

  it("无图标且指定 logoUrl 时深色模式优先文字排字而非浅底标志", () => {
    const darkHtml = renderToStaticMarkup(
      React.createElement(SiteBrand, {
        name: "山野同行",
        logoUrl: "/api/uploads/10",
        darkLogoUrl: null,
        brandVersion: 3,
        effectiveTheme: "dark",
      }),
    );
    expect(darkHtml).not.toContain("/api/uploads/10");
    expect(darkHtml).toContain('data-brand-text-mode="true"');
    expect(darkHtml).toContain("山野同行");

    const lightHtml = renderToStaticMarkup(
      React.createElement(SiteBrand, {
        name: "山野同行",
        logoUrl: "/api/uploads/10",
        darkLogoUrl: null,
        brandVersion: 3,
        effectiveTheme: "light",
      }),
    );
    expect(lightHtml).toContain("/api/uploads/10?v=3");
  });

  it("buildBrandViewModel 对自定义品牌图使用 /api/uploads/{id}?v=N 契约路径", () => {
    const defaults = loadDefaultSettings();
    const config = projectPublicSiteConfig(
      {
        ...defaults,
        brand: {
          ...defaults.brand,
          logoId: "101",
          darkLogoId: "102",
          iconId: "103",
        },
      },
      4,
    );
    const vm = buildBrandViewModel(config);
    expect(vm.logoUrl).toBe("/api/uploads/101?v=4");
    expect(vm.darkLogoUrl).toBe("/api/uploads/102?v=4");
    expect(vm.iconUrl).toBe("/api/uploads/103?v=4");
  });

  it("iconUrl 自动附带版本号查询参数", () => {
    const html = renderToStaticMarkup(
      React.createElement(SiteBrand, {
        name: "山野同行",
        iconUrl: "/favicon.svg",
        brandVersion: 7,
      }),
    );
    expect(html).toContain("/favicon.svg?v=7");
    expect(withAssetVersion("/icon-192.png", 5)).toBe("/icon-192.png?v=5");
    expect(withAssetVersion("/icon-192.png?foo=1", 5)).toBe("/icon-192.png?foo=1&v=5");
  });

  it("省略 effectiveTheme 且双横标同时配置时输出 eager 的浅/深 CSS 瞬切节点", () => {
    const html = renderToStaticMarkup(
      React.createElement(SiteBrand, {
        name: "山野同行",
        logoUrl: "/api/uploads/10",
        darkLogoUrl: "/api/uploads/11",
        brandVersion: 8,
      }),
    );
    const lightImg = html.match(/<img[^>]*data-brand-logo="light"[^>]*>/);
    const darkImg = html.match(/<img[^>]*data-brand-logo="dark"[^>]*>/);
    expect(lightImg).not.toBeNull();
    expect(darkImg).not.toBeNull();
    expect(lightImg![0]).toContain('src="/api/uploads/10?v=8"');
    expect(lightImg![0]).toContain('loading="eager"');
    expect(lightImg![0]).toContain("[html[data-theme=dark]_&amp;]:hidden");
    expect(darkImg![0]).toContain('src="/api/uploads/11?v=8"');
    expect(darkImg![0]).toContain('loading="eager"');
    expect(darkImg![0]).toMatch(/class="(?:[^"]*\s)?hidden(?:\s[^"]*)?"/);
    expect(darkImg![0]).toContain("[html[data-theme=dark]_&amp;]:block");
  });

  it("省略 effectiveTheme 且仅配置 darkLogoUrl 时浅色模式渲染 fallback 与深色横标", () => {
    const html = renderToStaticMarkup(
      React.createElement(SiteBrand, {
        name: "山野同行",
        logoUrl: null,
        darkLogoUrl: "/api/uploads/12",
        brandVersion: 9,
      }),
    );
    expect(html).toContain('data-brand-light-fallback="true"');
    expect(html).toContain("[html[data-theme=dark]_&amp;]:hidden");
    expect(html).toContain('data-brand-logo="dark"');
    expect(html).toContain('src="/api/uploads/12?v=9"');
    expect(html).toContain('loading="eager"');
    expect(html).not.toContain('data-brand-logo="light"');
    expect(html).not.toContain('data-brand-dark-fallback="true"');
  });
});

describe("M2-01/M2-02 RoleTag 楼主与版主无障碍与双身份分离", () => {
  it("楼主签使用浅蓝语义变量并含无障碍说明", () => {
    const html = renderToStaticMarkup(React.createElement(RoleTag, { isOp: true }));
    expect(html).toContain('data-role-tag="op"');
    expect(html).toContain("楼主");
    expect(html).toContain("楼主：本主题发布者");
    expect(html).toContain("var(--op-bg)");
    expect(html).toContain("var(--op-text)");
    expect(html).not.toContain("版主");
  });

  it("版主签包含绿盾图标与无障碍说明", () => {
    const html = renderToStaticMarkup(
      React.createElement(RoleTag, { isMod: true, modScopeLabel: "问答求助" }),
    );
    expect(html).toContain('data-role-tag="mod"');
    expect(html).toContain("问答求助版主");
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("<svg");
    expect(html).toContain("var(--mod-bg)");
    expect(html).toContain("var(--mod-text)");
    expect(html).not.toContain("楼主");
  });

  it("双身份同时呈现两枚独立标签且不合并", () => {
    const html = renderToStaticMarkup(
      React.createElement(RoleTag, {
        isOp: true,
        isMod: true,
        modScopeLabel: "综合讨论",
        interactive: true,
        onRoleClick: () => {},
      }),
    );
    expect(html).toContain('role="group"');
    expect(html).toContain('data-role-dual="true"');
    expect(html).toContain('data-role-tag="op"');
    expect(html).toContain('data-role-tag="mod"');
    expect(html).toContain("min-h-[44px]");
  });

  it("无身份时不渲染任何 DOM", () => {
    expect(renderToStaticMarkup(React.createElement(RoleTag, {}))).toBe("");
  });
});

describe("M2 基础组件与静态资源、Manifest 契约", () => {
  it("Button / Badge / LevelBadge / Field / EmptyState / ErrorState / DualPagination 可正常 SSR", () => {
    const btnHtml = renderToStaticMarkup(
      React.createElement(Button, { variant: "primary", loading: true, loadingLabel: "提交中" }, "提交"),
    );
    expect(btnHtml).toContain('aria-busy="true"');
    expect(btnHtml).toContain("提交中");
    expect(btnHtml).toContain("disabled");

    expect(renderToStaticMarkup(React.createElement(LevelBadge, { level: 3, label: "热心成员" }))).toContain(
      "Lv.3",
    );
    expect(renderToStaticMarkup(React.createElement(Badge, { tone: "good" }, "已通过"))).toContain(
      "已通过",
    );

    const fieldHtml = renderToStaticMarkup(
      Field({
        id: "title",
        label: "标题",
        error: "标题至少 4 个字符",
        required: true,
        children: (props) => React.createElement(Input, props),
      }),
    );
    expect(fieldHtml).toContain('aria-invalid="true"');
    expect(fieldHtml).toContain('aria-describedby="title-error"');
    expect(fieldHtml).toContain('role="alert"');

    expect(renderToStaticMarkup(React.createElement(EmptyState, { title: "暂无主题" }))).toContain(
      "暂无主题",
    );
    expect(
      renderToStaticMarkup(
        React.createElement(ErrorState, { title: "加载失败", reason: "请稍后重试", requestId: "req-1" }),
      ),
    ).toContain("req-1");

    expect(buildPageHref("/", 3, { sort: "hot", q: "骑行" })).toBe("/?sort=hot&q=%E9%AA%91%E8%A1%8C&page=3");
    const bottomHtml = renderToStaticMarkup(
      React.createElement(DualPagination, {
        page: 2,
        totalPages: 5,
        basePath: "/",
        query: { sort: "latest" },
        variant: "bottom",
      }),
    );
    expect(bottomHtml).toContain('aria-current="page"');
    expect(bottomHtml).toContain('name="sort"');
    expect(bottomHtml).toContain('name="page"');
  });

  it("public 目录包含完整图标与 Lucide 许可证文件", () => {
    const required = [
      "favicon.svg",
      "favicon.ico",
      "icon-16.png",
      "icon-32.png",
      "icon-48.png",
      "icon-180.png",
      "icon-192.png",
      "icon-512.png",
      "LUCIDE-LICENSE.txt",
    ];
    for (const file of required) {
      const target = path.join(process.cwd(), "public", file);
      expect(fs.existsSync(target), `缺失 public/${file}`).toBe(true);
      expect(fs.statSync(target).size).toBeGreaterThan(0);
    }
  });

  it("ForumShell 手机抽屉列出成长/签到/任务/榜单/抽奖/我的奖品与显示偏好入口", () => {
    function DrawerHarness() {
      return ForumShell({
        categories: DEFAULT_FORUM_CATEGORIES,
        mobileDrawerOpen: true,
        features: {
          growth: true,
          checkin: true,
          tasks: true,
          rankings: true,
          giveaways: true,
        },
        children: React.createElement("div", null, "main"),
      });
    }
    const html = renderToStaticMarkup(React.createElement(DrawerHarness));
    for (const href of [
      "/growth",
      "/check-in",
      "/tasks",
      "/rankings",
      "/giveaways",
      "/me/giveaways",
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).not.toContain("/checkins");
    expect(html).toContain("显示偏好");
  });

  it("/site.webmanifest 动态返回 JSON，图标标 purpose: any 且禁标 maskable", async () => {
    const prevDb = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const res = await getManifest();
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/manifest+json");
      const raw = await res.text();
      expect(raw).not.toContain("maskable");
      const json = JSON.parse(raw) as {
        name: string;
        short_name: string;
        icons: Array<{ src: string; sizes: string; purpose: string }>;
      };
      expect(json.name.length).toBeGreaterThan(0);
      expect(json.short_name.length).toBeGreaterThan(0);
      expect(json.icons.length).toBe(2);
      for (const icon of json.icons) {
        expect(icon.purpose).toBe("any");
        expect(icon.src).toMatch(/\?v=\d+$/);
      }
    } finally {
      if (prevDb !== undefined) {
        process.env.DATABASE_URL = prevDb;
      }
    }
  });
});
