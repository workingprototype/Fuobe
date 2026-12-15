import "server-only";
import crypto from "node:crypto";
import type { Generation } from "@/lib/catalog/types";
import { cardOf, fullUrl, type ShownMaker, type V1Card, type V1Price, type V1Shown } from "@/lib/link-lines";
import { getModel, PRESETS } from "@/lib/catalog";
import { OPERATION_LABELS } from "@/lib/catalog/types";
import { accountPriceCheckKey, PRICE_CHECKS_PER_MINUTE } from "@/lib/guest-access";
import { replacedBy } from "@/lib/catalog/replaced";
import { finalState, V1_ERRORS, V1_RETRY, V1_STATUS, v1Run, withSiteFiles, type V1Code, type V1Needs, type V1Run } from "@/lib/link-v1";
import type { OwnSetup } from "@/lib/own-setup";
import { appViewer, grantLimit, LINK_WINDOW_MS, linkedRequest, linkError, notLinked, tooMany, type LinkedViewer } from "./account-app-requests";
import { grantOfAccessToken } from "./account-apps";
import { ACCOUNT_LIMITS, ACCOUNT_MESSAGES, filesFullMessage } from "./account-files";
import { generationAccount } from "./account-library";
import { accountAppsOn, accountById, installMac, linkedApp, LoginGuard } from "./auth";
import { balance, BILLING_HEADER, type Balance } from "./billing";
import { getGeneration } from "./generations";
import { linkRunById, type LinkRun } from "./link-runs";
import { poolReady } from "./hosted";
import { enter, hit } from "./rate";
import { holdOf } from "./pool-holds";
import { onShutdown } from "./shutdown";

/**
 * What the routes of the linked apps' API (`/api/v1/`) share: one shape for every refusal, who the caller is and how
 * often it may call, the requests they make to this Fuobe's own routes, and a run as an app reads it.
 *
 * Each route is a thin layer over a route this Fuobe's own pages use: it acts as the account that linked the app, and
 * does nothing that account's own browser couldn't.
 */

// ---------------------------------------------------------------------------
// Answers

const NO_STORE = { "Cache-Control": "no-store" };

/** An answer only the caller keeps. */
export const v1Json = (body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response =>
  Response.json(body, { status: init.status ?? 200, headers: { ...NO_STORE, ...init.headers } });

/** What a refusal carries beside its sentence and code. */
export interface V1Extra {
  label?: string;
  needs?: V1Needs;
  card?: V1Card;
  accountUrl?: string;
  /** `too-many`, `try-later`: how long to wait. */
  retryAfterS?: number;
}

const seconds = (n: number | undefined, most: number, none: number): string => String(Math.max(1, Math.min(most, Math.round(Number.isFinite(n) && n! > 0 ? n! : none))));

/**
 * A refusal: `{ error, code }`, with where the item runs for `not-here` when that is known, the card this Fuobe's own
 * page would open, and the account's page for a step the person takes there. `too-many` and `try-later` always say
 * how long to wait (`Retry-After`).
 */
export function v1Error(code: V1Code, o: V1Extra = {}): Response {
  const headers: Record<string, string> = {};
  if (code === "too-many") headers["Retry-After"] = seconds(o.retryAfterS, 3600, 30);
  if (code === "try-later") headers["Retry-After"] = seconds(o.retryAfterS, V1_RETRY.mostS, V1_RETRY.laterS);
  if (code === "sign-in-again") headers["WWW-Authenticate"] = 'Bearer realm="fuobe-app"';
  return linkError(V1_STATUS[code], V1_ERRORS[code], code, {
    headers,
    body: { ...(o.label && { label: o.label }), ...(o.needs && { needs: o.needs }), ...(o.card && { card: o.card }), ...(o.accountUrl && { accountUrl: o.accountUrl }) },
  });
}

/** A route's work with nothing left to chance: whatever goes wrong inside, the answer is the one shape. */
export async function v1Safe(work: () => Promise<Response> | Response): Promise<Response> {
  try {
    return await work();
  } catch (e) {
    console.warn(`[fuobe] A linked app's request couldn't be answered: ${e instanceof Error ? e.message : String(e)}`);
    return v1Error("try-later");
  }
}

// ---------------------------------------------------------------------------
// The caller

/**
 * How often one linked app may call each route, a minute (the caller's address beside it: four times that). The check
 * before a run is counted as this Fuobe's own pages' checks are.
 */
export const V1_RATES = {
  account: 60,
  catalog: 60,
  check: 120,
  upload: 120,
  run: 120,
  before: PRICE_CHECKS_PER_MINUTE,
  balance: 60,
  button: 30,
  read: 1200,
  list: 60,
  events: 120,
  cancel: 120,
  preview: 1200,
  file: 1200,
} as const;

/**
 * Event streams open at once (`GET /api/v1/runs/<id>/events`). Each one is a request that stays open, and so holds a
 * connection on every proxy in front of this Fuobe for as long as it lasts. Only a run that waits or works holds one.
 *
 * - `run`: one run, for all of an account's apps. An app watches a run with one stream; the second is room for the
 *   new stream it opens before the old one is seen to be gone.
 * - `app`: one linked app. An account has at most a few runs going and a few waiting (the studio's own limits), so an
 *   app that watches each of its runs needs no more.
 * - `account`: all of an account's apps together: two apps that watch every run.
 * - `address`: one caller's address, behind a trusted proxy (else the addresses can't be told apart): many accounts
 *   from one place hold no more.
 * - `install`: this whole Fuobe, kept well below the connections a front proxy shares with other sites. Past it, apps
 *   read their runs (`GET /api/v1/runs/<id>`) until a place is free.
 *
 * Past any of them the answer is 429 `too-many` with Retry-After. (Tests change them.)
 */
export const V1_STREAM_CAPS = { run: 2, app: 8, account: 16, address: 16, install: 64 };
/** How long an app is asked to wait before it opens a stream again, past a cap of its own and past a shared one (s). */
const STREAM_RETRY_S = { own: 15, shared: 30 };

/**
 * A place for one more event stream of this app on this run, within every cap: the function that gives it back (once,
 * when the stream ends), or the answer to send instead (429 `too-many` with Retry-After).
 */
export function enterStream(request: Request, viewer: LinkedViewer, runId: string): (() => void) | Response {
  const address = LoginGuard.clientKey(request.headers);
  const places: [key: string, cap: number, retryS: number][] = [
    [`v1:events:run:${runId}`, V1_STREAM_CAPS.run, STREAM_RETRY_S.own],
    [`v1:events:${viewer.grant.id}`, V1_STREAM_CAPS.app, STREAM_RETRY_S.own],
    [`v1:events:account:${viewer.account.id}`, V1_STREAM_CAPS.account, STREAM_RETRY_S.shared],
    ...(address === LoginGuard.DIRECT ? [] : [[`v1:events:at:${address}`, V1_STREAM_CAPS.address, STREAM_RETRY_S.shared] as [string, number, number]]),
    ["v1:events:install", V1_STREAM_CAPS.install, STREAM_RETRY_S.shared],
  ];
  const held: (() => void)[] = [];
  const leave = () => {
    for (const give of held.splice(0)) give();
  };
  for (const [key, cap, retryAfterS] of places) {
    const give = enter(key, cap);
    if (!give) {
      leave();
      return v1Error("too-many", { retryAfterS });
    }
    held.push(give);
  }
  return leave;
}

/** All the apps an account linked may together call a route this many times as often as one of them. */
export const V1_ACCOUNT_TIMES = 3;
/** One caller's address may call a route this many times as often as one linked app (behind a trusted proxy). */
export const V1_ADDRESS_TIMES = 4;

/**
 * A route's limit for all of an account's linked apps together, however many it linked. The check before a run is
 * counted where this Fuobe's own pages' checks are counted for the account, so its apps and its browser share one
 * allowance.
 */
function accountLimit(accountId: string, route: keyof typeof V1_RATES): Response | null {
  const r = route === "before" ? hit(accountPriceCheckKey(accountId), PRICE_CHECKS_PER_MINUTE, LINK_WINDOW_MS) : hit(`v1:${route}:account:${accountId}`, V1_RATES[route] * V1_ACCOUNT_TIMES, LINK_WINDOW_MS);
  return r.ok ? null : tooMany(r.retryAfterS);
}

/**
 * The account and grant behind a request's access token, within the route's rate for the app and for the account; or
 * the answer to send instead (404 while linked apps are off, 401 `sign-in-again`, 429 `too-many` with Retry-After).
 * A token that isn't live is always 401, never counted here: every call from one address was counted before its token
 * was looked up (account-app-requests.ts V1_CEILING, in the proxy).
 * What the app says of itself (its version, its install) is kept only from a request that is within its rate: one
 * that is told to come back changes nothing.
 */
export function v1Caller(request: Request, route: keyof typeof V1_RATES): LinkedViewer | Response {
  const linked = linkedApp(request);
  if (!linked) return notLinked(request);
  const per = V1_RATES[route];
  return grantLimit(request, `v1:${route}`, linked.grant.id, per, per * V1_ADDRESS_TIMES, LINK_WINDOW_MS) ?? accountLimit(linked.account.id, route) ?? appViewer(request);
}

/** What a request this server makes for a linked app keeps of the app's own: where it came from, never who it says it is. */
const PASSED_ON = ["host", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"];

/**
 * A request to one of this Fuobe's own routes, made for a linked app: read there as the account's own, from the same
 * address, with none of the app's token or cookies.
 */
export function siteRequest(viewer: LinkedViewer, from: Request, path: string, init: RequestInit & { duplex?: "half" }): Request {
  const headers = new Headers(init.headers);
  for (const name of PASSED_ON) {
    const v = from.headers.get(name);
    if (v) headers.set(name, v);
  }
  return linkedRequest(viewer, new URL(path, from.url).toString(), { ...init, headers });
}

/** A request's JSON body of at most `max` bytes: the value, "too-big", or null when it isn't JSON. */
export async function readJsonWithin(request: Request, max: number): Promise<{ value: unknown } | "too-big" | null> {
  if (Number(request.headers.get("content-length") ?? 0) > max) return "too-big";
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        reader.cancel().catch(() => {});
        return "too-big";
      }
      chunks.push(value);
    }
    return { value: JSON.parse(Buffer.concat(chunks, total).toString("utf8")) as unknown };
  } catch {
    return null;
  }
}

/** How deep a run's body may nest its lists and objects. A real request nests a few levels. */
export const RUN_BODY_DEPTH = 64;

/** Does a parsed JSON value nest no deeper than `most` levels? Walked without recursion, so any depth is safe to ask. */
export function nestedWithin(value: unknown, most: number): boolean {
  const stack: [unknown, number][] = [[value, 1]];
  while (stack.length) {
    const [v, depth] = stack.pop()!;
    if (!v || typeof v !== "object") continue;
    if (depth > most) return false;
    for (const child of Array.isArray(v) ? v : Object.values(v)) if (child && typeof child === "object") stack.push([child, depth + 1]);
  }
  return true;
}

/**
 * A run's request as an app sends it (`POST /api/v1/runs`, `POST /api/v1/runs/check`): its body with the files it
 * names as this Fuobe's own pages name them, or the answer to send instead. A model, an operation or an app this
 * Fuobe doesn't know (one that left, or one a newer Fuobe has) is said now, as `update-app`: never a run that fails
 * later. Anything else it can't read in a body is `invalid`.
 */
export async function readRunBody(request: Request): Promise<{ body: Record<string, unknown> } | Response> {
  const read = await readJsonWithin(request, ACCOUNT_LIMITS.runBodyBytes);
  if (read === "too-big") return v1Error("too-big");
  const body = read?.value;
  if (!body || typeof body !== "object" || Array.isArray(body)) return v1Error("invalid");
  // A body nested deeper than any run's request is never one: said now, before anything walks it.
  if (!nestedWithin(body, RUN_BODY_DEPTH)) return v1Error("invalid");
  const { modelId, op, presetId } = body as { modelId?: unknown; op?: unknown; presetId?: unknown };
  if (typeof modelId === "string" && !getModel(modelId) && !replacedBy(modelId)) return v1Error("update-app");
  if (typeof op === "string" && !Object.hasOwn(OPERATION_LABELS, op)) return v1Error("update-app");
  if (typeof presetId === "string" && !PRESETS.some((p) => p.id === presetId)) return v1Error("update-app");
  return { body: withSiteFiles(body as Record<string, unknown>) };
}

/** This Fuobe's own run route (`POST /api/generations`), as a route of this API calls it. */
export type SubmitRun = (request: Request) => Promise<Response>;

/**
 * This Fuobe's own check of a run before Run, asked as the account: the answer its own pages get for the same run
 * (`POST /api/generations?preview=1`), from the caches they share. Nothing is made, and nothing is set aside.
 */
export function runCheck(submit: SubmitRun, viewer: LinkedViewer, from: Request, body: Record<string, unknown>): Promise<Response> {
  const text = JSON.stringify(priced(body));
  return submit(siteRequest(viewer, from, "/api/generations?preview=1", { method: "POST", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }, body: text }));
}

/** The part of a run's body its price is for: all of it but the app's request id, the value sent back and the run it takes the place of. */
function priced(body: Record<string, unknown>): Record<string, unknown> {
  const { requestId: _requestId, shown: _shown, replaces: _replaces, ...run } = body;
  void [_requestId, _shown, _replaces];
  return run;
}

// ---------------------------------------------------------------------------
// The price shown

/** A price as this Fuobe's run route reads it beside a request (`shown`). */
export type ShownPrice = V1Price;

/**
 * How long a price this Fuobe gave an app stands for the run it was given for (ms): the app shows it, and the person
 * presses Run. Sent later, the run is answered with the price now, to show again.
 */
export const SHOWN_MS = 10 * 60_000;

/** A JSON value with its keys in one order, so the same run reads the same however an app wrote its body. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** The run a price was given for, as a short fingerprint of its body (the parts it is priced by). */
const runPrint = (body: Record<string, unknown>): string => crypto.createHash("sha256").update(canonical(priced(body))).digest("base64url");

const shownMac = (viewer: LinkedViewer, print: string, p: ShownPrice, until: number): string =>
  installMac("link-shown", JSON.stringify([viewer.account.id, viewer.grant.id, print, p.amount, p.priceVersion, until]));

/**
 * The value an app is given to send back with a run (`shown`, in the check before Run and in a card with a new price):
 * the price this Fuobe showed for that run, made so that only this Fuobe can make it. It names the account, the linked
 * app, the run's body and a time it stands until (SHOWN_MS), so it holds for nothing else. The app never reads it.
 */
export function signShown(viewer: LinkedViewer, body: Record<string, unknown>, price: ShownPrice, now = Date.now()): V1Shown {
  const until = now + SHOWN_MS;
  return { amount: price.amount, priceVersion: price.priceVersion, until, sign: shownMac(viewer, runPrint(body), price, until) };
}

/**
 * The price a run's `shown` says, when it is a value this Fuobe gave this app for this run (signShown) and it still
 * stands: else null, and the run is sent as one with no price shown (it is answered with the price now, never charged).
 */
export function shownFor(viewer: LinkedViewer, body: Record<string, unknown>, now = Date.now()): ShownPrice | null {
  const s = body.shown as { amount?: unknown; priceVersion?: unknown; until?: unknown; sign?: unknown } | null | undefined;
  if (!s || typeof s !== "object" || Array.isArray(s)) return null;
  const { amount, priceVersion, until, sign } = s;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || typeof priceVersion !== "string" || priceVersion.length > 200) return null;
  if (typeof until !== "number" || !Number.isSafeInteger(until) || until < now || until > now + SHOWN_MS || typeof sign !== "string" || sign.length > 100) return null;
  const want = Buffer.from(shownMac(viewer, runPrint(body), { amount, priceVersion }, until));
  const got = Buffer.from(sign);
  return got.length === want.length && crypto.timingSafeEqual(got, want) ? { amount, priceVersion } : null;
}

// ---------------------------------------------------------------------------
// What this Fuobe's own routes refuse, as this API says it

/** What an item runs on, from this Fuobe's own note of it. */
export const needsOf = (s: OwnSetup): V1Needs =>
  s.need === "key"
    ? { kind: "key", provider: s.provider }
    : { kind: "gpu", ...(s.vramGb && { memoryGb: s.vramGb }), ...(s.linux && { linux: true as const }), ...(s.files && { files: true as const }), ...(s.orKey && { orKey: s.orKey }) };

/** What a run runs on, from this Fuobe's own note of it in an answer (anything else: undefined). */
export const needsFrom = (v: unknown): V1Needs | undefined => {
  const setup = setupOf(v);
  return setup ? needsOf(setup) : undefined;
};

function setupOf(v: unknown): OwnSetup | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  if (s.need === "key") return typeof s.provider === "string" && /^[a-z0-9.-]{1,40}$/.test(s.provider) ? { need: "key", provider: s.provider } : null;
  if (s.need !== "gpu") return null;
  return {
    need: "gpu",
    ...(typeof s.vramGb === "number" && s.vramGb > 0 && s.vramGb < 10_000 && { vramGb: s.vramGb }),
    ...(s.linux === true && { linux: true as const }),
    ...(s.files === true && { files: true as const }),
    ...((s.orKey === "fal" || s.orKey === "replicate") && { orKey: s.orKey }),
  };
}

/** A label as this API passes it on: one short line. */
const labelOf = (v: unknown): string | undefined => (typeof v === "string" && v.trim() && v.length <= 80 && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : undefined);

/** The account's own page on this Fuobe. */
const ACCOUNT_PAGE = "/settings#account";

declare global {
  /** The address each account's page was last given as (none: it was given none), when, and how long that stands. */
  var __fuobeLinkAccountPages: Map<string, { at: number; forMs: number; url?: string }> | undefined;
}

/** How long an address that was given stands, and how long "no answer" does, before it is asked for again. */
const PAGE_KEEP_MS = { given: 10 * 60_000, none: 30_000 };

/** Keep the address the account menu's answer names for the account's page (null: there was no answer). */
export function noteAccountPage(accountId: string, given: Balance | null): void {
  const pages = (globalThis.__fuobeLinkAccountPages ??= new Map());
  pages.delete(accountId);
  pages.set(accountId, { at: Date.now(), forMs: given ? PAGE_KEEP_MS.given : PAGE_KEEP_MS.none, ...(given?.action?.url && { url: given.action.url }) });
  while (pages.size > 5000) pages.delete(pages.keys().next().value!);
}

/**
 * The address of the account's page on this Fuobe, to open in a browser: the one this Fuobe was given for it, else its
 * own page. `origin`: this Fuobe's own address.
 *
 * The address comes with the account menu's lines. It is kept from the last time they were read, so it is asked for
 * seldom; and when it is asked for here, with no reader's time zone, the lines that came with it are not kept as the
 * account's: the next reader's lines are asked for on their own clock.
 */
export async function accountPage(accountId: string, origin: string): Promise<string> {
  const own = `${origin}${ACCOUNT_PAGE}`;
  if (!poolReady()) return own;
  const kept = globalThis.__fuobeLinkAccountPages?.get(accountId);
  if (kept && Date.now() - kept.at < kept.forMs) return fullUrl(origin, kept.url) ?? own;
  const was = globalThis.__fuobeBillingBalances?.get(accountId);
  const given = was && Date.now() - was.at < 10_000 ? was.balance : await balance(accountId);
  const now = globalThis.__fuobeBillingBalances;
  if (now && now.get(accountId) !== was) {
    if (was) now.set(accountId, was);
    else now.delete(accountId);
  }
  noteAccountPage(accountId, given);
  return fullUrl(origin, given?.action?.url) ?? own;
}

/** A file the run names isn't the account's stored file any more. */
const SEND_AGAIN = new Set(["input-gone", "input-not-yours"]);
/** It runs somewhere this Fuobe's GPUs aren't: the person's own GPU or key. */
const ELSEWHERE = new Set(["connect-gpu", "add-key", "own-gpu-tool", "open-only", "not-offered", "gpu-setup", "comfy_missing_model", "isolated-on-computer", "isolated-on-gpu"]);
/** It can't be taken now, and that passes by itself. */
const PASSING = new Set(["busy", "paused"]);
/** The person's own GPU didn't answer: only they can bring it back, so the app doesn't try again by itself. */
const OWN_GPU_QUIET = "own-gpu-offline";

/** What a refusal of this Fuobe's own routes carries that this API reads. */
interface SiteRefusal {
  error?: unknown;
  code?: unknown;
  ownSetup?: unknown;
  limit?: unknown;
  refreshAt?: unknown;
  title?: unknown;
  tone?: unknown;
  links?: unknown;
  action?: unknown;
  offer?: unknown;
  quote?: unknown;
}

/**
 * The refusal of one of this Fuobe's own routes, as this API answers it: one of its own sentences and codes. `what`: a
 * run's request, or a file sent. `origin`: this Fuobe's own address.
 *
 * Where this Fuobe's own page opens a card for the refusal (its service refused the run, the run can be sent again as
 * it is, a count of runs is full), the card goes with the answer: this Fuobe's words, links and button as they were
 * given, with full addresses. `quoteNow`: this Fuobe's quote for the run now, asked when a run that can be sent again
 * came with none. `shown`: makes the value the card gives the app to send back with the run (signShown); without it,
 * a card gives none.
 */
export async function siteRefusal(
  res: Response,
  what: "run" | "upload",
  accountId: string,
  origin: string,
  o: { quoteNow?: () => Promise<unknown>; shown?: ShownMaker } = {},
): Promise<Response> {
  const body = ((await res.json().catch(() => null)) ?? {}) as SiteRefusal;
  const code = typeof body.code === "string" ? body.code : "";
  const status = res.status;
  if (status === 401) return v1Error("sign-in-again");
  if (SEND_AGAIN.has(code)) return v1Error("upload-again");
  if (code === "input-not-allowed") return v1Error("invalid");
  if (code === "input-too-big") return v1Error("too-big");
  const service = res.headers.has(BILLING_HEADER);
  const again = code === "price-changed";
  const counted = status === 429 && (body.limit !== undefined || body.refreshAt !== undefined);
  // The part of a card only a signed-in browser on this Fuobe can use (an address it waits on) is never passed on.
  const quiet = code === OWN_GPU_QUIET;
  const card =
    service || counted || quiet
      ? cardOf(origin, { text: body.error, title: body.title, tone: body.tone, links: body.links, action: body.action, offer: body.offer, ...(again && { quote: body.quote ?? (await o.quoteNow?.()) }) }, { shown: o.shown })
      : undefined;
  const retryAfterS = Number(res.headers.get("retry-after")) || undefined;
  if (ELSEWHERE.has(code)) {
    // Where it runs is said only with the setup that runs it.
    const setup = setupOf(body.ownSetup);
    const label = setup ? labelOf(body.error) : undefined;
    return v1Error("not-here", { ...(label && { label }), ...(setup && { needs: needsOf(setup) }), ...(card && !setup && { card }) });
  }
  if (PASSING.has(code)) return v1Error("try-later", { retryAfterS, ...(card && { card }) });
  // The person has something to do: the card says what, or the account's page is where.
  const act = async () => v1Error("action-needed", { ...(card && { card }), ...(!card?.link && !card?.links?.length && !card?.button && !card?.shown && { accountUrl: await accountPage(accountId, origin) }) });
  if (service || again || quiet || status === 402) return act();
  if (status === 429) return counted ? v1Error("try-later", { retryAfterS, ...(card && { card }) }) : v1Error("too-many", { retryAfterS });
  if (status === 413) {
    // No room left for the account's files is not about this file's size.
    const full = body.error === ACCOUNT_MESSAGES.uploadsFull || body.error === filesFullMessage(accountId);
    return full ? act() : v1Error("too-big");
  }
  if (status === 408 || status >= 500) return v1Error("try-later", { retryAfterS });
  if (status === 411 || status === 415) return v1Error("invalid");
  // A body this Fuobe can't read as it is (a field of the wrong kind, a size out of range): the request is changed,
  // not the app. (A model, an operation or an app it doesn't know is said before the request gets here.)
  if (status === 400) return v1Error("invalid");
  return v1Error("declined");
}

// ---------------------------------------------------------------------------
// A run, as an app reads it

declare global {
  var __fuobeLinkRunViews: Map<string, { at: number; origin: string; run: V1Run | null }> | undefined;
}

/** How long a run's answer is kept, so an app that asks often (and its event stream beside it) reads it once. */
const VIEW_MS = 1000;
const MAX_VIEWS = 2000;

const views = () => (globalThis.__fuobeLinkRunViews ??= new Map());

/** Forget what was kept of a run (it was just changed). */
export const forgetRunView = (runId: string): void => void views().delete(runId);

/**
 * What a held run shows, when this Fuobe has something for it: the card its own page opens for the run (its words,
 * links and button as they were given, with full addresses), and the address its step opens at.
 */
function heldOf(rows: readonly Generation[], origin: string): { continueUrl?: string; card?: V1Card } {
  for (const g of rows) {
    if (g.status !== "queued" || !g.queue?.held) continue;
    const raw = holdOf(g.id)?.ready_json;
    if (!raw) continue;
    try {
      const ready = JSON.parse(raw) as { text?: unknown; title?: unknown; tone?: unknown; links?: unknown; action?: { url?: unknown } };
      const card = cardOf(origin, { text: ready.text, title: ready.title, tone: ready.tone, links: ready.links, action: ready.action });
      const continueUrl = fullUrl(origin, ready.action?.url);
      if (card || continueUrl) return { ...(continueUrl && { continueUrl }), ...(card && { card }) };
    } catch {
      // Nothing to show.
    }
  }
  return {};
}

/** The rows of a run that are still there, and the account's own. */
export function runRows(link: LinkRun): Generation[] {
  return link.generationIds.flatMap((id) => {
    if (generationAccount(id) !== link.accountId) return [];
    const g = getGeneration(id);
    return g ? [g] : [];
  });
}

/**
 * A run as this API answers it, or null once its rows are gone (the account deleted them). `origin`: this Fuobe's own
 * address, as the caller reached it. Read at most once a second however often it is asked (`fresh`: read now).
 * `again`: the run was looked up a while ago (a stream that stays open), so which rows it has is read again too.
 */
export function readRun(asked: LinkRun, origin: string, o: { fresh?: boolean; again?: boolean } = {}): V1Run | null {
  const kept = views();
  const hit = kept.get(asked.id);
  const now = Date.now();
  if (!o.fresh && hit && hit.origin === origin && now - hit.at < VIEW_MS) return hit.run;
  const link = o.again ? linkRunById(asked.accountId, asked.id) : asked;
  if (!link) return null;
  const rows = runRows(link);
  const run = v1Run({ id: link.id, requestId: link.requestId, createdAt: link.createdAt }, rows, heldOf(rows, origin));
  kept.delete(link.id);
  kept.set(link.id, { at: now, origin, run });
  while (kept.size > MAX_VIEWS) kept.delete(kept.keys().next().value!);
  return run;
}

// ---------------------------------------------------------------------------
// A run's events

/** An event's id: the same for the same answer, so a stream that is opened again sends nothing the app already has. */
export const runEventId = (run: V1Run): string => crypto.createHash("sha256").update(JSON.stringify(run)).digest("hex").slice(0, 16);

/**
 * A stream's pace: it lasts `mostMs` at most (the app opens it again from its last event, and nothing is sent twice),
 * says it is there every `pingMs`, and asks whether its token is still live every `recheckMs`. It keeps at most `queued`
 * pieces for an app that isn't reading: past that it ends, and the app opens it again from the last event it has.
 * `lookMs`: how often it looks at the run (0: `youngMs` while the run is under `youngFor` old, else `oldMs`). (Tests make
 * them shorter.)
 */
export const V1_STREAM = { mostMs: 15 * 60_000, pingMs: 15_000, recheckMs: 15_000, queued: 8, lookMs: 0, youngMs: 3000, oldMs: 10_000, youngFor: 10 * 60_000 };

/** How long a stream waits before it looks at its run again: often while the run is new, seldom once it has gone a while. */
export const streamLookMs = (createdAt: number, now = Date.now()): number => V1_STREAM.lookMs || (now - createdAt < V1_STREAM.youngFor ? V1_STREAM.youngMs : V1_STREAM.oldMs);

/**
 * A run's events as a stream (`text/event-stream`): one `run` event with the whole run each time what an app reads of it
 * changes, the last one in its last state, then the stream ends. Each event's id says which answer it is: sent back as
 * `Last-Event-ID`, the stream goes on from there (nothing is sent again that the app has, but a run's last state always
 * is). The run is read every few seconds while it is new, and every ten seconds once it has gone a while (streamLookMs).
 *
 * It ends by itself when the run ends, the app goes away, its token stops being live (`live`), the server stops, or
 * after `V1_STREAM.mostMs`; `release` is called once whenever it ends.
 */
export function runEvents(request: Request, link: LinkRun, origin: string, o: { lastId: string | null; live: () => boolean; release: () => void }): Response {
  const encoder = new TextEncoder();
  const started = Date.now();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  let offShutdown = () => {};
  let end = () => {};
  const queued = Math.max(2, V1_STREAM.queued);
  const source: UnderlyingDefaultSource<Uint8Array> = {
    start(controller) {
      end = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        clearInterval(ping);
        offShutdown();
        request.signal.removeEventListener("abort", end);
        o.release();
        try {
          controller.close();
        } catch {
          // Closed by the reader already.
        }
      };
      /** How many more pieces the stream keeps for its reader now (null: it is closed). */
      const room = () => controller.desiredSize;
      const send = (text: string) => {
        if (closed) return;
        // The app isn't reading: nothing more is kept for it, and the stream ends.
        if ((room() ?? 0) <= 0) return end();
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          end();
        }
      };
      let last = o.lastId;
      let checkedAt = started;
      const look = () => {
        if (closed) return;
        const now = Date.now();
        if (now - started > V1_STREAM.mostMs) return end();
        let run: V1Run | null = null;
        try {
          if (now - checkedAt >= V1_STREAM.recheckMs) {
            checkedAt = now;
            if (!o.live()) return end();
          }
          run = readRun(link, origin, { again: true });
        } catch {
          // A read that fails (the server is stopping) ends the stream: the app opens it again.
          return end();
        }
        // Its rows are gone: the stream ends, and a read of the run says so.
        if (!run) return end();
        const id = runEventId(run);
        const done = finalState(run.state);
        if (id !== last || done) {
          send(`id: ${id}\nevent: run\ndata: ${JSON.stringify({ run })}\n\n`);
          last = id;
        }
        if (done) return end();
        timer = setTimeout(look, streamLookMs(link.createdAt, now));
      };
      send("retry: 3000\n\n");
      if (request.signal.aborted) return end();
      request.signal.addEventListener("abort", end, { once: true });
      offShutdown = onShutdown(end);
      // A ping says the stream is there to an app that reads: with something waiting to be read, none is added.
      ping = setInterval(() => {
        if (room() === queued) send(": ping\n\n");
      }, V1_STREAM.pingMs);
      look();
    },
    cancel() {
      end();
    },
  };
  const stream = new ReadableStream<Uint8Array>(source, new CountQueuingStrategy({ highWaterMark: queued }));
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

// ---------------------------------------------------------------------------
// A token that stays live

/**
 * A check that the access token a request came with is still live for the account, asked again while a long answer goes
 * on: false once the token is past its hour, its app is removed, its account is switched off or gone, or linked apps go off.
 */
export function tokenCheck(request: Request, accountId: string): () => boolean {
  const token = /^Bearer\s+(fuobe_app_[\w-]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const host = request.headers.get("host");
  return () => {
    if (!token || !accountAppsOn(host)) return false;
    const grant = grantOfAccessToken(token);
    const account = grant ? accountById(grant.accountId) : undefined;
    return !!account && !account.disabled && account.id === accountId;
  };
}
