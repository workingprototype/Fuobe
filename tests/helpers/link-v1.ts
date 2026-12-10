import crypto from "node:crypto";
import { parseSse } from "@/lib/generation-stream";

/**
 * For the tests of the linked apps' API (/api/v1/): an app linked to an account (its tokens), requests as an app sends
 * them, and an event stream read as an app reads it. The modules are imported when first used, after a test file has
 * set its environment.
 */

export const SITE = "http://localhost:3000";
const CALLBACK = "http://localhost:3412/api/link/callback";

/** Link an app to an account, as an Allow press and the app's trade of its code do (`installId: null`: it names none). */
export async function linkApp(accountId: string, app: { name?: string; installId?: string | null } = {}) {
  const apps = await import("@/server/account-apps");
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const installId = app.installId === undefined ? "install-a" : app.installId;
  const code = apps.issueCode(accountId, { redirectUri: CALLBACK, address: "http://localhost:3412", challenge, state: "state-1", appName: app.name ?? "Fuobe", appVersion: "0.1.0", installId });
  const traded = apps.tradeCode({ code, verifier, redirectUri: CALLBACK }, () => true);
  if (!traded.ok) throw new Error(`The link wasn't made: ${traded.why}`);
  return traded.tokens;
}

export interface AppCall {
  method?: string;
  /** An access token. */
  bearer?: string;
  /** A session cookie's whole header value. */
  cookie?: string;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as it is (a file). */
  bytes?: Uint8Array;
  headers?: Record<string, string>;
}

/** A request as an app sends it. */
export function appRequest(path: string, o: AppCall = {}): Request {
  const text = o.body !== undefined ? JSON.stringify(o.body) : undefined;
  return new Request(`${SITE}${path}`, {
    method: o.method ?? (o.body !== undefined || o.bytes ? "POST" : "GET"),
    headers: {
      host: "localhost:3000",
      ...(o.bearer && { authorization: `Bearer ${o.bearer}` }),
      ...(o.cookie && { cookie: o.cookie }),
      ...(text !== undefined && { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }),
      ...(o.bytes && { "content-length": String(o.bytes.byteLength) }),
      ...o.headers,
    },
    ...(text !== undefined && { body: text }),
    ...(o.bytes && { body: o.bytes as BodyInit }),
  });
}

/** A route's second argument. */
export const params = <P>(p: P) => ({ params: Promise.resolve(p) }) as never;

export interface AppEvent {
  id?: string;
  event: string;
  data: unknown;
}

/**
 * Read an event stream until it ends, `until` says so, or `maxMs` pass (then the stream is dropped, as an app that goes
 * away drops it). `ended`: the server ended it.
 */
export async function readEvents(res: Response, o: { until?: (e: AppEvent, all: AppEvent[]) => boolean; maxMs?: number } = {}): Promise<{ events: AppEvent[]; ended: boolean }> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: AppEvent[] = [];
  let buffer = "";
  const deadline = Date.now() + (o.maxMs ?? 10_000);
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const chunk = await Promise.race([reader.read(), new Promise<null>((r) => (timer = setTimeout(() => r(null), left)))]);
    clearTimeout(timer);
    if (chunk === null) break;
    if (chunk.done) return { events, ended: true };
    buffer += decoder.decode(chunk.value, { stream: true });
    const parsed = parseSse(buffer);
    buffer = parsed.rest;
    for (const e of parsed.events) {
      const event: AppEvent = { event: e.event, data: JSON.parse(e.data) as unknown, ...(e.id !== undefined && { id: e.id }) };
      events.push(event);
      if (o.until?.(event, events)) {
        await reader.cancel().catch(() => {});
        return { events, ended: false };
      }
    }
  }
  await reader.cancel().catch(() => {});
  return { events, ended: false };
}

/** Wait until `fn` answers something, asking every few milliseconds. */
export async function until<T>(fn: () => T | Promise<T>, tries = 400, everyMs = 25): Promise<T> {
  let v = await fn();
  for (let i = 0; i < tries && !v; i++) {
    await new Promise((r) => setTimeout(r, everyMs));
    v = await fn();
  }
  return v;
}
