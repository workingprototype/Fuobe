import "server-only";
import { db } from "../db";
import { json, type TaskRow } from "./tasks";
import type { WorkerRow } from "./workers";

/**
 * Benchmarks for workers (docs/gpu-workers.md): how long each lane takes on each worker. Every job a worker finishes
 * counts (its last 20 per lane give the median and the 90th percentile), so the numbers follow real work. Bench jobs
 * (one small fixed job per lane, made for one worker only, never billed) fill them in before any real work; a lane
 * gets one once the catalog defines it (BENCH_JOBS, empty until then).
 */

export interface LaneBench {
  medianMs?: number;
  p90Ms?: number;
  loadMs?: number;
  peakVramBytes?: number;
  /** The last durations, newest last. */
  runs?: number[];
  /** The size of the job of each of `runs` (workOf), in the same order; null where it isn't known. */
  works?: (number | null)[];
}

/** A job's size as its task says it (Needs["size"]). */
type JobSize = { megapixels?: number; seconds?: number; outputs?: number } | null | undefined;

/**
 * A job's size as one number, to compare the jobs of one lane: its largest picture in megapixels (a quarter at least)
 * × its longest clip in seconds (a picture: 1) × its results. Null when the job says no size.
 */
export function workOf(size: JobSize): number | null {
  if (!size) return null;
  const mp = size.megapixels && size.megapixels > 0 ? size.megapixels : 0;
  const seconds = size.seconds && size.seconds > 0 ? size.seconds : 0;
  if (!mp && !seconds) return null;
  return Math.max(0.25, mp) * (seconds || 1) * Math.max(1, Math.round(size.outputs || 1));
}

/** A lane's kept runs on a worker need this many with their size known before their usual size counts (usualWork). */
export const SIZED_RUNS = 3;

/**
 * The usual size of the jobs a lane's times on a worker were measured on: the middle of the sizes of its kept runs,
 * when SIZED_RUNS or more of them have one. Null: not known yet.
 */
export function usualWork(b: LaneBench | undefined): number | null {
  const n = b?.runs?.length ?? 0;
  if (!n) return null;
  const sized = (b?.works ?? []).slice(-n).filter((x): x is number => typeof x === "number" && x > 0);
  if (sized.length < SIZED_RUNS) return null;
  return [...sized].sort((x, y) => x - y)[Math.floor(sized.length / 2)];
}

/**
 * The size a lane's times stand for while the sizes of its runs aren't known (runs from before sizes were kept): a 5 s
 * clip at 720p for a job with a clip, a 1-megapixel picture for any other.
 */
const USUAL_CLIP_WORK = workOf({ megapixels: 0.9216, seconds: 5, outputs: 1 })!;
const USUAL_STILL_WORK = workOf({ megapixels: 1, seconds: 0, outputs: 1 })!;

/**
 * How many times larger a job is than the jobs a lane's times on a worker were measured on (usualWork; while unknown,
 * USUAL_CLIP_WORK or USUAL_STILL_WORK): 1 at least, and 1 for a job that says no size.
 */
export function sizeGrowth(size: JobSize, b: LaneBench | undefined): number {
  const work = workOf(size);
  if (!work) return 1;
  const usual = usualWork(b) ?? ((size?.seconds ?? 0) > 0 ? USUAL_CLIP_WORK : USUAL_STILL_WORK);
  return Math.max(1, work / usual);
}

/** Workflow id → the fixed input of its bench job. Filled in by the catalog's bench definitions. */
export const BENCH_JOBS: Record<string, { prompt: string; seed: number }> = {};

const KEEP = 20;

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

/** A worker finished a task: its time (from start to finish), its size (workOf) and peak VRAM count for its lane there. */
export function noteFinished(t: Pick<TaskRow, "worker_id" | "lane" | "started_at" | "sent_at" | "needs_json">, now = Date.now(), peakVramBytes?: number): void {
  if (!t.worker_id || !t.lane) return;
  const from = t.started_at ?? t.sent_at;
  if (!from || now <= from) return;
  const w = db().prepare("SELECT bench_json FROM relay_workers WHERE id = ?").get(t.worker_id) as { bench_json: string | null } | undefined;
  if (!w) return;
  const all = json<Record<string, LaneBench>>(w.bench_json, {});
  const lane = all[t.lane] ?? {};
  const runs = [...(lane.runs ?? []), now - from].slice(-KEEP);
  // Each run's size, in the same order (a run kept from before sizes were: none).
  const had = lane.runs?.length ?? 0;
  const known = had ? (lane.works ?? []).slice(-had) : [];
  const size = json<{ size?: JobSize } | null>(t.needs_json, null)?.size;
  const works = [...Array<null>(had - known.length).fill(null), ...known, workOf(size)].slice(-KEEP);
  const sorted = [...runs].sort((a, b) => a - b);
  all[t.lane] = {
    ...lane,
    runs,
    works,
    medianMs: percentile(sorted, 0.5),
    p90Ms: percentile(sorted, 0.9),
    ...(peakVramBytes && peakVramBytes > 0 && { peakVramBytes: Math.max(peakVramBytes, lane.peakVramBytes ?? 0) }),
  };
  db().prepare("UPDATE relay_workers SET bench_json = ? WHERE id = ?").run(JSON.stringify(all), t.worker_id);
}

/** Bench tasks for this worker's allowed lanes (or the ones asked for): how many were made. */
export async function benchTasks(w: WorkerRow, lanes?: string[]): Promise<number> {
  const allowed = Object.keys(json<Record<string, unknown>>(w.allow_json, {}));
  const want = lanes ? allowed.filter((l) => lanes.includes(l)) : allowed;
  if (!want.length || !Object.keys(BENCH_JOBS).length) return 0;
  // The catalog defines no bench job yet; when it does, each runs through the owner's normal run path with
  // only_worker set to this worker (pool.ts poolFields).
  return 0;
}
