import "server-only";
import crypto from "node:crypto";
import type { Generation } from "@/lib/catalog/types";
import { pollDelay } from "@/lib/generation-stream";
import { finalState, V1_ERRORS, V1_STATUS, v1Run, type V1Code, type V1Needs, type V1Run } from "@/lib/link-v1";
import type { OwnSetup } from "@/lib/own-setup";
import { appViewer, grantLimit, linkedRequest, linkError, type LinkedViewer } from "./account-app-requests";
import { grantOfAccessToken } from "./account-apps";
import { ACCOUNT_MESSAGES, filesFullMessage } from "./account-files";
import { generationAccount } from "./account-library";
import { accountAppsOn, accountById } from "./auth";
import { BILLING_HEADER } from "./billing";
import { getGeneration } from "./generations";
import { linkRunById, type LinkRun } from "./link-runs";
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

/** A refusal: `{ error, code }`, with where the item runs for `not-here` when that is known. */
export function v1Error(code: V1Code, o: { label?: string; needs?: V1Needs; retryAfterS?: number; status?: number } = {}): Response {
  const headers: Record<string, string> = {};
  if (code === "too-many") headers["Retry-After"] = String(Math.max(1, Math.min(3600, Math.round(o.retryAfterS ?? 30))));
  if (code === "sign-in-again") headers["WWW-Authenticate"] = 'Bearer realm="fuobe-app"';
  return linkError(o.status ?? V1_STATUS[code], V1_ERRORS[code], code, { headers, body: { ...(o.label && { label: o.label }), ...(o.needs && { needs: o.needs }) } });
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

/** How often one linked app may call each route, a minute (the caller's address beside it: four times that). */
export const V1_RATES = {
  account: 60,
  catalog: 60,
  check: 120,
  upload: 120,
  run: 120,
  read: 1200,
  list: 60,
  events: 120,
  cancel: 120,
  preview: 1200,
  file: 1200,
} as const;

/** Event streams one linked app keeps open at once. */
export const V1_STREAMS = 32;

/**
 * The account and grant behind a request's access token, within the route's rate; or the answer to send instead (404
 * while linked apps are off, 401 `sign-in-again`, 429 `too-many` with Retry-After).
 */
export function v1Caller(request: Request, route: keyof typeof V1_RATES): LinkedViewer | Response {
  const viewer = appViewer(request);
  if (viewer instanceof Response) return viewer;
  const per = V1_RATES[route];
  return grantLimit(request, `v1:${route}`, viewer.grant.id, per, per * 4, 60_000) ?? viewer;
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

// ---------------------------------------------------------------------------
// What this Fuobe's own routes refuse, as this API says it

/** What an item runs on, from this Fuobe's own note of it. */
export const needsOf = (s: OwnSetup): V1Needs =>
  s.need === "key"
    ? { kind: "key", provider: s.provider }
    : { kind: "gpu", ...(s.vramGb && { memoryGb: s.vramGb }), ...(s.linux && { linux: true as const }), ...(s.files && { files: true as const }), ...(s.orKey && { orKey: s.orKey }) };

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

/** A file the run names isn't the account's stored file any more. */
const SEND_AGAIN = new Set(["input-gone", "input-not-yours"]);
/** It runs somewhere this Fuobe's GPUs aren't: the person's own GPU or key. */
const ELSEWHERE = new Set(["connect-gpu", "add-key", "own-gpu-tool", "open-only", "not-offered", "gpu-setup", "comfy_missing_model", "isolated-on-computer", "isolated-on-gpu"]);
/** It can't be taken now, and the same request works later. */
const LATER = new Set(["top-up", "limit", "busy", "paused", "closed", "price-changed", "own-gpu-offline"]);

/**
 * The refusal of one of this Fuobe's own routes, as this API answers it: one of its own sentences and codes, never the
 * route's words. `what`: a run's request, or a file sent.
 */
export async function siteRefusal(res: Response, what: "run" | "upload", accountId: string): Promise<Response> {
  const body = ((await res.json().catch(() => null)) ?? {}) as { error?: unknown; code?: unknown; ownSetup?: unknown; limit?: unknown; refreshAt?: unknown };
  const code = typeof body.code === "string" ? body.code : "";
  const status = res.status;
  if (status === 401) return v1Error("sign-in-again");
  if (SEND_AGAIN.has(code)) return v1Error("upload-again");
  if (code === "input-not-allowed") return v1Error("invalid");
  if (code === "input-too-big") return v1Error("too-big");
  if (ELSEWHERE.has(code)) {
    // Where it runs is said only with the setup that runs it: any other words are this Fuobe's own pages' to say.
    const setup = setupOf(body.ownSetup);
    const label = setup ? labelOf(body.error) : undefined;
    return v1Error("not-here", { ...(label && { label }), ...(setup && { needs: needsOf(setup) }) });
  }
  if (LATER.has(code) || res.headers.has(BILLING_HEADER) || status === 402) return v1Error(code === "blocked" ? "declined" : "try-later");
  if (status === 429) {
    if (body.limit !== undefined || body.refreshAt !== undefined) return v1Error("try-later");
    return v1Error("too-many", { retryAfterS: Number(res.headers.get("retry-after")) || 30 });
  }
  if (status === 413) {
    // No room left for the account's files is not about this file's size.
    const full = body.error === ACCOUNT_MESSAGES.uploadsFull || body.error === filesFullMessage(accountId);
    return v1Error(full ? "try-later" : "too-big");
  }
  if (status === 408 || status >= 500) return v1Error("try-later");
  if (status === 411 || status === 415) return v1Error("invalid");
  // A request this Fuobe doesn't read as a run: a field it doesn't know, or one it no longer takes.
  if (status === 400) return v1Error(what === "run" ? "update-app" : "invalid");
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
 * The address a held run's step opens at, when this Fuobe has one for it: as it was given, made whole with this
 * Fuobe's own address when it is a path here. Nothing else of the step is passed on.
 */
function continueUrlOf(rows: readonly Generation[], origin: string): string | undefined {
  for (const g of rows) {
    if (g.status !== "queued" || !g.queue?.held) continue;
    const raw = holdOf(g.id)?.ready_json;
    if (!raw) continue;
    try {
      const url = (JSON.parse(raw) as { action?: { url?: unknown } }).action?.url;
      if (typeof url !== "string" || !url || url.length > 500 || /[\u0000- \u007f]/.test(url)) continue;
      if (url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\")) return `${origin}${url}`;
      if (new URL(url).protocol === "https:") return url;
    } catch {
      // No address to offer.
    }
  }
  return undefined;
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
  const run = v1Run({ id: link.id, requestId: link.requestId, createdAt: link.createdAt }, rows, { continueUrl: continueUrlOf(rows, origin) });
  kept.delete(link.id);
  kept.set(link.id, { at: now, origin, run });
  while (kept.size > MAX_VIEWS) kept.delete(kept.keys().next().value!);
  return run;
}

// ---------------------------------------------------------------------------
// A run's events

/** An event's id: the same for the same answer, so a stream that is opened again sends nothing the app already has. */
export const runEventId = (run: V1Run): string => crypto.createHash("sha256").update(JSON.stringify(run)).digest("hex").slice(0, 16);

/** A stream lasts no longer than an access token does: the app opens it again with a fresh one. */
const MAX_STREAM_MS = 65 * 60_000;
const PING_MS = 15_000;
const RECHECK_MS = 15_000;

/**
 * A run's events as a stream (`text/event-stream`): one `run` event with the whole run each time what an app reads of it
 * changes, the last one in its last state, then the stream ends. Each event's id says which answer it is: sent back as
 * `Last-Event-ID`, the stream goes on from there (nothing is sent again that the app has, but a run's last state always
 * is). The run is read at the pace this Fuobe's own pages follow a run with.
 *
 * It ends by itself when the run ends, the app goes away, its token stops being live (`live`), the server stops, or
 * after an hour; `release` is called once whenever it ends.
 */
export function runEvents(request: Request, link: LinkRun, origin: string, o: { lastId: string | null; live: () => boolean; release: () => void }): Response {
  const encoder = new TextEncoder();
  const started = Date.now();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  let offShutdown = () => {};
  let end = () => {};
  const stream = new ReadableStream<Uint8Array>({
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
      const send = (text: string) => {
        if (closed) return;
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
        if (now - started > MAX_STREAM_MS) return end();
        let run: V1Run | null = null;
        try {
          if (now - checkedAt >= RECHECK_MS) {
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
        timer = setTimeout(look, pollDelay([{ status: "queued", createdAt: link.createdAt }], false, now) ?? 3000);
      };
      send("retry: 3000\n\n");
      if (request.signal.aborted) return end();
      request.signal.addEventListener("abort", end, { once: true });
      offShutdown = onShutdown(end);
      ping = setInterval(() => send(": ping\n\n"), PING_MS);
      look();
    },
    cancel() {
      end();
    },
  });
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
