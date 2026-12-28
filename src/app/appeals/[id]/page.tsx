import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { isAppError } from "@/lib/http/errors";
import { getMyAppealById } from "@/modules/moderation";
import { AppFrame } from "@/ui/layout/AppFrame";
import { Badge } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "申诉详情" };

export default async function AppealDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);
  if (!auth) {
    redirect(`/login?returnTo=/appeals/${encodeURIComponent(id)}`);
  }

  let appeal;
  try {
    appeal = await getMyAppealById({
      actor: {
        id: auth.user.id,
        role: auth.user.role,
        status: auth.user.status,
      },
      appealId: id,
    });
  } catch (err) {
    if (isAppError(err) && err.code === "NOT_FOUND") {
      notFound();
    }
    throw err;
  }

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/appeals">
      <main id="main-content" className="mx-auto w-full max-w-[780px] px-4 py-8 md:px-6 space-y-5">
        <Link href="/appeals" className="text-[13px] text-[var(--link)] hover:underline">
          ← 返回我的申诉
        </Link>

        <section className="of-panel p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-[20px] font-semibold text-[var(--text)]">
              申诉 #{appeal.id}
            </h1>
            <Badge
              tone={
                appeal.result === "overturn"
                  ? "good"
                  : appeal.result === "uphold"
                    ? "warn"
                    : "neutral"
              }
            >
              {appeal.result === "overturn"
                ? "已改判"
                : appeal.result === "uphold"
                  ? "维持原判"
                  : "复核中"}
            </Badge>
          </div>

          <div className="text-[13px] text-[var(--muted)] space-y-1">
            <p>关联案件：#{appeal.caseId}（{appeal.caseKind}）</p>
            <p>原裁决：{appeal.caseDecision ?? "—"}</p>
            {appeal.caseReason ? <p>原说明：{appeal.caseReason}</p> : null}
            <p>提交时间：{appeal.createdAt.slice(0, 19).replace("T", " ")}</p>
          </div>

          <div className="border-t border-[var(--border)] pt-4 space-y-1">
            <h2 className="text-[14px] font-medium text-[var(--text)]">申诉陈述</h2>
            <p className="text-[14px] leading-6 text-[var(--text)] whitespace-pre-wrap">
              {appeal.statement}
            </p>
          </div>
        </section>
      </main>
    </AppFrame>
  );
}
