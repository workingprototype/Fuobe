import "server-only";
import crypto from "node:crypto";
import {
  ACCESS_PREFIX,
  ACCESS_TOKEN_S,
  APP_SCOPES,
  CHALLENGE,
  checkRedirect,
  cleanAppName,
  CODE_S,
  DEVICE_INTERVAL_S,
  DEVICE_MAX_INTERVAL_S,
  DEVICE_S,
  DEVICE_SLOWER_S,
  normalizeUserCode,
  REFRESH_PREFIX,
  REFRESH_RETRY_S,
  REFRESH_TOKEN_S,
  USER_CODE_ALPHABET,
  USER_CODE_LENGTH,
  VERIFIER,
  type AppScope,
  type LinkRequest,
} from "@/lib/account-apps";
import { db } from "./db";

/**
 * Linked apps, as stored (ACCOUNT_APP_TABLES in src/server/db.ts; docs/public-signup.md "Linked apps").
 *
 * - A grant: one app an account allowed, with its name, its address (none when it was linked with a typed code), its
 *   version, its install id and its scopes. Removing it (the account's Remove, or the app ending its own link with
 *   any of its tokens) deletes it with its tokens, at once.
 * - Its tokens, by their SHA-256 only: an access token (an hour) and a refresh token. A refresh gives a new pair and
 *   ends the old refresh token; a refresh token sent a second time ends the whole grant. Except when the answer to its
 *   use was lost: sent again within REFRESH_RETRY_S, while the link wasn't used since (no token of it), it gives a new
 *   pair and the pair the lost answer gave ends (each pair notes the refresh token it was given for, `from_hash`). An
 *   access token's use is noted (`used_at`: its first use, and again after each renewal of its link), so "used
 *   since" is known.
 * - Codes that wait: the code an Allow answers with (a minute, once), and a typed code with the code its app asks by
 *   (ten minutes). Rows go when their time has passed.
 *
 * No token or code is ever stored or logged: what is stored and looked up is its hash.
 */

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const random = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
const newId = () => crypto.randomBytes(9).toString("hex");

const ACCESS_SHAPE = /^fuobe_app_[A-Za-z0-9_-]{43}$/;
const REFRESH_SHAPE = /^fuobe_apr_[A-Za-z0-9_-]{43}$/;
const SECRET_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** The most apps an account has linked at once: past it, the ones used longest ago are removed. */
export const MAX_GRANTS = 50;
/** Codes an account's Allow presses may have waiting at once. */
const MAX_CODES = 20;
/** Typed codes that may wait at once on an install. */
export const MAX_DEVICES = 5000;
/** How often a grant's use is written down. */
const TOUCH_MS = 10 * 60_000;
const SWEEP_MS = 60_000;

export interface AppGrant {
  id: string;
  accountId: string;
  appName: string;
  /** The app's origin; null for an app linked with a typed code. */
  appAddress: string | null;
  appVersion: string | null;
  installId: string | null;
  scopes: AppScope[];
  createdAt: number;
  lastUsedAt: number | null;
  /**
   * Which app this is across its links (appKeyOf): the same for every link of one install of an app to one account,
   * so its request ids (link-runs.ts) stay its own when it signs in again. Set when the link is made; a link that takes
   * the place of an earlier one keeps that one's key.
   */
  appKey: string;
}

interface GrantRow {
  id: string;
  account_id: string;
  app_name: string;
  app_address: string | null;
  app_version: string | null;
  install_id: string | null;
  scopes_json: string;
  created_at: number;
  last_used_at: number | null;
  app_key: string | null;
}

/**
 * The key of an app across its links: one install of an app (its address, none for a typed code, and the install id
 * it named when it was linked) on one account, as a link that takes the place of an earlier one is matched
 * (createGrant). An app that named no install can't be told from another app at the same address: its key is its
 * link's own id. (db.ts makes the same key for links made before keys were kept.)
 */
export const appKeyOf = (grantId: string, accountId: string, appAddress: string | null, installId: string | null): string =>
  installId ? JSON.stringify([accountId, appAddress ?? "", installId]) : grantId;

function scopesOf(json: string): AppScope[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? APP_SCOPES.filter((s) => v.includes(s)) : [];
  } catch {
    return [];
  }
}

const grantFrom = (r: GrantRow): AppGrant => ({
  id: r.id,
  accountId: r.account_id,
  appName: r.app_name,
  appAddress: r.app_address,
  appVersion: r.app_version,
  installId: r.install_id,
  scopes: scopesOf(r.scopes_json),
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  // A link written by a release from before keys were kept has none yet: the key the next start gives it (db.ts).
  appKey: r.app_key ?? appKeyOf(r.id, r.account_id, r.app_address, r.install_id),
});

/** The tokens an app is given: the only time either is seen. */
export interface AppTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  refreshExpiresIn: number;
  grant: AppGrant;
}

declare global {
  var __fuobeAppsSwept: number | undefined;
  var __fuobeAppsTouched: Map<string, number> | undefined;
}

/** A grant with a token that still works: an app whose refresh token ran out has none. */
const LIVE = "EXISTS (SELECT 1 FROM account_app_tokens t WHERE t.grant_id = account_app_grants.id AND t.expires_at > ?)";

/** Inside a transaction: grants with no token that still works are deleted (one account's, or everyone's). */
function dropSpent(now: number, accountId?: string): void {
  const d = db();
  const ids = (
    accountId === undefined
      ? d.prepare(`SELECT id FROM account_app_grants WHERE NOT ${LIVE}`).pluck().all(now)
      : d.prepare(`SELECT id FROM account_app_grants WHERE account_id = ? AND NOT ${LIVE}`).pluck().all(accountId, now)
  ) as string[];
  for (const id of ids) endGrant(id);
}

/** Inside a transaction: rows whose time has passed go, and grants with no token left. At most once a minute. */
function sweep(now: number): void {
  if (now - (globalThis.__fuobeAppsSwept ?? 0) < SWEEP_MS) return;
  globalThis.__fuobeAppsSwept = now;
  const d = db();
  d.prepare("DELETE FROM account_app_tokens WHERE expires_at <= ?").run(now);
  dropSpent(now);
  d.prepare("DELETE FROM account_app_codes WHERE expires_at <= ?").run(now - 10 * 60_000);
  d.prepare("DELETE FROM account_app_devices WHERE expires_at <= ?").run(now - 10 * 60_000);
}

/** One change, with the write lock held from its first read (a second server on the same database waits its turn). */
const write = <T,>(fn: () => T): T => db().transaction(fn).immediate();

// ---------------------------------------------------------------------------
// PKCE

/** The verifier is the one whose SHA-256 the app sent as its challenge (RFC 7636, S256). */
export function pkceMatches(verifier: string | null | undefined, challenge: string): boolean {
  if (!verifier || !VERIFIER.test(verifier) || !CHALLENGE.test(challenge)) return false;
  const made = Buffer.from(crypto.createHash("sha256").update(verifier).digest("base64url"));
  const want = Buffer.from(challenge);
  return made.length === want.length && crypto.timingSafeEqual(made, want);
}

// ---------------------------------------------------------------------------
// Grants and tokens

/** Inside a transaction: a grant and its tokens are deleted. */
function endGrant(id: string): boolean {
  const d = db();
  d.prepare("DELETE FROM account_app_tokens WHERE grant_id = ?").run(id);
  return d.prepare("DELETE FROM account_app_grants WHERE id = ?").run(id).changes > 0;
}

/** Inside a transaction: a new pair of tokens for a grant. `fromHash`: the refresh token whose use it answers. */
function issueTokens(grant: AppGrant, now: number, fromHash: string | null = null): AppTokens {
  const accessToken = `${ACCESS_PREFIX}${random()}`;
  const refreshToken = `${REFRESH_PREFIX}${random()}`;
  const add = db().prepare("INSERT INTO account_app_tokens (hash, grant_id, kind, created_at, expires_at, from_hash) VALUES (?, ?, ?, ?, ?, ?)");
  add.run(sha256(accessToken), grant.id, "access", now, now + ACCESS_TOKEN_S * 1000, fromHash);
  add.run(sha256(refreshToken), grant.id, "refresh", now, now + REFRESH_TOKEN_S * 1000, fromHash);
  return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_S, refreshExpiresIn: REFRESH_TOKEN_S, grant };
}

interface AppFacts {
  appName: string;
  appAddress: string | null;
  appVersion: string | null;
  installId: string | null;
}

/**
 * Inside a transaction: a new grant with its first tokens. The same install of the same app linked to this account
 * before takes its place (the earlier one ends, and the new one keeps its key, also when that install id came to the
 * earlier link after it was made), and past MAX_GRANTS the ones used longest ago end.
 */
function createGrant(accountId: string, app: AppFacts, now: number): AppTokens {
  const d = db();
  dropSpent(now, accountId);
  let key: string | null = null;
  if (app.installId) {
    const earlier = d
      .prepare("SELECT * FROM account_app_grants WHERE account_id = ? AND install_id = ? AND COALESCE(app_address, '') = ? ORDER BY created_at DESC, rowid DESC")
      .all(accountId, app.installId, app.appAddress ?? "") as GrantRow[];
    key = earlier.length ? grantFrom(earlier[0]).appKey : null;
    for (const g of earlier) endGrant(g.id);
  }
  const id = newId();
  const row: GrantRow = {
    id,
    account_id: accountId,
    app_name: app.appName,
    app_address: app.appAddress,
    app_version: app.appVersion,
    install_id: app.installId,
    scopes_json: JSON.stringify(APP_SCOPES),
    created_at: now,
    last_used_at: null,
    app_key: key ?? appKeyOf(id, accountId, app.appAddress, app.installId),
  };
  d.prepare(
    "INSERT INTO account_app_grants (id, account_id, app_name, app_address, app_version, install_id, scopes_json, created_at, app_key) VALUES (@id, @account_id, @app_name, @app_address, @app_version, @install_id, @scopes_json, @created_at, @app_key)",
  ).run(row);
  const extra = d
    .prepare("SELECT id FROM account_app_grants WHERE account_id = ? ORDER BY COALESCE(last_used_at, created_at) DESC, rowid DESC LIMIT -1 OFFSET ?")
    .pluck()
    .all(accountId, MAX_GRANTS) as string[];
  for (const id of extra) endGrant(id);
  return issueTokens(grantFrom(row), now);
}

/** An account's linked apps, newest first: the ones with a token that still works. */
export function listGrants(accountId: string, now = Date.now()): AppGrant[] {
  const rows = db().prepare(`SELECT * FROM account_app_grants WHERE account_id = ? AND ${LIVE} ORDER BY created_at DESC, rowid DESC`).all(accountId, now) as GrantRow[];
  return rows.map(grantFrom);
}

/** Remove one of an account's linked apps: it is deleted with its tokens, at once. The app as it was, or null when it isn't this account's. */
export function revokeGrant(accountId: string, grantId: string): AppGrant | null {
  return write(() => {
    const row = db().prepare("SELECT * FROM account_app_grants WHERE id = ? AND account_id = ?").get(grantId, accountId) as GrantRow | undefined;
    if (!row) return null;
    endGrant(row.id);
    return grantFrom(row);
  });
}

/**
 * The grant any token of a linked app was given for (an access or a refresh token, used or past its time while its row
 * is still there), or null: what an app ending its own link names it by.
 */
export function grantOfAppToken(token: string | null | undefined): string | null {
  const kind = token && ACCESS_SHAPE.test(token) ? "access" : token && REFRESH_SHAPE.test(token) ? "refresh" : null;
  if (!kind) return null;
  return (db().prepare("SELECT grant_id FROM account_app_tokens WHERE hash = ? AND kind = ?").pluck().get(sha256(token!), kind) as string | undefined) ?? null;
}

/** An app ends its own link (`POST /api/v1/link/revoke`): its grant is deleted with its tokens, at once. False when it was gone already. */
export const endOwnGrant = (grantId: string): boolean => write(() => endGrant(grantId));

/** Every linked app of every account is deleted, with its tokens and every code that waits. How many apps. */
export function revokeAllGrants(): number {
  return write(() => {
    db().prepare("DELETE FROM account_app_tokens").run();
    db().prepare("DELETE FROM account_app_codes").run();
    db().prepare("DELETE FROM account_app_devices").run();
    return db().prepare("DELETE FROM account_app_grants").run().changes;
  });
}

/** Every linked app of one account is deleted, with its tokens and the account's codes that wait. How many apps. */
export function endAccountApps(accountId: string): number {
  return write(() => {
    const d = db();
    d.prepare("DELETE FROM account_app_tokens WHERE grant_id IN (SELECT id FROM account_app_grants WHERE account_id = ?)").run(accountId);
    d.prepare("DELETE FROM account_app_codes WHERE account_id = ?").run(accountId);
    d.prepare("DELETE FROM account_app_devices WHERE account_id = ?").run(accountId);
    return d.prepare("DELETE FROM account_app_grants WHERE account_id = ?").run(accountId).changes;
  });
}

/**
 * The live grant an access token belongs to, or null (unknown, past its hour, or its grant was removed). Its use is
 * noted: the first one, and the first after each time its grant was renewed or noted as used (a renewal whose answer
 * was lost may be asked for again only while the link wasn't used since; refreshTokens).
 */
export function grantOfAccessToken(token: string, now = Date.now()): AppGrant | null {
  if (!ACCESS_SHAPE.test(token)) return null;
  // Found by its SHA-256 (the primary key): what is looked up is a hash, never the token.
  const hash = sha256(token);
  const row = db()
    .prepare(
      "SELECT g.*, t.used_at AS token_used_at FROM account_app_tokens t JOIN account_app_grants g ON g.id = t.grant_id WHERE t.hash = ? AND t.kind = 'access' AND t.expires_at > ?",
    )
    .get(hash, now) as (GrantRow & { token_used_at: number | null }) | undefined;
  if (!row) return null;
  if (row.token_used_at === null || (row.last_used_at !== null && row.token_used_at <= row.last_used_at)) {
    try {
      db().prepare("UPDATE account_app_tokens SET used_at = ? WHERE hash = ?").run(now, hash);
    } catch (e) {
      console.warn(`[fuobe] Couldn't note a linked app's token in use: ${(e as Error).message}`);
    }
  }
  return grantFrom(row);
}

/**
 * Note that a grant was used (at most every 10 minutes), and the version and install id its app sent with the request
 * when they changed. Returns the grant as it is now.
 */
export function noteGrantSeen(grant: AppGrant, seen: { appVersion?: string | null; installId?: string | null } = {}, now = Date.now()): AppGrant {
  const version = seen.appVersion && seen.appVersion !== grant.appVersion ? seen.appVersion : null;
  const install = seen.installId && seen.installId !== grant.installId ? seen.installId : null;
  const touched = (globalThis.__fuobeAppsTouched ??= new Map());
  const due = now - (touched.get(grant.id) ?? grant.lastUsedAt ?? 0) > TOUCH_MS;
  if (!version && !install && !due) return grant;
  touched.delete(grant.id);
  touched.set(grant.id, now);
  while (touched.size > 10_000) touched.delete(touched.keys().next().value!);
  try {
    db()
      .prepare("UPDATE account_app_grants SET last_used_at = ?, app_version = COALESCE(?, app_version), install_id = COALESCE(?, install_id) WHERE id = ?")
      .run(now, version, install, grant.id);
  } catch (e) {
    console.warn(`[fuobe] Couldn't note a linked app's use: ${(e as Error).message}`);
    return grant;
  }
  return { ...grant, lastUsedAt: now, ...(version && { appVersion: version }), ...(install && { installId: install }) };
}

// ---------------------------------------------------------------------------
// With a browser: the code an Allow answers with

/** Allow: a code for the app, good for a minute and for one trade. Null when the account has too many waiting. */
export function issueCode(accountId: string, request: LinkRequest, now = Date.now()): string | null {
  return write(() => {
    sweep(now);
    const d = db();
    const waiting = (d.prepare("SELECT COUNT(*) AS n FROM account_app_codes WHERE account_id = ? AND used_at IS NULL AND expires_at > ?").get(accountId, now) as { n: number }).n;
    if (waiting >= MAX_CODES) return null;
    const code = random();
    d.prepare(
      "INSERT INTO account_app_codes (hash, account_id, redirect_uri, challenge, app_name, app_address, app_version, install_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(sha256(code), accountId, request.redirectUri, request.challenge, request.appName, request.address, request.appVersion, request.installId, now, now + CODE_S * 1000);
    return code;
  });
}

interface CodeRow {
  hash: string;
  account_id: string;
  redirect_uri: string;
  challenge: string;
  app_name: string;
  app_address: string;
  app_version: string | null;
  install_id: string | null;
  expires_at: number;
  used_at: number | null;
  grant_id: string | null;
}

export type TradeRefusal = "invalid" | "expired" | "used" | "verifier" | "redirect" | "account";

type TradeInput = { code: string | null | undefined; verifier: string | null | undefined; redirectUri: string | null | undefined };

/** Whether a trade names a code's own address and verifier: why not, or null when it does. */
function tradeMismatch(row: Pick<CodeRow, "redirect_uri" | "challenge">, input: TradeInput): "redirect" | "verifier" | null {
  const redirect = checkRedirect(input.redirectUri);
  if (!redirect.ok || redirect.redirectUri !== row.redirect_uri) return "redirect";
  return pkceMatches(input.verifier, row.challenge) ? null : "verifier";
}

/**
 * What a trade of an Allow's code meets, before anything changes: `unknown` for a code nobody gave, `wrong` for one sent
 * with another address or verifier (that trade changes nothing), else the account the code was given for, which a
 * trade that passes is counted on. Only reads, so it never takes the write lock.
 */
export function tradeCheck(input: TradeInput): "unknown" | "wrong" | { accountId: string } {
  const code = input.code ?? "";
  if (!SECRET_SHAPE.test(code)) return "unknown";
  const row = db().prepare("SELECT account_id, redirect_uri, challenge FROM account_app_codes WHERE hash = ?").get(sha256(code)) as
    | Pick<CodeRow, "account_id" | "redirect_uri" | "challenge">
    | undefined;
  if (!row) return "unknown";
  return tradeMismatch(row, input) ? "wrong" : { accountId: row.account_id };
}

/**
 * Trade an Allow's code for tokens: once, within its minute, with the verifier whose challenge the request carried and
 * the same address. `accountLive` says whether the account may still be acted for. The address and the verifier are
 * checked first: a code sent without them is refused and changes nothing, so the app can still trade it with the right
 * ones. A code sent a second time with them ends the grant its first trade made.
 */
export function tradeCode(
  input: TradeInput,
  accountLive: (accountId: string) => boolean,
  now = Date.now(),
): { ok: true; tokens: AppTokens } | { ok: false; why: TradeRefusal } {
  const code = input.code ?? "";
  if (!SECRET_SHAPE.test(code)) return { ok: false, why: "invalid" };
  return write(() => {
    sweep(now);
    const d = db();
    const row = d.prepare("SELECT * FROM account_app_codes WHERE hash = ?").get(sha256(code)) as CodeRow | undefined;
    if (!row) return { ok: false, why: "invalid" } as const;
    const why = tradeMismatch(row, input);
    if (why) return { ok: false, why } as const;
    if (row.used_at !== null) {
      if (row.grant_id) endGrant(row.grant_id);
      return { ok: false, why: "used" } as const;
    }
    if (row.expires_at <= now) return { ok: false, why: "expired" } as const;
    if (!accountLive(row.account_id)) return { ok: false, why: "account" } as const;
    const tokens = createGrant(row.account_id, { appName: row.app_name, appAddress: row.app_address, appVersion: row.app_version, installId: row.install_id }, now);
    // Marked used only while it still isn't (a second server trading the same code at this moment waits for this write).
    if (!d.prepare("UPDATE account_app_codes SET used_at = ?, grant_id = ? WHERE hash = ? AND used_at IS NULL").run(now, tokens.grant.id, row.hash).changes) {
      throw new Error("A link code was traded twice at once");
    }
    return { ok: true, tokens } as const;
  });
}

// ---------------------------------------------------------------------------
// Refresh

/** The grant a refresh token belongs to (one used before too), or null: what its calls are limited by. */
export function grantOfRefreshToken(token: string | null | undefined): string | null {
  if (!token || !REFRESH_SHAPE.test(token)) return null;
  return (db().prepare("SELECT grant_id FROM account_app_tokens WHERE hash = ? AND kind = 'refresh'").pluck().get(sha256(token)) as string | undefined) ?? null;
}

export type RefreshRefusal = "invalid" | "expired" | "reused" | "account";

/** How long after its use a refresh token may be sent again for an answer that was lost (REFRESH_RETRY_S). */
export const REFRESH_RETRY_MS = REFRESH_RETRY_S * 1000;

/**
 * A new pair of tokens for a refresh token, which ends with this use. One sent a second time ends its whole grant,
 * except as a second try of a renewal whose answer was lost: within REFRESH_RETRY_MS of its use, while no token of the
 * link was used since (neither token that answer gave, nor an access token from before it), it gives a new pair, and the
 * pair the lost answer gave ends (its access token at once; its refresh token is kept as used and given for nothing, so
 * if it was got after all and is sent later, it ends the grant: a token that went two ways). So there is never more
 * than one live refresh token (an access token from before a renewal still works for the rest of its hour), and a copy
 * of a refresh token that is sent after the link was used still ends the grant. An account that is switched off gets
 * nothing, and its refresh token is left as it is.
 */
export function refreshTokens(
  token: string | null | undefined,
  accountLive: (accountId: string) => boolean,
  now = Date.now(),
): { ok: true; tokens: AppTokens } | { ok: false; why: RefreshRefusal; grantId?: string } {
  if (!token || !REFRESH_SHAPE.test(token)) return { ok: false, why: "invalid" };
  return write(() => {
    sweep(now);
    const d = db();
    const hash = sha256(token);
    const row = d.prepare("SELECT grant_id, expires_at, used_at FROM account_app_tokens WHERE hash = ? AND kind = 'refresh'").get(hash) as
      | { grant_id: string; expires_at: number; used_at: number | null }
      | undefined;
    if (!row) return { ok: false, why: "invalid" } as const;
    const grant = d.prepare("SELECT * FROM account_app_grants WHERE id = ?").get(row.grant_id) as GrantRow | undefined;
    if (!grant) return { ok: false, why: "invalid" } as const;
    if (row.used_at !== null) {
      // What its use gave: a lost answer's pair is there and was never used, and no other token of the link was used
      // since either (a pair a second try took the place of is noted as used when this token was, so it doesn't count).
      const gave = d.prepare("SELECT kind, used_at FROM account_app_tokens WHERE from_hash = ?").all(hash) as { kind: string; used_at: number | null }[];
      const usedSince = d.prepare("SELECT 1 FROM account_app_tokens WHERE grant_id = ? AND used_at > ? LIMIT 1").get(grant.id, row.used_at) !== undefined;
      const lost =
        now - row.used_at <= REFRESH_RETRY_MS && gave.some((t) => t.kind === "refresh") && gave.every((t) => t.used_at === null) && !usedSince;
      if (!lost) {
        endGrant(grant.id);
        return { ok: false, why: "reused", grantId: grant.id } as const;
      }
      if (row.expires_at <= now) return { ok: false, why: "expired" } as const;
      if (!accountLive(grant.account_id)) return { ok: false, why: "account" } as const;
      d.prepare("DELETE FROM account_app_tokens WHERE from_hash = ? AND kind = 'access'").run(hash);
      d.prepare("UPDATE account_app_tokens SET used_at = ?, from_hash = NULL WHERE from_hash = ? AND kind = 'refresh'").run(row.used_at, hash);
    } else {
      if (row.expires_at <= now) return { ok: false, why: "expired" } as const;
      if (!accountLive(grant.account_id)) return { ok: false, why: "account" } as const;
      if (!d.prepare("UPDATE account_app_tokens SET used_at = ? WHERE hash = ? AND used_at IS NULL").run(now, hash).changes) throw new Error("A refresh token was used twice at once");
    }
    d.prepare("UPDATE account_app_grants SET last_used_at = ? WHERE id = ?").run(now, grant.id);
    return { ok: true, tokens: issueTokens(grantFrom({ ...grant, last_used_at: now }), now, hash) } as const;
  });
}

// ---------------------------------------------------------------------------
// Without a browser: a typed code

export interface DeviceStart {
  deviceCode: string;
  /** As typed: 8 letters, shown "BCDF-GHJK". */
  userCode: string;
  expiresIn: number;
  interval: number;
}

function newUserCode(): string {
  let s = "";
  for (let i = 0; i < USER_CODE_LENGTH; i++) s += USER_CODE_ALPHABET[crypto.randomInt(USER_CODE_ALPHABET.length)];
  return s;
}

/**
 * An app with no browser asks for a code to show (`country`: where it asked from, when known: the code page says it).
 * Null when too many wait on this install.
 */
export function startDevice(app: { appName: string; appVersion: string | null; installId: string | null; country?: string | null }, now = Date.now()): DeviceStart | null {
  return write(() => {
    sweep(now);
    const d = db();
    const waiting = (d.prepare("SELECT COUNT(*) AS n FROM account_app_devices WHERE expires_at > ?").get(now) as { n: number }).n;
    if (waiting >= MAX_DEVICES) return null;
    const deviceCode = random();
    for (let attempt = 0; ; attempt++) {
      const userCode = newUserCode();
      // A typed code that waits is never given out twice (one past its time may be).
      d.prepare("DELETE FROM account_app_devices WHERE user_hash = ? AND expires_at <= ?").run(sha256(userCode), now);
      try {
        d.prepare(
          "INSERT INTO account_app_devices (id, device_hash, user_hash, app_name, app_version, install_id, state, created_at, expires_at, interval_s, asked_country) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)",
        ).run(newId(), sha256(deviceCode), sha256(userCode), app.appName, app.appVersion, app.installId, now, now + DEVICE_S * 1000, DEVICE_INTERVAL_S, app.country ?? null);
        return { deviceCode, userCode, expiresIn: DEVICE_S, interval: DEVICE_INTERVAL_S };
      } catch (e) {
        if ((e as { code?: string }).code !== "SQLITE_CONSTRAINT_UNIQUE" || attempt >= 5) throw e;
      }
    }
  });
}

interface DeviceRow {
  id: string;
  app_name: string;
  app_version: string | null;
  install_id: string | null;
  state: "pending" | "approved" | "denied" | "done";
  account_id: string | null;
  expires_at: number;
  polled_at: number | null;
  interval_s: number;
  grant_id: string | null;
}

/**
 * The waiting request a typed code belongs to: its id (for the Allow press), the app's name, when it was asked for and
 * the country it was asked from (null: not known). Null for any other code.
 */
export function deviceForUserCode(raw: string | null | undefined, now = Date.now()): { id: string; appName: string; createdAt: number; country: string | null } | null {
  const code = normalizeUserCode(raw);
  if (!code) return null;
  const row = db()
    .prepare("SELECT id, app_name, created_at, asked_country FROM account_app_devices WHERE user_hash = ? AND state = 'pending' AND expires_at > ?")
    .get(sha256(code), now) as { id: string; app_name: string; created_at: number; asked_country: string | null } | undefined;
  return row ? { id: row.id, appName: row.app_name, createdAt: row.created_at, country: row.asked_country } : null;
}

/** The waiting request with this id (the one a typed code led to), or null. */
export function pendingDevice(id: string, now = Date.now()): { id: string; appName: string } | null {
  const row = db().prepare("SELECT id, app_name FROM account_app_devices WHERE id = ? AND state = 'pending' AND expires_at > ?").get(id, now) as
    | { id: string; app_name: string }
    | undefined;
  return row ? { id: row.id, appName: row.app_name } : null;
}

/** The person's answer to a typed code: Allow (for this account) or Not now. False when the request no longer waits. */
export function decideDevice(id: string, accountId: string, allow: boolean, now = Date.now()): boolean {
  return write(
    () =>
      db()
        .prepare("UPDATE account_app_devices SET state = ?, account_id = ? WHERE id = ? AND state = 'pending' AND expires_at > ?")
        .run(allow ? "approved" : "denied", allow ? accountId : null, id, now).changes > 0,
  );
}

export type DevicePoll = { state: "tokens"; tokens: AppTokens } | { state: "pending" | "denied" | "expired" | "invalid" } | { state: "slow_down"; interval: number };

/** How early an ask may come and still count as on time (a clock or a network is never exact). */
const POLL_EARLY_MS = 500;

/** A device code's request as read without the write lock: its id (what its asks are counted on), its state, its end. */
export interface DeviceSeen {
  id: string;
  state: "pending" | "approved" | "denied" | "done";
  expiresAt: number;
}

/**
 * The request a device code belongs to (one answered or past its time too), or null. Only reads, so a code nobody gave
 * never takes the write lock.
 */
export function deviceOfCode(deviceCode: string | null | undefined): DeviceSeen | null {
  if (!deviceCode || !SECRET_SHAPE.test(deviceCode)) return null;
  const row = db().prepare("SELECT id, state, expires_at FROM account_app_devices WHERE device_hash = ?").get(sha256(deviceCode)) as
    | Pick<DeviceRow, "id" | "state" | "expires_at">
    | undefined;
  return row ? { id: row.id, state: row.state, expiresAt: row.expires_at } : null;
}

/**
 * The app asks whether its code was allowed yet: waiting, asked too soon (it then waits DEVICE_SLOWER_S longer between
 * asks), Not now, past its time, or the tokens (once). `seen`: the code's request as read already (the token route
 * reads it to count the asks). A code nobody gave, one answered Not now and one past its time are answered as read,
 * without the write lock: none of them changes again. Only a code that waits or was allowed takes it.
 */
export function pollDevice(
  deviceCode: string | null | undefined,
  accountLive: (accountId: string) => boolean,
  now = Date.now(),
  seen: DeviceSeen | null = deviceOfCode(deviceCode),
): DevicePoll {
  const code = deviceCode ?? "";
  if (!seen) return { state: "invalid" };
  if (seen.state === "denied") return { state: "denied" };
  if (seen.state !== "done" && seen.expiresAt <= now) return { state: "expired" };
  return write((): DevicePoll => {
    sweep(now);
    const d = db();
    const row = d.prepare("SELECT * FROM account_app_devices WHERE device_hash = ?").get(sha256(code)) as DeviceRow | undefined;
    if (!row) return { state: "invalid" };
    if (row.state === "done") {
      // Its tokens were given already: a second ask ends the grant they belong to.
      if (row.grant_id) endGrant(row.grant_id);
      return { state: "invalid" };
    }
    if (row.state === "denied") return { state: "denied" };
    if (row.expires_at <= now) return { state: "expired" };
    if (row.state === "pending") {
      const soon = row.polled_at !== null && now - row.polled_at < row.interval_s * 1000 - POLL_EARLY_MS;
      const interval = soon ? Math.min(DEVICE_MAX_INTERVAL_S, row.interval_s + DEVICE_SLOWER_S) : row.interval_s;
      d.prepare("UPDATE account_app_devices SET polled_at = ?, interval_s = ? WHERE id = ?").run(now, interval, row.id);
      return soon ? { state: "slow_down", interval } : { state: "pending" };
    }
    if (!row.account_id || !accountLive(row.account_id)) return { state: "denied" };
    const tokens = createGrant(row.account_id, { appName: row.app_name, appAddress: null, appVersion: row.app_version, installId: row.install_id }, now);
    d.prepare("UPDATE account_app_devices SET state = 'done', grant_id = ? WHERE id = ?").run(tokens.grant.id, row.id);
    return { state: "tokens", tokens };
  });
}

// ---------------------------------------------------------------------------
// As shown

/** A linked app as its account sees it (Settings → Account → Connected apps): never a token. */
export interface ConnectedApp {
  id: string;
  name: string;
  /** The app's address; null for an app linked with a typed code. */
  address: string | null;
  version: string | null;
  scopes: AppScope[];
  createdAt: number;
  lastUsedAt: number | null;
}

export const connectedApp = (g: AppGrant): ConnectedApp => ({
  id: g.id,
  // (A link made before names were checked shows none for a name that reads like this site's own.)
  name: cleanAppName(g.appName),
  address: g.appAddress,
  version: g.appVersion,
  scopes: g.scopes,
  createdAt: g.createdAt,
  lastUsedAt: g.lastUsedAt,
});

/** The same for the admin API, with the app's install id. */
export const adminApp = (g: AppGrant): ConnectedApp & { installId: string | null } => ({ ...connectedApp(g), installId: g.installId });
