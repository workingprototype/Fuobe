import "server-only";
import { requestViewer } from "./auth";
import { warmInputs } from "./storage";
import { runAsTenant } from "./tenant";

/**
 * Before a request's checks: the files it names that are kept in S3-compatible storage with no header facts noted as
 * they were stored are fetched ahead, without holding up the server (storage.ts warmInputs), as the person asking: the
 * owner as the studio, an account inside its own files only. A guest's are left to the checks. It never fails a request.
 * A long list is taken 24 at a time.
 */
export async function readAhead(request: Request, inputs: unknown): Promise<void> {
  try {
    const v = requestViewer(request);
    if (v.kind === "guest") return;
    const parts = Array.isArray(inputs) ? Array.from({ length: Math.ceil(inputs.length / 24) }, (_, i) => inputs.slice(i * 24, i * 24 + 24)) : [inputs];
    for (const part of parts) await (v.kind === "owner" ? warmInputs(part) : runAsTenant({ kind: "account", id: v.account.id }, () => warmInputs(part)));
  } catch {}
}
