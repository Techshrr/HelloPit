import type { Metadata } from "next";
import Link from "next/link";
import { getAppPool } from "@/db/client";
import {
  buildPaginationHref,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { PrivacyConfirmClient, type PrivacyJobSummary } from "@/ui/privacy";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { SettingsNav } from "../../SettingsNav";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "数据导出与注销确认" };

const PRIVACY_JOBS_PAGE_SIZE = 15;

export default async function PrivacyConfirmPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [auth, brand, sp] = await Promise.all([
    getServerSession(),
    getPublicSiteBrand(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);

  const page = parsePageParam(sp.page, 1);
  const offset = (page - 1) * PRIVACY_JOBS_PAGE_SIZE;

  let initialJobs: PrivacyJobSummary[] = [];
  let totalJobs = 0;
  if (auth) {
    const pool = getAppPool();
    const [countRes, jobsRes] = await Promise.all([
      pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM "privacy_jobs"
         WHERE "user_id" = $1`,
        [auth.user.id],
      ),
      pool.query<{
        id: string;
        kind: string;
        status: string;
        due_at: Date | null;
        expires_at: Date | null;
        completed_at: Date | null;
        created_at: Date;
      }>(
        `SELECT "id"::text, "kind", "status", "due_at", "expires_at", "completed_at", "created_at"
         FROM "privacy_jobs"
         WHERE "user_id" = $1
         ORDER BY "created_at" DESC, "id" DESC
         LIMIT $2 OFFSET $3`,
        [auth.user.id, PRIVACY_JOBS_PAGE_SIZE, offset],
      ),
    ]);

    totalJobs = Number(countRes.rows[0]?.count ?? "0");
    initialJobs = jobsRes.rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      dueAt: r.due_at?.toISOString() ?? null,
      expiresAt: r.expires_at?.toISOString() ?? null,
      completedAt: r.completed_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
    }));
  }

  const pagination = resolvePaginationState({
    page,
    pageSize: PRIVACY_JOBS_PAGE_SIZE,
    total: totalJobs,
  });

  return (
    <AppFrame
      brand={brand}
      user={auth ? toHeaderUser(auth) : null}
      activePath="/settings/privacy"
    >
      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-4 py-8 md:px-6">
        <div className="flex flex-col gap-6 md:flex-row">
          {auth ? <SettingsNav active="privacy" /> : null}
          <div className="min-w-0 flex-1 space-y-4">
            {auth && pagination.isOutOfRange ? (
              <div className="of-panel">
                <EmptyState
                  title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
                  description={`你请求的是导出/注销任务记录第 ${pagination.page} 页，共有 ${pagination.total} 条历史任务。`}
                  action={
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <Link
                        href={buildPaginationHref("/settings/privacy/confirm", 1)}
                        className={buttonClasses({ variant: "primary", size: "sm" })}
                      >
                        返回第 1 页
                      </Link>
                      <Link
                        href={buildPaginationHref("/settings/privacy/confirm", pagination.totalPages)}
                        className={buttonClasses({ variant: "secondary", size: "sm" })}
                      >
                        前往末页（第 {pagination.totalPages} 页）
                      </Link>
                    </div>
                  }
                />
              </div>
            ) : null}

            <PrivacyConfirmClient
              key={page}
              isAuthenticated={Boolean(auth)}
              username={auth?.user.username ?? null}
              recentlyElevated={auth?.recentlyElevated ?? false}
              initialJobs={initialJobs}
            />

            {auth && !pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
              <div className="of-panel overflow-hidden">
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath="/settings/privacy/confirm"
                  variant="bottom"
                  className="border-t-0"
                />
              </div>
            ) : null}
          </div>
        </div>
      </main>
    </AppFrame>
  );
}
