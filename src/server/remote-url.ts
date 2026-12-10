import "server-only";

/** The Fuobe an install that runs as a server links to when FUOBE_REMOTE_URL isn't set. */
const DEFAULT_REMOTE = "https://fuobe.com";

/**
 * The address to use when FUOBE_REMOTE_URL isn't set: the default for an install that runs as a server (`next start`,
 * NODE_ENV "production"), and none for a server started for development (`next dev`) or by a test. Such a server
 * links to a Fuobe only when it is told one, so it sends nothing anywhere by itself.
 */
const unsetRemote = (): string => (process.env.NODE_ENV === "production" ? DEFAULT_REMOTE : "");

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
 * The address of the Fuobe this install links to, as an origin: FUOBE_REMOTE_URL, or, when it isn't set,
 * https://fuobe.com for an install that runs as a server and none for a development server. Null means off: there is
 * no address, it isn't an http(s) address, or it is this install's own.
 */
export function remoteUrl(): string | null {
  const raw = process.env.FUOBE_REMOTE_URL;
  const value = (raw === undefined ? unsetRemote() : raw).trim();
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
