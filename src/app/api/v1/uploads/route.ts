import crypto from "node:crypto";
import { POST as storeUpload } from "@/app/api/uploads/route";
import { v1FileUrl, type V1File } from "@/lib/link-v1";
import { linkOff, v1Ceiling } from "@/server/account-app-requests";
import { accountAppsOn, crossSite } from "@/server/auth";
import { noteFingerprint } from "@/server/file-fingerprints";
import { siteRefusal, siteRequest, v1Caller, v1Error, v1Json, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";
import { deleteAsset, type Asset } from "@/server/storage";

/**
 * Send a picture, clip or sound for the account's runs. The body is the file itself, with `Content-Type`,
 * `Content-Length` and, to name it, `X-File-Name` (URI-encoded). It is stored by this Fuobe's own upload route, as the
 * account's own, under every check that route makes of a file its browser sends. The answer is `{ file }`: its `url`
 * is what a run's inputs name. A file that arrives with fewer bytes than its `Content-Length` said was cut short on
 * the way: it isn't kept, and the answer is `upload-again`.
 *
 * The proxy doesn't run on this route (src/proxy.ts config.matcher), so a large file streams here instead of waiting in
 * its memory: where a request comes from is checked here, and who sends it is the app's token as on every route. With
 * linked apps off the route answers as every other does, before any other check.
 */
export async function POST(request: Request): Promise<Response> {
  return v1Safe(async () => {
    if (!accountAppsOn(request.headers.get("host"))) return linkOff();
    const at = new URL(request.url);
    if (crossSite(request, at.host)) return v1Error("declined");
    // The count of every call from this address that the proxy keeps (it doesn't run here), before the token is looked up.
    const over = v1Ceiling(request, at.pathname);
    if (over) return over;
    const viewer = v1Caller(request, "upload");
    if (viewer instanceof Response) return viewer;
    const type = request.headers.get("content-type") ?? "";
    const length = request.headers.get("content-length") ?? "";
    // The file as the body, with its length said first: nothing else is read.
    if (type.toLowerCase().startsWith("multipart/form-data") || !/^\d{1,15}$/.test(length)) return v1Error("invalid");
    const name = request.headers.get("x-file-name");
    // Fingerprinted as it passes, so the app's next check knows the file without reading it again.
    const hash = crypto.createHash("sha256");
    let bytes = 0;
    const body =
      request.body?.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            hash.update(chunk);
            bytes += chunk.byteLength;
            controller.enqueue(chunk);
          },
        }),
      ) ?? null;
    const res = await storeUpload(
      siteRequest(viewer, request, "/api/uploads", { method: "POST", headers: { "content-type": type, "content-length": length, ...(name && { "x-file-name": name }) }, body, duplex: "half" }),
    );
    if (res.status !== 201) return siteRefusal(res, "upload", viewer.account.id, siteOrigin(request));
    const asset = (await res.json()) as Asset;
    if (bytes !== Number(length) || asset.size !== bytes) {
      deleteAsset(asset.id);
      return v1Error("upload-again");
    }
    const url = v1FileUrl(asset.url);
    if (!url) return v1Error("try-later");
    noteFingerprint(asset.id, hash.digest("hex"), bytes);
    const file: V1File = { url, kind: asset.kind, contentType: asset.contentType, size: asset.size };
    return v1Json({ file }, { status: 201 });
  });
}
