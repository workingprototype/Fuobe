import { POST as submitRun } from "@/app/api/generations/route";
import { checkOf, type V1Price } from "@/lib/link-lines";
import { billingConfigured } from "@/server/billing";
import { needsFrom, readRunBody, runCheck, signShown, siteRefusal, v1Caller, v1Json, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";

/**
 * What this Fuobe says of a run before it is started: the body is a run's (`POST /api/v1/runs`) without its
 * `requestId`. The answer is what this Fuobe's own pages show beside Run for the same run, for this account, now:
 *
 * - `run`: whether Run is on;
 * - `lines`: the lines to show, as they are (none: nothing to show);
 * - `line`: where the run would stand in line, and the wait when known;
 * - `link`, `button`: a link or a button, when this Fuobe gives one;
 * - `shown`: a value the app keeps as it is and sends back with the run it then starts. An app never reads it. It holds
 *   for this app and this run (the same body) for ten minutes; a run sent with it later, changed, or by another app is
 *   answered with the price now, to show, and is never charged a price the person wasn't shown.
 *
 * Nothing is made and nothing is set aside. A Fuobe with nothing to say answers `{ run: true, lines: [] }`. A body
 * the run would be refused for is refused here the same way (`update-app`, `invalid`). Where a run goes is said by
 * the catalog and by the run itself.
 */
export async function POST(request: Request): Promise<Response> {
  return v1Safe(async () => {
    const viewer = v1Caller(request, "before");
    if (viewer instanceof Response) return viewer;
    const read = await readRunBody(request);
    if (read instanceof Response) return read;
    const origin = siteOrigin(request);
    const res = await runCheck(submitRun, viewer, request, read.body);
    // The value to send back is made only where a service says what runs cost.
    const shown = billingConfigured() ? (price: V1Price) => signShown(viewer, read.body, price) : undefined;
    if (res.status !== 200) return siteRefusal(res, "run", viewer.account.id, origin, { shown });
    const answer = (await res.json().catch(() => null)) as { quote?: { ownSetup?: unknown } } | null;
    return v1Json(checkOf(origin, answer, { shown, needs: needsFrom(answer?.quote?.ownSetup) }));
  });
}
