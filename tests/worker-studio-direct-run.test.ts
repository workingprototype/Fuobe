/**
 * The studio's second address in the running worker (bin/lib/worker/run.mjs, worker.json `studioDirect`): with one set,
 * a worker whose main address can't be reached reaches the studio's real worker routes by the second address and says
 * so once; with none set, every call goes to the main address as before and nothing else is ever called. The two
 * addresses are stand-in calls (no network); the routes, the token checks and the beats are the studio's own.
 */
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runWorker } from "../bin/lib/worker/run.mjs";
import { apiAs, loadRoutes, type ComputerRoutes } from "./helpers/computer-tab";
import { tempDir } from "./helpers/temp-dir";

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
vi.setConfig({ testTimeout: 60_000 });

const dir = tempDir("fuobe-worker-direct-run-");
process.env.FUOBE_DATA_DIR = dir;
process.env.COMFYUI_URL = "http://127.0.0.1:7";
delete process.env.FUOBE_PASSWORD;
delete process.env.FUOBE_HOSTED_RUNS;

const { db } = await import("@/server/db");
const { resetRates } = await import("@/server/rate");
const pool = await import("@/server/computer/pool");
const { ComputerRunner } = await import("@/lib/computer-runner");

const SITE = "https://studio.example.com";
const DIRECT_URL = "https://203.0.113.7:8443";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let routes: ComputerRoutes;
beforeAll(async () => {
  routes = await loadRoutes();
});
beforeEach(() => {
  resetRates();
  db().prepare("DELETE FROM relay_workers").run();
});

const running: { ctrl: AbortController; done: Promise<unknown> }[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) {
    r.ctrl.abort();
    await r.done.catch(() => {});
  }
});

async function until<T>(fn: () => T | Promise<T>, ms = 30_000): Promise<Exclude<T, false | null | undefined>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as Exclude<T, false | null | undefined>;
    if (Date.now() > end) throw new Error(`Timed out after ${ms} ms`);
    await sleep(50);
  }
}

/** A worker the owner keeps paused on the website (it only beats), with `extra` in its worker.json. */
function start(extra: Record<string, unknown>, o: { mainDown: boolean }) {
  const w = pool.addWorker(`direct-${Math.random().toString(36).slice(2, 8)}`);
  const home = tempDir("fuobe-worker-direct-home-");
  const api = apiAs(routes, null);
  const mainCalls: string[] = [];
  const directCalls: string[] = [];
  const lines: string[] = [];
  const beatsSeen: string[] = [];
  const studio = (via: string, url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    if (u.pathname === "/api/gpu/computer/beat") beatsSeen.push(via);
    return api(u.pathname + u.search, init);
  };
  const ctrl = new AbortController();
  // Its clock runs ten times as fast, so its beats (one each 10 s) come each second.
  const t0 = Date.now();
  const done = runWorker(
    { site: SITE, token: w.token, comfyDir: path.join(home, "comfy"), workDir: path.join(home, "work"), modelDirs: [], comfyCommand: [process.execPath, "-e", "setTimeout(()=>{},60000)"], ffmpeg: null, ...extra },
    {
      fetch: async (url: string, init: RequestInit = {}) => {
        if (!String(url).startsWith(SITE)) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
        mainCalls.push(`${init.method ?? "GET"} ${new URL(url).pathname}`);
        if (o.mainDown) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
        return studio("main", url, init);
      },
      directFetch: async (url: string, init: RequestInit = {}) => {
        directCalls.push(`${init.method ?? "GET"} ${url}`);
        return studio("direct", url, init);
      },
      directTiming: { misses: 1 },
      now: () => t0 + (Date.now() - t0) * 10,
      home,
      signal: ctrl.signal,
      requirements: { folders: [], files: {}, packs: {}, workflows: {} },
      ComputerRunner,
      rules: {},
      pins: {},
      allowed: new Set<string>(),
      readGpu: async () => ({ usedMb: 1200, tempC: 50, busyPct: 0, apps: [] }),
      readGpuGen: async () => "12.0",
      ffmpegVersion: async () => null,
      awake: { set: () => {} },
      sleep: (ms: number) => sleep(Math.min(ms, 50)),
      log: (l: string) => void lines.push(l),
      catalogVersion: "0".repeat(64),
      allLanes: () => [],
    },
  );
  running.push({ ctrl, done });
  return { w, mainCalls, directCalls, lines, beatsSeen };
}

describe("the running worker and the studio's second address", () => {
  it("reaches the studio's routes by the second address while the main one can't be reached, and says so once", async () => {
    const r = start({ studioDirect: { url: DIRECT_URL, servername: "studio.example.com" } }, { mainDown: true });
    await until(() => r.beatsSeen.filter((v) => v === "direct").length >= 2);
    expect(r.lines).toContain("It has a direct address for the studio: its calls go there while its main address can't be reached.");
    expect(r.lines.filter((l) => l === "Reaching the studio by its direct address.")).toHaveLength(1);
    expect(r.directCalls.every((c) => c.startsWith(`POST ${DIRECT_URL}/api/gpu/computer/`) || c.startsWith(`PUT ${DIRECT_URL}/api/gpu/computer/`) || c.startsWith(`GET ${DIRECT_URL}/api/gpu/computer/`))).toBe(true);
    expect(r.beatsSeen.includes("main")).toBe(false);
    // The studio heard its beats: its token was used.
    const row = db().prepare("SELECT last_used_at FROM relay_workers WHERE id = ?").get(r.w.id) as { last_used_at: number | null };
    expect(row.last_used_at).toBeGreaterThan(0);
  });

  it("with no second address set, every call goes to the main address as before and nothing else is called", async () => {
    const r = start({}, { mainDown: false });
    await until(() => r.beatsSeen.length >= 2);
    expect(r.directCalls).toEqual([]);
    expect(r.beatsSeen.every((v) => v === "main")).toBe(true);
    expect(r.mainCalls.every((c) => / \/api\/gpu\/computer\//.test(c))).toBe(true);
    expect(r.lines.filter((l) => /direct address|studioDirect/.test(l))).toEqual([]);
  });

  it("a setting it can't use is said once, and the main address is used as before", async () => {
    const r = start({ studioDirect: { url: "http://203.0.113.7:8080" } }, { mainDown: false });
    await until(() => r.beatsSeen.length >= 2);
    expect(r.lines).toContain("studioDirect in worker.json must start with https://: it uses its main address only.");
    expect(r.directCalls).toEqual([]);
    expect(r.beatsSeen.every((v) => v === "main")).toBe(true);
  });
});
