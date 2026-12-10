import "server-only";
import { compareVersions, type Release, type SignedRelease } from "../../scripts/lib/release.mjs";
import { appCommit, appVersion, treeChanged } from "./app-version";
import { db } from "./db";
import { believeRelease } from "./release-trust";
import { remoteUrl } from "./remote-url";
import { updateId } from "./update-id";

/**
 * Whether a newer Fuobe is out. Once a day, and when the server starts, an install with a linked Fuobe (remoteUrl) asks
 * it: GET /api/v1/site?v=<its version>&install=<an id>&changed=0|1. Nothing else is sent. The id is one made for this
 * question alone (update-id.ts), not the install id a linked app's calls carry. The answer's `newest` is a
 * release.json with its signature: the install believes it only when a key it trusts signed it (release-trust.ts).
 * No answer: it asks again the next day, and says nothing. An install with no linked Fuobe asks nobody.
 *
 * A server that was started again within the hour of its last ask doesn't ask at its start: the daily ask is enough.
 */

const DAY = 86_400_000;
/** After the server starts, before the first ask. */
const START_DELAY_MS = 5_000;
const TIMEOUT_MS = 15_000;
/** The most of an answer that is read. */
const MAX_ANSWER_BYTES = 262_144;

/** A server started again this soon after its last ask doesn't ask at its start. */
const START_GAP_MS = 3_600_000;

const NEWEST_KEY = "update.newest";
const ASKED_KEY = "update.askedAt";
/** When it last tried, answered or not. */
const TRIED_KEY = "update.triedAt";

const readKey = (key: string) => (db().prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
const writeKey = (key: string, value: string) => void db().prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
const clearKey = (key: string) => void db().prepare("DELETE FROM settings WHERE key = ?").run(key);

/**
 * How a check ended. off: no linked Fuobe. no-answer: it didn't answer, or not with something that reads. ignored: its
 * release isn't signed by a key this install trusts (what the install knew stays). newer: a newer version is out.
 * current: nothing newer.
 */
export type CheckResult = "off" | "no-answer" | "ignored" | "newer" | "current";

/** The address an install asks, with the three things it sends. */
export function checkUrl(remote: string, o: { version: string; install: string; changed: boolean }): string {
  const url = new URL("/api/v1/site", remote);
  url.searchParams.set("v", o.version);
  url.searchParams.set("install", o.install);
  url.searchParams.set("changed", o.changed ? "1" : "0");
  return url.toString();
}

async function readCapped(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > MAX_ANSWER_BYTES) return null;
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Ask the linked Fuobe now. Never throws. */
export async function checkForUpdate(o: { fetch?: typeof fetch; changed?: () => Promise<boolean> } = {}): Promise<CheckResult> {
  const remote = remoteUrl();
  if (!remote) return "off";
  const version = appVersion();
  let body: { newest?: unknown };
  try {
    writeKey(TRIED_KEY, String(Date.now()));
    const changed = await (o.changed ? o.changed() : treeChanged());
    const res = await (o.fetch ?? fetch)(checkUrl(remote, { version, install: updateId(), changed }), {
      method: "GET",
      headers: { accept: "application/json" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return "no-answer";
    }
    const text = await readCapped(res);
    const parsed: unknown = text === null ? null : JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "no-answer";
    body = parsed as { newest?: unknown };
  } catch {
    return "no-answer";
  }
  writeKey(ASKED_KEY, String(Date.now()));
  if (body.newest === undefined) {
    clearKey(NEWEST_KEY);
    return "current";
  }
  const release = believeRelease(body.newest);
  if (!release) return "ignored";
  if (compareVersions(release.version, version) <= 0) {
    clearKey(NEWEST_KEY);
    return "current";
  }
  const { release: text, signature, keys: changes } = body.newest as SignedRelease;
  writeKey(NEWEST_KEY, JSON.stringify({ release: text, signature, ...(changes && { keys: changes }) }));
  return "newer";
}

/** The newer release this install last heard of, checked again with the keys it trusts now: none once it runs that version. */
export function newerRelease(): Release | null {
  const raw = readKey(NEWEST_KEY);
  if (!raw) return null;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return null;
  }
  const release = believeRelease(stored);
  return release && compareVersions(release.version, appVersion()) > 0 ? release : null;
}

/** What the install's owner reads of updates. */
export interface UpdateState {
  version: string;
  commit: string | null;
  /** Whether this install asks a linked Fuobe for the newest version. */
  asks: boolean;
  /** When it last got an answer (ms), if it has. */
  askedAt?: number;
  /** The newer version that is out, when one is. */
  newest?: Pick<Release, "version" | "date" | "notes" | "database" | "node" | "pnpm" | "minFrom">;
}

export function updateState(): UpdateState {
  const asks = remoteUrl() !== null;
  const asked = Number(readKey(ASKED_KEY));
  const r = asks ? newerRelease() : null;
  return {
    version: appVersion(),
    commit: appCommit(),
    asks,
    ...(asks && Number.isFinite(asked) && asked > 0 && { askedAt: asked }),
    ...(r && { newest: { version: r.version, date: r.date, notes: r.notes, database: r.database, node: r.node, pnpm: r.pnpm, minFrom: r.minFrom } }),
  };
}

declare global {
  var __fuobeUpdateCheck: { timer: ReturnType<typeof setInterval>; first: ReturnType<typeof setTimeout> } | undefined;
}

/** Whether this install tried within the last hour (a server that keeps starting again doesn't ask at each start). */
export function triedLately(now = Date.now()): boolean {
  try {
    const tried = Number(readKey(TRIED_KEY));
    return Number.isFinite(tried) && tried > 0 && now - tried < START_GAP_MS && tried <= now;
  } catch {
    return false;
  }
}

/** Ask a few seconds after the server starts (unless it asked within the hour), then once a day (once per process). */
export function ensureUpdateCheck(check: () => Promise<unknown> = checkForUpdate, lately: () => boolean = triedLately): void {
  if (globalThis.__fuobeUpdateCheck) return;
  const run = () => void check().catch(() => {});
  const first = setTimeout(() => {
    if (!lately()) run();
  }, START_DELAY_MS);
  first.unref?.();
  const timer = setInterval(run, DAY);
  timer.unref?.();
  globalThis.__fuobeUpdateCheck = { timer, first };
}

/** Stop asking (the server is stopping, or a test is done). */
export function stopUpdateCheck(): void {
  const going = globalThis.__fuobeUpdateCheck;
  if (!going) return;
  clearTimeout(going.first);
  clearInterval(going.timer);
  globalThis.__fuobeUpdateCheck = undefined;
}
