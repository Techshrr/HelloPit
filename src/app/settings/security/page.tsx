import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getOwnProfile, listUserActiveSessions } from "@/modules/account";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { getUserSecuritySummary } from "@/modules/identity/account-security";
import { loadEffectiveAuthFeatures } from "@/modules/identity/oauth-common";
import { evaluateMailDeliveryStatus } from "@/modules/mail/delivery-status";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { SettingsNav } from "../SettingsNav";
import { SecurityClient } from "./SecurityClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "账号安全设置" };

export default async function SecuritySettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ reauth?: string; linked?: string; error?: string }>;
}) {
  const [auth, brand, sp] = await Promise.all([
    getServerSession(),
    getPublicSiteBrand(),
    searchParams,
  ]);
  if (!auth) {
    redirect("/login?returnTo=/settings/security");
  }

  const [security, sessions, profile, features, mailDelivery] = await Promise.all([
    getUserSecuritySummary(auth.user.id),
    listUserActiveSessions({
      userId: auth.user.id,
      currentSessionId: auth.session.id,
    }),
    getOwnProfile(auth.user.id),
    loadEffectiveAuthFeatures(),
    evaluateMailDeliveryStatus(),
  ]);

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/settings/security">
      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-4 py-8 md:px-6">
        <div className="flex flex-col gap-6 md:flex-row">
          <SettingsNav active="security" />
          <div className="min-w-0 flex-1">
            <SecurityClient
              initialSecurity={security}
              initialSessions={sessions.items}
              userRole={auth.user.role}
              emailMasked={profile.emailMasked}
              emailVerified={profile.emailVerified}
              recentlyElevated={auth.recentlyElevated}
              mailDeliveryKind={mailDelivery.kind}
              mailDeliveryMessage={mailDelivery.message}
              googleEnabled={features.google && Boolean(process.env.GOOGLE_CLIENT_ID)}
              githubEnabled={features.github && Boolean(process.env.GITHUB_CLIENT_ID)}
              reauthHint={sp.reauth === "mfa" ? "mfa" : sp.reauth === "verified" ? "verified" : undefined}
              linkedHint={sp.linked === "google" || sp.linked === "github" ? sp.linked : undefined}
              errorHint={sp.error}
            />
          </div>
        </div>
      </main>
    </AppFrame>
  );
}
