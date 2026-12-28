import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { resolveAppUrl } from "@/modules/identity/http-helpers";
import {
  createTemporaryOutboundRef,
  parseLegacyJumpQuery,
} from "@/modules/outbound";
import { JumpCard } from "@/ui/outbound";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

/**
 * 兼容旧式 `/jump?to=` 入口（X029）：
 * - 仅接受单一 `to` 参数，拒绝重复键/额外参数/空值/非法地址
 * - 合法目标生成 10 分钟临时引用后重定向至 `/jump/[ref]` 清除查询参数
 */
export default async function LegacyJumpPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [rawParams, headerList, brand] = await Promise.all([
    searchParams,
    headers(),
    getPublicSiteBrand(),
  ]);

  // 重新构造查询串以准确检测重复键、额外参数与原始百分号编码
  const keys = Object.keys(rawParams);
  if (keys.length !== 1 || keys[0] !== "to" || Array.isArray(rawParams.to)) {
    return (
      <JumpCard
        siteName={brand.name}
        status="invalid"
        backHref="/"
        backLabel="返回首页"
      />
    );
  }

  const sp = new URLSearchParams();
  if (typeof rawParams.to === "string") {
    sp.append("to", rawParams.to);
  }
  const parsed = parseLegacyJumpQuery(sp.toString());
  if (!parsed.ok) {
    return (
      <JumpCard
        siteName={brand.name}
        status="invalid"
        backHref="/"
        backLabel="返回首页"
      />
    );
  }

  const host = headerList.get("host");
  const proto = headerList.get("x-forwarded-proto") ?? "http";
  const appUrl = resolveAppUrl();
  const origin = (() => {
    try {
      return new URL(appUrl).origin;
    } catch {
      return host ? `${proto}://${host}` : "http://127.0.0.1:3000";
    }
  })();

  let targetRef: string | null = null;
  let internalHref: string | null = null;
  try {
    const created = await createTemporaryOutboundRef({
      rawUrl: parsed.target,
      origin,
    });
    targetRef = created.ref;
  } catch (err) {
    const details = (err as { details?: { reasonCode?: string; href?: string } })?.details;
    if (details?.reasonCode === "same_origin" && details.href) {
      internalHref = details.href;
    }
  }

  if (internalHref) {
    redirect(internalHref);
  }
  if (targetRef) {
    redirect(`/jump/${encodeURIComponent(targetRef)}`);
  }

  return (
    <JumpCard
      siteName={brand.name}
      status="invalid"
      backHref="/"
      backLabel="返回首页"
    />
  );
}
