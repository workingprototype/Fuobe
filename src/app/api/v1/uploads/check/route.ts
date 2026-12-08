import { MAX_FINGERPRINTS, SHA256, v1FileUrl, type V1Fingerprint } from "@/lib/link-v1";
import { knownFiles } from "@/server/file-fingerprints";
import { readJsonWithin, v1Caller, v1Error, v1Json, v1Safe } from "@/server/link-v1";

/**
 * Which of these files the account already has here: `{ files: [{ sha256, size }] }` (a file's SHA-256 as 64 hex
 * characters and its size in bytes; up to 100). The answer has the same files in the same order, each with the `url`
 * of the account's stored file with those bytes when there is one: a run names it as it is, and the file isn't sent again.
 */

const MAX_BODY = 32 * 1024;
/** No stored file is larger. */
const MAX_SIZE = 2 ** 40;

function fingerprints(body: unknown): V1Fingerprint[] | null {
  const files = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(files) || !files.length || files.length > MAX_FINGERPRINTS) return null;
  const out: V1Fingerprint[] = [];
  for (const f of files as { sha256?: unknown; size?: unknown }[]) {
    const sha256 = typeof f?.sha256 === "string" ? f.sha256.toLowerCase() : "";
    if (!SHA256.test(sha256) || typeof f.size !== "number" || !Number.isInteger(f.size) || f.size < 1 || f.size > MAX_SIZE) return null;
    out.push({ sha256, size: f.size });
  }
  return out;
}

export async function POST(request: Request): Promise<Response> {
  return v1Safe(async () => {
    const viewer = v1Caller(request, "check");
    if (viewer instanceof Response) return viewer;
    const body = await readJsonWithin(request, MAX_BODY);
    if (body === "too-big") return v1Error("too-big");
    const wanted = body && fingerprints(body.value);
    if (!wanted) return v1Error("invalid");
    const known = await knownFiles(viewer.account.id, wanted);
    return v1Json({
      files: wanted.map((w, i) => {
        const url = v1FileUrl(known[i]?.url);
        return { sha256: w.sha256, size: w.size, ...(url && { url }) };
      }),
    });
  });
}
