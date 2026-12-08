import { connection } from "next/server";
import { catalogFor, sameTag } from "@/server/link-catalog";
import { v1Caller, v1Safe } from "@/server/link-v1";

/**
 * What this Fuobe's GPUs take for the account now: its models (with the operations each runs and the largest job the
 * GPUs make of it), its apps and its options, each `here` or with the label and needs of where it runs instead, and the
 * kinds of file the account may send. The answer carries an ETag: sent back as `If-None-Match`, an unchanged catalog
 * answers 304 with no body.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  return v1Safe(async () => {
    const viewer = v1Caller(request, "catalog");
    if (viewer instanceof Response) return viewer;
    const { json, etag } = await catalogFor(viewer.account);
    const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
    if (sameTag(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
    return new Response(json, { headers: { ...headers, "Content-Type": "application/json" } });
  });
}
