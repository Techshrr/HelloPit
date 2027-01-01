import type { Metadata } from "next";
import { getPublicSiteBrand, withAssetVersion } from "@/ui/site-brand-data";

export const metadata: Metadata = {
  title: "外链安全提示",
  robots: {
    index: false,
    follow: false,
    nocache: true,
    noarchive: true,
  },
  // 同源确认表单 /continue 需要真实 Origin（/continue 303 响应仍保持 no-referrer，跨站绝不带来源）
  referrer: "same-origin",
};

/**
 * 独立外链跳转布局（docs/19）：
 * - 无社区侧栏、无广告、无第三方统计、无远端图像、无站外 DNS 预取
 * - 正文单栏最大 560px，距顶 12vh 上限 120px
 */
export default async function ExitLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const brand = await getPublicSiteBrand();
  const iconSrc = withAssetVersion(
    brand.iconUrl?.trim() || "/favicon.svg",
    brand.brandVersion,
  );

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-[var(--bg)] text-[var(--text)]">
      <div
        className="mx-auto flex w-full max-w-[560px] flex-col items-stretch px-4 pb-12"
        style={{ paddingTop: "min(12vh, 120px)" }}
      >
        <header className="mb-4 flex items-center gap-2.5 px-1">
          {/* eslint-disable-next-line @next/next/no-img-element -- 独立外链轻页显式使用原生 img 避免重运行时依赖 */}
          <img
            src={iconSrc}
            alt=""
            width={24}
            height={24}
            className="h-6 w-6 shrink-0"
          />
          <span className="truncate text-[15px] font-semibold text-[var(--text)]">
            {brand.name}
          </span>
        </header>
        <main id="main-content" className="w-full min-w-0">
          {children}
        </main>
      </div>
    </div>
  );
}
