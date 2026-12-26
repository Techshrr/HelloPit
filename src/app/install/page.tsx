import { getAppPool } from "@/db/client";
import { getInstallStatus } from "@/modules/install";
import { InstallClient } from "./InstallClient";

export const dynamic = "force-dynamic";

export default async function InstallPage() {
  let installed = false;
  let installedAt: string | null = null;
  let dbReady = true;

  try {
    const status = await getInstallStatus(getAppPool());
    installed = status.installed;
    installedAt = status.installedAt;
  } catch {
    dbReady = false;
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col justify-center px-4 py-12">
      <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900 sm:p-8">
        <header className="mb-6 border-b border-slate-200 pb-4 dark:border-slate-800">
          <p className="text-xs font-medium tracking-wide text-slate-500 dark:text-slate-400">
            私有预览初始化向导
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900 dark:text-slate-100">
            认领站点管理权限
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
            初始化完成前，站点保持私有预览状态，不会向公开访客开放。请使用管理员邮箱中收到的 15 分钟一次性认领链接完成绑定。
          </p>
        </header>

        {!dbReady ? (
          <div
            role="alert"
            className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          >
            当前无法读取数据库安装状态。请先确认数据库连接与迁移已完成（
            <code className="font-mono">pnpm db:migrate</code>
            ），然后刷新页面。
          </div>
        ) : (
          <InstallClient initialInstalled={installed} installedAt={installedAt} />
        )}
      </div>
    </main>
  );
}
