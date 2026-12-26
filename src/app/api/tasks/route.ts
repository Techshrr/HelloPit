import { TasksQuerySchema } from "@/contracts/growth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";
import { listUserTasks } from "@/modules/tasks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    const type = url.searchParams.get("type");
    const page = url.searchParams.get("page");
    if (type !== null) raw.type = type;
    if (page !== null) raw.page = page;
    const query = TasksQuerySchema.parse(raw);
    const data = await listUserTasks(session.user.id, {
      type: query.type,
      page: query.page,
    });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "tasks.list", noStore: true },
);
