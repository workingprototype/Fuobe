import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryEntryLike } from "@/lib/relay";
import { workerTroubleOf } from "@/lib/comfy-reason";
import { tempDir } from "./helpers/temp-dir";

/**
 * A job that fails because of the worker's own PC (out of memory on the card or in RAM, a model file it couldn't read, a
 * CUDA failure, a node class missing there, its ComfyUI dying) goes back in line for another worker: the person's run
 * shows no error and no Retry. The worker takes no GPU job for a short cool-down, and is told to start its ComfyUI again
 * or let go of its memory. The same kind of trouble a second time is the job's own: then it fails, in plain words.
 */

vi.setConfig({ testTimeout: 60_000 });
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

const dir = tempDir("fuobe-worker-trouble-");
process.env.FUOBE_DATA_DIR = dir;
process.env.COMFYUI_URL = "http://owner-comfy.test:8188";
delete process.env.FUOBE_PASSWORD;

const LIBRARY = path.resolve(__dirname, "..", "workflows/comfyui");
const GB = 2 ** 30;
const FLEX = "minimax-h3-flex-i2v";

const { db } = await import("@/server/db");
const { resetRates } = await import("@/server/rate");
const { setSetting } = await import("@/server/settings");
const tasks = await import("@/server/computer/tasks");
const pool = await import("@/server/computer/pool");
const workers = await import("@/server/computer/workers");
const { loadIndex } = await import("@/server/gpu/index-file");

let clock = Date.UTC(2026, 11, 1, 15, 0, 0);
const VERSION = "d".repeat(64);
type W = { id: string; token: string };
const row = (w: W) => workers.getWorker(w.id)!;
const filesOf = (id: string) =>
  loadIndex().workflows[id].files.map((k) => {
    const f = loadIndex().files[k];
    return { folder: f.folder, name: f.file, size: f.sizeBytes, sha256: "a".repeat(64) };
  });
const beat = (w: W) =>
  pool.workerBeat(
    row(w),
    pool.cleanBeat({ device: `wkr-${w.id}`, protocol: 5, version: "1.0.0", local: { paused: false, why: null, until: null }, gpu: {}, inventoryHash: null, running: [], stopped: [], catalogVersion: VERSION }),
    clock,
  );
const WHOLE = { vramBytes: 32 * GB, ramBytes: 64 * GB };
function worker(name: string): W {
  const w = pool.addWorker(name);
  pool.patchWorker(w.id, { paused: false, hours: { always: true }, allow: { [pool.poolLane(FLEX)]: { delayMs: 0 } }, claimAfterMs: 0 });
  beat(w);
  pool.saveInventory(row(w), { files: filesOf(FLEX), nodePacks: [], media: ["image"] });
  db().prepare("UPDATE relay_workers SET facts_json = ?, catalog_version = ? WHERE id = ?").run(JSON.stringify(WHOLE), VERSION, w.id);
  beat(w);
  return w;
}

let gens = 0;
function job(): { task: string; gen: string } {
  const gen = `gen-t-${++gens}`;
  db()
    .prepare("INSERT INTO generations (id, feature, model_id, engine, provider, op, kind, status, request_json, outputs_json, created_at, updated_at) VALUES (?, 'video', 'm', 'open', 'comfyui', 'i2v', 'video', 'queued', '{}', '[]', ?, ?)")
    .run(gen, clock, clock);
  const graph = JSON.parse(fs.readFileSync(path.join(LIBRARY, `${FLEX}.json`), "utf8"));
  const task = tasks.createTask({ principal: "owner", generationId: gen, graph, workflowId: FLEX, pool: pool.poolFields(FLEX, {}, clock) }).id;
  db().prepare("UPDATE relay_tasks SET created_at = ? WHERE id = ?").run(clock, task);
  return { task, gen };
}
const claim = (w: W) => {
  beat(w);
  return pool.workerClaim(row(w), [], clock);
};
const state = (id: string) => tasks.taskById(id)!;
const genStatus = (gen: string) => (db().prepare("SELECT status FROM generations WHERE id = ?").get(gen) as { status: string }).status;

const failed = (exception_type: string, exception_message: string, node_type = "KSampler"): HistoryEntryLike => ({
  status: { status_str: "error", completed: false, messages: [["execution_start", {}], ["execution_error", { node_id: "57:3", node_type, exception_type, exception_message }]] },
  outputs: {},
});
/** The two failures of 1 Dec on a PC whose commit memory ran out (16 GB of its RAM still free). */
const HOSTBUF = failed("RuntimeError", "HostBuffer.read_file_slice failed");
const HOSTBUF_2 = failed("RuntimeError", "hostbuf_file_reader_read failed", "SamplerCustomAdvanced");
const PLAN_ERROR = "This run couldn't finish on the GPU.";
const plan = () => ({ error: PLAN_ERROR });

function sent(id: string) {
  tasks.report(state(id), { event: "sent", promptId: crypto.randomUUID() }, plan, clock);
  tasks.report(state(id), { event: "running", value: 1, max: 8 }, plan, clock);
}
function runs(id: string, entry: HistoryEntryLike) {
  sent(id);
  return tasks.report(state(id), { event: "finished", entry }, plan, clock);
}

beforeAll(() => setSetting("comfyWhere", "workers"));
beforeEach(() => {
  resetRates();
  clock += 60 * 60_000;
  db().prepare("DELETE FROM relay_workers").run();
  db().prepare("UPDATE relay_tasks SET state = 'canceled' WHERE state IN ('waiting','sending','queued','running','collecting')").run();
});

describe("which errors are the worker's trouble (workerTroubleOf)", () => {
  it("memory, model file reads and CUDA failures; never the job's own errors or a device-side assert", () => {
    expect(workerTroubleOf("RuntimeError HostBuffer.read_file_slice failed")).toBe("read");
    expect(workerTroubleOf("RuntimeError hostbuf_file_reader_read failed")).toBe("read");
    expect(workerTroubleOf("safetensors_rust.SafetensorError Error while deserializing header: MetadataIncompleteBuffer")).toBe("read");
    expect(workerTroubleOf("OSError [Errno 5] Input/output error")).toBe("read");
    expect(workerTroubleOf("torch.OutOfMemoryError CUDA out of memory. Tried to allocate 2.00 GiB.")).toBe("memory");
    expect(workerTroubleOf("RuntimeError [enforce fail at alloc_cpu.cpp:117] data. DefaultCPUAllocator: not enough memory: you tried to allocate 4194304 bytes.")).toBe("memory");
    expect(workerTroubleOf("OSError [WinError 1455] The paging file is too small for this operation to complete")).toBe("memory");
    expect(workerTroubleOf("RuntimeError Allocation on device")).toBe("memory");
    expect(workerTroubleOf("RuntimeError CUDA error: an illegal memory access was encountered")).toBe("cuda");
    expect(workerTroubleOf("RuntimeError cuDNN error: CUDNN_STATUS_INTERNAL_ERROR")).toBe("cuda");
    expect(workerTroubleOf("RuntimeError CUDA error: CUBLAS_STATUS_EXECUTION_FAILED when calling cublasGemmEx")).toBe("cuda");
    // The job's own: its input made the GPU assert, or it is simply wrong.
    expect(workerTroubleOf("RuntimeError CUDA error: device-side assert triggered")).toBeNull();
    expect(workerTroubleOf("ValueError bad input")).toBeNull();
    expect(workerTroubleOf("RuntimeError mat1 and mat2 shapes cannot be multiplied (77x768 and 1024x320)")).toBeNull();
    expect(workerTroubleOf("")).toBeNull();
  });

  it("troubleOf reads a failed entry's execution error, else the worker's reason; a finished job has none", () => {
    expect(tasks.troubleOf([HOSTBUF])).toBe("read");
    expect(tasks.troubleOf([{ status: { status_str: "error" } }], "CUDA error: unspecified launch failure in KSampler")).toBe("cuda");
    expect(tasks.troubleOf([{ status: { status_str: "success" } }], "CUDA out of memory")).toBeNull();
    expect(tasks.troubleOf([failed("ValueError", "bad input")])).toBeNull();
  });
});

describe("a job that fails for its worker's trouble", () => {
  it("goes to another worker with no error, the worker pauses for its cool-down, and the same trouble again fails it", () => {
    const { task, gen } = job();
    const a = worker("gpu-a");
    const b = worker("gpu-b");
    expect(claim(a)?.id).toBe(task);
    const answer = runs(task, HOSTBUF);
    // The worker starts its ComfyUI again; the run waits in line, with nothing the person would read as an error.
    expect(answer).toMatchObject({ ok: true, trouble: "restart", state: "waiting" });
    expect(state(task)).toMatchObject({ state: "waiting", worker_id: null, requeues: 1, comfy_why: null });
    expect(state(task).error ?? null).toBeNull();
    expect(JSON.parse(state(task).tried_json ?? "[]")).toEqual([a.id]);
    expect(genStatus(gen)).not.toBe("failed");
    // Its cool-down: no job for it, while the other worker takes this one.
    expect(row(a).trouble_until).toBe(clock + pool.TROUBLE_COOL_MS);
    expect(claim(a)).toBeNull();
    expect(row(a).asked_words).toMatch(/a short pause after trouble on its PC/);
    expect(claim(b)?.id).toBe(task);
    // The owner's timeline says what happened.
    const ev = db().prepare("SELECT words FROM worker_events WHERE worker_id = ? AND event = 'trouble'").get(a.id) as { words: string } | undefined;
    expect(ev?.words).toMatch(/^Moved a job to another GPU: its PC couldn't read a model file\./);
    // The same kind of trouble on a second worker: the job's own, in the plan's plain words.
    const again = runs(task, HOSTBUF_2);
    expect(again.trouble).toBeUndefined();
    expect(state(task)).toMatchObject({ state: "failed", error: PLAN_ERROR });
    expect(row(b).trouble_until ?? null).toBeNull();
  });

  it("after its cool-down the worker takes jobs again", () => {
    const a = worker("gpu-cool");
    worker("gpu-other");
    const one = job();
    expect(claim(a)?.id).toBe(one.task);
    runs(one.task, failed("RuntimeError", "CUDA error: unspecified launch failure"));
    const two = job();
    expect(claim(a)).toBeNull();
    clock += pool.TROUBLE_COOL_MS + 1000;
    // Its pick: the newer job is its own to take (the first one prefers another worker: retryOk).
    expect([one.task, two.task]).toContain(claim(a)?.id);
  });

  it("out of memory: its ComfyUI lets go of its memory; different kinds move it again, up to the last attempt", () => {
    const { task } = job();
    const a = worker("mem-a");
    const b = worker("mem-b");
    const c = worker("mem-c");
    expect(claim(a)?.id).toBe(task);
    expect(runs(task, failed("RuntimeError", "DefaultCPUAllocator: not enough memory: you tried to allocate 4194304 bytes."))).toMatchObject({ trouble: "free" });
    expect(claim(b)?.id).toBe(task);
    expect(runs(task, failed("RuntimeError", "CUDA error: an illegal memory access was encountered"))).toMatchObject({ trouble: "restart" });
    expect(state(task)).toMatchObject({ state: "waiting", requeues: 2 });
    // Its last attempt (MAX_ATTEMPTS): a failure there ends it in the plan's words, never "stopped after 3 tries".
    expect(claim(c)?.id).toBe(task);
    runs(task, HOSTBUF);
    expect(state(task)).toMatchObject({ state: "failed", error: PLAN_ERROR });
  });

  it("a node class missing on that worker, or its ComfyUI stopping twice on the job: another worker takes it; with none that hasn't tried it, it fails", () => {
    const one = job();
    const a = worker("node-a");
    const b = worker("node-b");
    expect(claim(a)?.id).toBe(one.task);
    const refused = tasks.report(state(one.task), { event: "refused", status: 400, body: { error: { type: "missing_node_type", message: "Node 'X' not found", extra_info: { class_type: "X" } } } }, plan, clock);
    expect(refused).toMatchObject({ trouble: "restart", state: "waiting" });
    expect(state(one.task).refusal_json ?? null).toBeNull();
    expect(claim(b)?.id).toBe(one.task);
    // Another refusal (the job's own graph is wrong): it fails as before.
    tasks.report(state(one.task), { event: "refused", status: 400, body: { error: { type: "prompt_outputs_failed_validation", message: "bad" } } }, plan, clock);
    expect(state(one.task).state).toBe("failed");

    const two = job();
    const c = worker("crash-c");
    expect(claim(c)?.id).toBe(two.task);
    sent(two.task);
    expect(tasks.report(state(two.task), { event: "failed", reason: "input-crashed" }, plan, clock)).toMatchObject({ trouble: "restart", state: "waiting" });
    clock += pool.TROUBLE_COOL_MS + 1000;
    // b is still free and hasn't tried it: it takes it; there its ComfyUI stops twice as well, so it is the job's.
    expect(claim(b)?.id).toBe(two.task);
    sent(two.task);
    tasks.report(state(two.task), { event: "failed", reason: "input-crashed" }, plan, clock);
    expect(state(two.task).state).toBe("failed");

    // Alone: the same PC would fail the same way, so it fails at once.
    db().prepare("DELETE FROM relay_workers").run();
    const three = job();
    const d = worker("node-alone");
    expect(claim(d)?.id).toBe(three.task);
    tasks.report(state(three.task), { event: "refused", status: 400, body: { error: { type: "missing_node_type", message: "Node 'X' not found" } } }, plan, clock);
    expect(state(three.task).state).toBe("failed");
    expect(row(d).trouble_until ?? null).toBeNull();
  });

  it("the job's own error fails it at once, with no cool-down", () => {
    const { task } = job();
    const a = worker("own-a");
    worker("own-b");
    expect(claim(a)?.id).toBe(task);
    expect(runs(task, failed("ValueError", "bad input")).trouble).toBeUndefined();
    expect(state(task)).toMatchObject({ state: "failed", error: PLAN_ERROR });
    expect(row(a).trouble_until ?? null).toBeNull();
  });

  it("with no other worker: it waits for the same worker's cool-down, and the same trouble there again fails it", () => {
    const { task } = job();
    const a = worker("alone");
    expect(claim(a)?.id).toBe(task);
    runs(task, HOSTBUF);
    expect(state(task).state).toBe("waiting");
    expect(claim(a)).toBeNull();
    clock += pool.TROUBLE_COOL_MS + 1000;
    expect(claim(a)?.id).toBe(task);
    runs(task, HOSTBUF);
    expect(state(task)).toMatchObject({ state: "failed", error: PLAN_ERROR });
  });
});
