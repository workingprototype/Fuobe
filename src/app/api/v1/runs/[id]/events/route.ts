import { connection } from "next/server";
import { RUN_ID } from "@/lib/link-v1";
import { linkRunById } from "@/server/link-runs";
import { readRun, runEvents, tokenCheck, V1_ACCOUNT_STREAMS, V1_STREAMS, v1Caller, v1Error, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";
import { enter } from "@/server/rate";

/**
 * A run's events as a stream (`text/event-stream`). Each `run` event carries `{ run }` as `GET /api/v1/runs/<id>`
 * answers it, sent when what an app reads of the run changes: its state, how far along it is, a new preview picture's
 * address, its results. The last event is the run in its last state, and the stream ends there.
 *
 * Every event has an id. A stream opened again with the last one as `Last-Event-ID` goes on from there: nothing the
 * app already has is sent again. The stream also ends when the app's token stops being live, and after an hour: the
 * app opens it again with a fresh token. A linked app keeps a few dozen streams open at once, and an account's apps
 * together a few dozen more (429 `too-many` past that).
 */
export async function GET(request: Request, ctx: RouteContext<"/api/v1/runs/[id]/events">): Promise<Response> {
  await connection();
  const { id } = await ctx.params;
  return v1Safe(() => {
    const viewer = v1Caller(request, "events");
    if (viewer instanceof Response) return viewer;
    const link = RUN_ID.test(id) ? linkRunById(viewer.account.id, id) : null;
    const origin = siteOrigin(request);
    if (!link || !readRun(link, origin)) return v1Error("not-found");
    const own = enter(`v1:events:${viewer.grant.id}`, V1_STREAMS);
    const all = own && enter(`v1:events:account:${viewer.account.id}`, V1_ACCOUNT_STREAMS);
    if (!own || !all) {
      own?.();
      return v1Error("too-many", { retryAfterS: 10 });
    }
    const release = () => {
      own();
      all();
    };
    const last = request.headers.get("last-event-id");
    try {
      return runEvents(request, link, origin, { lastId: last && /^[a-f0-9]{16}$/.test(last) ? last : null, live: tokenCheck(request, viewer.account.id), release });
    } catch (e) {
      release();
      throw e;
    }
  });
}
