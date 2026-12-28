import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { isLegalLocale, isLegalSlug, type LegalLocale } from "@/modules/legal/templates";
import { getPublicLegalDocument } from "@/modules/privacy";
import { AppFrame } from "@/ui/layout/AppFrame";
import { LegalDocumentView } from "@/ui/legal";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const labels: Record<string, string> = {
    terms: "服务条款",
    privacy: "隐私政策",
    guidelines: "社区准则",
    cookies: "Cookie 与存储说明",
    dmca: "版权申诉",
    disclaimer: "免责声明",
    about: "关于本站",
  };
  return { title: labels[slug] ?? "法律文档" };
}

export default async function LegalSlugPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ locale?: string; revision?: string }>;
}) {
  const [{ slug }, query, auth, brand] = await Promise.all([
    params,
    searchParams,
    getServerSession(),
    getPublicSiteBrand(),
  ]);

  if (!isLegalSlug(slug)) {
    notFound();
  }

  const locale: LegalLocale = query.locale && isLegalLocale(query.locale) ? query.locale : "zh-CN";
  const revisionNum = query.revision ? Number.parseInt(query.revision, 10) : undefined;
  const validRevision = revisionNum && Number.isInteger(revisionNum) && revisionNum >= 1 ? revisionNum : undefined;

  const { document: doc, revisions } = await getPublicLegalDocument({
    slug,
    locale,
    revision: validRevision,
  });

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath={`/legal/${slug}`}>
      <main id="main-content">
        <LegalDocumentView
          document={doc}
          revisions={revisions}
          basePath={`/legal/${slug}`}
          currentLocale={locale}
        />
      </main>
    </AppFrame>
  );
}
