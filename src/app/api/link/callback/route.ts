import { connection } from "next/server";
import { requestViewer } from "@/server/auth";
import { siteOrigin } from "@/server/oauth";
import { hit } from "@/server/rate";
import { finishBrowserLink, whoOf } from "@/server/remote-link";
import { remoteFor } from "@/server/remote-place";
import { resumeAfterSignIn } from "@/server/remote-runs";
import { remoteUrlFor } from "@/server/remote-url";

/**
 * Where the linked Fuobe sends the browser back after its Allow page (`?code=…&state=…`, or `?error=…&state=…`). The
 * state must be one this server made for this very person, used once; then the code is traded for the link, on the
 * server. The browser goes on to the page the sign-in was started from, with `link=` saying how it went (`ok`, `no`
 * when it wasn't allowed, `again` when it has to be started once more). Never to another site.
 *
 * The owner, or an account for its own link; anyone else is sent home. While no other Fuobe is set the route doesn't
 * exist (404).
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const viewer = requestViewer(request);
  const site = siteOrigin(request);
  const to = (path: string, how?: string) => {
    const u = new URL(path, site);
    if (how) u.searchParams.set("link", how);
    return new Response(null, { status: 303, headers: { Location: u.origin === site ? u.toString() : site, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  };
  if (!remoteUrlFor(request)) return Response.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  const at = remoteFor(request, viewer);
  if (!at) return to("/");
  if (!hit(`link-back:${at.who}`, 30, 10 * 60_000).ok) return to("/", "again");
  const q = new URL(request.url).searchParams;
  const done = await finishBrowserLink(whoOf(viewer), at.host, { state: q.get("state"), code: q.get("code"), error: q.get("error") });
  if (done.ok) resumeAfterSignIn(at.who, at.host);
  return to(done.back, done.ok ? "ok" : done.why === "denied" ? "no" : "again");
}
