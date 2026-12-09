import { connection } from "next/server";
import { requestViewer } from "@/server/auth";
import { hit } from "@/server/rate";
import { updateState } from "@/server/update-check";

const NO_STORE = { "Cache-Control": "no-store" };
/** Reads a minute. */
const PER_MINUTE = 120;

/**
 * What the install's owner reads of updates: the version and commit it runs, whether it asks a linked Fuobe for the
 * newest version, and the newer version that is out, with what's new, when one is. Owner only: an account, a guest
 * and a linked app's token get 403.
 */
export async function GET(request: Request) {
  await connection();
  if (requestViewer(request).kind !== "owner") return Response.json({ error: "Only the studio's owner sees updates" }, { status: 403, headers: NO_STORE });
  const r = hit("update:state", PER_MINUTE, 60_000);
  if (!r.ok) return Response.json({ error: "That's a lot at once. Try again in a moment." }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(r.retryAfterS) } });
  return Response.json(updateState(), { headers: NO_STORE });
}
