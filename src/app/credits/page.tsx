import fs from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import Link from "next/link";
import { AppFrame } from "@/ui/layout/AppFrame";
import { buttonClasses } from "@/ui/primitives/button-styles";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/ui/primitives/Table";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "开源组件与许可",
  description: "本站点使用的主要开源组件与图标许可证说明",
};

const CORE_CREDITS: ReadonlyArray<{
  name: string;
  license: string;
  purpose: string;
  url: string;
}> = [
  { name: "Next.js", license: "MIT", purpose: "全栈 Web 框架与服务端渲染", url: "https://nextjs.org" },
  { name: "React", license: "MIT", purpose: "界面组件运行时", url: "https://react.dev" },
  { name: "Tailwind CSS", license: "MIT", purpose: "原子化样式与设计令牌", url: "https://tailwindcss.com" },
  { name: "Lucide Icons", license: "ISC (部分源自 Feather, MIT)", purpose: "统一线性界面图标子集", url: "https://lucide.dev" },
  { name: "Drizzle ORM", license: "Apache-2.0", purpose: "PostgreSQL 类型安全数据访问", url: "https://orm.drizzle.team" },
  { name: "Zod", license: "MIT", purpose: "契约校验与运行时类型推导", url: "https://zod.dev" },
  { name: "markdown-it", license: "MIT", purpose: "Markdown 语法解析", url: "https://github.com/markdown-it/markdown-it" },
  { name: "sanitize-html", license: "MIT", purpose: "HTML 白名单安全消毒", url: "https://github.com/apostrophecms/sanitize-html" },
  { name: "Shiki", license: "MIT", purpose: "代码块语法高亮", url: "https://shiki.style" },
  { name: "Nodemailer", license: "MIT-0", purpose: "SMTP 邮件投递", url: "https://nodemailer.com" },
];

function readLucideLicense(): string {
  try {
    return fs.readFileSync(
      path.join(process.cwd(), "public", "LUCIDE-LICENSE.txt"),
      "utf8",
    );
  } catch {
    return "未能读取 LUCIDE-LICENSE.txt，请在仓库 public/LUCIDE-LICENSE.txt 查看完整许可证。";
  }
}

export default async function CreditsPage() {
  const brand = await getPublicSiteBrand();
  const lucideLicense = readLucideLicense();

  return (
    <AppFrame
      brand={{
        name: brand.name,
        shortName: brand.shortName,
        logoUrl: brand.logoUrl,
        darkLogoUrl: brand.darkLogoUrl,
        iconUrl: brand.iconUrl,
        brandVersion: brand.brandVersion,
        icp: brand.icp,
        policeRecord: brand.policeRecord,
      }}
      activePath="/credits"
    >
      <main id="main-content" className="of-container py-6">
        <div className="mx-auto max-w-[820px] space-y-5">
          <div className="of-panel p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
              <div>
                <h1 className="m-0 text-[24px] font-semibold leading-8 text-[var(--text)]">
                  开源组件与图标许可
                </h1>
                <p className="mt-1 mb-0 text-[14px] text-[var(--muted)]">
                  {brand.name} 基于以下开源软件与图标集构建，特此致谢并保留相应版权声明。
                </p>
              </div>
              <Link
                href="/"
                className={buttonClasses({ variant: "secondary", size: "sm" })}
              >
                返回首页
              </Link>
            </div>

            <div className="mt-5">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>组件</TableHead>
                    <TableHead>许可证</TableHead>
                    <TableHead>用途</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {CORE_CREDITS.map((item) => (
                    <TableRow key={item.name}>
                      <TableCell className="font-medium">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[var(--link)] hover:underline"
                        >
                          {item.name}
                        </a>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-[var(--muted)]">
                        {item.license}
                      </TableCell>
                      <TableCell>{item.purpose}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>

          <section className="of-panel p-6" aria-labelledby="lucide-license-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="lucide-license-heading"
                className="m-0 text-[18px] font-semibold text-[var(--text)]"
              >
                Lucide Icons 许可证（ISC / Feather MIT）
              </h2>
              <a
                href="/LUCIDE-LICENSE.txt"
                className="text-[13px] text-[var(--link)] hover:underline"
              >
                下载原文
              </a>
            </div>
            <pre className="mt-4 mb-0 max-h-[420px] rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-4 font-mono text-[13px] leading-5 text-[var(--text)] whitespace-pre-wrap">
              {lucideLicense}
            </pre>
          </section>
        </div>
      </main>
    </AppFrame>
  );
}
