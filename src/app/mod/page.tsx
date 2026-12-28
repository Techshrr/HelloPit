import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { isAppError } from "@/lib/http/errors";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { getModeratorWorkbench } from "@/modules/moderators";
import { AppFrame } from "@/ui/layout/AppFrame";
import { EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { ModWorkbenchClient } from "@/ui/moderation";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "版主工作台" };

export default async function ModWorkbenchPage() {
  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);
  if (!auth) {
    redirect("/login?returnTo=/mod");
  }

  let initial = null;
  let deniedMessage: string | null = null;
  try {
    initial = await getModeratorWorkbench({
      actor: {
        id: auth.user.id,
        role: auth.user.role,
        status: auth.user.status,
        mfaEnabled: auth.user.mfaEnabled,
        recentlyElevated: auth.recentlyElevated,
      },
      tab: "pending",
    });
  } catch (err) {
    if (isAppError(err)) {
      deniedMessage = err.message;
    } else {
      throw err;
    }
  }

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/mod">
      <main id="main-content" className="mx-auto w-full max-w-[1160px] px-4 py-6 md:px-6">
        {initial ? (
          <ModWorkbenchClient initial={initial} />
        ) : (
          <div className="of-panel p-8 space-y-4">
            <EmptyState
              title="无法进入版主工作台"
              description={deniedMessage ?? "当前账号无有效版主辖区，或尚未完成二步验证。"}
            />
            <div className="flex flex-wrap justify-center gap-3 text-[14px]">
              <Link href="/settings/moderation" className="text-[var(--link)] hover:underline">
                查看我的任命与邀请
              </Link>
              <Link href="/settings/security" className="text-[var(--link)] hover:underline">
                前往开启二步验证
              </Link>
            </div>
          </div>
        )}
      </main>
    </AppFrame>
  );
}
