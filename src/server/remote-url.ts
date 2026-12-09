import "server-only";

/** The Fuobe an install links to when FUOBE_REMOTE_URL isn't set. */
const DEFAULT_REMOTE = "https://fuobe.com";

/** The host names this install is reached at (FUOBE_ALLOWED_ORIGINS). */
function ownHosts(): Set<string> {
  const out = new Set<string>();
  for (const part of (process.env.FUOBE_ALLOWED_ORIGINS ?? "").split(",")) {
    const s = part.trim();
    if (!s || s === "*") continue;
    try {
      out.add(new URL(s.includes("://") ? s : `http://${s}`).host.toLowerCase());
    } catch {
      // Not an address.
    }
  }
  return out;
}

/**
 * The address of the Fuobe this install links to, as an origin: FUOBE_REMOTE_URL, or https://fuobe.com when it isn't
 * set. Null means off: the setting is empty or isn't an http(s) address, or the address is this install's own.
 */
export function remoteUrl(): string | null {
  const raw = process.env.FUOBE_REMOTE_URL;
  const value = (raw === undefined ? DEFAULT_REMOTE : raw).trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  const own = ownHosts();
  const host = url.host.toLowerCase();
  if (own.has(host) || own.has(host.replace(/^www\./, "")) || own.has(`www.${host}`)) return null;
  return url.origin;
}
