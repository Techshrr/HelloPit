import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAppPool } from "@/db/client";
import { hashToken } from "@/lib/crypto";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { issueCsrfToken } from "@/modules/identity/http-helpers";
import { AppFrame } from "@/ui/layout/AppFrame";
import { PrivacyConfirmClient, type PrivacyJobSummary } from "@/ui/privacy";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { SettingsNav } from "../../SettingsNav";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "数据导出与注销确认" };

export default async function PrivacyConfirmPage() {
  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);
  if (!auth) {
    redirect("/login?returnTo=/settings/privacy/confirm");
  }

  const jobsRes = await getAppPool().query<{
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
     ORDER BY "created_at" DESC
     LIMIT 15`,
    [auth.user.id],
  );

  const initialJobs: PrivacyJobSummary[] = jobsRes.rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    dueAt: r.due_at?.toISOString() ?? null,
    expiresAt: r.expires_at?.toISOString() ?? null,
    completedAt: r.completed_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
  }));

  const csrfToken = issueCsrfToken(auth, hashToken(`session:${auth.session.id}`));

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/settings/privacy">
      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-4 py-8 md:px-6">
        <div className="flex flex-col gap-6 md:flex-row">
          <SettingsNav active="privacy" />
          <div className="min-w-0 flex-1">
            <PrivacyConfirmClient
              username={auth.user.username}
              csrfToken={csrfToken}
              recentlyElevated={auth.recentlyElevated}
              initialJobs={initialJobs}
            />
          </div>
        </div>
      </main>
    </AppFrame>
  );
}
