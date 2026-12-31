import { PreviewRequestSchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  executeIdempotent,
  renderMarkdown,
  requireIdempotencyKey,
} from "@/modules/community";
import { hydrateCodeCitationsInHtml } from "@/modules/community-read";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveSameOriginTopicIdFromReferer(request: Request, appUrl: string): string | null {
  const rawRef = request.headers.get("referer");
  if (!rawRef) return null;
  try {
    const appOrigin = new URL(appUrl).origin;
    const refUrl = new URL(rawRef);
    if (refUrl.origin !== appOrigin) return null;
    const match = /^\/t\/([1-9][0-9]{0,19})(?:\/|$)/.exec(refUrl.pathname);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const parsed = PreviewRequestSchema.parse(data);
    const hostTopicId = resolveSameOriginTopicIdFromReferer(request, appUrl);

    // 预览只对作者返回渲染结果，绝不写入 outbound_links / 索引 / 通知；
    // 幂等缓存内仅保留占位 blockquote（不含原楼明文），每次返回前实时按权限与修订解析代码引用。
    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/preview`,
      idemKey,
      requestPayload: parsed,
      handler: async () => {
        const rendered = await renderMarkdown(parsed.body, {
          appUrl,
          isPreview: true,
          scopePrefix: "preview",
        });
        return {
          html: rendered.html,
          toc: rendered.toc,
        };
      },
    });

    const hydratedHtml = await hydrateCodeCitationsInHtml(idem.data.html, {
      topicId: hostTopicId,
      viewerId: session.user.id,
      viewerRole: session.user.role,
    });

    return apiOk(
      { html: hydratedHtml, toc: idem.data.toc },
      requestId,
      { status: idem.statusCode, noStore: true },
    );
  },
  { routeName: "preview.render", noStore: true },
);
