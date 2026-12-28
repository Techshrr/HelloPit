import type { Metadata } from "next";
import { getAppPool } from "@/db/client";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { PrivacyConfirmClient, type PrivacyJobSummary } from "@/ui/privacy";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { SettingsNav } from "../../SettingsNav";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "数据导出与注销确认" };

export default async function PrivacyConfirmPage() {
  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);

  let initialJobs: PrivacyJobSummary[] = [];
  if (auth) {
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

  return (
    <AppFrame
      brand={brand}
      user={auth ? toHeaderUser(auth) : null}
      activePath="/settings/privacy"
    >
      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-4 py-8 md:px-6">
        <div className="flex flex-col gap-6 md:flex-row">
          {auth ? <SettingsNav active="privacy" /> : null}
          <div className="min-w-0 flex-1">
            <PrivacyConfirmClient
              isAuthenticated={Boolean(auth)}
              username={auth?.user.username ?? null}
              recentlyElevated={auth?.recentlyElevated ?? false}
              initialJobs={initialJobs}
            />
          </div>
        </div>
      </main>
    </AppFrame>
  );
}
