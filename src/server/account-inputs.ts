import "server-only";
import type { GenerationRequest } from "@/lib/catalog/types";
import { fileAccount } from "./account-library";
import { accountInputLimit } from "./account-files";
import { storedStat } from "./file-store";
import { contentTypeFor, filesRel, GONE_MESSAGE } from "./storage";
import { isExampleRef } from "./example-files";
import { EXAMPLE_MEDIA } from "@/lib/examples/media.generated";

/**
 * The files an account's run names (public sign-up, "Your GPU"): only files it uploaded here, or its own results. No
 * links (the server never fetches one for an account), no data: URIs (stored inline in the run), no asset ids, and
 * never someone else's file: that one answers exactly as a file that isn't here. Checked by the run route before
 * anything is queued; storage.ts guardRef checks again when a step reads its inputs. None of these answers is a GPU
 * setup problem.
 */

export type InputProblem = { status: 400 | 404 | 413; code: "input-not-allowed" | "input-gone" | "input-too-big"; error: string };

export const INPUT_NOT_ALLOWED = "Upload the file here first. Runs on your GPU use files you uploaded.";

const notAllowed: InputProblem = { status: 400, code: "input-not-allowed", error: INPUT_NOT_ALLOWED };
/** The one answer for a file the account can't use here: one that is gone, another's, or one held for its check. */
const gone: InputProblem = { status: 404, code: "input-gone", error: GONE_MESSAGE };

/** A string in params.extra that names a file (the slots there take a stored file, a link, a data: URI or an example input). */
const looksLikeFile = (v: string) => /^(data:|https?:\/\/|\/api\/files\/)/i.test(v.trim()) || isExampleRef(v);

/**
 * One file named by an account's run: fine (null), not a stored file's path, gone, or too big. A file that isn't the
 * account's own answers as one that is gone, after the same one lookup. One of Fuobe's published example inputs (a
 * page's example, loaded into the composer) is fine for everyone, within the same size an upload of its kind may be.
 */
function checkFile(ref: string, accountId: string): InputProblem | null {
  const example = isExampleRef(ref) ? EXAMPLE_MEDIA[ref] : undefined;
  if (example) {
    const limit = accountInputLimit(example.type);
    return example.bytes > limit.bytes ? { status: 413, code: "input-too-big", error: limit.message } : null;
  }
  if (!ref.startsWith("/api/files/")) return notAllowed;
  // The path a step reads, parsed as the step parses it (storage.ts filesRel): one that steps out of its folder is refused.
  const rel = filesRel(ref);
  if (rel === null) return notAllowed;
  if (fileAccount(rel) !== accountId) return gone;
  let size: number;
  try {
    const st = storedStat(rel);
    if (!st) return gone;
    size = st.size;
  } catch {
    return gone;
  }
  // Its own results too: no bigger than an upload of its kind may be (each file sent is held in memory a few times).
  const limit = accountInputLimit(contentTypeFor(rel));
  if (size > limit.bytes) return { status: 413, code: "input-too-big", error: limit.message };
  return null;
}

/**
 * The first problem with the files an account's run names, or null. Every value in `inputs` is a file; in
 * `params.extra`, every top-level string (or list of strings) that names one.
 */
export function accountInputProblem(req: Pick<GenerationRequest, "inputs" | "params">, accountId: string): InputProblem | null {
  const refs: string[] = [];
  for (const v of Object.values(req.inputs ?? {})) {
    if (v === undefined || v === null) continue;
    const list = Array.isArray(v) ? v : [v];
    for (const x of list) {
      if (typeof x !== "string") return notAllowed;
      if (x) refs.push(x);
    }
  }
  for (const v of Object.values(req.params?.extra ?? {})) {
    const list = typeof v === "string" ? [v] : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : [];
    refs.push(...list.filter(looksLikeFile));
  }
  for (const ref of refs) {
    // As the step will read it: " /api/files/…" is no stored file's path.
    const problem = checkFile(ref, accountId);
    if (problem) return problem;
  }
  return null;
}
