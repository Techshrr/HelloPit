import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { APPEARANCE_STORAGE_KEY } from "@/ui/appearance/preferences";
import { AppearanceProvider } from "@/ui/layout/AppearanceProvider";
import { ToastProvider } from "@/ui/primitives/Toast";
import { getPublicSiteBrand, withAssetVersion } from "@/ui/site-brand-data";
import "./globals.css";

function buildAppearanceInitScript(defaults: {
  theme: string;
  accent: string;
  fontSize: string;
  width: string;
}): string {
  const safeTheme = ["system", "light", "dark"].includes(defaults.theme) ? defaults.theme : "system";
  const safeAccent = ["slate", "indigo", "emerald", "amber"].includes(defaults.accent) ? defaults.accent : "slate";
  const safeFont = ["sm", "md", "lg"].includes(defaults.fontSize) ? defaults.fontSize : "md";
  const safeWidth = ["compact", "default", "wide"].includes(defaults.width) ? defaults.width : "default";
  return `(function(){try{var d=document.documentElement;var t={system:1,light:1,dark:1};var a={slate:1,indigo:1,emerald:1,amber:1};var f={sm:1,md:1,lg:1};var w={compact:1,default:1,wide:1};var p={theme:${JSON.stringify(safeTheme)},accent:${JSON.stringify(safeAccent)},fontSize:${JSON.stringify(safeFont)},width:${JSON.stringify(safeWidth)}};try{var raw=window.localStorage&&window.localStorage.getItem(${JSON.stringify(APPEARANCE_STORAGE_KEY)});if(raw&&raw.length<=1024){var o=JSON.parse(raw);if(o&&typeof o==="object"&&!Array.isArray(o)){if(Object.prototype.hasOwnProperty.call(o,"theme")&&t[o.theme])p.theme=o.theme;if(Object.prototype.hasOwnProperty.call(o,"accent")&&a[o.accent])p.accent=o.accent;if(Object.prototype.hasOwnProperty.call(o,"fontSize")&&f[o.fontSize])p.fontSize=o.fontSize;if(Object.prototype.hasOwnProperty.call(o,"width")&&w[o.width])p.width=o.width;}}}catch(_){}var dark=false;try{dark=window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches;}catch(_){}var eff=p.theme==="dark"?"dark":p.theme==="light"?"light":(dark?"dark":"light");d.dataset.theme=eff;d.dataset.themePref=p.theme;d.dataset.accent=p.accent;d.dataset.fontSize=p.fontSize;d.dataset.width=p.width;}catch(_){}})();`;
}

export async function generateMetadata(): Promise<Metadata> {
  const brand = await getPublicSiteBrand();
  const v = brand.brandVersion;
  let metadataBase: URL | undefined;
  try {
    const rawOrigin = process.env.APP_URL?.trim() || "http://127.0.0.1:3000";
    metadataBase = new URL(rawOrigin);
  } catch {
    metadataBase = undefined;
  }

  const customIconUrl = brand.config.brand.iconId
    ? withAssetVersion(`/api/uploads/${encodeURIComponent(brand.config.brand.iconId)}`, v)
    : null;
  const ogImageUrl = brand.config.brand.ogId
    ? withAssetVersion(`/api/uploads/${encodeURIComponent(brand.config.brand.ogId)}`, v)
    : null;

  return {
    metadataBase,
    title: {
      default: brand.name,
      template: `%s · ${brand.name}`,
    },
    description: brand.description,
    applicationName: brand.name,
    manifest: "/site.webmanifest",
    icons: {
      icon: customIconUrl
        ? [{ url: customIconUrl }]
        : [
            { url: withAssetVersion("/favicon.svg", v), type: "image/svg+xml" },
            { url: withAssetVersion("/icon-32.png", v), sizes: "32x32", type: "image/png" },
            { url: withAssetVersion("/icon-16.png", v), sizes: "16x16", type: "image/png" },
            { url: withAssetVersion("/favicon.ico", v), sizes: "any" },
          ],
      apple: customIconUrl
        ? [{ url: customIconUrl }]
        : [{ url: withAssetVersion("/icon-180.png", v), sizes: "180x180", type: "image/png" }],
    },
    ...(ogImageUrl ? { openGraph: { images: [ogImageUrl] } } : {}),
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#334155" },
    { media: "(prefers-color-scheme: dark)", color: "#10161d" },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [requestHeaders, brand] = await Promise.all([headers(), getPublicSiteBrand()]);
  const nonce = requestHeaders.get("x-nonce") ?? undefined;
  const initScript = buildAppearanceInitScript({
    theme: brand.config.brand.theme,
    accent: brand.config.brand.accent,
    fontSize: brand.config.brand.fontSize,
    width: brand.config.brand.width,
  });

  return (
    <html lang={brand.locale || "zh-CN"} suppressHydrationWarning>
      <head>
        {/* eslint-disable-next-line @next/next/no-css-tags */}
        <link rel="stylesheet" href="/vendor/katex/katex.min.css" />
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: initScript }}
        />
      </head>
      <body className="antialiased">
        <AppearanceProvider>
          <ToastProvider>{children}</ToastProvider>
        </AppearanceProvider>
      </body>
    </html>
  );
}
