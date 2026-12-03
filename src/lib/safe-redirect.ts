/**
 * Where to go after signing in: only a path on this site. "/\evil.example" or "/\t/evil.example"
 * look like paths but the URL parser reads them as another host, so the check resolves the URL
 * and compares origins instead of looking at the first characters. A path that resolves to
 * "//evil.example" ("/.//evil.example", "/a/..//evil.example") is refused too: navigating to it
 * leaves the site.
 */
export function safeNext(next: string | null | undefined, origin: string): string {
  if (!next) return "/";
  try {
    const u = new URL(next, origin);
    if (u.origin !== new URL(origin).origin || /^[/\\]{2}/.test(u.pathname)) return "/";
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return "/";
  }
}

/** The longest `next` a Google or GitHub sign-in carries (it rides in a cookie, and browsers drop ones over about 4 KB). */
export const OAUTH_NEXT_MAX = 1500;

/**
 * A `next` short enough for a sign-in cookie: as it is when short, else without its `?prompt=` (a guest's draft, prompt
 * included, is kept in the browser for that page), else its path alone.
 */
export function shortNext(next: string, max = OAUTH_NEXT_MAX): string {
  if (next.length <= max) return next;
  const u = new URL(next, "http://x");
  u.searchParams.delete("prompt");
  const kept = `${u.pathname}${u.search}${u.hash}`;
  return kept.length <= max ? kept : u.pathname.length <= max ? u.pathname : "/";
}
