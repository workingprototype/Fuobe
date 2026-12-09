import { POST as pressOffer } from "@/app/api/billing/interest/route";
import { BUTTON_KEY, words } from "@/lib/link-lines";
import { billingConfigured } from "@/server/billing";
import { readJsonWithin, siteRequest, v1Caller, v1Error, v1Json, v1Safe } from "@/server/link-v1";

/**
 * A press of a button this Fuobe gave (`button` in a card, beside Run, or in the account menu): `{ key }`, the
 * button's own key. Passed on as a press of the same button on this Fuobe's own page is. The answer is `{ text }`:
 * the line to show for it. A press that couldn't be passed on just now answers `try-later` with when to press again;
 * `not-found` only where this Fuobe gives no buttons at all.
 */
export async function POST(request: Request): Promise<Response> {
  return v1Safe(async () => {
    const viewer = v1Caller(request, "button");
    if (viewer instanceof Response) return viewer;
    const read = await readJsonWithin(request, 1024);
    if (read === "too-big") return v1Error("too-big");
    const key = (read?.value as { key?: unknown } | null)?.key;
    if (typeof key !== "string" || !BUTTON_KEY.test(key)) return v1Error("invalid");
    const body = JSON.stringify({ key });
    const res = await pressOffer(siteRequest(viewer, request, "/api/billing/interest", { method: "POST", headers: { "content-type": "application/json" }, body }));
    if (res.status === 200) {
      const text = words(((await res.json().catch(() => null)) as { text?: unknown } | null)?.text, 600);
      return v1Json({ ...(text && { text }) });
    }
    if (res.status === 401) return v1Error("sign-in-again");
    if (res.status === 429) return v1Error("too-many", { retryAfterS: Number(res.headers.get("retry-after")) || undefined });
    if (res.status === 400) return v1Error("invalid");
    // With nothing set up to give buttons there are none. With it set up, the press wasn't taken this time.
    return v1Error(res.status === 404 && !billingConfigured() ? "not-found" : "try-later");
  });
}
