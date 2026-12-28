import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/modules/account/server-auth";
import { getActiveModeratorCategoryIds } from "@/modules/admin";
import { ErrorState } from "@/ui/primitives";
import { hasAdminRole, type AdminRole } from "@/ui/admin/nav";

export async function requireAdminPageRole(minRole: AdminRole): Promise<
  | { allowed: true; role: AdminRole; userId: string }
  | { allowed: false; element: React.ReactNode }
> {
  const auth = await getServerSession();
  if (!auth) {
    redirect("/login?returnTo=/admin");
  }
  const role = auth.user.role;
  const isStaff = role === "moderator" || role === "admin" || role === "owner";
  const hasActiveModScope =
    role === "moderator"
      ? (await getActiveModeratorCategoryIds(auth.user.id)).length > 0
      : true;
  if (!isStaff || !hasActiveModScope) {
    return {
      allowed: false,
      element: (
        <div className="of-panel p-6">
          <ErrorState
            title="403 · 权限不足"
            reason="当前账号无权访问此后台模块。"
            action={
              <Link
                href="/"
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] text-[var(--text)]"
              >
                返回首页
              </Link>
            }
          />
        </div>
      ),
    };
  }
  if (!hasAdminRole(role, minRole)) {
    const label = minRole === "owner" ? "所有者" : "管理员";
    return {
      allowed: false,
      element: (
        <div className="of-panel p-6">
          <ErrorState
            title={`403 · 此模块仅限${label}访问`}
            reason={`您当前的身份无权进入此页面。请返回概览或使用左侧可见导航。`}
            action={
              <Link
                href="/admin"
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] text-[var(--text)]"
              >
                返回后台概览
              </Link>
            }
          />
        </div>
      ),
    };
  }
  return { allowed: true, role, userId: auth.user.id };
}
