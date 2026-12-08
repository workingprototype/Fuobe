import { connection } from "next/server";
import { POST as submitRun } from "@/app/api/generations/route";
import { getModel } from "@/lib/catalog";
import { replacedBy } from "@/lib/catalog/replaced";
import { cursorOf, readCursor, REQUEST_ID, withSiteFiles, type V1Run } from "@/lib/link-v1";
import { ACCOUNT_LIMITS } from "@/server/account-files";
import { askLinkRun, linkPressId, linkRunByRequest, linkRunClaimed, linkRunFor, linkRunsOfGrant, type LinkRun } from "@/server/link-runs";
import { readJsonWithin, readRun, siteRefusal, siteRequest, v1Caller, v1Error, v1Json, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";

/**
 * A linked app's runs.
 *
 * `POST`: start a run. The body is the one this Fuobe's own run route takes (`POST /api/generations`), with a
 * `requestId` the app makes up for this run (8 to 64 letters, digits, `-` or `_`). The same id always answers with the
 * same run: sent twice, by two requests at once, or again after the answer was lost, nothing is made twice. The ids are
 * the app's own: another app of the account, or its browser, never meets them. Files are
 * named by the `url` an upload answered with. The answer is `{ run }`: 201 when this request made it, 200 when it was
 * there already. A run this Fuobe takes and holds for a step the person takes in a browser answers the same way, with
 * the address to open as the run's `continueUrl`.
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
    const read = await readJsonWithin(request, ACCOUNT_LIMITS.runBodyBytes);
    if (read === "too-big") return v1Error("too-big");
    const body = read?.value;
    if (!body || typeof body !== "object" || Array.isArray(body)) return v1Error("invalid");
    const { requestId, modelId } = body as { requestId?: unknown; modelId?: unknown };
    if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return v1Error("invalid");
    const origin = siteOrigin(request);
    const ask = { accountId: viewer.account.id, grantId: viewer.grant.id, requestId };
    /** The run this id has already: read now, never made again. */
    const same = (link: LinkRun) => {
      const run = readRun(link, origin, { fresh: true });
      return run ? v1Json({ run }) : v1Error("not-found");
    };
    const made = linkRunByRequest(ask);
    if (made) return same(made);
    // A model this Fuobe doesn't know (one that left, or one a newer Fuobe has): never a run that fails later.
    if (typeof modelId === "string" && !getModel(modelId) && !replacedBy(modelId)) return v1Error("update-app");
    // This Fuobe's own run route knows the request by an id made from the app's grant and its id (link-runs.ts).
    const text = JSON.stringify({ ...withSiteFiles(body as Record<string, unknown>), requestId: linkPressId(ask.grantId, requestId) });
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
    return siteRefusal(res, "run", viewer.account.id);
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
    const links = linkRunsOfGrant(viewer.account.id, viewer.grant.id, after, count + 1);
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
