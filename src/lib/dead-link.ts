/** Words to search for from a link that led nowhere: "/apps/relite-tool?x=1" gives "relite tool". */

const MAX = 40;

/** A record id rather than a name: digits only, a UUID, a long hex run, or a random id mixing digits and both cases. */
export function looksLikeId(seg: string): boolean {
  if (/^\d+$/.test(seg)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return true;
  if (/^[0-9a-f]{12,}$/i.test(seg) && /\d/.test(seg)) return true;
  return /^[A-Za-z0-9_-]{8,}$/.test(seg) && /\d/.test(seg) && /[a-z]/.test(seg) && /[A-Z]/.test(seg);
}

function decode(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

export function deadLinkQuery(path: string): string {
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  const segs = bare
    .split("/")
    .map(decode)
    .filter((s) => s.trim() && !looksLikeId(s));
  const last = segs.at(-1) ?? "";
  const words = last
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .replace(/[-_+.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (words.length <= MAX) return words;
  // At a word's end where there is one.
  const cut = words.slice(0, MAX);
  const space = cut.lastIndexOf(" ");
  return (space > MAX / 2 ? cut.slice(0, space) : cut).trim();
}

/** Whether the page before this one was on this site (Go back stays here). */
export function cameFromHere(referrer: string, origin: string): boolean {
  if (!referrer) return false;
  try {
    return new URL(referrer).origin === origin;
  } catch {
    return false;
  }
}
