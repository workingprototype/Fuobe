import { connection } from "next/server";
import { z } from "zod";
import { reconnecting, type RemoteCode, type RemoteStatus } from "@/lib/remote-place";
import { zoneOf } from "@/lib/nav-link";
import { accountGpu, requestViewer, type RequestViewer } from "@/server/auth";
import { siteOrigin } from "@/server/oauth";
import { probeComfy } from "@/server/providers/comfyui";
import { hit } from "@/server/rate";
import { RemoteError, canRedirect, dropCode, linkView, linked, pollCode, readAccount, readRemoteSite, signOut, startBrowserLink, startCode, waitingCode } from "@/server/remote-link";
import { forgetBalance, pressButton, remoteBalance, remoteFor, remoteStatus, setRemotePick } from "@/server/remote-place";
import { resumeAfterSignIn } from "@/server/remote-runs";

/**
 * A person's sign-in to the linked Fuobe (remote-url.ts), and where their runs go.
 *
 * `GET`: where the link stands (never a token): the place's name, the name signed in as, the person's pick, and a code
 * that waits to be typed. `?balance=1` adds the account menu's lines, as the linked Fuobe gives them.
 *
 * `POST`, by `action`:
 * - `start`: begin a sign-in. `way: "browser"` answers `{ url }`, the linked Fuobe's page to open; `way: "code"` (or an
 *   install whose address can't take the answer back) answers `{ code }` to type there.
 * - `poll`: was the code typed yet; `cancel-code`: drop it.
 * - `sign-out`: end the link there and forget it here.
 * - `pick`: where runs go (`linked`, `own`, or null for none); `auto`: the answer to moving a run there when the
 *   person's own GPU can't finish it. Both once signed in (409 before).
 * - `button`: a press of a button the linked Fuobe gave.
 *
 * The owner has one link; with public sign-up each account has its own, and a guest has none (404). While no other
 * Fuobe is set, or the address set is this install's own, the route doesn't exist (404).
 */
const NO_STORE = { "Cache-Control": "no-store" };
const answer = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...headers } });
const notHere = () => answer(404, { error: "Not found" });
const slow = (retryAfterS: number) => answer(429, { error: "One moment, then try again." }, { "Retry-After": String(retryAfterS) });

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), way: z.enum(["browser", "code"]), back: z.string().max(300).optional() }).strict(),
  z.object({ action: z.literal("poll") }).strict(),
  z.object({ action: z.literal("cancel-code") }).strict(),
  z.object({ action: z.literal("sign-out") }).strict(),
  z.object({ action: z.literal("pick"), pick: z.enum(["linked", "own"]).nullable() }).strict(),
  z.object({ action: z.literal("auto"), auto: z.enum(["on", "off"]) }).strict(),
  z.object({ action: z.literal("button"), key: z.string().min(1).max(100) }).strict(),
]);

const ownConnected = (viewer: RequestViewer): boolean | Promise<boolean> => (viewer.kind === "account" ? !!accountGpu(viewer.account.id) : probeComfy());

type Shown = RemoteStatus & { code?: RemoteCode; browser: boolean };

async function shown(request: Request, viewer: RequestViewer, who: string, host: string): Promise<Shown | null> {
  const status = remoteStatus(request, viewer, await ownConnected(viewer));
  if (!status) return null;
  const code = status.state === "linked" ? null : waitingCode(who, host);
  return { ...status, ...(code && { code }), browser: canRedirect(siteOrigin(request)) };
}

export async function GET(request: Request): Promise<Response> {
  await connection();
  const viewer = requestViewer(request);
  const at = remoteFor(request, viewer);
  if (!at) return notHere();
  const { who, host } = at;
  const rate = hit(`link-read:${who}`, 240, 60_000);
  if (!rate.ok) return slow(rate.retryAfterS);
  const q = new URL(request.url).searchParams;
  let balance;
  if (q.get("balance") === "1" && linked(who, host)) {
    balance = await remoteBalance(who, host, zoneOf(request.headers.get("cookie")), { fresh: q.get("fresh") === "1" }).catch(() => null);
    // The name and the account's page, when they weren't read yet.
    const now = remoteStatus(request, viewer, true);
    if (now && (!now.name || !now.accountUrl)) await readAccount(who, host).catch(() => {});
  }
  const remote = await shown(request, viewer, who, host);
  if (!remote) return notHere();
  return answer(200, { remote, ...(balance && { balance }) });
}

export async function POST(request: Request): Promise<Response> {
  const viewer = requestViewer(request);
  const at = remoteFor(request, viewer);
  if (!at) return notHere();
  const { who, host } = at;
  if (Number(request.headers.get("content-length") ?? 0) > 4096) return answer(413, { error: "That's too long." });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return answer(400, { error: "That isn't something this page can do." });
  const a = parsed.data;
  const rate = a.action === "start" || a.action === "sign-out" ? hit(`link-start:${who}`, 12, 10 * 60_000) : hit(`link-do:${who}`, 120, 60_000);
  if (!rate.ok) return slow(rate.retryAfterS);
  const done = async (extra: Record<string, unknown> = {}) => answer(200, { remote: await shown(request, viewer, who, host), ...extra });
  const away = async () => answer(503, { error: `${reconnecting((await readRemoteSite(host)).placeName)}. Try again in a moment.`, code: "away" }, { "Retry-After": "5" });
  try {
    switch (a.action) {
      case "start": {
        if (a.way === "browser") {
          const url = startBrowserLink(who, host, siteOrigin(request), a.back);
          if (url) return done({ url });
        }
        const code = waitingCode(who, host) ?? (await startCode(who, host));
        if ("refused" in code) return away();
        return done({ code });
      }
      case "poll": {
        const state = await pollCode(who, host);
        if (state === "linked") resumeAfterSignIn(who, host);
        return done({ state });
      }
      case "cancel-code":
        dropCode(who);
        return done();
      case "sign-out":
        forgetBalance(who);
        await signOut(who, host);
        return done();
      case "pick":
      case "auto":
        // A pick goes with a sign-in: before the first one, nothing is kept for the linked Fuobe.
        if (linkView(who, host).state === "none") return answer(409, { error: "Sign in first.", code: "link-sign-in" });
        setRemotePick(who, a.action === "pick" ? { pick: a.pick } : { auto: a.auto });
        return done();
      case "button": {
        if (!linked(who, host)) return answer(409, { error: "Sign in first.", code: "link-sign-in" });
        const pressed = await pressButton(who, host, a.key);
        forgetBalance(who);
        return answer(pressed.ok ? 200 : 503, pressed.ok ? { ok: true, ...(pressed.text && { text: pressed.text }) } : { error: "One moment, then try again." });
      }
    }
  } catch (e) {
    if (e instanceof RemoteError) return away();
    throw e;
  }
}
