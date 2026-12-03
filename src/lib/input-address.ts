/** A tool's input kept in the page's address (?image=, ?video=, ?audio=), so a reload opens on it again. */
import type { MediaKind } from "./catalog/types";

/** The address param that holds a tool's input of each kind it takes (Fix Faces keeps its face photo in ?photo=). */
export type InputParams = Partial<Record<MediaKind, string>>;

/** One of this site's stored files, settled: worth keeping in the address. Null for a file still in this browser or uploading. */
export function storedInput(v: { ref?: string; uploading?: boolean } | null | undefined): string | null {
  return v && !v.uploading && v.ref && /^\/api\/files\//.test(v.ref) ? v.ref : null;
}

/** The params to write: the input's kind's param set to its file and the tool's other input params taken out; all out with none. */
export function inputParams(params: InputParams, input: { url: string; kind: MediaKind } | null): Record<string, string | null> {
  const set: Record<string, string | null> = {};
  for (const p of Object.values(params)) if (p) set[p] = null;
  const own = input && params[input.kind];
  if (input && own) set[own] = input.url;
  return set;
}

/** `href` (a full address) as path, search and hash with params set (a value) or taken out (null); null when nothing changes. */
export function withParams(href: string, set: Record<string, string | null>): string | null {
  const u = new URL(href);
  const changes = Object.entries(set).filter(([k, v]) => (v === null ? u.searchParams.has(k) : u.searchParams.get(k) !== v));
  if (!changes.length) return null;
  for (const [k, v] of changes) {
    if (v === null) u.searchParams.delete(k);
    else u.searchParams.set(k, v);
  }
  return `${u.pathname}${u.search}${u.hash}`;
}

/**
 * The params to write for a tool's input (as inputParams), or null to leave the address as it is: an input taken from
 * the address as it was (a hand-off's picture that is not a stored file, so not written) keeps its param there.
 */
export function rememberedParams(
  params: InputParams,
  input: { url: string | null; ref?: string; kind?: MediaKind } | null,
  search: URLSearchParams,
): Record<string, string | null> | null {
  const own = input?.kind && params[input.kind];
  if (input && !input.url && input.ref && own && search.get(own) === input.ref) return null;
  return inputParams(params, input?.url && input.kind ? { url: input.url, kind: input.kind } : null);
}

/** Params that hand a tool its input, or say where it came from. */
const HANDOFF_PARAMS = ["image", "video", "audio", "photo", "ref", "gen", "background", "preset"];

/**
 * `href` (a full address, or a path with its search) as path and search, without the params that carry an input (the
 * hand-off ones, and any that names a stored file) and without its hash: the page a signed-out viewer starts on, so no
 * account's file is shown or carried to the next one.
 */
export function withoutInputs(href: string): string {
  const u = new URL(href, "http://x.invalid");
  for (const [k, v] of [...u.searchParams]) if (HANDOFF_PARAMS.includes(k) || v.includes("/api/files/")) u.searchParams.delete(k);
  return `${u.pathname}${u.search}`;
}
