import { cookies } from "next/headers";
import {
  authenticateSession,
  resolveSessionCookiePolicy,
  type AuthenticatedSession,
} from "@/modules/identity";
import type { HeaderUser } from "@/ui/layout/SiteHeader";

/**
 * 供 App Router Server Components 读取当前实时 PG 会话。
 */
export async function getServerSession(): Promise<AuthenticatedSession | null> {
  try {
    const cookieStore = await cookies();
    const policy = resolveSessionCookiePolicy();
    const rawToken = cookieStore.get(policy.name)?.value ?? null;
    if (!rawToken) return null;
    return await authenticateSession(rawToken);
  } catch {
    return null;
  }
}

export function toHeaderUser(auth: AuthenticatedSession | null): HeaderUser | null {
  if (!auth) return null;
  return {
    id: auth.user.id,
    username: auth.user.username,
    displayName: auth.user.displayName,
    role: auth.user.role,
  };
}
