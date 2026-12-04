import { inspectUploadResponse, type Asset } from "@/lib/api";
import { KINETIC_UPLOAD_HEADER } from "@/lib/guest-access";
import { responseError } from "@/lib/refusals";
import { fitAfterRefusal, fitBeforeSend, type FileFit } from "@/lib/av/fit-file";

/**
 * The file as the upload route takes it (src/lib/av/fit-file.ts): under the route's name for its type, or converted in this
 * browser (a HEIC photo, an AAC sound) when the owner's switches allow. A Kinetic Motion result goes as it is. A file
 * that needs nothing is returned at once (not a promise), so its upload starts in the same tick as before.
 */
function prepared(file: File, kinetic?: boolean): File | Promise<File> {
  if (kinetic) return file;
  const fit = fitBeforeSend(file);
  if (fit.kind === "send") return fit.type ? new File([file], file.name, { type: fit.type, lastModified: file.lastModified }) : file;
  return converted(file, fit).then((f) => f ?? file);
}

/** The converter is loaded only when a file needs it. */
async function converted(file: File, fit: FileFit): Promise<File | null> {
  const { fitFile } = await import("@/components/av/fit-file");
  return fitFile(file, fit);
}

/** Refused for its size or type (an account's caps, an account's GIF): fitted once, or null when nothing fits it. */
async function refitted(file: File, status: number, kinetic?: boolean): Promise<File | null> {
  const fit = kinetic ? null : fitAfterRefusal(file, status);
  return fit ? converted(file, fit).catch(() => null) : null;
}

/**
 * Upload a file as it is (the body is the file; its type and its name in headers), so the server streams it to disk
 * instead of reading a whole form into memory. Throws with the server's own message ("That clip is over 95 MB…"),
 * marked when the refusal shows its own card (src/lib/refusals.ts).
 */
export async function postFile(file: File, signal?: AbortSignal, opts: { kinetic?: boolean } = {}): Promise<Asset> {
  const send = (f: File) =>
    fetch("/api/uploads", {
      method: "POST",
      body: f,
      signal,
      // A Kinetic Motion clip or poster rendered in the page: any account may save one (KINETIC_UPLOAD_HEADER).
      headers: { "Content-Type": f.type || "application/octet-stream", "X-File-Name": encodeURIComponent(f.name), ...(opts.kinetic && { [KINETIC_UPLOAD_HEADER]: "1" }) },
    });
  const ready = prepared(file, opts.kinetic);
  const first = ready instanceof File ? ready : await ready;
  let res = await send(first);
  if (res.status === 413 || res.status === 415) {
    const again = await refitted(first, res.status, opts.kinetic);
    if (again && !signal?.aborted) res = await send(again);
  }
  const body = (await res.json().catch(() => ({}))) as Asset & { error?: string };
  if (!res.ok) throw responseError(res, body.error ?? "That upload didn't go through. Please try again.");
  return body;
}

/**
 * postFile with its progress (fetch can't report an upload's, 0 to 1): the file as the body, its type and name in
 * headers, so a clip up to the viewer's limit is streamed to disk. Aborts with `signal` (an AbortError). A refusal opens
 * its card as a fetch's does (inspectUploadResponse).
 */
export async function postFileWithProgress(file: File, onProgress: (p: number) => void, signal?: AbortSignal): Promise<Asset> {
  const ready = prepared(file);
  const first = ready instanceof File ? ready : await ready;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  try {
    return await sendWithProgress(first, onProgress, signal);
  } catch (e) {
    const status = (e as { status?: number }).status;
    const again = status === 413 || status === 415 ? await refitted(first, status) : null;
    if (!again || signal?.aborted) throw e;
    return sendWithProgress(again, onProgress, signal);
  }
}

/** The headers of a finished XMLHttpRequest, as a fetch's. */
function xhrHeaders(xhr: XMLHttpRequest): Headers {
  const h = new Headers();
  for (const line of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
    const at = line.indexOf(":");
    if (at > 0) h.append(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  return h;
}

function sendWithProgress(file: File, onProgress: (p: number) => void, signal?: AbortSignal): Promise<Asset> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/uploads");
    xhr.responseType = "json";
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      const body = xhr.response as (Asset & { error?: string }) | null;
      if (xhr.status >= 200 && xhr.status < 300 && body?.url) return resolve(body);
      const message = body?.error ?? "That upload didn't go through. Please try again.";
      // A refusal with its own card (a guest's "Create a free account", "Connect your GPU", …) opens it, as for a fetch,
      // and the error says it's shown.
      let err = new Error(message);
      if (xhr.status >= 400 && xhr.status <= 599) {
        const res = new Response(JSON.stringify(body ?? {}), { status: xhr.status, headers: xhrHeaders(xhr) });
        inspectUploadResponse(res);
        err = responseError(res, message);
      }
      reject(Object.assign(err, { status: xhr.status }));
    };
    xhr.onerror = () => reject(new Error("That upload didn't finish — check your connection and try again."));
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });
}
