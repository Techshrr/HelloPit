import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { getActiveModeratorCategoryIds } from "@/modules/admin";
import { AppFrame } from "@/ui/layout/AppFrame";
import { EmptyState, ErrorState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { AdminLayoutShell, type AdminRole } from "@/ui/admin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: {
    default: "管理后台",
    template: "%s · 管理后台",
  },
};

function isAdminRole(role: string): role is AdminRole {
  return role === "moderator" || role === "admin" || role === "owner";
}

export default async function AdminLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [auth, brand] = await Promise.all([
    getServerSession(),
    getPublicSiteBrand(),
  ]);

  if (!auth) {
    redirect("/login?returnTo=/admin");
  }

  const headerUser = toHeaderUser(auth)!;

  // 普通成员访问后台返回 403 界面；版主必须实时确认存在至少一条生效任期
  if (!isAdminRole(auth.user.role)) {
    return (
      <AppFrame brand={brand} user={headerUser} activePath="/admin">
        <main id="main-content" className="of-container py-12">
          <div className="of-panel mx-auto max-w-[560px] p-6">
            <ErrorState
              title="403 · 无权访问管理后台"
              reason="管理后台仅对版主、管理员与所有者开放。如果您需要查看本人申诉或活动记录，请前往个人中心。"
              action={
                <div className="flex flex-wrap justify-center gap-2.5">
                  <Link
                    href="/"
                    className="inline-flex h-9 items-center rounded-[var(--radius-control)] bg-[var(--accent)] px-4 text-[14px] font-medium text-[var(--on)]"
                  >
                    返回首页
                  </Link>
                  <Link
                    href="/settings/profile"
                    className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] text-[var(--text)]"
                  >
                    个人设置
                  </Link>
                </div>
              }
            />
          </div>
        </main>
      </AppFrame>
    );
  }

  const adminRole = auth.user.role;
  const hasActiveModScope =
    adminRole === "moderator"
      ? (await getActiveModeratorCategoryIds(auth.user.id)).length > 0
      : true;

  if (!hasActiveModScope) {
    return (
      <AppFrame brand={brand} user={headerUser} activePath="/admin">
        <main id="main-content" className="of-container py-12">
          <div className="of-panel mx-auto max-w-[560px] p-6">
            <ErrorState
              title="403 · 无权访问管理后台"
              reason="管理后台仅对版主、管理员与所有者开放。如果您需要查看本人申诉或活动记录，请前往个人中心。"
              action={
                <div className="flex flex-wrap justify-center gap-2.5">
                  <Link
                    href="/"
                    className="inline-flex h-9 items-center rounded-[var(--radius-control)] bg-[var(--accent)] px-4 text-[14px] font-medium text-[var(--on)]"
                  >
                    返回首页
                  </Link>
                  <Link
                    href="/settings/profile"
                    className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] text-[var(--text)]"
                  >
                    个人设置
                  </Link>
                </div>
              }
            />
          </div>
        </main>
      </AppFrame>
    );
  }

  // 版主/管理员/所有者未开启 MFA 强制引导
  if (!auth.user.mfaEnabled) {
    return (
      <AppFrame brand={brand} user={headerUser} activePath="/admin">
        <main id="main-content" className="of-container py-12">
          <div className="of-panel mx-auto max-w-[560px] p-6">
            <EmptyState
              icon={<ShieldAlert className="h-5 w-5 text-[var(--warn-text)]" strokeWidth={1.8} />}
              title="请先开启二步验证（MFA）"
              description="依安全规范，所有版主、管理员与所有者进入管理后台前必须开启并完成二步验证。完成设置后刷新本页即可进入。"
              action={
                <div className="flex flex-wrap justify-center gap-2.5">
                  <Link
                    href="/settings/security"
                    className="inline-flex h-9 items-center rounded-[var(--radius-control)] bg-[var(--accent)] px-4 text-[14px] font-medium text-[var(--on)]"
                  >
                    前往开启二步验证
                  </Link>
                  <Link
                    href="/"
                    className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] text-[var(--text)]"
                  >
                    返回社区
                  </Link>
                </div>
              }
            />
          </div>
        </main>
      </AppFrame>
    );
  }

  return (
    <AdminLayoutShell brand={brand} user={headerUser} role={auth.user.role}>
      {children}
    </AdminLayoutShell>
  );
}
