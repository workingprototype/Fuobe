// Studio jobs first (docs/gpu-workers.md): while local ComfyUI work holds the GPU, the worker asks for a turn through two
// small files in a folder that worker.json names, and a helper on the PC's side answers.
//
// - site.json, which the worker writes on every beat: { siteWaiting, oldestWaitS, interrupt, interruptAt, at }.
//   siteWaiting counts the studio's jobs this worker may take now (the beat's claimableNow) plus the one it runs. While
//   a turn lasts it is at least 1, and it goes to 0 when the studio has had no job for it for a minute (the worker then
//   frees its own ComfyUI's memory), when it is paused, or when a local cap is reached. interruptAt names one interrupt
//   the worker allows (the time it allowed it): the helper stops at most one local job per interruptAt value. Both
//   interrupt and interruptAt go back to false and null once the helper answers after that time.
// - yielded.json, which the helper writes: { state: "yielding" | "yielded", at, startsAt? }. A fresh "yielded" lets the
//   worker start at once. "yielding" may carry the helper's estimate of the start (startsAt), which the beat passes on.
//
// The studio can't change the caps here: at most `maxHoursPerDay` hours of turns a day, at most one interrupt per
// `interruptGapMin` minutes, and `neverInterrupt`, which always wins. The worker only writes numbers; the helper
// decides what to do with them.
import fs from "node:fs";
import path from "node:path";
import { renameRetry } from "./config.mjs";

const HOUR = 3_600_000;

export const TURNS = {
  /** No job for this long ends a turn. */
  graceMs: 60_000,
  /** A "yielded" written this recently counts, whenever the turn began. */
  freshMs: 15_000,
  /** No answer for this long: the worker says so in its beat and its log. */
  lateMs: 3 * 60_000,
  /** A tick counts towards the day's hours for at most this long (a PC that slept doesn't use up the day). */
  maxTickMs: 10_000,
};

const finite = (v) => typeof v === "number" && Number.isFinite(v);

/** The helper's answer, or null when there is none or it isn't one. */
export function readYielded(folder) {
  try {
    const p = path.join(folder, "yielded.json");
    if (fs.statSync(p).size > 4096) return null;
    const o = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!o || typeof o !== "object" || !["yielding", "yielded"].includes(o.state) || !finite(o.at)) return null;
    return { state: o.state, at: o.at, startsAt: finite(o.startsAt) ? o.startsAt : null };
  } catch {
    return null;
  }
}

/** site.json, written whole (a reader never sees half of it). */
export function writeSite(folder, body) {
  const p = path.join(folder, "site.json");
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(body)}\n`);
  // Held by another program the whole time: the write didn't happen, and the handshake must not count it as said.
  let done = false;
  try {
    done = renameRetry(tmp, p);
  } finally {
    if (!done) fs.rmSync(tmp, { force: true });
  }
  if (!done) throw new Error("site.json is in use by another program");
}

/**
 * mode.json, written whole on each beat answer that carries the owner's mode (the beat's `worker.queue`):
 * { mode, localWork, until, at }. localWork tells the helper what local work does now: "yield" (make room for the
 * studio's jobs, as site.json asks), "pause" (start nothing new: the owner chose people only) or "run" (keep the GPU: the
 * owner chose their own work first). A helper counts a file older than its own limit as gone, and then does as before.
 */
export function writeMode(folder, q, t) {
  const modes = ["people-first", "people-only", "ours-first", "balanced"];
  const rules = ["yield", "pause", "run"];
  if (!q || typeof q !== "object" || !modes.includes(q.mode) || !rules.includes(q.localWork)) return false;
  const p = path.join(folder, "mode.json");
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ mode: q.mode, localWork: q.localWork, until: finite(q.until) ? q.until : null, at: t })}\n`);
  renameRetry(tmp, p);
  return true;
}

/** local.json counts while it is at most this old. */
export const LOCAL_FRESH_MS = 2 * 60_000;

/**
 * local.json, which the helper on the PC's side may write: { state, why, waiting, running, at } about local work (its
 * own queue). Passed on in the beat (`localWork`) as plain counts and short codes only; null when there is none, it is
 * too big, not fresh, or not one.
 */
export function readLocalWork(folder, t) {
  try {
    const p = path.join(folder, "local.json");
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.size > 4096) return null;
    const o = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!o || typeof o !== "object" || !finite(o.at) || t - o.at > LOCAL_FRESH_MS || o.at > t + 60_000) return null;
    const states = ["running", "idle", "paused", "yielding", "stopped"];
    if (!states.includes(o.state)) return null;
    const why = typeof o.why === "string" && /^[a-z0-9][a-z0-9:-]{0,47}$/.test(o.why) ? o.why : null;
    const waiting = finite(o.waiting) && o.waiting >= 0 ? Math.min(Math.floor(o.waiting), 1_000_000) : null;
    return { state: o.state, why, waiting, running: o.running === true, at: Math.min(o.at, t) };
  } catch {
    return null;
  }
}

/** A local program's own file: local-<name>.json, beside local.json (each program that uses the GPU may write one). */
const LOCAL_NAME = /^local-[a-z0-9][a-z0-9-]{0,39}\.json$/;

/** Is the process `pid` alive? (Another user's process answers EPERM: alive.) */
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

/**
 * Local work on this computer runs a job now: local.json, or any local-<name>.json, is fresh and says
 * `running: true`, and the process it names (`pid`, when it names one) is alive. A program that was killed leaves a
 * "running" whose process is gone: that counts as not running. A file that exists but can't be read at this moment
 * (held by its writer) counts as running, until a read succeeds.
 */
export function localRuns(folder, t, alive = pidAlive) {
  let names;
  try {
    names = fs.readdirSync(folder).filter((n) => n === "local.json" || LOCAL_NAME.test(n));
  } catch (e) {
    return e?.code !== "ENOENT";
  }
  for (const name of names) {
    const p = path.join(folder, name);
    let o;
    try {
      const st = fs.lstatSync(p);
      if (!st.isFile() || st.size > 4096) continue;
      o = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (e) {
      if (e?.code === "ENOENT" || e instanceof SyntaxError) continue;
      return true;
    }
    if (!o || typeof o !== "object" || o.running !== true || !finite(o.at) || t - o.at > LOCAL_FRESH_MS || o.at > t + 60_000) continue;
    if (Number.isInteger(o.pid) && o.pid > 0 && !alive(o.pid)) continue;
    return true;
  }
  return false;
}

/**
 * The handshake that keeps a job of the studio and local work on this computer from starting on the GPU at the same
 * moment. Two files, two steps on each side:
 *
 * - the worker writes site.json with `gpuJob: true` (it runs a GPU job, a job the studio counts for it waits, or
 *   a job just came), and only after that reads local.json; it claims a counted job, and sends any job to its
 *   ComfyUI, only when that read says no local work runs;
 * - local work writes local.json (or its own local-<name>.json) with `running: true` before it starts on the GPU, and only after that reads
 *   site.json; it starts only when `gpuJob` is false and no studio job waits (`siteWaiting` 0).
 *
 * Whichever side writes second reads the other's write, so at most one of them goes ahead. A worker that writes the
 * `gpuJob` field says that it keeps to this. `want()` runs once a loop, before site.json is written; `written()`
 * after the write; `ready()` says whether a claim may go now (gpuJob true went out in an earlier loop, so local.json
 * was read after it).
 */
export class GpuHandshake {
  constructor() {
    /** When site.json first said `gpuJob: true` for the current want (null: it doesn't say so now). */
    this.since = null;
    this.wants = false;
  }

  /** This loop: the worker runs a GPU job, or would claim one. Returns the `gpuJob` to write. */
  want(wants) {
    this.wants = !!wants;
    if (!this.wants) this.since = null;
    return this.wants;
  }

  /** site.json went out at `t` with `gpuJob` (false when the write failed: nothing counts as said). */
  written(t, gpuJob, ok = true) {
    if (ok && gpuJob && this.since === null) this.since = t;
  }

  /** A claim may go now: `gpuJob: true` went out before `t` and the local.json read since then said no local work runs. */
  ready(t, runs) {
    return this.wants && this.since !== null && this.since < t && !runs;
  }
}

/** The local day (a cap counts per day on this PC's clock). */
const dayOf = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * The turns on this PC. `step(t, facts)` runs once a loop and says what to write and whether to wait:
 * { siteWaiting, oldestWaitS, interrupt, interruptAt, waitForYield, late, startsAt, ended } — `interruptAt` is the time
 * the one allowed interrupt was given (null with none), `ended` is "idle" when a turn ended because no job came for a
 * minute (free its own ComfyUI's memory), "stopped" when it ended for any other reason.
 */
export class SiteTurns {
  /** `o`: { folder, stateFile, maxHoursPerDay, interruptGapMin, neverInterrupt, graceMs }. */
  constructor(o) {
    this.o = o;
    this.active = false;
    this.startAt = 0;
    this.lastWantAt = 0;
    this.lastTickAt = null;
    this.neededYield = false;
    this.interrupt = false;
    this.waitSince = null;
    this.waitingSince = null;
    /** When the helper's last fresh "yielding" for this turn was seen (null: none while it waits). */
    this.answeredAt = null;
    this.savedAt = 0;
    this.saved = this.load();
  }

  load() {
    try {
      const s = JSON.parse(fs.readFileSync(this.o.stateFile, "utf8"));
      return { day: typeof s.day === "string" ? s.day : "", usedMs: finite(s.usedMs) ? s.usedMs : 0, lastInterruptAt: finite(s.lastInterruptAt) ? s.lastInterruptAt : -Infinity };
    } catch {
      return { day: "", usedMs: 0, lastInterruptAt: -Infinity };
    }
  }

  save(t) {
    this.savedAt = t;
    try {
      fs.mkdirSync(path.dirname(this.o.stateFile), { recursive: true });
      fs.writeFileSync(this.o.stateFile, JSON.stringify({ ...this.saved, lastInterruptAt: finite(this.saved.lastInterruptAt) ? this.saved.lastInterruptAt : null }), { mode: 0o600 });
    } catch {}
  }

  /** The folder is there (the PC's setup makes it, with its rights; the worker never makes it). */
  folderOk() {
    try {
      return !!this.o.folder && fs.statSync(this.o.folder).isDirectory();
    } catch {
      return false;
    }
  }

  /** Hours of turns left today. */
  capLeft(t) {
    const max = Number(this.o.maxHoursPerDay ?? 20);
    if (!(max > 0)) return false;
    const used = this.saved.day === dayOf(t) ? this.saved.usedMs : 0;
    return used < max * HOUR;
  }

  /** The helper's answer counts for this turn. */
  yielded(t) {
    const y = readYielded(this.o.folder);
    if (!y || y.state !== "yielded" || y.at > t + 60_000) return false;
    return y.at >= this.startAt - 1000 || t - y.at <= TURNS.freshMs;
  }

  /**
   * `f`: { may (the worker may ask for a turn now: the folder is there, the studio says what it can take, nothing pauses
   * it), claimable (the beat's claimableNow), busy (a studio job runs here), workHolds (local ComfyUI work holds more
   * than busyVramMb), workThere (local ComfyUI work listens at all), serverInterrupt (a request to stop local work
   * instead of letting it finish; the beat has none, so the worker passes false), unsure (another program showed in one
   * reading, which may still become a pause: no new turn begins, and a turn that has begun goes on, so one reading never
   * makes the helper let go and ask again) }.
   */
  step(t, f) {
    const day = dayOf(t);
    if (this.saved.day !== day) this.saved = { ...this.saved, day, usedMs: 0 };
    if (this.active && this.lastTickAt !== null) this.saved.usedMs += Math.min(Math.max(0, t - this.lastTickAt), TURNS.maxTickMs);
    this.lastTickAt = t;
    const may = !!f.may && this.capLeft(t);
    const claimable = Math.max(0, Math.floor(Number(f.claimable) || 0));
    const want = ((may && claimable > 0) || !!f.busy) && (this.active || !f.unsure);
    let ended = null;
    if (want) {
      if (!this.active) {
        this.active = true;
        this.startAt = t;
        this.neededYield = false;
        this.interrupt = false;
        this.waitingSince = null;
        this.answeredAt = null;
      }
      this.lastWantAt = t;
    } else if (this.active && (!may || t - this.lastWantAt >= (this.o.graceMs ?? TURNS.graceMs))) {
      // Paused, a cap reached, or the studio stopped asking: at once. The line simply empty: after a minute.
      ended = may ? "idle" : "stopped";
      this.active = false;
      this.interrupt = false;
      this.waitingSince = null;
      this.answeredAt = null;
      this.save(t);
    }
    if (!this.active) {
      this.waitSince = null;
      return { siteWaiting: 0, oldestWaitS: 0, interrupt: false, interruptAt: null, waitForYield: false, late: false, startsAt: null, ended };
    }
    if (f.workHolds) this.neededYield = true;
    // The local ComfyUI work closed: nothing to wait for any more.
    if (!f.workThere && !f.workHolds) this.neededYield = false;
    const yielded = this.yielded(t);
    const waitForYield = !f.busy && this.neededYield && !yielded;
    if (waitForYield) {
      this.waitingSince ??= t;
      const gap = Number(this.o.interruptGapMin ?? 30) * 60_000;
      if (!this.interrupt && f.serverInterrupt === true && !this.o.neverInterrupt && t - this.saved.lastInterruptAt >= gap) {
        this.interrupt = true;
        this.saved.lastInterruptAt = t;
        this.save(t);
      }
    } else {
      this.waitingSince = null;
      this.answeredAt = null;
      if (yielded) this.interrupt = false;
    }
    // The helper answered after the interrupt was allowed (it is making room, or has): the interrupt has been seen.
    if (this.interrupt) {
      const y = readYielded(this.o.folder);
      if (y && y.at >= this.saved.lastInterruptAt) this.interrupt = false;
    }
    if (this.o.neverInterrupt || f.serverInterrupt !== true) this.interrupt = false;
    if (t - this.savedAt >= 30_000) this.save(t);
    // How long people's jobs have waited for this worker, as it saw them (the beat doesn't say).
    this.waitSince = claimable > 0 ? (this.waitSince ?? t) : null;
    const oldestWaitS = this.waitSince === null ? 0 : Math.round((t - this.waitSince) / 1000);
    const y = waitForYield ? readYielded(this.o.folder) : null;
    // The helper is making room: a "yielding" for this turn, written within freshMs (it writes one every few seconds
    // while local work finishes its job). "No answer" only after lateMs with no such answer at all.
    if (y?.state === "yielding" && y.at >= this.startAt - 1000 && y.at <= t + 60_000 && t - y.at <= TURNS.freshMs) this.answeredAt = t;
    return {
      // Jobs it may not take now (paused, with one still finishing) don't count.
      siteWaiting: Math.max(1, (may ? claimable : 0) + (f.busy ? 1 : 0)),
      oldestWaitS,
      interrupt: this.interrupt,
      interruptAt: this.interrupt ? this.saved.lastInterruptAt : null,
      waitForYield,
      late: waitForYield && t - Math.max(this.waitingSince, this.answeredAt ?? -Infinity) >= TURNS.lateMs,
      startsAt: y?.state === "yielding" && y.at >= this.startAt - 1000 ? y.startsAt : null,
      ended,
    };
  }
}
