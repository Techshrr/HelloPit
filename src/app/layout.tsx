import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { APPEARANCE_INIT_SCRIPT } from "@/ui/appearance/preferences";
import { AppearanceProvider } from "@/ui/layout/AppearanceProvider";
import { ToastProvider } from "@/ui/primitives/Toast";
import { getPublicSiteBrand, withAssetVersion } from "@/ui/site-brand-data";
import "./globals.css";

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
      icon: [
        { url: withAssetVersion("/favicon.svg", v), type: "image/svg+xml" },
        { url: withAssetVersion("/icon-32.png", v), sizes: "32x32", type: "image/png" },
        { url: withAssetVersion("/icon-16.png", v), sizes: "16x16", type: "image/png" },
        { url: withAssetVersion("/favicon.ico", v), sizes: "any" },
      ],
      apple: [
        { url: withAssetVersion("/icon-180.png", v), sizes: "180x180", type: "image/png" },
      ],
    },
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
  const requestHeaders = await headers();
  const nonce = requestHeaders.get("x-nonce") ?? undefined;

  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: APPEARANCE_INIT_SCRIPT }}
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
