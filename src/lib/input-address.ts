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
