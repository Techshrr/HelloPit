import { PreviewRequestSchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  executeIdempotent,
  renderMarkdown,
  requireIdempotencyKey,
} from "@/modules/community";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const parsed = PreviewRequestSchema.parse(data);

    // 预览只对作者返回渲染结果，绝不写入 outbound_links / 索引 / 通知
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

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "preview.render", noStore: true },
);
