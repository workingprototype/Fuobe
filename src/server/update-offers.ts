import "server-only";
import crypto from "node:crypto";
import { cleanToken, MAX_INSTALL_ID } from "@/lib/account-apps";
import { isVersion, parseRelease, type SignedRelease } from "../../scripts/lib/release.mjs";
import { ownRelease } from "./app-version";
import { db } from "./db";
import { getSetting } from "./settings";
import { knownUpdateId } from "./update-id";

/**
 * What this Fuobe answers a Fuobe that asks it for the newest version (GET /api/v1/site with `v`, `install` and
 * `changed`): the release it was built from, with its signature, or the version the asker already has.
 *
 * It keeps one row per id that asked: its version, whether its files were changed, and when it first and last
 * asked. Nothing else: no address, no account. A row not seen for 90 days is cleared. Kept in a table of its own, made
 * here when first used (no numbered migration).
 *
 * The rows can't be filled up and frozen by one caller: a caller may add only a few new ids a day (the route counts
 * them, in memory), and when the table is full a new id takes the place of the row that asked longest ago.
 */

const DAY = 86_400_000;
/** Days a row stays after its install last asked. */
export const INSTALL_KEEP_DAYS = 90;
/** The most rows kept: at it, a new id takes the place of the row that asked longest ago. */
export const MAX_INSTALLS = 200_000;
/** New ids one caller may add in a day (an install has one). */
export const NEW_INSTALLS_A_DAY = 5;
/** An install id is 8 to 64 letters, digits and . _ + : - (an opaque string from another app). */
const MIN_INSTALL_ID = 8;

const ready = new WeakSet<object>();

function table() {
  const d = db();
  if (!ready.has(d)) {
    d.exec(`CREATE TABLE IF NOT EXISTS app_installs (
      install_id TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      changed INTEGER NOT NULL DEFAULT 0,
      first_asked INTEGER NOT NULL,
      last_asked INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS app_installs_last ON app_installs(last_asked, install_id);`);
    ready.add(d);
  }
  return d;
}

/** What an install sent with its check. */
export interface AppCheck {
  version: string;
  /** Its install id, when it sent one that reads. */
  install: string | null;
  changed: boolean;
}

/** A request's check, when it carries one: `v` is a version. Null for a request with none (an app that only reads the site). */
export function readCheck(url: URL): AppCheck | null {
  const v = url.searchParams.get("v");
  if (!isVersion(v)) return null;
  const id = cleanToken(url.searchParams.get("install"), MAX_INSTALL_ID);
  return { version: v as string, install: id && id.length >= MIN_INSTALL_ID ? id : null, changed: url.searchParams.get("changed") === "1" };
}

/** Whether a check is this Fuobe asking itself (its own address is its linked Fuobe): it isn't written down or told. */
export function ownCheck(check: AppCheck): boolean {
  return !!check.install && check.install === knownUpdateId();
}

/**
 * Write down that an install asked: its version and whether its files were changed now, and when. An id that is new
 * here is added only when `mayAdd` says so (the caller's count of new ids for the day; asked only for a new id), and
 * in a full table it takes the place of the row that asked longest ago. Returns whether a row was written.
 */
export function noteInstall(check: AppCheck, o: { now?: number; mayAdd?: () => boolean; max?: number } = {}): boolean {
  if (!check.install) return false;
  const now = o.now ?? Date.now();
  const d = table();
  const changed = check.changed ? 1 : 0;
  const updated = d.prepare("UPDATE app_installs SET version = ?, changed = ?, last_asked = ? WHERE install_id = ?").run(check.version, changed, now, check.install);
  if (updated.changes > 0) return true;
  if (o.mayAdd && !o.mayAdd()) return false;
  d.transaction(() => {
    const { n } = d.prepare("SELECT COUNT(*) AS n FROM app_installs").get() as { n: number };
    const over = n - (o.max ?? MAX_INSTALLS) + 1;
    if (over > 0) d.prepare("DELETE FROM app_installs WHERE install_id IN (SELECT install_id FROM app_installs ORDER BY last_asked ASC, install_id ASC LIMIT ?)").run(over);
    d.prepare("INSERT OR IGNORE INTO app_installs (install_id, version, changed, first_asked, last_asked) VALUES (?, ?, ?, ?, ?)").run(check.install, check.version, changed, now, now);
  })();
  return true;
}

/**
 * Whether an install is among the `share` percent that are told. It is in or out by a hash of its id alone, so it is
 * the same every time, and one that is in at a share stays in at every larger one.
 */
export function inShare(installId: string, share: number): boolean {
  if (share >= 100) return true;
  if (share <= 0) return false;
  const place = crypto.createHash("sha256").update(`fuobe update share\n${installId}`).digest().readUInt32BE(0) % 10_000;
  return place < Math.round(share * 100);
}

/** Settings → Updates: whether askers are told about the newest version, and the share of them that are. */
export function updateSettings(): { tell: boolean; share: number } {
  const share = Number(getSetting("updatesShare"));
  return { tell: getSetting("updatesTell") !== "off", share: Number.isInteger(share) && share >= 0 && share <= 100 ? share : 100 };
}

/**
 * The answer's part for a check: the newest version and its signed release for an install that is told, or the version
 * it already has for one that isn't. Nothing while this Fuobe has no release of its own.
 */
export function offerFor(check: AppCheck): { appVersion?: string; newest?: SignedRelease } {
  const own = ownRelease();
  const release = own && parseRelease(own.release);
  if (!own || !release) return {};
  const { tell, share } = updateSettings();
  const told = tell && (check.install ? inShare(check.install, share) : share >= 100);
  return told ? { appVersion: release.version, newest: own } : { appVersion: check.version };
}

export interface InstallRow {
  install: string;
  version: string;
  changed: boolean;
  firstAsked: number;
  lastAsked: number;
}

export interface InstallsAnswer {
  total: number;
  /** Installs by the version they last asked with, newest version first; `changed`: how many of them had changed files. */
  versions: { version: string; installs: number; changed: number }[];
  /** By day (UTC), newest first: installs that first asked that day, and installs that last asked that day. */
  days: { day: string; first: number; last: number }[];
  items: InstallRow[];
  next: string | null;
}

const byVersion = (a: string, b: string) => {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i];
  return 0;
};

/** The installs that asked: counts by version and by day, and a page of the rows (most recently asked first). */
export function listInstalls(o: { limit: number; before?: string | null }): InstallsAnswer {
  const d = table();
  const { total } = d.prepare("SELECT COUNT(*) AS total FROM app_installs").get() as { total: number };
  const versions = (d.prepare("SELECT version, COUNT(*) AS installs, SUM(changed) AS changed FROM app_installs GROUP BY version").all() as { version: string; installs: number; changed: number }[]).sort((a, b) => byVersion(a.version, b.version));
  const day = (column: string) =>
    d.prepare(`SELECT strftime('%Y-%m-%d', ${column} / 1000, 'unixepoch') AS day, COUNT(*) AS n FROM app_installs GROUP BY day`).all() as { day: string; n: number }[];
  const days = new Map<string, { day: string; first: number; last: number }>();
  for (const r of day("first_asked")) days.set(r.day, { day: r.day, first: r.n, last: 0 });
  for (const r of day("last_asked")) days.set(r.day, { ...(days.get(r.day) ?? { day: r.day, first: 0 }), last: r.n });
  const cursor = /^(\d{1,16})\.(.+)$/.exec(o.before ?? "");
  const rows = (
    cursor
      ? d.prepare("SELECT * FROM app_installs WHERE (last_asked, install_id) < (?, ?) ORDER BY last_asked DESC, install_id DESC LIMIT ?").all(Number(cursor[1]), cursor[2], o.limit + 1)
      : d.prepare("SELECT * FROM app_installs ORDER BY last_asked DESC, install_id DESC LIMIT ?").all(o.limit + 1)
  ) as { install_id: string; version: string; changed: number; first_asked: number; last_asked: number }[];
  const page = rows.slice(0, o.limit);
  const last = page[page.length - 1];
  return {
    total,
    versions,
    days: [...days.values()].sort((a, b) => (a.day < b.day ? 1 : -1)),
    items: page.map((r) => ({ install: r.install_id, version: r.version, changed: r.changed === 1, firstAsked: r.first_asked, lastAsked: r.last_asked })),
    next: rows.length > o.limit && last ? `${last.last_asked}.${last.install_id}` : null,
  };
}

/** Clear the rows of installs that last asked more than 90 days ago. Returns how many went. */
export function clearOldInstalls(now = Date.now()): number {
  return table().prepare("DELETE FROM app_installs WHERE last_asked < ?").run(now - INSTALL_KEEP_DAYS * DAY).changes;
}

declare global {
  var __fuobeInstallSweep: { timer: ReturnType<typeof setInterval> } | undefined;
}

/** Clear old rows now, then every day (once per process). */
export function ensureInstallSweep(): void {
  if (globalThis.__fuobeInstallSweep) return;
  const run = () => {
    try {
      clearOldInstalls();
    } catch (e) {
      console.warn(`[fuobe] install rows sweep failed: ${(e as Error).message}`);
    }
  };
  const timer = setInterval(run, DAY);
  timer.unref?.();
  globalThis.__fuobeInstallSweep = { timer };
  run();
}
