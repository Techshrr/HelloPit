import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "OpenForum v1.2",
  description: "OpenForum v1.2 工程基线初始化页面",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100">
        {children}
      </body>
    </html>
  );
}
