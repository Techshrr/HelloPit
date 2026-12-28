import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { listMyModerationAppointments } from "@/modules/moderators";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { ModerationSettingsClient } from "@/ui/moderation";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "版主任命与辖区" };

export default async function ModerationSettingsPage() {
  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);
  if (!auth) {
    redirect("/login?returnTo=/settings/moderation");
  }
  const data = await listMyModerationAppointments(auth.user.id);

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/settings/moderation">
      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-4 py-8 md:px-6">
        <div className="flex flex-col gap-6 md:flex-row">
          <nav aria-label="设置菜单" className="flex flex-wrap gap-1 md:w-52 md:flex-col md:gap-1">
            <Link href="/settings/profile" className="rounded-[var(--radius-control)] px-3 py-2 text-[14px] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]">
              个人资料
            </Link>
            <Link href="/settings/security" className="rounded-[var(--radius-control)] px-3 py-2 text-[14px] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]">
              账号安全
            </Link>
            <Link href="/settings/notifications" className="rounded-[var(--radius-control)] px-3 py-2 text-[14px] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]">
              邮件与通知
            </Link>
            <Link href="/settings/privacy" className="rounded-[var(--radius-control)] px-3 py-2 text-[14px] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]">
              隐私与数据
            </Link>
            <Link href="/settings/invites" className="rounded-[var(--radius-control)] px-3 py-2 text-[14px] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]">
              我的邀请码
            </Link>
            <Link href="/settings/moderation" aria-current="page" className="rounded-[var(--radius-control)] bg-[var(--accent-soft)] px-3 py-2 text-[14px] font-medium text-[var(--accent-text)]">
              版主辖区
            </Link>
          </nav>
          <div className="min-w-0 flex-1">
            <ModerationSettingsClient
              initialMfaEnabled={data.mfaEnabled}
              initialItems={data.items}
            />
          </div>
        </div>
      </main>
    </AppFrame>
  );
}
