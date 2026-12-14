import { connection } from "next/server";
import { finalState, RUN_ID } from "@/lib/link-v1";
import { linkRunById } from "@/server/link-runs";
import { enterStream, readRun, runEvents, tokenCheck, v1Caller, v1Error, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";

/**
 * A run's events as a stream (`text/event-stream`). Each `run` event carries `{ run }` as `GET /api/v1/runs/<id>`
 * answers it, sent when what an app reads of the run changes: its state, how far along it is, a new preview picture's
 * address, its results. The last event is the run in its last state, and the stream ends there.
 *
 * Every event has an id. A stream opened again with the last one as `Last-Event-ID` goes on from there: nothing the
 * app already has is sent again. The stream also ends when the app's token stops being live, and after a quarter of an
 * hour: the app opens it again. A stream stays open only for a run that waits or works: a run that has ended answers
 * with its last state, and the stream ends at once. An app keeps a few streams open at once, its account a few more,
 * and this Fuobe a set number for everyone (link-v1.ts V1_STREAM_CAPS); past any of them, 429 `too-many` with
 * Retry-After, and the app reads the run instead until then.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/v1/runs/[id]/events">): Promise<Response> {
  await connection();
  const { id } = await ctx.params;
  return v1Safe(() => {
    const viewer = v1Caller(request, "events");
    if (viewer instanceof Response) return viewer;
    const link = RUN_ID.test(id) ? linkRunById(viewer.account.id, id) : null;
    const origin = siteOrigin(request);
    const run = link ? readRun(link, origin, { fresh: true }) : null;
    if (!link || !run) return v1Error("not-found");
    const last = request.headers.get("last-event-id");
    const o = { lastId: last && /^[a-f0-9]{16}$/.test(last) ? last : null, live: tokenCheck(request, viewer.account.id) };
    // A run that has ended holds no place: its last state is sent, and the stream ends at once.
    if (finalState(run.state)) return runEvents(request, link, origin, { ...o, release: () => {} });
    const release = enterStream(request, viewer, link.id);
    if (release instanceof Response) return release;
    try {
      return runEvents(request, link, origin, { ...o, release });
    } catch (e) {
      release();
      throw e;
    }
  });
}
