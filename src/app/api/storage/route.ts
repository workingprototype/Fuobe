import { connection } from "next/server";
import { requestViewer } from "@/server/auth";
import { hit } from "@/server/rate";
import { StorageSetupError } from "@/server/file-store-s3";
import { MoveError, pauseMove, removeOldCopies, resumeMove, startMove, storageStatus } from "@/server/storage-move";

const NO_STORE = { "Cache-Control": "no-store" };
const OWNER_ONLY = "Only the studio's owner sees where files are kept.";

/**
 * Where the stored files are kept, and a move between the disk and S3-compatible storage (Settings → Storage and
 * `fuobe storage`). The owner only: a guest, an account and an admin token get 403. The connection's secret is never
 * in an answer, only whether it is set.
 */
export async function GET(request: Request) {
  await connection();
  if (requestViewer(request).kind !== "owner") return Response.json({ error: OWNER_ONLY }, { status: 403, headers: NO_STORE });
  return Response.json(storageStatus(), { headers: NO_STORE });
}

/**
 * `{ action: "move", to: "s3" | "disk" }` starts a move (or goes on with it), `"pause"` and `"resume"` hold it and let
 * it go on, `"remove-old"` checks every old copy in full against the file in use and then removes it. Answers with the
 * status; 409 with a sentence when it can't be done now. At most 30 a minute.
 */
export async function POST(request: Request) {
  if (requestViewer(request).kind !== "owner") return Response.json({ error: OWNER_ONLY }, { status: 403, headers: NO_STORE });
  const limit = hit("storage:owner", 30, 60_000);
  if (!limit.ok) return Response.json({ error: "Give it a moment, then try again." }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(limit.retryAfterS) } });
  const body = (await request.json().catch(() => null)) as { action?: unknown; to?: unknown } | null;
  try {
    if (body?.action === "move" && (body.to === "s3" || body.to === "disk")) return Response.json(await startMove(body.to), { headers: NO_STORE });
    if (body?.action === "pause") return Response.json(pauseMove(), { headers: NO_STORE });
    if (body?.action === "resume") return Response.json(resumeMove(), { headers: NO_STORE });
    if (body?.action === "remove-old") return Response.json(removeOldCopies(), { headers: NO_STORE });
  } catch (e) {
    if (e instanceof MoveError || e instanceof StorageSetupError) return Response.json({ error: e.message, status: storageStatus() }, { status: 409, headers: NO_STORE });
    throw e;
  }
  return Response.json({ error: `Send { "action": "move", "to": "s3" } (or "disk"), "pause", "resume" or "remove-old"` }, { status: 400, headers: NO_STORE });
}
