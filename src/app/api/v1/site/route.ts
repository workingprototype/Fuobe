import { connection } from "next/server";
import { API_VERSIONS, type V1Site } from "@/lib/link-v1";
import { linkOff, visitorLimit } from "@/server/account-app-requests";
import { accountAppsOn, publicSignup } from "@/server/auth";
import { policy } from "@/server/billing";
import { poolReady } from "@/server/hosted";
import { v1Safe } from "@/server/link-v1";
import { oauthProviders } from "@/server/oauth";
import { placeName } from "@/server/place-name";
import { NEW_INSTALLS_A_DAY, noteInstall, offerFor, ownCheck, readCheck } from "@/server/update-offers";

/**
 * What an app reads of this Fuobe before anyone signs in (no token): the API versions it speaks, whether an app can be
 * linked to an account here now, the ways a person signs in, the name people read for its GPUs, and the newest app
 * version it knows of (`appVersion`: left out while it knows none). The same for every caller, worked out at most twice
 * a minute, and a cache may keep it a minute.
 *
 * A Fuobe that asks for the newest version adds three optional parameters: `v` (its version), `install` (its install
 * id) and `changed` (1 when its files differ from its commit). Its answer then also holds `appVersion` and, for an
 * install that is told, `newest`: this Fuobe's release.json with its signature (src/server/update-offers.ts). That
 * answer is the asker's own and no cache keeps it. A request with no `v` gets the answer above, and so does this
 * Fuobe asking itself. A caller's first asks with new ids are written down, a few a day; after that it is still
 * answered.
 *
 * 404 unless FUOBE_ACCOUNT_APPS=1. With it set and sign-up closed, the answer says `linking: false`.
 */

/** Reads a visitor may make a minute. */
const PER_MINUTE = 120;
/** Asks for the newest version a visitor may make a minute. */
const CHECKS_PER_MINUTE = 30;
const DAY_MS = 86_400_000;
/** Where callers can't be told apart they share one count of new ids a day, this many times a caller's own. */
const NEW_SHARED = 400;
const KEEP_MS = 30_000;

declare global {
  var __fuobeLinkSite: Map<string, { at: number; site: V1Site }> | undefined;
}

async function siteFacts(host: string | null): Promise<V1Site> {
  const kept = (globalThis.__fuobeLinkSite ??= new Map());
  const key = host ?? "";
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.site;
  const open = publicSignup(host);
  // What a visitor who isn't signed in is told of this Fuobe's GPUs, as its own pages are.
  const guest = poolReady() ? await policy(null) : null;
  const site: V1Site = {
    api: [...API_VERSIONS],
    linking: accountAppsOn(host),
    signIn: open ? ["email", ...oauthProviders()] : [],
    ...(guest?.hosted && { placeName: placeName(guest) }),
  };
  kept.set(key, { at: Date.now(), site });
  while (kept.size > 50) kept.delete(kept.keys().next().value!);
  return site;
}

export async function GET(request: Request): Promise<Response> {
  await connection();
  return v1Safe(async () => {
    if (process.env.FUOBE_ACCOUNT_APPS?.trim() !== "1") return linkOff();
    const limited = visitorLimit(request, "v1:site", PER_MINUTE, 60_000);
    if (limited) return limited;
    const facts = await siteFacts(request.headers.get("host"));
    const check = readCheck(new URL(request.url));
    if (!check || ownCheck(check)) return Response.json(facts, { headers: { "Cache-Control": "public, max-age=60" } });
    const tooMany = visitorLimit(request, "v1:site:check", CHECKS_PER_MINUTE, 60_000);
    if (tooMany) return tooMany;
    noteInstall(check, { mayAdd: () => visitorLimit(request, "v1:site:new", NEW_INSTALLS_A_DAY, DAY_MS, NEW_SHARED) === null });
    return Response.json({ ...facts, ...offerFor(check) }, { headers: { "Cache-Control": "no-store" } });
  });
}
