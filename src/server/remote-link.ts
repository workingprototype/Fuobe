import "server-only";
import crypto from "node:crypto";
import { ALLOW_PATH, CALLBACK_PATH, CODE_PATH, DEFAULT_APP_NAME, checkRedirect } from "@/lib/account-apps";
import { hostNameOf, type RemoteCode, type RemoteLinkState } from "@/lib/remote-place";
import { cleanPlaceName } from "@/lib/place-name";
import pkg from "../../package.json";
import type { RequestViewer } from "./auth";
import { db } from "./db";
import { installId } from "./install-id";
import { open, seal } from "./secret-box";

/**
 * This install's sign-in to the linked Fuobe (remote-url.ts), kept per person: the owner has one, and with public
 * sign-up on each account has its own.
 *
 * - With a browser: a PKCE pair is made here, the browser opens the linked Fuobe's Allow page, and its answer comes
 *   back to /api/link/callback with the `state` this server made. The code is traded for tokens here.
 * - Without one: this server asks for a code to show, and asks whether it was typed yet.
 *
 * Tokens are sealed (secret-box.ts), never sent to a browser and never logged. An access token is renewed before it
 * ends. A renewal the linked Fuobe refuses leaves the link in the state "again": the person signs in again, and
 * nothing else changes.
 *
 * Every call goes from this server to the one configured address, and a redirect is never followed.
 */

/** Whose link: the owner's, or one account's. */
export type Who = string;
export const OWNER: Who = "owner";
export const whoOf = (viewer: RequestViewer): Who | null => (viewer.kind === "owner" ? OWNER : viewer.kind === "account" ? `account:${viewer.account.id}` : null);
/** The account a link belongs to (null: the owner's). */
export const accountOfWho = (who: Who): string | null => (who.startsWith("account:") ? who.slice(8) : null);

const TABLES = `CREATE TABLE IF NOT EXISTS remote_links (
    who TEXT PRIMARY KEY,
    host TEXT NOT NULL,
    access TEXT,
    refresh TEXT,
    access_until INTEGER NOT NULL DEFAULT 0,
    refresh_until INTEGER NOT NULL DEFAULT 0,
    grant_id TEXT,
    name TEXT,
    account_url TEXT,
    state TEXT NOT NULL DEFAULT 'linked',
    turn_until INTEGER NOT NULL DEFAULT 0,
    runs_cursor TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS remote_link_starts (
    state_hash TEXT PRIMARY KEY,
    who TEXT NOT NULL,
    host TEXT NOT NULL,
    verifier TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    back TEXT,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS remote_link_codes (
    who TEXT PRIMARY KEY,
    host TEXT NOT NULL,
    device TEXT NOT NULL,
    user_code TEXT NOT NULL,
    page TEXT NOT NULL,
    interval_s INTEGER NOT NULL,
    next_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS remote_picks (
    who TEXT PRIMARY KEY,
    pick TEXT,
    auto TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS remote_runs (
    id TEXT PRIMARY KEY,
    who TEXT NOT NULL,
    host TEXT NOT NULL,
    request_id TEXT NOT NULL UNIQUE,
    run_id TEXT,
    state TEXT NOT NULL,
    body_json TEXT NOT NULL,
    shown_json TEXT,
    tries INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL DEFAULT 0,
    event_id TEXT,
    held_json TEXT,
    line_json TEXT,
    moved_from TEXT UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS remote_runs_state ON remote_runs(state, next_at);
  CREATE TABLE IF NOT EXISTS remote_asks (
    id TEXT PRIMARY KEY,
    who TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS remote_files (
    who TEXT NOT NULL,
    host TEXT NOT NULL,
    ref TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    url TEXT,
    PRIMARY KEY (who, host, ref)
  );
  CREATE TABLE IF NOT EXISTS remote_sites (
    host TEXT PRIMARY KEY,
    place_name TEXT,
    linking INTEGER,
    at INTEGER NOT NULL
  );`;

declare global {
  var __fuobeRemoteTables: unknown;
  var __fuobeRemoteRefreshes: Map<string, Promise<string>> | undefined;
  var __fuobeRemoteNone: number | undefined;
}

/** The database with the linked Fuobe's tables: made the first time linking is used, so an install that never links has none. */
export function remoteDb() {
  const d = db();
  if (globalThis.__fuobeRemoteTables !== d) {
    d.exec(TABLES);
    globalThis.__fuobeRemoteTables = d;
    globalThis.__fuobeRemoteNone = undefined;
  }
  return d;
}

/** Are the linked Fuobe's tables there (something was linked or asked once)? Read without making them. */
export function remoteTablesExist(): boolean {
  if (globalThis.__fuobeRemoteTables === db()) return true;
  // (That there are none is kept for a few seconds: lists ask for every row.)
  const now = Date.now();
  if (globalThis.__fuobeRemoteNone && now - globalThis.__fuobeRemoteNone < 5000) return false;
  const there = !!db().prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'remote_runs'").get();
  globalThis.__fuobeRemoteNone = there ? undefined : now;
  return there;
}

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const context = (who: Who, host: string, what: string) => `fuobe:remote-link:v1:${who}:${host}:${what}`;

// ---------------------------------------------------------------------------
// Calls

/** Why a call to the linked Fuobe gave no answer to use. */
export class RemoteError extends Error {
  constructor(
    public readonly kind: "unreachable" | "sign-in-again" | "not-linked",
    message: string,
  ) {
    super(message);
    this.name = "RemoteError";
  }
}

const APP_VERSION = (() => {
  const version = String(pkg.version || "0").trim();
  const build = (process.env.NEXT_PUBLIC_FUOBE_BUILD ?? "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 20);
  return (build ? `${version}+${build}` : version).slice(0, 40);
})();

/** What this app says of itself with every call: its version and commit. A call as a signed-in person adds this install's id (remoteCall). */
export const appVersion = (): string => APP_VERSION;
const appHeaders = (): Record<string, string> => ({ "X-Fuobe-App-Version": APP_VERSION });

/** How long a call may take before it counts as not answered. */
export const REMOTE_TIMEOUT_MS = 20_000;

/**
 * A call to the linked Fuobe: to `host` only (a path on it), with this app's headers, and no redirect followed. A call
 * that isn't answered throws RemoteError("unreachable").
 */
export async function hostFetch(host: string, path: string, init: RequestInit & { timeoutMs?: number; duplex?: "half" } = {}): Promise<Response> {
  const url = new URL(path, host);
  if (url.origin !== host) throw new RemoteError("unreachable", "That address isn't on the linked Fuobe.");
  const { timeoutMs = REMOTE_TIMEOUT_MS, signal, ...rest } = init;
  const timeout = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
  const signals = [signal, timeout].filter((s): s is AbortSignal => !!s);
  try {
    const res = await fetch(url, { ...rest, redirect: "manual", cache: "no-store", headers: { ...appHeaders(), ...(rest.headers as Record<string, string> | undefined) }, ...(signals.length && { signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0] }) });
    // An answer from something in between (a gateway, a redirect to elsewhere) isn't the linked Fuobe's.
    if (res.status >= 300 && res.status < 400) throw new RemoteError("unreachable", "The linked Fuobe sent the call elsewhere.");
    if (res.status === 502 || res.status === 504 || res.status === 520 || res.status === 521 || res.status === 522 || res.status === 523 || res.status === 524) {
      await res.body?.cancel().catch(() => {});
      throw new RemoteError("unreachable", "The linked Fuobe isn't answering.");
    }
    return res;
  } catch (e) {
    if (e instanceof RemoteError) throw e;
    throw new RemoteError("unreachable", "The linked Fuobe isn't answering.");
  }
}

// ---------------------------------------------------------------------------
// What the linked Fuobe says of itself

const SITE_KEEP_MS = 10 * 60_000;

/** The name people read for the linked Fuobe: its own when it gave one (kept), else its name from the address. */
export function remotePlaceName(host: string): string {
  if (remoteTablesExist()) {
    const row = remoteDb().prepare("SELECT place_name FROM remote_sites WHERE host = ?").get(host) as { place_name: string | null } | undefined;
    const kept = cleanPlaceName(row?.place_name);
    if (kept) return kept;
  }
  return hostNameOf(host);
}

/**
 * Ask the linked Fuobe what it offers before sign-in (`GET /api/v1/site`), at most every ten minutes: its name is
 * kept. The call says this app's version and nothing of this install. Never throws: with no answer, what was kept stays.
 */
export async function readRemoteSite(host: string, o: { fresh?: boolean } = {}): Promise<{ placeName: string; linking: boolean | null }> {
  const d = remoteDb();
  const row = d.prepare("SELECT place_name, linking, at FROM remote_sites WHERE host = ?").get(host) as { place_name: string | null; linking: number | null; at: number } | undefined;
  if (row && !o.fresh && Date.now() - row.at < SITE_KEEP_MS) return { placeName: remotePlaceName(host), linking: row.linking === null ? null : !!row.linking };
  try {
    const res = await hostFetch(host, "/api/v1/site", { timeoutMs: 8000 });
    if (res.ok) {
      const site = (await res.json().catch(() => null)) as { placeName?: unknown; linking?: unknown } | null;
      const name = cleanPlaceName(site?.placeName);
      const linking = typeof site?.linking === "boolean" ? site.linking : null;
      d.prepare("INSERT INTO remote_sites (host, place_name, linking, at) VALUES (?, ?, ?, ?) ON CONFLICT(host) DO UPDATE SET place_name = COALESCE(excluded.place_name, place_name), linking = excluded.linking, at = excluded.at").run(
        host,
        name,
        linking === null ? null : linking ? 1 : 0,
        Date.now(),
      );
      return { placeName: name ?? remotePlaceName(host), linking };
    }
    await res.body?.cancel().catch(() => {});
  } catch {
    // Not answered: what was kept stays.
  }
  // Asked again in a minute, not on every page.
  if (row) d.prepare("UPDATE remote_sites SET at = ? WHERE host = ?").run(Date.now() - SITE_KEEP_MS + 60_000, host);
  else d.prepare("INSERT OR IGNORE INTO remote_sites (host, place_name, linking, at) VALUES (?, NULL, NULL, ?)").run(host, Date.now() - SITE_KEEP_MS + 60_000);
  return { placeName: remotePlaceName(host), linking: row?.linking === null || row?.linking === undefined ? null : !!row.linking };
}

// ---------------------------------------------------------------------------
// The link, as kept

interface LinkRow {
  who: string;
  host: string;
  access: string | null;
  refresh: string | null;
  access_until: number;
  refresh_until: number;
  grant_id: string | null;
  name: string | null;
  account_url: string | null;
  state: "linked" | "again";
  turn_until: number;
}

const linkRow = (who: Who, host: string): LinkRow | undefined => {
  if (!remoteTablesExist()) return undefined;
  const row = remoteDb().prepare("SELECT * FROM remote_links WHERE who = ?").get(who) as LinkRow | undefined;
  // A link made with another address isn't this one's.
  return row && row.host === host ? row : undefined;
};

export interface LinkView {
  state: RemoteLinkState;
  name?: string;
  accountUrl?: string;
}

/** Where a person's link to `host` stands, read from what is kept (no call). */
export function linkView(who: Who, host: string, now = Date.now()): LinkView {
  const row = linkRow(who, host);
  if (!row) return { state: "none" };
  const again = row.state === "again" || !row.refresh || row.refresh_until <= now;
  return { state: again ? "again" : "linked", ...(row.name && { name: row.name }), ...(row.account_url && { accountUrl: row.account_url }) };
}

/** Is the person signed in to `host` now? */
export const linked = (who: Who, host: string): boolean => linkView(who, host).state === "linked";

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  refresh_expires_in: number;
  grant_id?: string;
}

function tokensOf(v: unknown): Tokens | null {
  const t = (v ?? {}) as Record<string, unknown>;
  if (typeof t.access_token !== "string" || typeof t.refresh_token !== "string" || t.access_token.length > 400 || t.refresh_token.length > 400) return null;
  const secs = (n: unknown, none: number) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : none);
  return {
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    expires_in: secs(t.expires_in, 3600),
    refresh_expires_in: secs(t.refresh_expires_in, 30 * 24 * 3600),
    ...(typeof t.grant_id === "string" && t.grant_id.length <= 64 && { grant_id: t.grant_id }),
  };
}

function keepTokens(who: Who, host: string, t: Tokens, now = Date.now()): void {
  remoteDb()
    .prepare(
      `INSERT INTO remote_links (who, host, access, refresh, access_until, refresh_until, grant_id, state, turn_until, created_at, updated_at)
       VALUES (@who, @host, @access, @refresh, @access_until, @refresh_until, @grant_id, 'linked', 0, @now, @now)
       ON CONFLICT(who) DO UPDATE SET host = excluded.host, access = excluded.access, refresh = excluded.refresh, access_until = excluded.access_until,
         refresh_until = excluded.refresh_until, grant_id = COALESCE(excluded.grant_id, grant_id), state = 'linked', turn_until = 0, updated_at = excluded.updated_at,
         name = CASE WHEN remote_links.host = excluded.host THEN name ELSE NULL END, account_url = CASE WHEN remote_links.host = excluded.host THEN account_url ELSE NULL END`,
    )
    .run({
      who,
      host,
      access: seal(t.access_token, context(who, host, "access")),
      refresh: seal(t.refresh_token, context(who, host, "refresh")),
      access_until: now + t.expires_in * 1000,
      refresh_until: now + t.refresh_expires_in * 1000,
      grant_id: t.grant_id ?? null,
      now,
    });
}

/**
 * Keep the pair a renewal gave, only while the link that sent it is still here and holds the turn (`turn_until`): a
 * sign-out, a new sign-in or a call for a new sign-in while the renewal was on its way is never undone by it. False:
 * nothing was kept.
 */
function keepRenewed(who: Who, host: string, t: Tokens, now = Date.now()): boolean {
  return (
    remoteDb()
      .prepare(
        `UPDATE remote_links SET access = @access, refresh = @refresh, access_until = @access_until, refresh_until = @refresh_until,
           grant_id = COALESCE(@grant_id, grant_id), state = 'linked', turn_until = 0, updated_at = @now
         WHERE who = @who AND host = @host AND state = 'linked' AND turn_until > 0`,
      )
      .run({
        who,
        host,
        access: seal(t.access_token, context(who, host, "access")),
        refresh: seal(t.refresh_token, context(who, host, "refresh")),
        access_until: now + t.expires_in * 1000,
        refresh_until: now + t.refresh_expires_in * 1000,
        grant_id: t.grant_id ?? null,
        now,
      }).changes > 0
  );
}

/** End on the linked Fuobe a link this install no longer keeps (best effort: unanswered, it ends when its tokens run out). */
async function revokeThere(host: string, token: string): Promise<void> {
  try {
    const res = await hostFetch(host, "/api/v1/link/revoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }), timeoutMs: 10_000 });
    await res.body?.cancel().catch(() => {});
  } catch {
    // Not answered: the link there ends by itself when its tokens run out.
  }
}

/** The link asks for a new sign-in: its tokens go, and what the person made and set stays. */
export function markSignInAgain(who: Who, host: string): void {
  if (!remoteTablesExist()) return;
  remoteDb().prepare("UPDATE remote_links SET state = 'again', access = NULL, refresh = NULL, access_until = 0, turn_until = 0, updated_at = ? WHERE who = ? AND host = ?").run(Date.now(), who, host);
}

/** Forget a person's link (their sign-out, or their account is gone). */
export function forgetLink(who: Who): void {
  if (!remoteTablesExist()) return;
  const d = remoteDb();
  d.prepare("DELETE FROM remote_links WHERE who = ?").run(who);
  d.prepare("DELETE FROM remote_link_starts WHERE who = ?").run(who);
  d.prepare("DELETE FROM remote_link_codes WHERE who = ?").run(who);
  d.prepare("DELETE FROM remote_files WHERE who = ?").run(who);
  d.prepare("DELETE FROM remote_asks WHERE who = ?").run(who);
}

// ---------------------------------------------------------------------------
// Tokens that stay fresh

/** An access token is renewed this long before it ends. */
export const RENEW_BEFORE_MS = 5 * 60_000;
/** How long one process holds the turn to renew (a renewal sent twice ends the link on the other side). */
const TURN_MS = 30_000;

type TokenAnswer = { ok: true; tokens: Tokens } | { ok: false; refused: boolean; code?: string; interval?: number };

async function tokenCall(host: string, body: Record<string, string>): Promise<TokenAnswer> {
  const res = await hostFetch(host, "/api/v1/link/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok) {
    const tokens = tokensOf(json);
    if (tokens) return { ok: true, tokens };
    throw new RemoteError("unreachable", "The linked Fuobe's answer couldn't be read.");
  }
  // Told to slow down, or the service is away for a moment: not a refusal of the link.
  if (res.status === 429 || res.status >= 500) throw new RemoteError("unreachable", "The linked Fuobe is busy.");
  return { ok: false, refused: true, ...(typeof json?.code === "string" && { code: json.code }), ...(typeof json?.interval === "number" && { interval: json.interval }) };
}

async function renew(who: Who, host: string): Promise<string> {
  const d = remoteDb();
  const until = Date.now() + 15_000;
  for (;;) {
    const now = Date.now();
    // The turn is taken in one step: two processes on one database never both send the same refresh token.
    const took = d
      .transaction((): { refresh: string } | { access: string } | "wait" | "again" => {
        const row = d.prepare("SELECT * FROM remote_links WHERE who = ?").get(who) as LinkRow | undefined;
        if (!row || row.host !== host || row.state === "again" || !row.refresh) return "again";
        if (row.access && row.access_until - RENEW_BEFORE_MS > now) {
          const access = open(row.access, context(who, host, "access"));
          if (access) return { access };
        }
        if (row.refresh_until <= now) return "again";
        if (row.turn_until > now) return "wait";
        const refresh = open(row.refresh, context(who, host, "refresh"));
        if (!refresh) return "again";
        d.prepare("UPDATE remote_links SET turn_until = ? WHERE who = ?").run(now + TURN_MS, who);
        return { refresh };
      })
      .immediate();
    if (took === "again") {
      markSignInAgain(who, host);
      throw new RemoteError("sign-in-again", "Sign in again to keep going.");
    }
    if (took === "wait") {
      if (Date.now() > until) throw new RemoteError("unreachable", "The linked Fuobe isn't answering.");
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    if ("access" in took) return took.access;
    let answer: TokenAnswer;
    try {
      answer = await tokenCall(host, { grant_type: "refresh_token", refresh_token: took.refresh });
    } catch (e) {
      // Not answered: the turn is given back, and the same token is sent at the next try.
      d.prepare("UPDATE remote_links SET turn_until = 0 WHERE who = ?").run(who);
      throw e;
    }
    if (!answer.ok) {
      // (Only the link that sent it: one made by a new sign-in meanwhile stays as it is.)
      d.prepare("UPDATE remote_links SET state = 'again', access = NULL, refresh = NULL, access_until = 0, turn_until = 0, updated_at = ? WHERE who = ? AND host = ? AND turn_until > 0").run(Date.now(), who, host);
      throw new RemoteError("sign-in-again", "Sign in again to keep going.");
    }
    if (!keepRenewed(who, host, answer.tokens)) {
      // Signed out here while the renewal was on its way: the pair it gave ends there too, and nothing comes back here.
      if (!d.prepare("SELECT 1 FROM remote_links WHERE who = ?").get(who)) await revokeThere(host, answer.tokens.refresh_token);
      throw new RemoteError("not-linked", "Sign in first.");
    }
    return answer.tokens.access_token;
  }
}

/** The person's access token for `host`, renewed first when it is near its end. Throws RemoteError. */
export async function accessToken(who: Who, host: string, o: { fresh?: boolean } = {}): Promise<string> {
  const row = linkRow(who, host);
  if (!row) throw new RemoteError("not-linked", "Sign in first.");
  if (row.state === "again" || !row.refresh) throw new RemoteError("sign-in-again", "Sign in again to keep going.");
  if (!o.fresh && row.access && row.access_until - RENEW_BEFORE_MS > Date.now()) {
    const access = open(row.access, context(who, host, "access"));
    if (access) return access;
  }
  if (o.fresh) remoteDb().prepare("UPDATE remote_links SET access_until = 0 WHERE who = ? AND host = ? AND turn_until <= ?").run(who, host, Date.now());
  // One renewal at a time for a person in this process.
  const going = (globalThis.__fuobeRemoteRefreshes ??= new Map());
  const key = `${who} ${host}`;
  let p = going.get(key);
  if (!p) {
    p = renew(who, host).finally(() => going.delete(key));
    going.set(key, p);
  }
  return p;
}

/**
 * A call to the linked Fuobe as the person: with their access token, renewed when it is near its end. An answer that
 * says the token isn't live is tried once more with a new one; refused again, the link asks for a new sign-in
 * (RemoteError "sign-in-again").
 */
export async function remoteCall(who: Who, host: string, path: string, init: RequestInit & { timeoutMs?: number; duplex?: "half"; once?: boolean } = {}): Promise<Response> {
  const { once, ...rest } = init;
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken(who, host, { fresh: attempt > 0 });
    const res = await hostFetch(host, path, { ...rest, headers: { ...(rest.headers as Record<string, string> | undefined), "X-Fuobe-Install": installId(), Authorization: `Bearer ${token}` } });
    if (res.status !== 401) return res;
    await res.body?.cancel().catch(() => {});
    // (A body that is a stream can't be sent a second time: its caller tries again.)
    if (attempt > 0 || once) {
      if (attempt > 0) {
        // Given up here: the link is ended there too, so it never stays live there with nothing here to end it.
        const kept = linkRow(who, host);
        const refresh = kept?.refresh ? open(kept.refresh, context(who, host, "refresh")) : null;
        markSignInAgain(who, host);
        if (refresh) await revokeThere(host, refresh);
      }
      throw new RemoteError(attempt > 0 ? "sign-in-again" : "unreachable", "Sign in again to keep going.");
    }
  }
}

/** Read who the person is on the linked Fuobe (`GET /api/v1/account`) and keep the name and the account's page. */
export async function readAccount(who: Who, host: string): Promise<LinkView> {
  const res = await remoteCall(who, host, "/api/v1/account");
  if (res.ok) {
    const a = (await res.json().catch(() => null)) as { name?: unknown; accountUrl?: unknown } | null;
    const name = typeof a?.name === "string" && a.name.length <= 200 ? a.name.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
    const accountUrl = hostPage(host, a?.accountUrl);
    remoteDb().prepare("UPDATE remote_links SET name = ?, account_url = ?, updated_at = ? WHERE who = ? AND host = ?").run(name || null, accountUrl ?? null, Date.now(), who, host);
  } else await res.body?.cancel().catch(() => {});
  return linkView(who, host);
}

/** An address the linked Fuobe gave, to open in a browser: kept only when it is a page of that Fuobe itself. */
export function hostPage(host: string, raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw || raw.length > 600) return undefined;
  try {
    const u = new URL(raw);
    return u.origin === host && !u.username && !u.password ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** An address the linked Fuobe gave for a link or a button: that Fuobe's own page, or any https address. */
export function openableUrl(host: string, raw: unknown): string | undefined {
  const own = hostPage(host, raw);
  if (own) return own;
  if (typeof raw !== "string" || raw.length > 600) return undefined;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Sign in with a browser

/** How long an Allow page may take to come back. */
const START_MS = 20 * 60_000;

/** A path of this app a sign-in comes back to (anything else: Settings). */
export function backPath(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 300 || !raw.startsWith("/") || raw.startsWith("//") || /[\\\u0000-\u001f]/.test(raw)) return "/";
  try {
    const u = new URL(raw, "http://x");
    return u.origin === "http://x" ? `${u.pathname}${u.search}` : "/";
  } catch {
    return "/";
  }
}

/** Can the linked Fuobe send its answer to this install's own address (`site`: its origin as the browser reached it)? */
export const canRedirect = (site: string): boolean => checkRedirect(`${site}${CALLBACK_PATH}`).ok;

/**
 * Start a sign-in with a browser: the address of the linked Fuobe's Allow page to open. The PKCE verifier and the
 * state are kept here (the verifier sealed, the state as its hash) until the answer comes back.
 */
export function startBrowserLink(who: Who, host: string, site: string, back: unknown, now = Date.now()): string | null {
  const redirect = checkRedirect(`${site}${CALLBACK_PATH}`);
  if (!redirect.ok) return null;
  const d = remoteDb();
  const verifier = crypto.randomBytes(48).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const state = crypto.randomBytes(24).toString("base64url");
  d.prepare("DELETE FROM remote_link_starts WHERE expires_at <= ? OR (who = ? AND expires_at <= ?)").run(now, who, now);
  // A person has a few sign-ins open at most (two tabs): the oldest go.
  const open_ = d.prepare("SELECT state_hash FROM remote_link_starts WHERE who = ? ORDER BY expires_at DESC LIMIT -1 OFFSET 4").pluck().all(who) as string[];
  for (const h of open_) d.prepare("DELETE FROM remote_link_starts WHERE state_hash = ?").run(h);
  d.prepare("INSERT INTO remote_link_starts (state_hash, who, host, verifier, redirect_uri, back, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    sha256(state),
    who,
    host,
    seal(verifier, context(who, host, "verifier")),
    redirect.redirectUri,
    backPath(back),
    now + START_MS,
  );
  const q = new URLSearchParams({ redirect_uri: redirect.redirectUri, code_challenge: challenge, code_challenge_method: "S256", state, app_name: DEFAULT_APP_NAME, app_version: APP_VERSION, install_id: installId() });
  return `${host}${ALLOW_PATH}?${q.toString()}`;
}

export type FinishResult = { ok: true; back: string } | { ok: false; why: "state" | "denied" | "ended" | "unreachable"; back: string };

/**
 * The Allow page's answer, as it came back to /api/link/callback: the state must be one this server made for this very
 * person, used once. Then the code is traded for tokens, and the account's name is read.
 */
export async function finishBrowserLink(who: Who | null, host: string, q: { state: string | null; code: string | null; error: string | null }, now = Date.now()): Promise<FinishResult> {
  const state = q.state ?? "";
  if (!who || !state || state.length > 200 || !remoteTablesExist()) return { ok: false, why: "state", back: "/" };
  const d = remoteDb();
  const row = d
    .transaction(() => {
      const r = d.prepare("SELECT * FROM remote_link_starts WHERE state_hash = ?").get(sha256(state)) as { who: string; host: string; verifier: string; redirect_uri: string; back: string | null; expires_at: number } | undefined;
      // Used once, whatever comes of it.
      if (r) d.prepare("DELETE FROM remote_link_starts WHERE state_hash = ?").run(sha256(state));
      return r;
    })
    .immediate();
  if (!row || row.who !== who || row.host !== host || row.expires_at <= now) return { ok: false, why: "state", back: "/" };
  const back = backPath(row.back);
  if (q.error || !q.code) return { ok: false, why: "denied", back };
  const verifier = open(row.verifier, context(who, host, "verifier"));
  if (!verifier || q.code.length > 200) return { ok: false, why: "ended", back };
  try {
    const answer = await tokenCall(host, { grant_type: "authorization_code", code: q.code, code_verifier: verifier, redirect_uri: row.redirect_uri });
    if (!answer.ok) return { ok: false, why: "ended", back };
    keepTokens(who, host, answer.tokens);
  } catch {
    return { ok: false, why: "unreachable", back };
  }
  d.prepare("DELETE FROM remote_link_codes WHERE who = ?").run(who);
  await readAccount(who, host).catch(() => {});
  return { ok: true, back };
}

// ---------------------------------------------------------------------------
// Sign in with a code

/** The code that waits to be typed for a person, while it lasts. */
export function waitingCode(who: Who, host: string, now = Date.now()): RemoteCode | null {
  if (!remoteTablesExist()) return null;
  const row = remoteDb().prepare("SELECT host, user_code, page, expires_at FROM remote_link_codes WHERE who = ?").get(who) as { host: string; user_code: string; page: string; expires_at: number } | undefined;
  return row && row.host === host && row.expires_at > now ? { code: row.user_code, page: row.page, until: row.expires_at } : null;
}

/** Ask the linked Fuobe for a code to show. Throws RemoteError when it isn't answered. */
export async function startCode(who: Who, host: string, now = Date.now()): Promise<RemoteCode | { refused: true }> {
  const res = await hostFetch(host, "/api/v1/link/device", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app_name: DEFAULT_APP_NAME, app_version: APP_VERSION, install_id: installId() }) });
  const a = (await res.json().catch(() => null)) as { device_code?: unknown; user_code?: unknown; verification_uri?: unknown; expires_in?: unknown; interval?: unknown } | null;
  if (res.status === 429 || res.status >= 500) throw new RemoteError("unreachable", "The linked Fuobe is busy.");
  if (!res.ok || typeof a?.device_code !== "string" || typeof a.user_code !== "string" || a.device_code.length > 200 || !/^[A-Z0-9-]{4,20}$/.test(a.user_code)) return { refused: true };
  const expires = typeof a.expires_in === "number" && a.expires_in > 0 ? Math.min(a.expires_in, 3600) : 600;
  const interval = typeof a.interval === "number" && a.interval >= 1 ? Math.min(60, Math.ceil(a.interval)) : 5;
  // The page to open is one of the linked Fuobe's own, whatever the answer says.
  const page = hostPage(host, a.verification_uri) ?? `${host}${CODE_PATH}`;
  remoteDb()
    .prepare(
      `INSERT INTO remote_link_codes (who, host, device, user_code, page, interval_s, next_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(who) DO UPDATE SET host = excluded.host, device = excluded.device, user_code = excluded.user_code, page = excluded.page, interval_s = excluded.interval_s, next_at = excluded.next_at, expires_at = excluded.expires_at`,
    )
    .run(who, host, seal(a.device_code, context(who, host, "device")), a.user_code, page, interval, now + interval * 1000, now + expires * 1000);
  return { code: a.user_code, page, until: now + expires * 1000 };
}

export type CodePoll = "linked" | "waiting" | "denied" | "ended";

/**
 * Ask whether the code was typed yet, no more often than the linked Fuobe said. "linked": the tokens are kept and the
 * code is gone. "denied" and "ended": the code is gone, and a new one is asked for.
 */
export async function pollCode(who: Who, host: string, now = Date.now()): Promise<CodePoll> {
  if (!remoteTablesExist()) return "ended";
  const d = remoteDb();
  const row = d.prepare("SELECT * FROM remote_link_codes WHERE who = ?").get(who) as { host: string; device: string; interval_s: number; next_at: number; expires_at: number } | undefined;
  if (!row || row.host !== host) return linked(who, host) ? "linked" : "ended";
  if (row.expires_at <= now) {
    d.prepare("DELETE FROM remote_link_codes WHERE who = ?").run(who);
    return "ended";
  }
  if (row.next_at > now) return "waiting";
  // The next ask is noted first, so two tabs never ask at once.
  if (!d.prepare("UPDATE remote_link_codes SET next_at = ? WHERE who = ? AND next_at = ?").run(now + row.interval_s * 1000, who, row.next_at).changes) return "waiting";
  const device = open(row.device, context(who, host, "device"));
  if (!device) {
    d.prepare("DELETE FROM remote_link_codes WHERE who = ?").run(who);
    return "ended";
  }
  let answer: TokenAnswer;
  try {
    answer = await tokenCall(host, { grant_type: "device_code", device_code: device });
  } catch {
    return "waiting";
  }
  if (answer.ok) {
    keepTokens(who, host, answer.tokens);
    d.prepare("DELETE FROM remote_link_codes WHERE who = ?").run(who);
    await readAccount(who, host).catch(() => {});
    return "linked";
  }
  if (answer.code === "pending") return "waiting";
  if (answer.code === "slow_down") {
    const interval = Math.min(60, Math.max(row.interval_s + 5, Math.ceil(answer.interval ?? 0)));
    d.prepare("UPDATE remote_link_codes SET interval_s = ?, next_at = ? WHERE who = ?").run(interval, Date.now() + interval * 1000, who);
    return "waiting";
  }
  d.prepare("DELETE FROM remote_link_codes WHERE who = ?").run(who);
  return answer.code === "denied" ? "denied" : "ended";
}

/** Drop a code that waits (the person closed it, or chose the browser instead). */
export function dropCode(who: Who): void {
  if (remoteTablesExist()) remoteDb().prepare("DELETE FROM remote_link_codes WHERE who = ?").run(who);
}

// ---------------------------------------------------------------------------
// Sign out

/**
 * Sign out: the link ends on the linked Fuobe (`POST /api/v1/link/revoke`, with a token of the link), and its tokens
 * are forgotten here. Whatever the other side answers, nothing of the link is kept here. `last`: what is still said
 * there as the person before the link ends (their going runs are stopped), with a call that is theirs.
 */
export async function signOut(who: Who, host: string, last?: (call: (path: string, init?: RequestInit) => Promise<Response>) => Promise<void>): Promise<void> {
  const row = linkRow(who, host);
  let refresh = row?.refresh ? open(row.refresh, context(who, host, "refresh")) : null;
  let access = row?.access && row.access_until > Date.now() ? open(row.access, context(who, host, "access")) : null;
  forgetLink(who);
  if (!refresh && !access) return;
  try {
    if (last) {
      // The person's access token ran out: one renewal, for the calls that are still theirs to make.
      if (!access && refresh) {
        const renewed = await tokenCall(host, { grant_type: "refresh_token", refresh_token: refresh });
        if (renewed.ok) {
          access = renewed.tokens.access_token;
          refresh = renewed.tokens.refresh_token;
        }
      }
      const token = access;
      if (token) await last((path, init) => hostFetch(host, path, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), "X-Fuobe-Install": installId(), Authorization: `Bearer ${token}` } })).catch(() => {});
    }
    const res = await hostFetch(host, "/api/v1/link/revoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: refresh ?? access }) });
    await res.body?.cancel().catch(() => {});
  } catch {
    // Not answered: the link there ends by itself when its tokens run out.
  }
}
