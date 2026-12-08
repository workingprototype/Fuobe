import { cleanFileRef, V1_ERRORS } from "@/lib/link-v1";
import { fileAccount } from "@/server/account-library";
import { fileResponse } from "@/server/file-response";
import { v1Caller, v1Error, v1Json, v1Safe } from "@/server/link-v1";

/**
 * A stored file of the account's own: a run's result, or a file the account sent. The address is the `url` a run's
 * output or an upload gave. Byte ranges work (`Range`), so a large result is fetched in parts or picked up where a
 * download stopped. Served as this Fuobe's own pages get it. 404 `not-found` for a file that isn't the account's, one
 * held back, and one that was deleted. A range past the file's end is 416 `invalid`, with the file's size in
 * `Content-Range`.
 */

export async function GET(request: Request, ctx: RouteContext<"/api/v1/files/[...ref]">): Promise<Response> {
  const { ref: parts } = await ctx.params;
  return v1Safe(() => {
    const viewer = v1Caller(request, "file");
    if (viewer instanceof Response) return viewer;
    // Next has decoded each part once already (stored names never need more).
    const rel = cleanFileRef(parts);
    if (!rel || fileAccount(rel) !== viewer.account.id) return v1Error("not-found");
    const res = fileResponse(request, rel);
    if (res.status === 416) {
      const size = res.headers.get("content-range");
      return v1Json({ error: V1_ERRORS.invalid, code: "invalid" }, { status: 416, headers: { ...(size && { "Content-Range": size }) } });
    }
    return res.status === 200 || res.status === 206 || res.status === 304 ? res : v1Error("not-found");
  });
}
