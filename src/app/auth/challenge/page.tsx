import type { Metadata } from "next";
import { cookies } from "next/headers";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { ChallengeClient } from "./ChallengeClient";

export const metadata: Metadata = {
  title: "二步验证",
};

export const dynamic = "force-dynamic";

export default async function AuthChallengePage() {
  const [cookieStore, brand] = await Promise.all([
    cookies(),
    getPublicSiteBrand(),
  ]);
  const hasMfaCookie = Boolean(
    cookieStore.get("__Host-of_mfa")?.value || cookieStore.get("of_mfa")?.value,
  );

  return (
    <AuthShell
      brand={brand}
      title="二步验证"
      subtitle="完成二步校验后方可进入社区或管理后台。"
      backHref="/login"
      backLabel="返回登录"
    >
      <ChallengeClient hasMfaCookie={hasMfaCookie} />
    </AuthShell>
  );
}
