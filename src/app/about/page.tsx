import type { Metadata } from "next";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { isLegalLocale, type LegalLocale } from "@/modules/legal/templates";
import { getPublicLegalDocument } from "@/modules/privacy";
import { AppFrame } from "@/ui/layout/AppFrame";
import { LegalDocumentView } from "@/ui/legal";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "关于本站" };

export default async function AboutPage({
  searchParams,
}: {
  searchParams: Promise<{ locale?: string; revision?: string }>;
}) {
  const [query, auth, brand] = await Promise.all([
    searchParams,
    getServerSession(),
    getPublicSiteBrand(),
  ]);

  const locale: LegalLocale = query.locale && isLegalLocale(query.locale) ? query.locale : "zh-CN";
  const revisionNum = query.revision ? Number.parseInt(query.revision, 10) : undefined;
  const validRevision = revisionNum && Number.isInteger(revisionNum) && revisionNum >= 1 ? revisionNum : undefined;

  const { document: doc, revisions } = await getPublicLegalDocument({
    slug: "about",
    locale,
    revision: validRevision,
  });

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/about">
      <main id="main-content">
        <LegalDocumentView
          document={doc}
          revisions={revisions}
          basePath="/about"
          currentLocale={locale}
        />
      </main>
    </AppFrame>
  );
}
