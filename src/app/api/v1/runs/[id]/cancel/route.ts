import { POST as cancelRow } from "@/app/api/generations/[id]/cancel/route";
import { RUN_ID } from "@/lib/link-v1";
import { linkRunById } from "@/server/link-runs";
import { forgetRunView, readRun, runRows, siteRequest, v1Caller, v1Error, v1Json, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";

/**
 * Stop a run: every row of it that still waits or works is stopped, as Cancel on its tile does. The answer is
 * `{ run }` as it is then; a run that had ended already is answered as it is.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/v1/runs/[id]/cancel">): Promise<Response> {
  const { id } = await ctx.params;
  return v1Safe(async () => {
    const viewer = v1Caller(request, "cancel");
    if (viewer instanceof Response) return viewer;
    const link = RUN_ID.test(id) ? linkRunById(viewer.account.id, id) : null;
    if (!link) return v1Error("not-found");
    for (const g of runRows(link)) {
      if (g.status !== "queued" && g.status !== "running") continue;
      await cancelRow(siteRequest(viewer, request, `/api/generations/${g.id}/cancel`, { method: "POST" }), { params: Promise.resolve({ id: g.id }) });
    }
    forgetRunView(link.id);
    const run = readRun(link, siteOrigin(request), { fresh: true });
    return run ? v1Json({ run }) : v1Error("not-found");
  });
}
