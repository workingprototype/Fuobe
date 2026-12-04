/**
 * Watching jobs from the live stream (src/lib/generation-stream.ts) for the browser: how many are
 * running (the tab title, "(2) Fuobe"), which have just finished (a system notification while
 * Fuobe is in the background), and when to offer those notifications. Pure, so it's tested
 * without a browser; src/components/job-notifications.tsx wires it to the stream, the title,
 * the Notification API and the stream's leader tab.
 *
 * A job is a batch: the generations that share a batchId (a pipeline's steps, a studio run, a
 * request split into several jobs), else one generation. It's done when none of its members is
 * queued or running, and stays done for SETTLE_MS: studios that add their next steps a moment
 * later (Faceless: the scenes after the narration's timings) are still the same job.
 */
import type { Generation, GenerationStatus, MediaKind } from "./catalog/types";
import type { StreamEvent } from "./generation-stream";
import { userTitle } from "./library";

/** How long a job must stay finished before it counts as done. */
export const SETTLE_MS = 6000;
/** A job running this long is worth offering notifications for (once). */
export const OFFER_AFTER_MS = 20_000;

const ACTIVE = new Set<GenerationStatus>(["queued", "running"]);
export const isActive = (g: Pick<Generation, "status">) => ACTIVE.has(g.status);

/** The job a generation belongs to. */
export const jobKey = (g: Pick<Generation, "id" | "batchId">) => g.batchId ?? g.id;

export interface WatchedJob {
  key: string;
  /** Member generation → its latest status. */
  members: Record<string, GenerationStatus>;
  /** When this browser first saw it running (its clock). */
  since: number;
  /** When its last member stopped running (null while one still runs). */
  quietSince: number | null;
  /** The member that finished last (it names the job and is what a click opens). */
  last: Generation | null;
  /** The first member that failed. */
  failed: Generation | null;
  /** The page this tab was on, on screen, when it first saw the job running (null: started elsewhere or before). */
  startedOn?: string | null;
}

export type WatchState = Record<string, WatchedJob>;

function upsert(state: WatchState, g: Generation, now: number, at: string | null = null): WatchState {
  const key = jobKey(g);
  const job = state[key];
  if (isActive(g)) {
    const next: WatchedJob = job
      ? { ...job, members: { ...job.members, [g.id]: g.status }, quietSince: null }
      : { key, members: { [g.id]: g.status }, since: now, quietSince: null, last: null, failed: null, ...(at && { startedOn: at }) };
    return { ...state, [key]: next };
  }
  // A job only counts if it was seen running here: an old result changing (a like, a rename) isn't news.
  if (!job || !(g.id in job.members)) return state;
  const members = { ...job.members, [g.id]: g.status };
  const running = Object.values(members).some((s) => ACTIVE.has(s));
  return {
    ...state,
    [key]: {
      ...job,
      members,
      quietSince: running ? null : (job.quietSince ?? now),
      last: g.status === "succeeded" || !job.last ? g : job.last,
      failed: job.failed ?? (g.status === "failed" ? g : null),
    },
  };
}

/**
 * Apply one stream event. Returns the same object when nothing changed. `at`: the page this tab shows while it is on
 * screen (a job first seen then was most likely started there).
 */
export function watchEvent(state: WatchState, ev: StreamEvent, now: number, at: string | null = null): WatchState {
  if (ev.type === "generation") return ev.generation.deletedAt ? forget(state, ev.generation.id) : upsert(state, ev.generation, now, at);
  return forget(state, ev.id);
}

/** A generation deleted (or trashed) stops being part of its job; a job left empty is dropped. */
function forget(state: WatchState, id: string): WatchState {
  const key = Object.keys(state).find((k) => id in state[k].members);
  if (!key) return state;
  const members = { ...state[key].members };
  delete members[id];
  const next = { ...state };
  if (!Object.keys(members).length) delete next[key];
  else next[key] = { ...state[key], members, quietSince: Object.values(members).some((s) => ACTIVE.has(s)) ? null : (state[key].quietSince ?? null) };
  return next;
}

/**
 * Start watching what's already running: the list loaded when the page opened, and runs added to it later (a run started
 * here lands in it before its stream event does). `at`: the page on screen, for a run added after the page opened.
 */
export function seedWatch(state: WatchState, running: Generation[], now: number, at: string | null = null): WatchState {
  let next = state;
  for (const g of running) if (isActive(g) && !(jobKey(g) in next && g.id in next[jobKey(g)].members)) next = upsert(next, g, now, at);
  return next;
}

/** How many jobs are running (the "(2)" in the tab title). */
export function runningJobs(gens: Pick<Generation, "id" | "batchId" | "status">[]): number {
  return new Set(gens.filter(isActive).map(jobKey)).size;
}

/**
 * "(2) Library · Fuobe" — the count running in front of a title (replacing an earlier one), none when idle; with
 * `ready` (results that finished while the tab was hidden) "(1 ready) (2) Library · Fuobe".
 */
export function titleWithCount(title: string, count: number, ready = 0): string {
  const bare = title.replace(/^(\(\d+ ready\)\s+)?(\(\d+\)\s+)?/, "");
  return `${ready > 0 ? `(${ready} ready) ` : ""}${count > 0 ? `(${count}) ` : ""}${bare}`;
}

export interface FinishedJob {
  key: string;
  outcome: "ready" | "failed";
  /** The generation to open (ready) or name (failed). */
  generation: Generation;
  /** How many results it made (members that succeeded). */
  results: number;
  /** The page it was started on in this tab, when known (WatchedJob.startedOn). */
  startedOn?: string;
}

/**
 * Jobs that have stayed finished for `settle` ms: taken out of the state and returned. A job whose
 * members were all canceled ends quietly (you canceled it).
 */
export function dueJobs(state: WatchState, now: number, settle = SETTLE_MS): { state: WatchState; done: FinishedJob[] } {
  const done: FinishedJob[] = [];
  let next = state;
  for (const job of Object.values(state)) {
    if (job.quietSince == null || now - job.quietSince < settle) continue;
    if (next === state) next = { ...state };
    delete next[job.key];
    const results = Object.values(job.members).filter((s) => s === "succeeded").length;
    const from = job.startedOn ? { startedOn: job.startedOn } : {};
    if (job.failed) done.push({ key: job.key, outcome: "failed", generation: job.failed, results, ...from });
    else if (job.last && results) done.push({ key: job.key, outcome: "ready", generation: job.last, results, ...from });
  }
  return { state: next, done };
}

/**
 * Whether a hidden tab keeps the live stream past its 30 s grace: notifications are on and a job it
 * watches hasn't been told about yet, still running or finished but not settled (letting go then
 * would lose the job's notification: only a tab that reads the stream sends one), or a notification
 * is on its way (asking the other tabs whether one is on screen).
 */
export function keepListening(s: { enabled: boolean; watched: WatchState; notifying: number }): boolean {
  return s.enabled && (Object.keys(s.watched).length > 0 || s.notifying > 0);
}

/** The longest any watched job has been running (for the one-time offer). */
export function longestRunning(state: WatchState, now: number): number {
  return Math.max(0, ...Object.values(state).filter((j) => j.quietSince == null).map((j) => now - j.since));
}

const NOUN: Record<MediaKind, [string, string]> = {
  image: ["image", "images"],
  video: ["video", "videos"],
  audio: ["audio clip", "audio clips"],
  text: ["text", "texts"],
  model3d: ["3D model", "3D models"],
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** A job's name: its batch's title (a storyboard, a film), else its result's. */
const jobName = (g: Generation, max: number) => clip(g.request.batchTitle?.trim() || userTitle(g), max);

/** The words of a notification: "Your video is ready" + its title; "Couldn't finish: <title>" + why. */
export function notificationText(job: FinishedJob): { title: string; body: string } {
  const g = job.generation;
  const name = jobName(g, 120);
  if (job.outcome === "failed") return { title: `Couldn’t finish: ${clip(name, 60)}`, body: clip(g.error?.trim() || "Something went wrong. Open Fuobe to try again.", 160) };
  const [one, many] = NOUN[g.kind] ?? NOUN.image;
  const title = job.results > 1 && g.kind !== "text" ? `${job.results} ${many} are ready` : `Your ${one} is ready`;
  return { title, body: name };
}

/**
 * Jobs told at the same moment: two or more ready ones become one message (batchText), so runs that finish together
 * are told once; a single ready job keeps its own, and a failed one always does (it says why). Order is kept.
 */
export function readyBatch(jobs: readonly FinishedJob[]): { batch: FinishedJob[] | null; single: FinishedJob[] } {
  const ready = jobs.filter((j) => j.outcome === "ready");
  if (ready.length < 2) return { batch: null, single: [...jobs] };
  return { batch: ready, single: jobs.filter((j) => j.outcome !== "ready") };
}

/**
 * The words for ready jobs told together: what is ready, counted ("8 images are ready", or "5 results are ready" for
 * several kinds), and the first names ("Sunset portrait, Neon street and 1 more").
 */
export function batchText(jobs: readonly FinishedJob[]): { title: string; body: string } {
  const names = jobs.map((j) => jobName(j.generation, 40));
  const shown = names.slice(0, 2);
  const more = names.length - shown.length;
  const count = jobs.reduce((n, j) => n + (j.generation.kind === "text" ? 1 : Math.max(1, j.results)), 0);
  const kinds = new Set(jobs.map((j) => j.generation.kind));
  const noun = kinds.size === 1 ? (NOUN[jobs[0].generation.kind] ?? NOUN.image)[1] : "results";
  return { title: `${count} ${noun} are ready`, body: more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(" and ") };
}

/**
 * Whether jobs that are due wait for others that have just finished as well (still settling), so they're told
 * together: never longer than `settle` ms after the first of them was due (`heldSince`).
 */
export function holdForOthers(state: WatchState, heldSince: number | null, now: number, settle = SETTLE_MS): boolean {
  if (heldSince != null && now - heldSince >= settle) return false;
  return Object.values(state).some((j) => j.quietSince != null);
}

/**
 * Whether this tab shows the system notification: notifications are on and allowed, it reads the
 * live stream for the browser (the leader, so tabs don't repeat it), and nobody is looking: this
 * tab is hidden and no other Fuobe tab is on screen.
 */
export function shouldNotify(s: { enabled: boolean; permission: NotificationPermission | "unsupported"; leader: boolean; hidden: boolean; otherVisible: boolean }): boolean {
  return s.enabled && s.permission === "granted" && s.leader && s.hidden && !s.otherVisible;
}

/**
 * The sound and buzz for a finished job ("Sound and vibrate when a run is ready"): only a ready one, and only in the tab
 * that tells of it. On screen, that is this tab (its toast or its page); a touch screen buzzes too. Hidden, it is the
 * stream's leader when no other Fuobe tab is on screen (the tab that sends the system notification); a hidden page
 * never buzzes.
 */
export function readyCue(s: { enabled: boolean; outcome: FinishedJob["outcome"]; visible: boolean; leader: boolean; otherVisible: boolean; touch: boolean }): { sound: boolean; vibrate: boolean } {
  if (!s.enabled || s.outcome !== "ready") return { sound: false, vibrate: false };
  if (s.visible) return { sound: true, vibrate: s.touch };
  return { sound: s.leader && !s.otherVisible, vibrate: false };
}

/** Whether to offer notifications now: once, while a job has been running a while, if the browser can still ask. */
export function shouldOffer(s: { permission: NotificationPermission | "unsupported"; enabled: boolean; asked: boolean; visible: boolean; runningFor: number }): boolean {
  return s.permission !== "unsupported" && s.permission !== "denied" && !s.asked && !(s.enabled && s.permission === "granted") && s.visible && s.runningFor >= OFFER_AFTER_MS;
}

/** Whether `pathname` is the page at `href` or one under it ("/apps/x/y" is on "/apps/x"; "/image-to-3d" isn't on "/image"). */
export function onPage(pathname: string, href: string): boolean {
  const base = href.split(/[?#]/)[0].replace(/(.)\/$/, "$1");
  return pathname === base || (base !== "/" && pathname.startsWith(`${base}/`));
}

/** How soon after this tab asked the server for something a run first seen counts as started by it. */
export const STARTED_HERE_MS = 60_000;

/**
 * The page a run first seen now was started on in this tab: the page on screen (`here`, null while hidden), when this
 * tab sent a request from that same page a moment ago (`press`). A run from another device or tab gets none.
 */
export function startedHere(press: { path: string; t: number } | null, here: string | null, now: number): string | null {
  if (!press || !here || press.path !== here) return null;
  return now >= press.t && now - press.t < STARTED_HERE_MS ? here : null;
}

/**
 * Whether this tab shows an in-app toast for a finished job: it is on screen (a hidden tab leaves it to the system
 * notification and the title) and not on a page that shows the result already: the run's studio (`studioHref`), or the
 * page it was started on in this tab.
 */
export function shouldToast(s: { visible: boolean; pathname: string; studioHref: string; startedOn?: string | null }): boolean {
  if (!s.visible) return false;
  return !onPage(s.pathname, s.studioHref) && !(s.startedOn && onPage(s.pathname, s.startedOn));
}
