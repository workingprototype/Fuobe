import { connection } from "next/server";
import { API_VERSIONS, type V1Site } from "@/lib/link-v1";
import { linkOff, visitorLimit } from "@/server/account-app-requests";
import { accountAppsOn, publicSignup } from "@/server/auth";
import { policy } from "@/server/billing";
import { poolReady } from "@/server/hosted";
import { v1Safe } from "@/server/link-v1";
import { oauthProviders } from "@/server/oauth";
import { placeName } from "@/server/place-name";

/**
 * What an app reads of this Fuobe before anyone signs in (no token): the API versions it speaks, whether an app can be
 * linked to an account here now, the ways a person signs in, the name people read for its GPUs, and the newest app
 * version it knows of (`appVersion`: left out while it knows none). The same for every caller, worked out at most twice
 * a minute, and a cache may keep it a minute.
 *
 * 404 unless FUOBE_ACCOUNT_APPS=1. With it set and sign-up closed, the answer says `linking: false`.
 */

/** Reads a visitor may make a minute. */
const PER_MINUTE = 120;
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
    return Response.json(await siteFacts(request.headers.get("host")), { headers: { "Cache-Control": "public, max-age=60" } });
  });
}
