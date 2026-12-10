import "server-only";
import net from "node:net";
import os from "node:os";
import { hostKind, LOCAL_SUFFIXES } from "@/lib/page-place";
import { selfAddresses } from "./remote-fetch";
import { servesOthers } from "./serves-others";

/**
 * The Fuobe this install links to (FUOBE_REMOTE_URL), as an origin: the one its people can sign in to and run on
 * (remote-place.ts), and the one it asks for the newest version (update-check.ts). Unset: REMOTE_URL_DEFAULT on an
 * install that runs as a server (`next start`, NODE_ENV production), none on a server started for development
 * (`next dev`) or by a test, which so sends nothing anywhere by itself. Empty: none.
 *
 * `null` means there is no linked Fuobe, and the app is as it is without one: nothing is shown, asked or stored for
 * it. It is null when the setting is empty or isn't an address (https, or http on this computer or a private
 * network), when the address is this install's own (an install never links to itself), and on an install others run
 * on (serves-others.ts), whatever the setting says.
 *
 * While the setting is unset, nothing of the link is sent to the default address until a person here signs in to it
 * (`remoteUrlWritten`): no call, no id of this install, nothing kept for it.
 *
 * An address is this install's own when
 * - FUOBE_ALLOWED_ORIGINS lists its host ("www." counts as the same site);
 * - its host is this machine (one of its addresses: its interfaces, FUOBE_SELF_ADDRESSES, localhost; or its own host
 *   name) at this server's port;
 * - the request being answered came to that host (`host`: its Host and X-Forwarded-Host headers).
 */

export const REMOTE_URL_DEFAULT = "https://fuobe.com";

/** The setting as an origin, whoever asks; null when it is empty or isn't an address. */
export function remoteUrlSetting(): string | null {
  const raw = process.env.FUOBE_REMOTE_URL;
  const s = (raw === undefined ? (process.env.NODE_ENV === "production" ? REMOTE_URL_DEFAULT : "") : raw).trim();
  if (!s || s.length > 300) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (!u.hostname || u.username || u.password) return null;
  if (u.protocol === "https:") return u.origin;
  // Plain http only where nothing public is crossed: this computer, a private network, a local name.
  return u.protocol === "http:" && hostKind(u.hostname) !== "public" ? u.origin : null;
}

/** Did whoever runs this install write the address (FUOBE_REMOTE_URL is set), or is it the one that comes with the app? */
export const remoteUrlWritten = (): boolean => process.env.FUOBE_REMOTE_URL !== undefined;

/** An IP address as compared: an IPv6 one in its one short form, whichever way it was written. */
function sameForm(ip: string): string {
  const bare = ip.toLowerCase().split("%")[0];
  if (!net.isIPv6(bare)) return bare;
  try {
    return new URL(`http://[${bare}]`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return bare;
  }
}

/**
 * The names this machine goes by in an address: its host name, that name's first part, and the first part under the
 * endings a home or office network gives its machines ("studio-pc", "studio-pc.local", "studio-pc.lan").
 */
function ownNames(): Set<string> {
  const out = new Set<string>();
  let full = "";
  try {
    full = os.hostname().trim().toLowerCase().replace(/\.$/, "");
  } catch {
    // No name to compare.
  }
  if (!full) return out;
  const short = full.split(".")[0];
  out.add(full);
  if (short) {
    out.add(short);
    for (const end of LOCAL_SUFFIXES) out.add(`${short}${end}`);
  }
  return out;
}

/** A host as written in a header or a setting ("Studio.example:443", "https://studio.example", "[::1]:3000"): its name and port. */
function hostParts(raw: string): { name: string; port: string } | null {
  const s = raw.trim().toLowerCase();
  if (!s || s === "*") return null;
  try {
    const u = new URL(s.includes("://") ? s : `http://${s}`);
    const name = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").replace(/^www\./, "");
    return name ? { name, port: u.port } : null;
  } catch {
    return null;
  }
}

/** The port an origin is reached at. */
const portOf = (u: URL): string => u.port || (u.protocol === "https:" ? "443" : "80");

/** Is `origin` an address this install is reached at? `hosts`: the hosts the request being answered came to. */
export function ownAddress(origin: string, hosts: readonly (string | null | undefined)[] = []): boolean {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  const name = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").replace(/^www\./, "").toLowerCase();
  const port = portOf(u);
  // A host written with a port is that port only; one written without is every port.
  const same = (h: { name: string; port: string } | null) => !!h && h.name === name && (!h.port || h.port === port);
  for (const raw of (process.env.FUOBE_ALLOWED_ORIGINS ?? "").split(",")) {
    const h = hostParts(raw);
    if (!h) continue;
    // "https://studio.example" names the default port.
    const written = raw.includes("://") && !h.port ? { ...h, port: raw.trim().toLowerCase().startsWith("https://") ? "443" : "80" } : h;
    if (same(written)) return true;
  }
  for (const raw of hosts) {
    for (const part of (raw ?? "").split(",")) if (same(hostParts(part))) return true;
  }
  // This machine, at this server's own port.
  const here = (process.env.PORT ?? "").trim();
  if (here && here === port) {
    if (name === "localhost" || name.endsWith(".localhost")) return true;
    if (net.isIP(name)) {
      if (hostKind(name) === "loopback") return true;
      const ip = sameForm(name);
      for (const own of selfAddresses()) if (sameForm(own) === ip) return true;
    } else if (ownNames().has(name)) return true;
  }
  return false;
}

/** The hosts a request came to. */
export const requestHosts = (request: Request): (string | null)[] => [request.headers.get("host"), request.headers.get("x-forwarded-host")];

/**
 * The linked Fuobe's address, or null when linking is off. `hosts`: the hosts the request being answered came to (none
 * for work no request asked for).
 */
export function remoteUrl(hosts: readonly (string | null | undefined)[] = []): string | null {
  if (servesOthers()) return null;
  const origin = remoteUrlSetting();
  return origin && !ownAddress(origin, hosts) ? origin : null;
}

/** The same, for a request. */
export const remoteUrlFor = (request: Request): string | null => remoteUrl(requestHosts(request));
