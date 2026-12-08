import { connection } from "next/server";
import { RUN_ID } from "@/lib/link-v1";
import { linkRunById } from "@/server/link-runs";
import { readRun, v1Caller, v1Error, v1Json, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";

/**
 * One run a linked app asked for, as it is now: `{ run }`, with its state, how far along it is, its place in line while
 * it waits, its results once it is done, and the address to open while it is held for a step the person takes in a
 * browser. 404 `not-found` for a run that isn't the account's, or whose rows the account deleted.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/v1/runs/[id]">): Promise<Response> {
  await connection();
  const { id } = await ctx.params;
  return v1Safe(() => {
    const viewer = v1Caller(request, "read");
    if (viewer instanceof Response) return viewer;
    const link = RUN_ID.test(id) ? linkRunById(viewer.account.id, id) : null;
    const run = link && readRun(link, siteOrigin(request));
    return run ? v1Json({ run }) : v1Error("not-found");
  });
}
