import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getModel } from "@/lib/catalog";
import { replacedBy } from "@/lib/catalog/replaced";
import type {
  Generation,
  GenerationRequest,
  MediaKind,
  OutputFile,
} from "@/lib/catalog/types";
import type { BillingRefusalDetail } from "@/lib/hosted";
import {
  REMOTE_WORDS,
  notLinkedNow,
  reconnecting,
  requestIdFor,
  resultTooLarge,
  retryDelayMs,
} from "@/lib/remote-place";
import {
  accountTotalBytes,
  accountUsage,
  diskFloorBytes,
  diskFreeBytes,
  filesFullMessage,
} from "./account-files";
import { db } from "./db";
import { scratchDir } from "./file-store";
import {
  getGeneration,
  outputKind,
  recordRemoteRun,
  updateLive,
} from "./generations";
import {
  OWNER,
  RemoteError,
  accountOfWho,
  forgetLink,
  linked,
  signOut,
  remoteCall,
  remoteDb,
  remotePlaceName,
  remoteTablesExist,
  type Who,
} from "./remote-link";
import {
  cardDetail,
  forgetBalance,
  noteReach,
  readRefusal,
  remotePick,
  setupOf,
  type RemoteRefusal,
} from "./remote-place";
import { withoutStamp } from "./run-stamp";
import { remoteUrl } from "./remote-url";
import { onShutdown } from "./shutdown";
import { adoptFile, deleteAsset, readRef } from "./storage";
import { runAsTenant } from "./tenant";

/**
 * Runs on the linked Fuobe (remote-place.ts). A run is made here first, as a row that waits; then the files it names
 * are sent (only those the linked Fuobe doesn't have: it is asked by their fingerprints), and the run is asked for with
 * an id kept on the row. Every try of the same run sends the same id, so it is made there once.
 *
 * The row then follows the run there: one event stream per going run, and a read every few seconds beside it. When it
 * is done its results are fetched into this install's library as the row's own files.
 *
 * What is sent is the request the page made, with its files' addresses there. Never a plan or a graph.
 *
 * When the linked Fuobe isn't answering, the run waits and is tried again later (retryDelayMs). When the link asks for
 * a new sign-in, the run waits for it. After a restart, the going runs are found again by their ids.
 */

type RunState = "new" | "going" | "saving" | "sign-in" | "ended";

interface RunRow {
  id: string;
  who: string;
  host: string;
  request_id: string;
  run_id: string | null;
  state: RunState;
  body_json: string;
  shown_json: string | null;
  tries: number;
  next_at: number;
  event_id: string | null;
  held_json: string | null;
  line_json: string | null;
}

/** A run as the linked Fuobe answers it (the parts read here). */
interface HostRun {
  id: string;
  state: string;
  progress?: number;
  line?: { place?: unknown; waitSeconds?: unknown };
  preview?: string;
  outputs: {
    url?: unknown;
    kind?: unknown;
    contentType?: unknown;
    width?: unknown;
    height?: unknown;
    text?: unknown;
    poster?: unknown;
  }[];
  error?: string;
  continueUrl?: unknown;
  card?: unknown;
}

const RUN_ID = /^[a-f0-9]{20}$/;
const FILE_PATH = /^\/api\/v1\/files\/[^?#\s]{1,600}$/;

function hostRun(v: unknown): HostRun | null {
  const r = (v ?? {}) as Record<string, unknown>;
  if (
    typeof r.id !== "string" ||
    !RUN_ID.test(r.id) ||
    typeof r.state !== "string"
  )
    return null;
  return {
    id: r.id,
    state: r.state,
    ...(typeof r.progress === "number" &&
      Number.isFinite(r.progress) && {
        progress: Math.max(0, Math.min(1, r.progress)),
      }),
    ...(typeof r.line === "object" &&
      r.line !== null && { line: r.line as HostRun["line"] }),
    ...(typeof r.preview === "string" && { preview: r.preview }),
    outputs: Array.isArray(r.outputs) ? (r.outputs as HostRun["outputs"]) : [],
    ...(typeof r.error === "string" &&
      r.error.length <= 600 && { error: r.error }),
    ...(r.continueUrl !== undefined && { continueUrl: r.continueUrl }),
    ...(r.card !== undefined && { card: r.card }),
  };
}

const rowOf = (id: string): RunRow | undefined =>
  remoteDb().prepare("SELECT * FROM remote_runs WHERE id = ?").get(id) as
    RunRow | undefined;

function setRun(
  id: string,
  set: Partial<
    Pick<
      RunRow,
      | "run_id"
      | "state"
      | "tries"
      | "next_at"
      | "event_id"
      | "held_json"
      | "line_json"
      | "shown_json"
    >
  >,
): void {
  const keys = Object.keys(set);
  if (!keys.length) return;
  remoteDb()
    .prepare(
      `UPDATE remote_runs SET ${keys.map((k) => `${k} = @${k}`).join(", ")}, updated_at = @__now WHERE id = @__id`,
    )
    .run({ ...set, __now: Date.now(), __id: id });
}

/** The work of a person: an account's inside its own files and runs, the owner's as it is. */
const asWho = <T>(who: Who, fn: () => T): T => {
  const account = accountOfWho(who);
  return account ? runAsTenant({ kind: "account", id: account }, fn) : fn();
};

// ---------------------------------------------------------------------------
// Files

const isFileRef = (v: unknown): v is string =>
  typeof v === "string" &&
  (v.startsWith("/api/files/") || v.startsWith("data:"));

/** Every file a request names: its `inputs` values and the strings (or lists of strings) at the top of `params.extra`. */
export function requestFiles(body: Record<string, unknown>): string[] {
  const found = new Set<string>();
  const look = (o: unknown) => {
    if (!o || typeof o !== "object" || Array.isArray(o)) return;
    for (const v of Object.values(o as Record<string, unknown>)) {
      if (isFileRef(v)) found.add(v);
      else if (Array.isArray(v))
        for (const x of v) if (isFileRef(x)) found.add(x);
    }
  };
  look(body.inputs);
  look((body.params as { extra?: unknown } | undefined)?.extra);
  return [...found];
}

/** The request with each file it names under the address the linked Fuobe gave (`urls`); a file with none is left as it is. */
export function withHostFiles<T extends Record<string, unknown>>(
  body: T,
  urls: ReadonlyMap<string, string>,
): T {
  const fix = (v: unknown): unknown =>
    typeof v === "string"
      ? (urls.get(v) ?? v)
      : Array.isArray(v)
        ? v.map((x) => (typeof x === "string" ? (urls.get(x) ?? x) : x))
        : v;
  const mapped = (o: unknown): unknown =>
    o && typeof o === "object" && !Array.isArray(o)
      ? Object.fromEntries(
          Object.entries(o as Record<string, unknown>).map(([k, v]) => [
            k,
            fix(v),
          ]),
        )
      : o;
  const params =
    body.params &&
    typeof body.params === "object" &&
    !Array.isArray(body.params)
      ? (body.params as Record<string, unknown>)
      : undefined;
  return {
    ...body,
    ...(body.inputs !== undefined && { inputs: mapped(body.inputs) }),
    ...(params &&
      params.extra !== undefined && {
        params: { ...params, extra: mapped(params.extra) },
      }),
  };
}

interface Fingerprint {
  ref: string;
  sha256: string;
  size: number;
  url?: string;
}

/** The key a file is remembered by: its address here, or (a data: URI) its own fingerprint. */
const fileKey = (ref: string): string =>
  ref.startsWith("data:")
    ? `data:${crypto.createHash("sha256").update(ref).digest("hex")}`
    : ref.split(/[?#]/)[0];

async function fingerprint(
  who: Who,
  host: string,
  ref: string,
): Promise<Fingerprint> {
  const d = remoteDb();
  const key = fileKey(ref);
  const kept = d
    .prepare(
      "SELECT sha256, size, url FROM remote_files WHERE who = ? AND host = ? AND ref = ?",
    )
    .get(who, host, key) as
    { sha256: string; size: number; url: string | null } | undefined;
  if (kept)
    return {
      ref,
      sha256: kept.sha256,
      size: kept.size,
      ...(kept.url && { url: kept.url }),
    };
  const file = await asWho(who, () => readRef(ref));
  const sha256 = crypto.createHash("sha256").update(file.data).digest("hex");
  d.prepare(
    "INSERT OR REPLACE INTO remote_files (who, host, ref, sha256, size, url) VALUES (?, ?, ?, ?, ?, NULL)",
  ).run(who, host, key, sha256, file.data.length);
  return { ref, sha256, size: file.data.length };
}

const keepUrl = (who: Who, host: string, ref: string, url: string | null) =>
  remoteDb()
    .prepare(
      "UPDATE remote_files SET url = ? WHERE who = ? AND host = ? AND ref = ?",
    )
    .run(url, who, host, fileKey(ref));

/** Forget where the linked Fuobe keeps these files (it said one is gone): they are asked about, and sent, again. */
function forgetFiles(who: Who, host: string, refs: readonly string[]): void {
  for (const ref of refs) keepUrl(who, host, ref, null);
}

/** What the files of a request came to: each one's address on the linked Fuobe, or the answer that stopped them. */
export type FilesAnswer =
  | { ok: true; urls: Map<string, string> }
  | { ok: false; refusal: RemoteRefusal };

/**
 * The address on the linked Fuobe of every file a request names. It is asked which it already has, by fingerprint
 * (`POST /api/v1/uploads/check`); with `send`, the others are sent (`POST /api/v1/uploads`), each once: a file that was
 * cut off on its way isn't kept there, and one that arrived whole is found by its fingerprint at the next try, so a
 * file is never there twice. Without `send`, a file it doesn't have is left out of `urls`.
 */
export async function hostFiles(
  who: Who,
  host: string,
  refs: readonly string[],
  o: { send: boolean },
): Promise<FilesAnswer> {
  const urls = new Map<string, string>();
  if (!refs.length) return { ok: true, urls };
  const prints: Fingerprint[] = [];
  for (const ref of refs) prints.push(await fingerprint(who, host, ref));
  const ask = prints.filter((p) => !p.url && p.size > 0);
  for (let i = 0; i < ask.length; i += 100) {
    const part = ask.slice(i, i + 100);
    const res = await remoteCall(who, host, "/api/v1/uploads/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        files: part.map((p) => ({ sha256: p.sha256, size: p.size })),
      }),
    });
    if (!res.ok) return { ok: false, refusal: await readRefusal(res) };
    const known =
      (
        (await res.json().catch(() => null)) as {
          files?: { url?: unknown }[];
        } | null
      )?.files ?? [];
    part.forEach((p, n) => {
      const url = known[n]?.url;
      if (typeof url === "string" && FILE_PATH.test(url)) {
        p.url = url;
        keepUrl(who, host, p.ref, url);
      }
    });
  }
  for (const p of prints) {
    if (!p.url && o.send) {
      const file = await asWho(who, () => readRef(p.ref));
      const res = await remoteCall(who, host, "/api/v1/uploads", {
        method: "POST",
        headers: {
          "content-type": file.contentType || "application/octet-stream",
          "content-length": String(file.data.length),
          "x-file-name": encodeURIComponent(file.name.slice(0, 120)),
        },
        body: new Uint8Array(file.data),
        timeoutMs: 10 * 60_000,
      });
      if (res.status !== 201)
        return { ok: false, refusal: await readRefusal(res) };
      const url = (
        (await res.json().catch(() => null)) as {
          file?: { url?: unknown };
        } | null
      )?.file?.url;
      if (typeof url !== "string" || !FILE_PATH.test(url))
        return {
          ok: false,
          refusal: { status: 503, code: "try-later", error: "" },
        };
      p.url = url;
      keepUrl(who, host, p.ref, url);
    }
    if (p.url) urls.set(p.ref, p.url);
  }
  return { ok: true, urls };
}

// ---------------------------------------------------------------------------
// What a run shows while it goes

const FAILED = "Didn't come out right";

function waitingFor(id: string, words: string): void {
  setRun(id, {
    line_json: JSON.stringify({ place: 0, etaSeconds: null, waitsFor: words }),
  });
  // A run in line says it in its line; one that is working, in its words.
  updateLive(id, { message: words });
}

/** A run's answer from the linked Fuobe, written to its row here. Returns the state to go on in. */
async function apply(run: RunRow, r: HostRun): Promise<RunState> {
  if (r.state === "waiting") {
    const card = cardDetail(run.who, run.host, r.card, {
      code: "held",
      continueUrl: r.continueUrl,
    });
    const held = card
      ? (
          card.title ??
          card.error.split(/(?<=[.!?])\s/)[0] ??
          card.action?.label ??
          ""
        ).slice(0, 120)
      : "";
    const place_ =
      typeof r.line?.place === "number" &&
      Number.isFinite(r.line.place) &&
      r.line.place >= 1
        ? Math.round(r.line.place)
        : 0;
    const wait =
      typeof r.line?.waitSeconds === "number" &&
      Number.isFinite(r.line.waitSeconds) &&
      r.line.waitSeconds >= 0
        ? Math.round(r.line.waitSeconds)
        : null;
    const line = held
      ? { place: 0, etaSeconds: null, waitsFor: held }
      : place_
        ? { place: place_, etaSeconds: wait }
        : null;
    setRun(run.id, {
      line_json: line ? JSON.stringify(line) : null,
      held_json: card ? JSON.stringify(card) : null,
      tries: 0,
    });
    updateLive(run.id, { status: "queued", progress: null, message: null });
    return "going";
  }
  if (r.state === "working") {
    const at =
      /^\/api\/v1\/runs\/[a-f0-9]{20}\/preview\?n=(\d{1,3})(?:&at=(\d{1,16}))?$/.exec(
        r.preview ?? "",
      );
    setRun(run.id, {
      line_json: at
        ? JSON.stringify({
            previewAt: `${at[1]}-${at[2] ?? "0"}`,
            preview: r.preview,
          })
        : null,
      held_json: null,
      tries: 0,
    });
    updateLive(run.id, {
      status: "running",
      progress: r.progress ?? null,
      message: null,
    });
    return "going";
  }
  if (r.state === "done") {
    setRun(run.id, { state: "saving", line_json: null, held_json: null });
    updateLive(run.id, {
      status: "running",
      progress: 0.99,
      message: "Saving results",
    });
    await save(run, r);
    return "ended";
  }
  setRun(run.id, { line_json: null, held_json: null });
  if (r.state === "stopped")
    updateLive(run.id, {
      status: "canceled",
      completed_at: Date.now(),
      message: null,
    });
  else
    updateLive(run.id, {
      status: "failed",
      error: r.error?.trim() || FAILED,
      completed_at: Date.now(),
      message: null,
    });
  return "ended";
}

// ---------------------------------------------------------------------------
// Results

const KINDS = new Set<MediaKind>([
  "image",
  "video",
  "audio",
  "text",
  "model3d",
]);

/** The most one result fetched from the linked Fuobe may weigh (tests make it smaller). */
export const REMOTE_RESULT = { maxBytes: 8 * 2 ** 30 };
/** The free space on this server's disk the owner's results never use (accounts keep the install's own floor free). */
const OWNER_DISK_FLOOR_BYTES = 2 * 2 ** 30;

/** A result that weighs more than there is room for here (`files`: than an account's files have left). */
class TooLarge extends Error {
  constructor(public files = false) {
    super("too large");
  }
}

/**
 * How much one more result of a person may weigh here: never past REMOTE_RESULT.maxBytes or the disk's free floor, and
 * for an account never past the room its files have left (`files`: that room is the least of them).
 */
function roomFor(who: Who): { bytes: number; files: boolean } {
  const account = accountOfWho(who);
  const floor = account
    ? diskFloorBytes()
    : Math.min(diskFloorBytes(), OWNER_DISK_FLOOR_BYTES);
  const most = Math.min(REMOTE_RESULT.maxBytes, diskFreeBytes() - floor);
  const own = account
    ? accountTotalBytes(account) - accountUsage(account).total
    : Infinity;
  return { bytes: Math.max(0, Math.min(most, own)), files: own <= most };
}

/**
 * Fetch one stored file of the linked Fuobe into the scratch folder, at most `room` bytes of it: a file that says it
 * is larger isn't started, and one that turns out larger is stopped there and what came of it deleted (TooLarge). A
 * fetch that breaks off goes on from the bytes it has (a byte range), up to a few times.
 */
async function fetchFile(
  run: RunRow,
  url: string,
  room: number,
): Promise<{ file: string; contentType: string; size: number }> {
  if (!FILE_PATH.test(url)) throw new Error("download");
  const file = path.join(
    scratchDir(),
    `linked-${crypto.randomBytes(12).toString("hex")}.part`,
  );
  let contentType = "application/octet-stream";
  try {
    for (let attempt = 0; ; attempt++) {
      const have = fs.existsSync(file) ? fs.statSync(file).size : 0;
      let res: Response;
      try {
        res = await remoteCall(run.who, run.host, url, {
          headers: { ...(have > 0 && { range: `bytes=${have}-` }) },
          timeoutMs: 30 * 60_000,
        });
      } catch (e) {
        if (e instanceof RemoteError && e.kind === "unreachable" && attempt < 4)
          continue;
        throw e;
      }
      if (res.status === 416 && have > 0)
        return { file, contentType, size: have };
      if (res.status !== 200 && res.status !== 206) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`download ${res.status}`);
      }
      contentType =
        res.headers.get("content-type")?.split(";")[0].trim() || contentType;
      // A part that doesn't start where the bytes here end can't be joined to them: the file is fetched again whole.
      if (res.status === 206 && have > 0 && Number(/^bytes\s+(\d+)-/i.exec(res.headers.get("content-range") ?? "")?.[1] ?? NaN) !== have) {
        await res.body?.cancel().catch(() => {});
        fs.rmSync(file, { force: true });
        if (attempt >= 4) throw new Error("download");
        continue;
      }
      // The whole file came back: what was fetched before is replaced.
      const on = res.status === 206 && have > 0;
      let size = on ? have : 0;
      // The size it says first, when it says one.
      const said = Number(res.headers.get("content-length") ?? "");
      if (Number.isFinite(said) && said > 0 && size + said > room) {
        await res.body?.cancel().catch(() => {});
        throw new TooLarge();
      }
      const out = fs.createWriteStream(file, { flags: on ? "a" : "w" });
      try {
        const reader = res.body!.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > room) {
            await reader.cancel().catch(() => {});
            throw new TooLarge();
          }
          if (!out.write(value))
            await new Promise<void>((r) => out.once("drain", () => r()));
        }
        await new Promise<void>((resolve, reject) =>
          out.end((e?: Error | null) => (e ? reject(e) : resolve())),
        );
        return { file, contentType, size: fs.statSync(file).size };
      } catch (e) {
        await new Promise<void>((resolve) => out.end(() => resolve()));
        if (e instanceof TooLarge) throw e;
        if (attempt >= 4) throw new Error("download");
      }
    }
  } catch (e) {
    fs.rmSync(file, { force: true });
    throw e;
  }
}

/** The run is done there: its results are fetched into the library as this row's files, and the row is done. */
async function save(run: RunRow, r: HostRun): Promise<void> {
  const account = accountOfWho(run.who);
  const outputs: OutputFile[] = [];
  const kept: string[] = [];
  const drop = () => {
    for (const id of kept) deleteAsset(id);
  };
  const keep = async (url: string, hint?: string) => {
    const room = roomFor(run.who);
    const got = await fetchFile(run, url, room.bytes).catch((e) => {
      throw e instanceof TooLarge ? new TooLarge(room.files) : e;
    });
    try {
      if (
        account &&
        accountUsage(account).total + got.size > accountTotalBytes(account)
      )
        throw new TooLarge(true);
      const asset = asWho(run.who, () =>
        adoptFile({
          from: got.file,
          contentType:
            got.contentType === "application/octet-stream" && hint
              ? hint
              : got.contentType,
          source: "generation",
          generationId: run.id,
        }),
      );
      kept.push(asset.id);
      return asset;
    } finally {
      fs.rmSync(got.file, { force: true });
    }
  };
  try {
    for (const o of r.outputs.slice(0, 64)) {
      if (typeof o.url !== "string") continue;
      const asset = await keep(
        o.url,
        typeof o.contentType === "string" ? o.contentType : undefined,
      );
      const poster =
        typeof o.poster === "string"
          ? await keep(o.poster).catch(() => null)
          : null;
      const kind =
        typeof o.kind === "string" && KINDS.has(o.kind as MediaKind)
          ? (o.kind as MediaKind)
          : asset.kind;
      outputs.push({
        url: asset.url,
        kind:
          asset.contentType === "application/octet-stream" ? kind : asset.kind,
        contentType: asset.contentType,
        assetId: asset.id,
        ...(typeof o.width === "number" && o.width > 0 && { width: o.width }),
        ...(typeof o.height === "number" &&
          o.height > 0 && { height: o.height }),
        ...(typeof o.text === "string" &&
          o.text.length <= 64_000 && { text: o.text }),
        ...(poster && { meta: { poster: poster.url } }),
      });
    }
  } catch (e) {
    drop();
    // Not answered part way: the results stay there, and are fetched at the next try.
    if (e instanceof RemoteError) throw e;
    // No room for it here: an account's files are full, or the result is larger than this install keeps.
    updateLive(run.id, {
      status: "failed",
      error: !(e instanceof TooLarge)
        ? FAILED
        : e.files && account
          ? filesFullMessage(account)
          : resultTooLarge(remotePlaceName(run.host)),
      completed_at: Date.now(),
      message: null,
    });
    return;
  }
  if (!outputs.length) {
    updateLive(run.id, {
      status: "failed",
      error: FAILED,
      completed_at: Date.now(),
      message: null,
    });
    return;
  }
  // Stopped or deleted here while its results were fetched: nothing of it is kept.
  if (
    !updateLive(run.id, {
      status: "succeeded",
      outputs_json: JSON.stringify(outputs),
      progress: 1,
      message: null,
      completed_at: Date.now(),
    })
  )
    drop();
  forgetBalance(run.who);
}

// ---------------------------------------------------------------------------
// One step of a run

/** What one step of a run came to. */
export type StepResult =
  | { kind: "going" | "ended" }
  /** The linked Fuobe isn't answering, or said to try later: the run waits and is tried again. */
  | { kind: "waits" }
  /** The link asks for a new sign-in: the run waits for it. */
  | { kind: "sign-in" }
  /** The linked Fuobe didn't start the run as asked. */
  | { kind: "refused"; refusal: RemoteRefusal };

/** The answers that pass by themselves: the same request is sent again later. */
const PASSES = new Set(["try-later", "too-many"]);

function later(run: RunRow, words: string, retryAfterS?: number): StepResult {
  const tries = run.tries + 1;
  setRun(run.id, {
    tries,
    next_at: Date.now() + retryDelayMs(tries - 1, retryAfterS),
  });
  waitingFor(run.id, words);
  return { kind: "waits" };
}

async function send(run: RunRow): Promise<StepResult> {
  const body = JSON.parse(run.body_json) as Record<string, unknown>;
  const refs = requestFiles(body);
  for (let again = 0; ; again++) {
    const files = await hostFiles(run.who, run.host, refs, { send: true });
    if (!files.ok)
      return files.refusal.code === "upload-again" && again < 2
        ? later(run, reconnecting(remotePlaceName(run.host)))
        : PASSES.has(files.refusal.code)
          ? later(
              run,
              files.refusal.error || reconnecting(remotePlaceName(run.host)),
              files.refusal.retryAfterS,
            )
          : { kind: "refused", refusal: files.refusal };
    const shown = run.shown_json
      ? (JSON.parse(run.shown_json) as unknown)
      : undefined;
    const sent = {
      ...withHostFiles(body, files.urls),
      requestId: run.request_id,
      ...(shown !== undefined && { shown }),
    };
    const res = await remoteCall(run.who, run.host, "/api/v1/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(sent),
      timeoutMs: 60_000,
    });
    noteReach(run.host, true);
    if (res.status === 200 || res.status === 201) {
      const r = hostRun(
        ((await res.json().catch(() => null)) as { run?: unknown } | null)?.run,
      );
      if (!r) return later(run, reconnecting(remotePlaceName(run.host)));
      setRun(run.id, { run_id: r.id, state: "going", tries: 0 });
      const state = await apply({ ...run, run_id: r.id }, r);
      setRun(run.id, { state });
      return { kind: state === "ended" ? "ended" : "going" };
    }
    const refusal = await readRefusal(res);
    // A file it named isn't stored there any more: sent again, then the run once more.
    if (refusal.code === "upload-again" && again < 2) {
      forgetFiles(run.who, run.host, refs);
      continue;
    }
    if (PASSES.has(refusal.code) && !refusal.card)
      return later(
        run,
        refusal.error || reconnecting(remotePlaceName(run.host)),
        refusal.retryAfterS,
      );
    return { kind: "refused", refusal };
  }
}

async function read(run: RunRow): Promise<StepResult> {
  const res = await remoteCall(
    run.who,
    run.host,
    `/api/v1/runs/${run.run_id}`,
    { timeoutMs: 15_000 },
  );
  noteReach(run.host, true);
  if (res.status === 404) {
    await res.body?.cancel().catch(() => {});
    // Deleted there: nothing is left to follow.
    updateLive(run.id, {
      status: "failed",
      error: FAILED,
      completed_at: Date.now(),
      message: null,
    });
    setRun(run.id, { state: "ended", line_json: null });
    return { kind: "ended" };
  }
  if (!res.ok) {
    const refusal = await readRefusal(res);
    return later(
      run,
      reconnecting(remotePlaceName(run.host)),
      refusal.retryAfterS,
    );
  }
  const r = hostRun(
    ((await res.json().catch(() => null)) as { run?: unknown } | null)?.run,
  );
  if (!r) return later(run, reconnecting(remotePlaceName(run.host)));
  const state = await apply(run, r);
  setRun(run.id, { state });
  return { kind: state === "ended" ? "ended" : "going" };
}

/** Stop the run there too (it was stopped here). */
async function stopThere(run: RunRow): Promise<void> {
  if (!run.run_id) return;
  const res = await remoteCall(
    run.who,
    run.host,
    `/api/v1/runs/${run.run_id}/cancel`,
    { method: "POST", timeoutMs: 15_000 },
  );
  await res.body?.cancel().catch(() => {});
}

/** A run that the linked Fuobe didn't start, said on its row: the sentence it gave, or what to do next. */
function failWith(run: RunRow, refusal: RemoteRefusal): void {
  const words =
    refusal.code === "update-app"
      ? REMOTE_WORDS.update
      : refusal.code === "not-here"
        ? (refusal.label ?? refusal.error)
        : (cardDetail(null, run.host, refusal.card, { code: refusal.code })
            ?.error ?? refusal.error);
  updateLive(run.id, {
    status: "failed",
    error: words || FAILED,
    completed_at: Date.now(),
    message: null,
  });
  setRun(run.id, { state: "ended", line_json: null, held_json: null });
}

declare global {
  var __fuobeRemoteSteps: Map<string, Promise<StepResult>> | undefined;
  var __fuobeRemotePreviews: Map<string, { at: number; picture: Promise<Buffer | null> }> | undefined;
  var __fuobeRemoteRunner:
    | {
        timer: NodeJS.Timeout;
        tick: () => Promise<void>;
        busy: boolean;
        streams: Map<string, AbortController>;
      }
    | undefined;
}

/** One step of a run, one at a time for a run in this process. `inline`: the page waits for the answer (a refusal is its to show). */
export function stepRun(
  id: string,
  o: { inline?: boolean } = {},
): Promise<StepResult> {
  const going = (globalThis.__fuobeRemoteSteps ??= new Map());
  const now = going.get(id);
  if (now) return now;
  const p = step(id, o).finally(() => going.delete(id));
  going.set(id, p);
  return p;
}

async function step(id: string, o: { inline?: boolean }): Promise<StepResult> {
  const run = rowOf(id);
  if (!run || run.state === "ended") return { kind: "ended" };
  const g = getGeneration(id, { includeDeleted: true });
  try {
    // Deleted here, or ended here (stopped by the person): stopped there too, and nothing more is followed.
    if (!g || (g.status !== "queued" && g.status !== "running")) {
      if (g?.status === "canceled" || !g) {
        // Asked for before, with no answer read: the run may be there all the same. It is looked for in the linked
        // Fuobe's list by the id it was asked with, and stopped there too, so nothing goes on after the Cancel. Until
        // that list can be read (not answering, or a sign-in that waits) the row stays, and is tried again.
        if (!run.run_id && run.tries > 0) {
          if (!linked(run.who, run.host)) return { kind: "sign-in" };
          await findRuns(run.who, run.host, { strict: true });
          run.run_id = rowOf(id)?.run_id ?? null;
        }
        await stopThere(run);
      }
      if (!g)
        remoteDb().prepare("DELETE FROM remote_runs WHERE id = ?").run(id);
      else setRun(id, { state: "ended", line_json: null, held_json: null });
      return { kind: "ended" };
    }
    if (run.state === "sign-in") {
      if (!linked(run.who, run.host)) return { kind: "sign-in" };
      setRun(id, { state: run.run_id ? "going" : "new", tries: 0 });
      run.state = run.run_id ? "going" : "new";
    }
    const result =
      run.state === "new"
        ? await send(run)
        : run.state === "saving" || run.state === "going"
          ? await read(run)
          : ({ kind: "ended" } as StepResult);
    if (result.kind === "refused" && !o.inline) failWith(run, result.refusal);
    if (result.kind === "going")
      setRun(id, {
        next_at: Date.now() + (streaming(id) ? READ_BESIDE_STREAM_MS : READ_MS),
      });
    return result;
  } catch (e) {
    if (e instanceof RemoteError && e.kind !== "unreachable") {
      setRun(id, { state: "sign-in", next_at: Date.now() + 5000 });
      waitingFor(id, REMOTE_WORDS.signInAgain);
      return { kind: "sign-in" };
    }
    if (e instanceof RemoteError) noteReach(run.host, false);
    else
      console.warn(
        `[fuobe] A run on the linked Fuobe couldn't go on: ${(e as Error).message}`,
      );
    return later(run, reconnecting(remotePlaceName(run.host)));
  }
}

// ---------------------------------------------------------------------------
// Following

/** How often a going run is read while its event stream is open, and while it isn't. */
const READ_BESIDE_STREAM_MS = 15_000;
const READ_MS = 3000;
const TICK_MS = 2000;
/** How long one process keeps a run's turn while it works on it. */
const TURN_MS = 45_000;

const streaming = (id: string): boolean =>
  !!globalThis.__fuobeRemoteRunner?.streams.has(id);

/** Parse a chunk of an event stream into its events (id, data); `rest` is what is left for the next chunk. */
export function sseEvents(buffer: string): {
  events: { id?: string; data: string }[];
  rest: string;
} {
  const events: { id?: string; data: string }[] = [];
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? "";
  for (const part of parts) {
    let id: string | undefined;
    const data: string[] = [];
    for (const line of part.split(/\r?\n/)) {
      if (line.startsWith("id:")) id = line.slice(3).trim();
      else if (line.startsWith("data:"))
        data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length) events.push({ ...(id && { id }), data: data.join("\n") });
  }
  return { events, rest };
}

/** One event stream for a going run: each event is the whole run, written to its row as it arrives. */
async function follow(id: string, signal: AbortSignal): Promise<void> {
  const run = rowOf(id);
  if (!run?.run_id || run.state !== "going") return;
  const res = await remoteCall(
    run.who,
    run.host,
    `/api/v1/runs/${run.run_id}/events`,
    {
      headers: {
        accept: "text/event-stream",
        ...(run.event_id && { "last-event-id": run.event_id }),
      },
      signal,
      timeoutMs: 0,
    },
  );
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => {});
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    if (buffer.length > 4_000_000) return;
    const parsed = sseEvents(buffer);
    buffer = parsed.rest;
    for (const ev of parsed.events) {
      let r: HostRun | null = null;
      try {
        r = hostRun((JSON.parse(ev.data) as { run?: unknown }).run);
      } catch {
        // Not an event of a run.
      }
      const now = rowOf(id);
      if (!r || !now || now.state !== "going") continue;
      if (ev.id && /^[a-f0-9]{16}$/.test(ev.id))
        setRun(id, { event_id: ev.id });
      // A run in its last state is finished by the read beside the stream (one at a time for a run).
      if (r.state === "waiting" || r.state === "working") await apply(now, r);
      else {
        setRun(id, { next_at: 0 });
        return;
      }
    }
  }
}

function openStream(id: string): void {
  const runner = globalThis.__fuobeRemoteRunner;
  if (!runner || runner.streams.has(id) || runner.streams.size >= 24) return;
  const stop = new AbortController();
  runner.streams.set(id, stop);
  void follow(id, stop.signal)
    .catch(() => {})
    .finally(() => {
      if (runner.streams.get(id) === stop) runner.streams.delete(id);
      // Read soon: the stream ended (the run did, or the connection).
      if (remoteTablesExist())
        remoteDb()
          .prepare(
            "UPDATE remote_runs SET next_at = MIN(next_at, ?) WHERE id = ? AND state = 'going'",
          )
          .run(Date.now() + 500, id);
    });
}

async function tick(): Promise<void> {
  const runner = globalThis.__fuobeRemoteRunner;
  if (!runner || runner.busy) return;
  runner.busy = true;
  try {
    const d = remoteDb();
    const now = Date.now();
    // Only the runs of the Fuobe that is linked now are followed: no other address is ever called.
    const host = remoteUrl();
    if (!host) return stopRunner();
    const due = d
      .prepare(
        "SELECT id, state FROM remote_runs WHERE state != 'ended' AND host = ? AND next_at <= ? ORDER BY next_at LIMIT 40",
      )
      .all(host, now) as { id: string; state: RunState }[];
    await Promise.all(
      due.map(async ({ id }) => {
        // The turn is taken first: a second process on the same database leaves the run to this one.
        if (
          !d
            .prepare(
              "UPDATE remote_runs SET next_at = ? WHERE id = ? AND next_at <= ? AND state != 'ended'",
            )
            .run(now + TURN_MS, id, now).changes
        )
          return;
        const r = await stepRun(id).catch((): StepResult => ({
          kind: "waits",
        }));
        if (r.kind === "sign-in") setRun(id, { next_at: Date.now() + 5000 });
        if (r.kind === "ended") runner.streams.get(id)?.abort();
      }),
    );
    for (const { id } of d
      .prepare(
        "SELECT id FROM remote_runs WHERE state = 'going' AND host = ? AND run_id IS NOT NULL LIMIT 24",
      )
      .all(host) as { id: string }[])
      openStream(id);
    // Nothing left to follow: the timer stops until the next run.
    if (
      !d
        .prepare(
          "SELECT 1 FROM remote_runs WHERE state != 'ended' AND host = ? LIMIT 1",
        )
        .get(host)
    )
      stopRunner();
  } catch (e) {
    console.warn(
      `[fuobe] Following the linked Fuobe's runs: ${(e as Error).message}`,
    );
  } finally {
    runner.busy = false;
  }
}

function stopRunner(): void {
  const runner = globalThis.__fuobeRemoteRunner;
  if (!runner) return;
  clearInterval(runner.timer);
  for (const s of runner.streams.values()) s.abort();
  globalThis.__fuobeRemoteRunner = undefined;
}

/** Start following (once per process), and look now. */
export function ensureRemoteRunner(): void {
  const cur = globalThis.__fuobeRemoteRunner;
  if (cur) {
    cur.tick = tick;
    void cur.tick();
    return;
  }
  const timer = setInterval(
    () => void globalThis.__fuobeRemoteRunner?.tick(),
    TICK_MS,
  );
  timer.unref?.();
  globalThis.__fuobeRemoteRunner = {
    timer,
    tick,
    busy: false,
    streams: new Map(),
  };
  globalThis.__fuobeRemoteKick = () => {
    if (remoteTablesExist())
      remoteDb()
        .prepare(
          "UPDATE remote_runs SET next_at = 0 WHERE state != 'ended' AND id IN (SELECT id FROM generations WHERE status NOT IN ('queued', 'running'))",
        )
        .run();
    void globalThis.__fuobeRemoteRunner?.tick();
  };
  onShutdown(stopRunner);
  void tick();
}

/**
 * At start: the runs that were going when this server stopped are followed again. Those whose request may have
 * reached the linked Fuobe before the stop are found in its list of this app's runs (`GET /api/v1/runs?after=`), by the
 * id they were asked with. Nothing is asked of anyone while there is no such run.
 *
 * A run that went to a Fuobe this install doesn't link to any more (the setting was emptied or names another) is no
 * longer followed: its tile says where it went, and nothing is asked of that address.
 */
export async function resumeRemoteRuns(): Promise<void> {
  if (!remoteTablesExist()) return;
  const host = remoteUrl();
  leaveOthers(host);
  if (!host) return;
  const d = remoteDb();
  const open_ = d
    .prepare(
      "SELECT DISTINCT who FROM remote_runs WHERE state != 'ended' AND host = ?",
    )
    .pluck()
    .all(host) as string[];
  if (!open_.length) return;
  d.prepare("UPDATE remote_runs SET next_at = 0 WHERE state != 'ended'").run();
  for (const who of open_) await findRuns(who, host).catch(() => {});
  ensureRemoteRunner();
}

/** The runs that went to another address than `host` (null: any) end here, with where they went. */
function leaveOthers(host: string | null): void {
  const d = remoteDb();
  const gone = d
    .prepare(
      "SELECT id, host FROM remote_runs WHERE state != 'ended' AND host != ?",
    )
    .all(host ?? "") as { id: string; host: string }[];
  for (const run of gone) {
    updateLive(run.id, {
      status: "failed",
      error: notLinkedNow(remotePlaceName(run.host)),
      completed_at: Date.now(),
      message: null,
    });
    setRun(run.id, { state: "ended", line_json: null, held_json: null });
  }
}

/** The runs of this app the linked Fuobe lists, matched to the rows here that have no run yet. */
export async function findRuns(who: Who, host: string, o: { strict?: boolean } = {}): Promise<number> {
  const d = remoteDb();
  const waiting = d
    .prepare(
      "SELECT id, request_id FROM remote_runs WHERE who = ? AND host = ? AND state != 'ended' AND run_id IS NULL",
    )
    .all(who, host) as { id: string; request_id: string }[];
  if (!waiting.length || !linked(who, host)) return 0;
  const byRequest = new Map(waiting.map((w) => [w.request_id, w.id]));
  // The list is oldest first: it is read on from where the last whole read ended (its last page is read again).
  let after =
    (d
      .prepare(
        "SELECT runs_cursor FROM remote_links WHERE who = ? AND host = ?",
      )
      .pluck()
      .get(who, host) as string | null | undefined) ?? "";
  let found = 0;
  for (let page = 0; page < 20; page++) {
    const res = await remoteCall(
      who,
      host,
      `/api/v1/runs?count=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
      { timeoutMs: 15_000 },
    );
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      // `strict`: a list it can't give now (busy, or away for a moment) is asked for again later.
      if (o.strict && (res.status === 429 || res.status >= 500)) throw new RemoteError("unreachable", "The linked Fuobe is busy.");
      break;
    }
    const list = ((await res.json().catch(() => null)) ?? {}) as {
      runs?: { id?: unknown; requestId?: unknown }[];
      cursor?: unknown;
      more?: unknown;
    };
    for (const r of list.runs ?? []) {
      const id =
        typeof r.requestId === "string"
          ? byRequest.get(r.requestId)
          : undefined;
      if (id && typeof r.id === "string" && RUN_ID.test(r.id)) {
        setRun(id, { run_id: r.id, state: "going", tries: 0, next_at: 0 });
        found++;
      }
    }
    if (
      list.more !== true ||
      typeof list.cursor !== "string" ||
      !list.cursor ||
      list.cursor === after
    )
      break;
    after = list.cursor;
    d.prepare(
      "UPDATE remote_links SET runs_cursor = ? WHERE who = ? AND host = ?",
    ).run(after, who, host);
  }
  return found;
}

/** The person signed in again: their runs that waited for it go on now. */
export function resumeAfterSignIn(who: Who, host: string): void {
  if (!remoteTablesExist()) return;
  const n = remoteDb()
    .prepare(
      "UPDATE remote_runs SET next_at = 0, tries = 0 WHERE who = ? AND host = ? AND state != 'ended'",
    )
    .run(who, host).changes;
  if (n) ensureRemoteRunner();
}

// ---------------------------------------------------------------------------
// Starting a run

type HeldCard = Omit<BillingRefusalDetail, "runAgain" | "runFresh" | "runOwn">;

/** What the page is answered when a run is asked of the linked Fuobe. */
export type StartAnswer =
  | { kind: "made"; item: Generation; card?: HeldCard; signIn?: true }
  | { kind: "refused"; refusal: RemoteRefusal };

/** How long the page waits for the linked Fuobe's first answer before the run goes on by itself. */
export const INLINE_MS = 25_000;

/**
 * Start a run on the linked Fuobe: the row is made here first (it waits), then the run is asked for. `request`: the
 * request the page sent. `shown`: the value the last check before Run gave, sent back as it is.
 *
 * A run the linked Fuobe doesn't start as asked leaves no row: the page shows what it answered (its card, or the setup
 * that runs it). One it didn't answer for, or that waits for a new sign-in, stays and goes on by itself.
 */
export async function startRemoteRun(input: {
  who: Who;
  host: string;
  request: GenerationRequest;
  shown?: unknown;
  inlineMs?: number;
  movedFrom?: string;
}): Promise<StartAnswer> {
  const { who, host, request } = input;
  const model =
    getModel(request.modelId) ??
    (replacedBy(request.modelId)
      ? getModel(replacedBy(request.modelId)!.id)
      : undefined);
  const op = (request.op ?? model?.routes[0]?.op ?? "t2i") as Generation["op"];
  const kind = model ? outputKind(op, model) : "image";
  // What is sent is the run as asked: nothing this install keeps beside it.
  const body: Record<string, unknown> = { ...withoutStamp(request) };
  for (const k of ["account", "source", "sourceName", "askedOutputs"])
    delete body[k];
  const d = remoteDb();
  const made = asWho(who, () =>
    d.transaction(() => {
      const g = recordRemoteRun({
        request,
        requestId: "pending",
        op,
        kind,
        engine: model?.engine ?? "open",
      });
      const requestId = requestIdFor(g.id);
      db()
        .prepare("UPDATE generations SET external_id = ? WHERE id = ?")
        .run(requestId, g.id);
      const now = Date.now();
      d.prepare(
        "INSERT INTO remote_runs (id, who, host, request_id, state, body_json, shown_json, tries, next_at, moved_from, created_at, updated_at) VALUES (?, ?, ?, ?, 'new', ?, ?, 0, ?, ?, ?, ?)",
      ).run(
        g.id,
        who,
        host,
        requestId,
        JSON.stringify(body),
        input.shown === undefined ? null : JSON.stringify(input.shown),
        now + TURN_MS,
        input.movedFrom ?? null,
        now,
        now,
      );
      return g;
    })(),
  );
  if (input.movedFrom) readAgain(input.movedFrom);
  const first = stepRun(made.id, { inline: true });
  const result = await Promise.race([
    first,
    new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), input.inlineMs ?? INLINE_MS),
    ),
  ]);
  ensureRemoteRunner();
  if (!result) {
    // Still on its way (large files): it goes on by itself, and a refusal then is said on its tile.
    void first.then((r) => {
      const run = rowOf(made.id);
      if (r.kind === "refused" && run) failWith(run, r.refusal);
    });
    return { kind: "made", item: getGeneration(made.id) ?? made };
  }
  if (result.kind === "refused") {
    // An app too old for this run keeps its tile, with the words to update.
    if (result.refusal.code === "update-app") {
      const run = rowOf(made.id);
      if (run) failWith(run, result.refusal);
      return { kind: "made", item: getGeneration(made.id) ?? made };
    }
    d.prepare("DELETE FROM remote_runs WHERE id = ?").run(made.id);
    db()
      .prepare(
        "DELETE FROM generations WHERE id = ? AND provider = 'remote' AND status IN ('queued', 'running')",
      )
      .run(made.id);
    if (input.movedFrom) readAgain(input.movedFrom);
    return { kind: "refused", refusal: result.refusal };
  }
  const run = rowOf(made.id);
  let card: HeldCard | undefined;
  try {
    card = run?.held_json ? (JSON.parse(run.held_json) as HeldCard) : undefined;
  } catch {
    card = undefined;
  }
  return {
    kind: "made",
    item: getGeneration(made.id) ?? made,
    ...(card && { card }),
    ...(result.kind === "sign-in" && { signIn: true as const }),
  };
}

/** A failed run whose move to the linked Fuobe began or wasn't taken: the pages that show it read it again. */
function readAgain(id: string): void {
  db()
    .prepare("UPDATE generations SET updated_at = ? WHERE id = ?")
    .run(Date.now(), id);
}

/** Does a later step of a longer run wait (or did it wait) for this run? (depends_on: one id, or a JSON list.) */
const hasDependents = (id: string): boolean =>
  !!db()
    .prepare(
      "SELECT 1 FROM generations WHERE depends_on = @id OR (substr(depends_on, 1, 1) = '[' AND instr(depends_on, @quoted) > 0) LIMIT 1",
    )
    .get({ id, quoted: JSON.stringify(id) });

/**
 * A run that failed on the person's own GPU, made again on the linked Fuobe when they said yes to that (Settings, or the
 * question after their first "Run on …"): the same request, once. Nothing while no Fuobe is linked, the person isn't
 * signed in, or the answer is no. A run the linked Fuobe doesn't start leaves the failed run as it was; one it would
 * start once the person has read what it says of the run is noted for their page (remote-run-view.ts `moveAsks`).
 */
export async function moveFailedRun(
  id: string,
  account: string | undefined,
): Promise<boolean> {
  const host = remoteUrl();
  if (!host || !remoteTablesExist()) return false;
  const who: Who = account ? `account:${account}` : OWNER;
  const picked = remotePick(who);
  if (picked.auto !== "on" || !linked(who, host)) return false;
  const row = db()
    .prepare(
      "SELECT provider, status, request_json, depends_on FROM generations WHERE id = ?",
    )
    .get(id) as
    | {
        provider: string;
        status: string;
        request_json: string;
        depends_on: string | null;
      }
    | undefined;
  if (!row || row.provider !== "comfyui" || row.status !== "failed")
    return false;
  let request: GenerationRequest;
  let standalone = false;
  try {
    const asked = JSON.parse(row.request_json) as GenerationRequest;
    standalone = asked.standalone === true;
    request = withoutStamp(asked) as GenerationRequest;
  } catch {
    return false;
  }
  if (getModel(request.modelId)?.engine !== "open") return false;
  // Only a run whose result is of use on its own moves: never a step of a longer run (it waits for an earlier step,
  // or a later one waits for it), nor an account's run a tool made for one of its projects. A script's run (an API
  // token) moves only when the person picked the linked Fuobe as the place for their runs: it follows its own id.
  if (row.depends_on || hasDependents(id)) return false;
  if (account && !standalone) return false;
  if (request.source === "api" && picked.pick !== "linked") return false;
  try {
    // Sent with nothing shown, since the person read nothing: a Fuobe that has something to show first answers with
    // it, and the run waits here for their press.
    const started = await startRemoteRun({
      who,
      host,
      request,
      inlineMs: 15_000,
      movedFrom: id,
    });
    if (started.kind === "made") return true;
    const card = started.refusal.card as { shown?: unknown } | undefined;
    if (card && card.shown !== undefined && card.shown !== null) {
      const d = remoteDb();
      const now = Date.now();
      d.prepare("DELETE FROM remote_asks WHERE at < ?").run(now - 24 * 3600_000);
      d.prepare(
        "INSERT INTO remote_asks (id, who, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at",
      ).run(id, who, now);
      readAgain(id);
    }
    return false;
  } catch {
    // Made already by another process (a run moves once), or the linked Fuobe couldn't be asked.
    return false;
  }
}

/** A refusal's own setup, when the linked Fuobe said the run goes to the person's own GPU or key. */
export const refusalSetup = (r: RemoteRefusal) =>
  r.code === "not-here" ? setupOf(r.needs) : undefined;

/** The bytes of a going run's latest preview picture, fetched from the linked Fuobe (null: none now). */
export async function remotePreview(id: string): Promise<Buffer | null> {
  if (!remoteTablesExist()) return null;
  const run = rowOf(id);
  if (!run?.run_id || run.state !== "going" || !run.line_json) return null;
  let at: string | undefined;
  try {
    at = (JSON.parse(run.line_json) as { preview?: string }).preview;
  } catch {
    return null;
  }
  if (!at || !at.startsWith(`/api/v1/runs/${run.run_id}/preview?`)) return null;
  // One fetch serves every look at the same picture for a few seconds (tabs, pages that ask again and again).
  const kept = (globalThis.__fuobeRemotePreviews ??= new Map());
  const now = Date.now();
  for (const [k, v] of kept) if (now - v.at >= PREVIEW_KEEP_MS) kept.delete(k);
  const key = `${id} ${at}`;
  const hit = kept.get(key);
  if (hit) return hit.picture;
  const picture = fetchPreview(run, at);
  kept.set(key, { at: now, picture });
  while (kept.size > 16) kept.delete(kept.keys().next().value!);
  return picture;
}

const PREVIEW_KEEP_MS = 4000;
const PREVIEW_MAX_BYTES = 8 * 1024 * 1024;

async function fetchPreview(run: RunRow, at: string): Promise<Buffer | null> {
  try {
    const res = await remoteCall(run.who, run.host, at, { timeoutMs: 10_000 });
    if (
      !res.ok ||
      !(res.headers.get("content-type") ?? "").startsWith("image/jpeg") ||
      Number(res.headers.get("content-length") ?? 0) >= PREVIEW_MAX_BYTES
    ) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const data = Buffer.from(await res.arrayBuffer());
    return data.length > 0 && data.length < PREVIEW_MAX_BYTES ? data : null;
  } catch {
    return null;
  }
}

/** The card a waiting run's own page opens, as last given (null: none). */
export function heldCard(
  id: string,
): Omit<BillingRefusalDetail, "runAgain" | "runFresh" | "runOwn"> | null {
  if (!remoteTablesExist()) return null;
  try {
    const raw = rowOf(id)?.held_json;
    return raw
      ? (JSON.parse(raw) as Omit<
          BillingRefusalDetail,
          "runAgain" | "runFresh" | "runOwn"
        >)
      : null;
  } catch {
    return null;
  }
}

/** Forget a person's runs here (their account is gone). The rows themselves go with the account's runs. */
export function forgetRuns(who: Who): void {
  if (remoteTablesExist())
    remoteDb().prepare("DELETE FROM remote_runs WHERE who = ?").run(who);
}

/**
 * A deleted account's link, pick and runs here go with it. Its runs that were going on the linked Fuobe are stopped
 * there and its link ended there, when that Fuobe answers; nothing of it is kept here either way.
 */
export function clearRemote(accountId: string): void {
  if (!remoteTablesExist()) return;
  const who: Who = `account:${accountId}`;
  const d = remoteDb();
  const host = remoteUrl();
  const going = host
    ? (d
        .prepare(
          "SELECT run_id FROM remote_runs WHERE who = ? AND host = ? AND state != 'ended' AND run_id IS NOT NULL LIMIT 50",
        )
        .pluck()
        .all(who, host) as string[])
    : [];
  forgetRuns(who);
  forgetBalance(who);
  d.prepare("DELETE FROM remote_picks WHERE who = ?").run(who);
  if (!host) return forgetLink(who);
  // (The link's tokens are forgotten here before anything is asked there.)
  void signOut(who, host, async (call) => {
    for (const id of going) {
      if (!RUN_ID.test(id)) continue;
      const res = await call(`/api/v1/runs/${id}/cancel`, { method: "POST" });
      await res.body?.cancel().catch(() => {});
    }
  }).catch(() => {});
}
