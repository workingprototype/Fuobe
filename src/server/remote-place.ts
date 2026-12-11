import "server-only";
import crypto from "node:crypto";
import type { BillingRefusalDetail, HostedBalance, HostedCheck, HostedLine, HostedQuote } from "@/lib/hosted";
import type { OwnSetup } from "@/lib/own-setup";
import { continueOn, hostNameOf, type RemotePick, type RemoteStatus } from "@/lib/remote-place";
import type { RequestViewer } from "./auth";
import { RemoteError, hostPage, linkView, openableUrl, readRemoteSite, remoteCall, remoteDb, remotePlaceName, remoteTablesExist, whoOf, type Who } from "./remote-link";
import { remoteUrlFor, remoteUrlWritten } from "./remote-url";

/**
 * The linked Fuobe as a place runs go (remote-url.ts, remote-link.ts): who it runs for, what it takes, and what it
 * says of a run before Run, in the account menu and when a run isn't started as asked.
 *
 * Every line about price, usage or limits is the linked Fuobe's own, passed to the page in the shapes its price slot,
 * its account menu and its card already read (src/lib/hosted.ts). Nothing here works a price out or adds a word to
 * one, and nothing of them is kept beyond the short caches below.
 */

/** The linked Fuobe for a request's viewer: its address and whose link it is. Null: linking is off here, or a guest. */
export function remoteFor(request: Request, viewer: RequestViewer): { host: string; who: Who } | null {
  const who = whoOf(viewer);
  if (!who) return null;
  const host = remoteUrlFor(request);
  return host ? { host, who } : null;
}

// ---------------------------------------------------------------------------
// The person's own pick

/** A person's pick of where runs go, and their answer to moving a run there when their own GPU can't finish it. */
export function remotePick(who: Who): { pick?: RemotePick; auto?: "on" | "off" } {
  if (!remoteTablesExist()) return {};
  const row = remoteDb().prepare("SELECT pick, auto FROM remote_picks WHERE who = ?").get(who) as { pick: string | null; auto: string | null } | undefined;
  return { ...((row?.pick === "linked" || row?.pick === "own") && { pick: row.pick }), ...((row?.auto === "on" || row?.auto === "off") && { auto: row.auto }) };
}

export function setRemotePick(who: Who, set: { pick?: RemotePick | null; auto?: "on" | "off" }): void {
  const d = remoteDb();
  const now = Date.now();
  d.prepare("INSERT OR IGNORE INTO remote_picks (who, pick, auto, updated_at) VALUES (?, NULL, NULL, ?)").run(who, now);
  if (set.pick !== undefined) d.prepare("UPDATE remote_picks SET pick = ?, updated_at = ? WHERE who = ?").run(set.pick, now, who);
  if (set.auto !== undefined) d.prepare("UPDATE remote_picks SET auto = ?, updated_at = ? WHERE who = ?").run(set.auto, now, who);
}

/**
 * Do a person's runs go to the linked Fuobe when a run names no place? Once signed in (also while the link asks for a
 * new sign-in: their runs wait for it), unless they picked their own GPU or key.
 */
export function runsThere(who: Who, host: string): boolean {
  return linkView(who, host).state !== "none" && remotePick(who).pick !== "own";
}

declare global {
  var __fuobeRemoteAway: Map<string, number> | undefined;
  var __fuobeRemoteCatalogs: Map<string, { at: number; etag?: string; catalog: RemoteCatalog }> | undefined;
  var __fuobeRemoteShown: Map<string, { at: number; who: Who; shown: unknown }> | undefined;
  var __fuobeRemoteShownBy: Map<Who, string[]> | undefined;
  var __fuobeRemoteBalances: Map<string, { at: number; balance: HostedBalance | null }> | undefined;
}

/** Note whether the linked Fuobe answered the last call (the status says when it doesn't). */
export function noteReach(host: string, reached: boolean): void {
  const away = (globalThis.__fuobeRemoteAway ??= new Map());
  if (reached) away.delete(host);
  else if (!away.has(host)) away.set(host, Date.now());
}
export const remoteAway = (host: string): boolean => !!globalThis.__fuobeRemoteAway?.has(host);

/**
 * What the status says of the linked Fuobe for a viewer (GET /api/status `remote`): read from what is kept, with no
 * call. Its name is asked for in the background when it is a while old: of an address whoever runs this install wrote,
 * and of the one that comes with the app only for a person who signed in to it (before that it is named by its
 * address, and nothing is asked of it or kept for it). `own`: something of the person's own is connected here.
 */
export function remoteStatus(request: Request, viewer: RequestViewer, own: boolean): RemoteStatus | undefined {
  const at = remoteFor(request, viewer);
  if (!at) return undefined;
  const { host, who } = at;
  const link = linkView(who, host);
  if (remoteUrlWritten() || link.state !== "none") void readRemoteSite(host).catch(() => {});
  const picked = remotePick(who);
  return {
    placeName: remotePlaceName(host),
    hostName: hostNameOf(host),
    origin: host,
    state: link.state,
    ...(link.state !== "none" && link.name && { name: link.name }),
    ...(link.state === "linked" && link.accountUrl && { accountUrl: link.accountUrl }),
    ...(picked.pick && { pick: picked.pick }),
    ...(picked.auto && { auto: picked.auto }),
    runs: link.state !== "none" && (picked.pick !== "own" || !own),
    ...(remoteAway(host) && { away: true as const }),
    own,
  };
}

// ---------------------------------------------------------------------------
// Answers

/** A refusal of the linked Fuobe's API, as read: its code, its sentence and what it carries. */
export interface RemoteRefusal {
  status: number;
  code: string;
  error: string;
  label?: string;
  needs?: unknown;
  card?: unknown;
  accountUrl?: string;
  retryAfterS?: number;
}

const text = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string" || v.length > max) return undefined;
  const t = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  return t || undefined;
};

export async function readRefusal(res: Response): Promise<RemoteRefusal> {
  const b = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const retry = Number(res.headers.get("retry-after"));
  return {
    status: res.status,
    code: typeof b.code === "string" && b.code.length <= 40 ? b.code : "",
    error: text(b.error, 600) ?? "",
    ...(text(b.label, 80) && { label: text(b.label, 80) }),
    ...(b.needs !== undefined && { needs: b.needs }),
    ...(b.card !== undefined && { card: b.card }),
    ...(typeof b.accountUrl === "string" && { accountUrl: b.accountUrl }),
    ...(Number.isFinite(retry) && retry > 0 && { retryAfterS: retry }),
  };
}

/** What an item needs where the linked Fuobe doesn't take it, as this app's own pages read it (own-setup.ts). */
export function setupOf(needs: unknown): OwnSetup | undefined {
  const n = (needs ?? {}) as Record<string, unknown>;
  if (n.kind === "key") return typeof n.provider === "string" && /^[a-z0-9.-]{1,40}$/.test(n.provider) ? { need: "key", provider: n.provider } : undefined;
  if (n.kind !== "gpu") return undefined;
  return {
    need: "gpu",
    ...(typeof n.memoryGb === "number" && n.memoryGb > 0 && n.memoryGb < 10_000 && { vramGb: n.memoryGb }),
    ...(n.linux === true && { linux: true as const }),
    ...(n.files === true && { files: true as const }),
    ...((n.orKey === "fal" || n.orKey === "replicate") && { orKey: n.orKey }),
  };
}

// ---------------------------------------------------------------------------
// What it takes

interface CatalogItem {
  here: boolean;
  label?: string;
  setup?: OwnSetup;
}
export interface RemoteCatalog {
  models: Map<string, CatalogItem>;
  apps: Map<string, CatalogItem>;
  uploads: { image: boolean; video: boolean; audio: boolean };
}

const CATALOG_KEEP_MS = 60_000;

function catalogFrom(v: unknown): RemoteCatalog | null {
  const c = (v ?? {}) as { models?: unknown; apps?: unknown; uploads?: Record<string, unknown> };
  if (!Array.isArray(c.models)) return null;
  const items = (list: unknown): Map<string, CatalogItem> => {
    const out = new Map<string, CatalogItem>();
    for (const raw of Array.isArray(list) ? list : []) {
      const m = (raw ?? {}) as Record<string, unknown>;
      if (typeof m.id !== "string" || m.id.length > 120) continue;
      const label = text(m.label, 80);
      const setup = setupOf(m.needs);
      out.set(m.id, { here: m.here === true, ...(label && { label }), ...(setup && { setup }) });
    }
    return out;
  };
  return { models: items(c.models), apps: items(c.apps), uploads: { image: c.uploads?.image === true, video: c.uploads?.video === true, audio: c.uploads?.audio === true } };
}

/**
 * What the linked Fuobe takes for the person now (`GET /api/v1/catalog`), read at most once a minute and asked with
 * the tag of the one kept (an unchanged catalog comes back with no body). With no answer, the one kept; null with none.
 */
export async function remoteCatalog(who: Who, host: string): Promise<RemoteCatalog | null> {
  const kept = (globalThis.__fuobeRemoteCatalogs ??= new Map());
  const key = `${who} ${host}`;
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < CATALOG_KEEP_MS) return hit.catalog;
  try {
    const res = await remoteCall(who, host, "/api/v1/catalog", { headers: { ...(hit?.etag && { "if-none-match": hit.etag }) }, timeoutMs: 10_000 });
    noteReach(host, true);
    if (res.status === 304 && hit) {
      hit.at = Date.now();
      return hit.catalog;
    }
    if (res.ok) {
      const catalog = catalogFrom(await res.json().catch(() => null));
      if (catalog) {
        kept.delete(key);
        kept.set(key, { at: Date.now(), catalog, ...(res.headers.get("etag") && { etag: res.headers.get("etag")! }) });
        while (kept.size > 200) kept.delete(kept.keys().next().value!);
        return catalog;
      }
    } else await res.body?.cancel().catch(() => {});
  } catch (e) {
    if (e instanceof RemoteError && e.kind === "unreachable") noteReach(host, false);
  }
  return hit?.catalog ?? null;
}

/**
 * Does the linked Fuobe take this run, by its catalog: its model and, for an app, the app. Null when the catalog
 * doesn't say (none read yet, or a model it doesn't list).
 */
export function catalogTakes(catalog: RemoteCatalog | null, req: { modelId?: string; presetId?: string | null }): { here: boolean; label?: string; setup?: OwnSetup } | null {
  if (!catalog || !req.modelId) return null;
  const app = req.presetId ? catalog.apps.get(req.presetId) : undefined;
  if (app && !app.here) return app;
  const model = catalog.models.get(req.modelId);
  return model ?? null;
}

// ---------------------------------------------------------------------------
// Before Run

const SHOWN_KEEP_MS = 30 * 60_000;
/**
 * A value the linked Fuobe gave a person to send back with a run, kept for half an hour under a random name their page
 * holds. It is theirs alone: the name gives nothing to anyone else.
 */
export const SHOWN_MARK = "linked:";

/** How many such values one person has kept at once (their newest), and all people together. */
const SHOWN_PER_PERSON = 64;
const SHOWN_ALL = 20_000;

function keepShown(who: Who, shown: unknown): string {
  const kept = (globalThis.__fuobeRemoteShown ??= new Map());
  const by: Map<Who, string[]> = (globalThis.__fuobeRemoteShownBy ??= new Map<Who, string[]>());
  const now = Date.now();
  // Gone after half an hour (the oldest are first).
  for (const [k, v] of kept) {
    if (now - v.at < SHOWN_KEEP_MS) break;
    kept.delete(k);
  }
  // A person's checks push out only their own oldest values: others checking a lot never push out the one a person
  // is about to send with Run.
  const name = `${SHOWN_MARK}${crypto.randomBytes(12).toString("base64url")}`;
  const mine = [...(by.get(who) ?? []).filter((k) => kept.has(k)), name];
  while (mine.length > SHOWN_PER_PERSON) kept.delete(mine.shift()!);
  by.set(who, mine);
  kept.set(name, { at: now, who, shown });
  while (kept.size > SHOWN_ALL) kept.delete(kept.keys().next().value!);
  if (by.size > SHOWN_ALL) for (const [w, names] of by) if (!names.some((k) => kept.has(k))) by.delete(w);
  return name;
}

/**
 * The value kept for a person under a name their page sent back (the `priceVersion` of what it showed): undefined once
 * it is gone, and for a name kept for someone else.
 */
export function shownFor(who: Who, name: unknown): unknown {
  if (typeof name !== "string" || !name.startsWith(SHOWN_MARK)) return undefined;
  const hit = globalThis.__fuobeRemoteShown?.get(name);
  return hit && hit.who === who && Date.now() - hit.at < SHOWN_KEEP_MS ? hit.shown : undefined;
}

interface Line {
  text: string;
  sub?: string;
}
const linesOf = (v: unknown): Line[] =>
  (Array.isArray(v) ? v : []).slice(0, 4).flatMap((raw): Line[] => {
    const l = (raw ?? {}) as Record<string, unknown>;
    const t = text(l.text, 600);
    const sub = text(l.sub, 600);
    return t ? [{ text: t, ...(sub && { sub }) }] : [];
  });

const linkOf = (host: string, v: unknown): { label: string; url: string } | undefined => {
  const l = (v ?? {}) as Record<string, unknown>;
  const label = text(l.label, 80);
  const url = openableUrl(host, l.url);
  return label && url ? { label, url } : undefined;
};

/** A button the linked Fuobe gave: its press goes back there (POST /api/link, `button`), under a key marked as its own. */
const buttonOf = (v: unknown): { key: string; text: string; label: string } | undefined => {
  const b = (v ?? {}) as Record<string, unknown>;
  const label = text(b.label, 80);
  if (typeof b.key !== "string" || !/^[\w.:-]{1,80}$/.test(b.key) || !label) return undefined;
  return { key: `${SHOWN_MARK}${b.key}`, label, text: text(b.text, 600) ?? "" };
};

/**
 * The lines beside Run as the page's price slot reads them, with the value to send back kept under a name. A value
 * that came with no line to show isn't kept: what goes back with a run is what the person read.
 */
function quoteOf(who: Who, host: string, a: { run: boolean; lines?: unknown; link?: unknown; button?: unknown; shown?: unknown; needs?: unknown }, label?: string): HostedQuote {
  const lines = linesOf(a.lines);
  const first = lines[0];
  const setup = a.run ? undefined : setupOf(a.needs);
  const action = linkOf(host, a.link);
  const offer = buttonOf(a.button);
  return {
    allowed: a.run,
    amount: 0,
    priceVersion: a.run && first && a.shown !== undefined && a.shown !== null ? keepShown(who, a.shown) : "",
    text: first?.text ?? (a.run ? "" : (label ?? "")),
    ...(first?.sub && { sub: first.sub }),
    ...(action && { action }),
    ...(offer && { offer }),
    ...(setup && { ownSetup: setup }),
  };
}

function lineOf(v: unknown, note?: string): HostedLine | undefined {
  const l = (v ?? {}) as Record<string, unknown>;
  // The line's own note is said as that Fuobe's page says it: under the toolbar, as it is.
  const noted = note ? { held: "service" as const, paused: true as const, note } : {};
  if (typeof l.place !== "number" || !Number.isFinite(l.place) || l.place < 1) return note ? { place: 0, etaSeconds: null, ...noted } : undefined;
  const wait = typeof l.waitSeconds === "number" && Number.isFinite(l.waitSeconds) && l.waitSeconds >= 0 ? Math.round(l.waitSeconds) : null;
  return { place: Math.round(l.place), etaSeconds: wait, ...noted };
}

/** What a check before Run answers the page: the price slot's shapes, or that the run isn't the linked Fuobe's. */
export type RemoteCheck = { there: true; check: HostedCheck & { place: "pool" } } | { there: false } | { refusal: RemoteRefusal } | { away: true };

/**
 * Ask the linked Fuobe what it says of a run before it is started (`POST /api/v1/runs/check`): the body is the run's,
 * with the files it names as that Fuobe names them. Its lines, link, button and place in line come back as they are.
 */
export async function remoteCheck(who: Who, host: string, body: Record<string, unknown>): Promise<RemoteCheck> {
  let res: Response;
  try {
    res = await remoteCall(who, host, "/api/v1/runs/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), timeoutMs: 15_000 });
    noteReach(host, true);
  } catch (e) {
    if (e instanceof RemoteError && e.kind === "unreachable") {
      noteReach(host, false);
      return { away: true };
    }
    throw e;
  }
  if (res.ok) {
    const a = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const run = a.run !== false;
    const lines = linesOf(a.lines);
    const quote = quoteOf(who, host, { run, lines: a.lines, link: a.link, button: a.button, shown: a.shown, needs: a.needs });
    // A second line is the line's own note (said under the toolbar).
    const line = run ? lineOf(a.line, lines[1]?.text) : undefined;
    return { there: true, check: { place: "pool", quote, ...(line && { line }) } };
  }
  const refusal = await readRefusal(res);
  if (refusal.code === "not-here") {
    // It runs on the person's own setup: said in the label that Fuobe gave, which Run opens.
    const setup = setupOf(refusal.needs);
    if (setup || refusal.label) return { there: true, check: { place: "pool", quote: { allowed: false, amount: 0, priceVersion: "", text: refusal.label ?? refusal.error, ...(setup && { ownSetup: setup }) } } };
    return { there: false };
  }
  return { refusal };
}

// ---------------------------------------------------------------------------
// The card

/**
 * The card the linked Fuobe sent with an answer, as the page's own card reads it: its title, words, links and button
 * as they are, every address a page of that Fuobe or an https one. A run that can be sent again as it is carries the
 * lines to show and the value to send back, kept for `who` (a value with no line to show, or with nobody to show it
 * to, isn't kept). With no card and an address, one button that opens it.
 */
export function cardDetail(who: Who | null, host: string, card: unknown, o: { error?: string; code: string; continueUrl?: unknown; accountUrl?: unknown } = { code: "action-needed" }): Omit<BillingRefusalDetail, "runAgain" | "runFresh" | "runOwn"> | null {
  const c = (card ?? {}) as Record<string, unknown>;
  const title = text(c.title, 80);
  const words = text(c.text, 1000);
  const links = (Array.isArray(c.links) ? c.links : [])
    .slice(0, 2)
    .map((l) => linkOf(host, l))
    .filter((l): l is { label: string; url: string } => !!l);
  const link = linkOf(host, c.link);
  const offer = buttonOf(c.button);
  const lines = linesOf(c.lines);
  const again = !!who && lines.length > 0 && c.shown !== undefined && c.shown !== null;
  const open_ = hostPage(host, o.continueUrl) ?? hostPage(host, o.accountUrl);
  const action = link ?? (open_ ? { label: continueOn(hostNameOf(host)), url: open_ } : undefined);
  if (!title && !words && !links.length && !action && !offer && !again) return null;
  return {
    code: again ? "price-changed" : o.code,
    error: words ?? o.error ?? "",
    ...(title && { title }),
    ...(c.tone === "info" && { tone: "info" as const }),
    ...(links.length && { links }),
    ...(action && { action }),
    ...(offer && { offer }),
    ...(again && { quote: { allowed: true, amount: 0, priceVersion: keepShown(who, c.shown), text: lines[0].text, ...(lines[0].sub && { sub: lines[0].sub }) } }),
  };
}

// ---------------------------------------------------------------------------
// The account menu

const BALANCE_KEEP_MS = 20_000;

/** The account menu's lines as the linked Fuobe gives them (`GET /api/v1/balance`), kept for a few seconds. Null: none. */
export async function remoteBalance(who: Who, host: string, zone?: string | null, o: { fresh?: boolean } = {}): Promise<HostedBalance | null> {
  const kept = (globalThis.__fuobeRemoteBalances ??= new Map());
  const key = `${who} ${host} ${zone ?? ""}`;
  const hit = kept.get(key);
  if (hit && !o.fresh && Date.now() - hit.at < BALANCE_KEEP_MS) return hit.balance;
  let balance: HostedBalance | null = null;
  try {
    const res = await remoteCall(who, host, `/api/v1/balance${zone ? `?zone=${encodeURIComponent(zone)}` : ""}`, { timeoutMs: 10_000 });
    noteReach(host, true);
    if (res.ok) {
      const b = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const detail = (Array.isArray(b.lines) ? b.lines : []).slice(0, 40).flatMap((raw) => {
        const r = (raw ?? {}) as Record<string, unknown>;
        const label = text(r.label, 200) ?? "";
        const words = text(r.text, 600) ?? "";
        if (!label && !words) return [];
        const note = text(r.note, 600);
        const tone = (["normal", "warn", "full", "calm"] as const).find((t) => t === r.tone);
        return [{ label, text: words, ...(typeof r.bar === "number" && Number.isFinite(r.bar) && { bar: Math.max(0, Math.min(100, r.bar)) }), ...(tone && { tone }), ...(note && { note }) }];
      });
      const action = linkOf(host, b.link);
      const offer = buttonOf(b.button);
      const chip = text(b.chip, 80) ?? "";
      const words = text(b.text, 600) ?? "";
      const sub = text(b.sub, 600);
      if (chip || words || detail.length || action || offer) balance = { amount: 0, chip, text: words, ...(sub && { sub }), detail, ...(action && { action }), ...(offer && { offer }) };
    } else await res.body?.cancel().catch(() => {});
  } catch (e) {
    if (e instanceof RemoteError && e.kind === "unreachable") noteReach(host, false);
    return hit?.balance ?? null;
  }
  kept.delete(key);
  kept.set(key, { at: Date.now(), balance });
  while (kept.size > 500) kept.delete(kept.keys().next().value!);
  return balance;
}

/** Forget what was kept of a person's menu lines (a run of theirs ended, or they signed out). */
export function forgetBalance(who: Who): void {
  const kept = globalThis.__fuobeRemoteBalances;
  if (!kept) return;
  for (const k of [...kept.keys()]) if (k.startsWith(`${who} `)) kept.delete(k);
}

/** A press of a button the linked Fuobe gave (`POST /api/v1/button`): the line it answers with, if any. */
export async function pressButton(who: Who, host: string, key: string): Promise<{ ok: boolean; text?: string }> {
  const own = key.startsWith(SHOWN_MARK) ? key.slice(SHOWN_MARK.length) : key;
  if (!/^[\w.:-]{1,80}$/.test(own)) return { ok: false };
  try {
    const res = await remoteCall(who, host, "/api/v1/button", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: own }), timeoutMs: 10_000 });
    const b = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const said = text(b.text, 600);
    return { ok: res.ok, ...(res.ok && said && { text: said }) };
  } catch {
    return { ok: false };
  }
}
