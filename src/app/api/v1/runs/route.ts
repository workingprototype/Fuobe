import { connection } from "next/server";
import { POST as submitRun } from "@/app/api/generations/route";
import { cursorOf, readCursor, REQUEST_ID, type V1Run } from "@/lib/link-v1";
import { askLinkRun, linkPressId, linkRunByRequest, linkRunClaimed, linkRunFor, linkRunsOfApp, type LinkRun } from "@/server/link-runs";
import { readRun, readRunBody, runCheck, shownFor, signShown, siteRefusal, siteRequest, v1Caller, v1Error, v1Json, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";

/**
 * A linked app's runs.
 *
 * `POST`: start a run. The body is the one this Fuobe's own run route takes (`POST /api/generations`), with a
 * `requestId` the app makes up for this run (8 to 64 letters, digits, `-` or `_`). The same id always answers with the
 * same run: sent twice, by two requests at once, or again after the answer was lost, nothing is made twice. The ids are
 * the app's own: another app of the account, or its browser, never meets them. An app that named its install when it
 * was linked keeps them when it signs in again (the same install on the same account); for one that named none, they
 * last as long as its link. Its list (`GET`) is the same way. Files are named by the `url` an upload
 * answered with. `shown` is the value `POST /api/v1/runs/check` (or a card) gave for the run, sent back as it was. It
 * holds for the app it was given to and the run it was given for, for ten minutes: one that doesn't (made up, changed,
 * too old, another run's or another app's) counts as none, so the run is answered with the price now and its value.
 *
 * The answer is `{ run }`: 201 when this request made it, 200 when it was there already. A run this Fuobe takes and
 * holds answers the same way, with the card its own page opens for it (`card`) and the address to open
 * (`continueUrl`) when it has them. A run it doesn't start as asked answers with the card its own page would open:
 * when the run can be sent again as it is, the card has the lines to show and the `shown` to send back with it.
 * Where the check gives a `shown`, a run sent without it (or with one that can't be read, or says nothing) is never
 * made: it answers that card, the same whether the run would have started at once or waited.
 *
 * `GET`: the runs this app asked for, oldest first: `?after=<cursor>` goes on from an earlier answer's `cursor`,
 * `?count=` is how many at most, 1 to 100 (50). The answer is `{ runs, cursor, more }`.
 */

const PAGE = 50;
const MAX_PAGE = 100;

export async function POST(request: Request): Promise<Response> {
  return v1Safe(async () => {
    const viewer = v1Caller(request, "run");
    if (viewer instanceof Response) return viewer;
    const read = await readRunBody(request);
    if (read instanceof Response) return read;
    const { requestId } = read.body;
    if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return v1Error("invalid");
    const origin = siteOrigin(request);
    const ask = { accountId: viewer.account.id, grantId: viewer.grant.id, appKey: viewer.grant.appKey, requestId };
    /** The run this id has already: read now, never made again. */
    const same = (link: LinkRun) => {
      const run = readRun(link, origin, { fresh: true });
      return run ? v1Json({ run }) : v1Error("not-found");
    };
    const made = linkRunByRequest(ask);
    if (made) return same(made);
    // The price shown passes on only as a value this Fuobe gave this app for this run, and only as the price it says.
    const shown = shownFor(viewer, read.body);
    const { shown: _sent, ...asked } = read.body;
    void _sent;
    // This Fuobe's own run route knows the request by an id made from the app's grant and its id (link-runs.ts).
    const text = JSON.stringify({ ...asked, ...(shown && { shown }), requestId: linkPressId(ask.appKey, requestId) });
    const run = siteRequest(viewer, request, "/api/generations", { method: "POST", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }, body: text });
    // The id is taken in the same step that makes the run's rows (link-runs.ts): a second request finds it taken there.
    askLinkRun(run, ask);
    const res = await submitRun(run);
    if (res.status === 201) {
      const items = ((await res.json().catch(() => null)) as { items?: { id?: unknown }[] } | null)?.items ?? [];
      const ids = items.map((g) => g?.id).filter((id): id is string => typeof id === "string");
      const link = ids.length ? linkRunFor(ask, ids) : null;
      if (!link) return v1Error("try-later");
      const answer = readRun(link, origin, { fresh: true });
      return answer ? v1Json({ run: answer }, { status: linkRunClaimed(run) ? 201 : 200 }) : v1Error("not-found");
    }
    if (res.status === 409) {
      // Another request with this id made the run in the meantime: that run is the answer.
      const code = ((await res.clone().json().catch(() => null)) as { code?: unknown } | null)?.code;
      const link = code === "made-already" ? linkRunByRequest(ask) : null;
      if (link) return same(link);
      if (code === "made-already") return v1Error("try-later");
    }
    // (A run that can be sent again as it is, refused with no lines of its own: this Fuobe's check of it now has them.)
    const quoteNow = async () => ((await (await runCheck(submitRun, viewer, request, read.body)).json().catch(() => null)) as { quote?: unknown } | null)?.quote;
    return siteRefusal(res, "run", viewer.account.id, origin, { quoteNow, shown: (price) => signShown(viewer, read.body, price) });
  });
}

export async function GET(request: Request): Promise<Response> {
  await connection();
  return v1Safe(() => {
    const viewer = v1Caller(request, "list");
    if (viewer instanceof Response) return viewer;
    const q = new URL(request.url).searchParams;
    const after = readCursor(q.get("after"));
    const asked = q.get("count");
    const count = asked === null ? PAGE : /^\d{1,3}$/.test(asked) ? Number(asked) : 0;
    if (after === undefined || count < 1 || count > MAX_PAGE) return v1Error("invalid");
    const origin = siteOrigin(request);
    const links = linkRunsOfApp(viewer.account.id, viewer.grant.appKey, after, count + 1);
    const page = links.slice(0, count);
    // (A run whose rows the account deleted isn't among them.)
    const runs = page.flatMap((link): V1Run[] => {
      const run = readRun(link, origin);
      return run ? [run] : [];
    });
    const last = page.at(-1);
    return v1Json({ runs, cursor: cursorOf(last ? { createdAt: last.createdAt, id: last.id } : after), more: links.length > count });
  });
}
