/**
 * The linked apps' API, version 1 (`/api/v1/`): the shapes its routes answer with, and the small rules both sides share.
 * Pure: no DOM and no `node:` modules.
 *
 * The API only ever grows. A field or a route is never removed, renamed or given a new meaning: a new need is a new
 * optional field, or a new route. The recorded shapes under tests/contract/v1 pin every request and answer
 * (tests/link-v1-contract.test.ts).
 *
 * A field with nothing to say is left out: no answer carries null. Times are milliseconds since 1970 (UTC).
 */
import type { Generation, MediaKind, OutputFile } from "./catalog/types";
import type { V1Card } from "./link-lines";

/** The API versions this Fuobe speaks. */
export const API_VERSIONS = ["v1"] as const;

// ---------------------------------------------------------------------------
// Errors

/**
 * Every refusal is `{ error, code }`: a plain sentence and one of these codes.
 * - `sign-in-again`: the token isn't live. Refresh it, or link again.
 * - `update-app`: the request names something this Fuobe doesn't know. A newer app sends it right.
 * - `not-here`: this Fuobe doesn't run it (409; `label` says where it runs, when known), or the API is off here (404).
 * - `too-many`: slow down. `Retry-After` says for how long.
 * - `try-later`: it can't be taken right now, and that passes by itself. The same request works after `Retry-After`.
 * - `action-needed`: the person has something to do on this Fuobe first. `card` says what, as this Fuobe's own page
 *   would; `accountUrl` is the account's page to open when the card has no link of its own.
 * - `invalid`: the request isn't one the route takes.
 * - `not-found`: no such run or file of this account.
 * - `upload-again`: a file the run names isn't stored here any more. Send it again, then the run.
 * - `too-big`: the file or the request is larger than this Fuobe takes.
 * - `declined`: the request was read and isn't run as it is.
 */
export const V1_CODES = ["sign-in-again", "update-app", "not-here", "too-many", "try-later", "invalid", "not-found", "upload-again", "too-big", "declined", "action-needed"] as const;
export type V1Code = (typeof V1_CODES)[number];

export const V1_ERRORS: Record<V1Code, string> = {
  "sign-in-again": "Sign in again to keep going.",
  "update-app": "Update the app to run this.",
  "not-here": "This one runs somewhere else.",
  "too-many": "That's a lot at once. Try again in a moment.",
  "try-later": "Try again in a little while.",
  invalid: "Check the request and send it again.",
  "not-found": "This isn't here. It may have been deleted.",
  "upload-again": "Send the file again, then run this once more.",
  "too-big": "Send a smaller file.",
  declined: "Change the request, then try again.",
  "action-needed": "There's a step for you on this Fuobe first.",
};

export const V1_STATUS: Record<V1Code, number> = {
  "sign-in-again": 401,
  "update-app": 409,
  "not-here": 409,
  "too-many": 429,
  "try-later": 503,
  invalid: 400,
  "not-found": 404,
  "upload-again": 409,
  "too-big": 413,
  declined: 403,
  "action-needed": 409,
};

/** What `not-here` answers with while the API is off here: as if the route weren't there. */
export const V1_OFF_STATUS = 404;

/** How long `try-later` says to wait when this Fuobe names no time, and the longest it ever says (seconds). */
export const V1_RETRY = { laterS: 30, mostS: 24 * 3600 } as const;

export interface V1Error {
  error: string;
  code: V1Code;
  /** `not-here`: where the item runs, in the words this Fuobe's own pages show for it. */
  label?: string;
  /** `not-here`: what it runs on. */
  needs?: V1Needs;
  /** The card this Fuobe's own page would open for this refusal, when it has one. */
  card?: V1Card;
  /** `action-needed`: the account's page on this Fuobe, to open in a browser. */
  accountUrl?: string;
}

/**
 * What an item needs where this Fuobe's GPUs don't take it.
 * - `gpu`: a GPU of the person's own. `memoryGb`: the card's memory it needs. `linux`: a Linux computer. `files`: it
 *   needs extra files on that computer first. `orKey`: a key of that provider runs it too.
 * - `key`: the person's own key of that provider.
 */
export type V1Needs = { kind: "gpu"; memoryGb?: number; linux?: true; files?: true; orKey?: string } | { kind: "key"; provider: string };

// ---------------------------------------------------------------------------
// Files

/** Where a stored file is read on this API. */
export const V1_FILES = "/api/v1/files/";
const SITE_FILES = "/api/files/";

/** A stored file's address on this API, from the address this Fuobe's own pages use. Null for anything else. */
export function v1FileUrl(siteUrl: string | null | undefined): string | null {
  if (!siteUrl || !siteUrl.startsWith(SITE_FILES)) return null;
  const rest = siteUrl.slice(SITE_FILES.length).split(/[?#]/)[0];
  return rest ? `${V1_FILES}${rest}` : null;
}

/** The address a run's inputs name a file by, from its address on this API (anything else is left as it is). */
export const siteFileUrl = (url: string): string => (url.startsWith(V1_FILES) ? `${SITE_FILES}${url.slice(V1_FILES.length)}` : url);

/** A file reference as a route takes it (`uploads/2026-01-01/abc.png`): whole parts, none that steps out. */
export function cleanFileRef(parts: readonly string[]): string | null {
  if (!parts.length || parts.length > 8) return null;
  return parts.every((p) => p && p !== "." && p !== ".." && p.length <= 200 && !/[\\:\0/]/.test(p)) ? parts.join("/") : null;
}

/** A stored file as this API names it. */
export interface V1File {
  /** Its address on this API (a GET with the app's token; byte ranges work). A run's inputs take it as it is. */
  url: string;
  kind: MediaKind;
  contentType: string;
  /** Bytes, when known. */
  size?: number;
  width?: number;
  height?: number;
}

/** One result of a run. */
export interface V1Output extends V1File {
  /** A text result's words (also stored as the file). */
  text?: string;
  /** A still picture that stands for a clip, when the run made one: its address on this API. */
  poster?: string;
}

/**
 * A run's request with the files it names as this Fuobe's own pages name them: every `inputs` value, and every string
 * (or list of strings) at the top of `params.extra`, that is a file's address on this API.
 */
export function withSiteFiles<T>(body: T): T {
  if (!body || typeof body !== "object") return body;
  const b = body as Record<string, unknown>;
  const fix = (v: unknown): unknown => (typeof v === "string" ? siteFileUrl(v) : Array.isArray(v) ? v.map((x) => (typeof x === "string" ? siteFileUrl(x) : x)) : v);
  const mapped = (o: unknown): unknown => (o && typeof o === "object" && !Array.isArray(o) ? Object.fromEntries(Object.entries(o as Record<string, unknown>).map(([k, v]) => [k, fix(v)])) : o);
  const params = b.params && typeof b.params === "object" && !Array.isArray(b.params) ? (b.params as Record<string, unknown>) : undefined;
  return {
    ...b,
    ...(b.inputs !== undefined && { inputs: mapped(b.inputs) }),
    ...(params && params.extra !== undefined && { params: { ...params, extra: mapped(params.extra) } }),
  } as T;
}

// ---------------------------------------------------------------------------
// Runs

/** The id an app gives each run it asks for: the same id always answers with the same run. */
export const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** A run's id on this API. */
export const RUN_ID = /^[a-f0-9]{20}$/;

export const V1_STATES = ["waiting", "working", "done", "stopped", "did-not-finish"] as const;
export type V1State = (typeof V1_STATES)[number];

/** Is this state a run's last? */
export const finalState = (s: V1State): boolean => s === "done" || s === "stopped" || s === "did-not-finish";

export interface V1Run {
  id: string;
  /** The id the app asked for it with. */
  requestId: string;
  state: V1State;
  /** Epoch ms. */
  createdAt: number;
  /** While it works, when known: how far along, 0 to 1. */
  progress?: number;
  /** While it waits in line, when known: its place (1 is next) and, when known, the wait in seconds, about. */
  line?: { place: number; waitSeconds?: number };
  /** While it works, when this Fuobe has one: the address on this API of its latest preview picture (a JPEG). */
  preview?: string;
  outputs: V1Output[];
  /** `did-not-finish`: one plain sentence. */
  error?: string;
  /** It is taken and waits for a step the person takes in a browser: the address to open. */
  continueUrl?: string;
  /** It is taken and waits: the card this Fuobe's own page opens for it, when it has one. */
  card?: V1Card;
}

const STATE_OF: Record<Generation["status"], V1State> = { queued: "waiting", running: "working", succeeded: "done", canceled: "stopped", failed: "did-not-finish" };

function outputOf(o: OutputFile): V1Output | null {
  const url = v1FileUrl(o.url);
  if (!url) return null;
  const poster = typeof o.meta?.poster === "string" ? v1FileUrl(o.meta.poster) : null;
  return {
    url,
    kind: o.kind,
    contentType: o.contentType ?? "application/octet-stream",
    ...(typeof o.width === "number" && { width: o.width }),
    ...(typeof o.height === "number" && { height: o.height }),
    ...(typeof o.text === "string" && { text: o.text }),
    ...(poster && { poster }),
  };
}

/** A sentence about what was set aside for a run is this Fuobe's own pages' to say. */
const plainError = (e: string | null | undefined): string | undefined => (e ? e.replace(/\s*Not charged\.$/, "").trim() || undefined : undefined);

/** What a run's rows show of it, beside what the rows themselves say. */
export interface RunExtras {
  /** Held for a step the person takes: the address this Fuobe has for it. */
  continueUrl?: string;
  /** Held: the card this Fuobe's own page opens for it. */
  card?: V1Card;
}

/**
 * A run as this API answers it, from the rows this Fuobe made for it (one, or one per result), as their own account
 * reads them. Null with no rows.
 *
 * - `working` while any row works, or some are done and others still wait; `waiting` while all wait.
 * - Once all ended: `done` when any made a result, else `did-not-finish` when any didn't finish, else `stopped`.
 * - A row that is being made again in another place counts as working until the rows made for it take its place.
 */
export function v1Run(ref: { id: string; requestId: string; createdAt: number }, rows: readonly Generation[], extras: RunExtras = {}): V1Run | null {
  if (!rows.length) return null;
  // A row this Fuobe is making again in another place hasn't ended: the run goes on with the rows made for it.
  const states = rows.map((g) => (g.status === "failed" && g.moving ? "working" : (STATE_OF[g.status] ?? "did-not-finish")));
  const going = states.some((s) => !finalState(s));
  const state: V1State = going
    ? states.some((s) => s === "working" || finalState(s))
      ? "working"
      : "waiting"
    : states.includes("done")
      ? "done"
      : states.includes("did-not-finish")
        ? "did-not-finish"
        : "stopped";
  let progress: number | null = null;
  if (state === "working") {
    const shares = rows.map((g, i) => (finalState(states[i]) ? 1 : g.status === "running" ? g.progress : states[i] === "working" ? null : 0));
    const known = shares.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
    // One row: its own share (null while it isn't known). Several: the mean of what is known.
    progress = rows.length === 1 ? (typeof shares[0] === "number" ? clamp(shares[0]) : null) : known.length ? clamp(known.reduce((a, b) => a + b, 0) / rows.length) : null;
  }
  // In line, and not held: the place of the row that is nearest the front.
  const lines = state === "waiting" ? rows.map((g) => g.queue).filter((q): q is NonNullable<Generation["queue"]> => !!q) : [];
  const held = lines.some((q) => q.held);
  const first = lines.filter((q) => Number.isFinite(q.place) && q.place > 0).sort((a, b) => a.place - b.place)[0];
  const line = !held && first ? { place: Math.round(first.place), ...(!first.unknown && typeof first.etaSeconds === "number" && { waitSeconds: Math.max(0, Math.round(first.etaSeconds)) }) } : undefined;
  const at = rows.findIndex((g) => g.status === "running" && !!g.preview);
  const stamp = at >= 0 ? /[?&]at=(\d+)/.exec(rows[at].preview ?? "")?.[1] : undefined;
  const error = state === "did-not-finish" ? plainError(rows.find((g) => g.status === "failed")?.error) : undefined;
  return {
    id: ref.id,
    requestId: ref.requestId,
    state,
    createdAt: ref.createdAt,
    ...(progress !== null && { progress }),
    ...(line && { line }),
    ...(at >= 0 && { preview: `/api/v1/runs/${ref.id}/preview?n=${at}${stamp ? `&at=${stamp}` : ""}` }),
    outputs: rows.flatMap((g) => g.outputs.map(outputOf).filter((o): o is V1Output => !!o)),
    ...(error && { error }),
    ...(state === "waiting" && extras.continueUrl && { continueUrl: extras.continueUrl }),
    ...(state === "waiting" && extras.card && { card: extras.card }),
  };
}

const clamp = (n: number) => Math.max(0, Math.min(1, Math.round(n * 1000) / 1000));

// ---------------------------------------------------------------------------
// The list's cursor

/**
 * Where a list of runs goes on from: opaque to an app, which sends back the last one it was given. It names the last
 * run of the app's own that a page ended with, and nothing else. Empty: from the first run.
 */
export const CURSOR = /^([0-9a-z]{1,11})\.([a-f0-9]{20})$/;
export interface RunsAfter {
  createdAt: number;
  id: string;
}
export const cursorOf = (after: RunsAfter | null): string => (after ? `${Math.max(0, Math.floor(after.createdAt)).toString(36)}.${after.id}` : "");
/** The place a cursor names: null for none (from the first run), undefined when it isn't a cursor. */
export function readCursor(raw: string | null | undefined): RunsAfter | null | undefined {
  if (raw === null || raw === undefined || raw === "") return null;
  const m = CURSOR.exec(raw);
  if (!m) return undefined;
  const createdAt = parseInt(m[1], 36);
  return Number.isSafeInteger(createdAt) ? { createdAt, id: m[2] } : undefined;
}

// ---------------------------------------------------------------------------
// Answers

/** `GET /api/v1/site`: what an app reads before anyone signs in. */
export interface V1Site {
  /** The API versions this Fuobe speaks. */
  api: string[];
  /** Linking an app to an account works here now. */
  linking: boolean;
  /** The ways a person signs in here. */
  signIn: string[];
  /** The name people read for this Fuobe's GPUs, when it runs something for accounts. */
  placeName?: string;
  /** The newest app version this Fuobe knows of, when it knows one. */
  appVersion?: string;
  /**
   * For a Fuobe that asked with its version (`v`): the newest release as its release.json's text, the signature of
   * that text, and the signed changes of the trusted keys when there are any.
   */
  newest?: { release: string; signature: string; keys?: { keys: string[]; signature: string }[] };
}

/** The ways a person signs in, as `signIn` names them. */
export const V1_SIGN_IN = ["email", "google", "github"] as const;
/** The kinds of file and of model. */
export const V1_KINDS = ["image", "video", "audio", "text", "model3d"] as const satisfies readonly MediaKind[];

/** `GET /api/v1/account`: who the app acts as. */
export interface V1Account {
  /** What "Signed in as" shows. */
  name: string;
  /** The account's page on this Fuobe, to open in a browser, when it has one. */
  accountUrl?: string;
}

/** An account's email with most of its name left out: "an••••@example.com". */
export function maskedEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "••••";
  const name = email.slice(0, at);
  return `${name.slice(0, name.length > 2 ? 2 : 1)}••••${email.slice(at)}`;
}

/** One model, app or option in the catalog. */
export interface V1CatalogItem {
  id: string;
  /** This Fuobe's GPUs take it now. */
  here: boolean;
  /** Not here: where it runs, in the words this Fuobe's own pages show for it. */
  label?: string;
  /** Not here: what it runs on. */
  needs?: V1Needs;
}

export interface V1CatalogModel extends V1CatalogItem {
  name: string;
  kind: MediaKind;
  /** The operations it runs. */
  ops: string[];
  /** Here: the largest one job is made at, each where the GPUs have a ceiling (megapixels a frame, seconds a clip). */
  most?: { megapixels?: number; seconds?: number };
}

/** `GET /api/v1/catalog`: what this Fuobe's GPUs take for the account now. */
export interface V1Catalog {
  /** The name people read for this Fuobe's GPUs, when they run something for the account. */
  placeName?: string;
  models: V1CatalogModel[];
  /** Apps, camera motions and effects, by id. */
  apps: V1CatalogItem[];
  /** Modes and options that have a place of their own, by id. */
  options: V1CatalogItem[];
  /** The kinds of file a run here may name. */
  uploads: { image: boolean; video: boolean; audio: boolean };
}

/** A file's fingerprint: the SHA-256 of its bytes (64 hex characters) and its size in bytes. */
export interface V1Fingerprint {
  sha256: string;
  size: number;
}
export const SHA256 = /^[a-f0-9]{64}$/;
/** The most fingerprints one check takes. */
export const MAX_FINGERPRINTS = 100;
