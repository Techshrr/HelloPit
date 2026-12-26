import { HomePageShell, type HomeSortOption } from "@/ui/layout/HomePageShell";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

function normalizeSort(raw: string | string[] | undefined): HomeSortOption["key"] {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (val === "latest" || val === "hot" || val === "featured") return val;
  return "active";
}

function normalizePage(raw: string | string[] | undefined): number {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const num = Number(val);
  if (!Number.isInteger(num) || num < 1) return 1;
  return num;
}

export default async function HomePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [brand, params] = await Promise.all([
    getPublicSiteBrand(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);

  const sort = normalizeSort(params.sort);
  const page = normalizePage(params.page);

  return (
    <HomePageShell
      brand={{
        name: brand.name,
        shortName: brand.shortName,
        description: brand.description,
        logoUrl: brand.logoUrl,
        darkLogoUrl: brand.darkLogoUrl,
        iconUrl: brand.iconUrl,
        brandVersion: brand.brandVersion,
        icp: brand.icp,
        policeRecord: brand.policeRecord,
      }}
      activeKey={sort === "latest" ? "latest" : "all"}
      sort={sort}
      page={page}
      totalPages={1}
      topics={[]}
    />
  );
}
