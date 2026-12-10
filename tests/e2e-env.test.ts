import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { onThisComputer, serverEnv } from "./e2e/_env.mjs";

/**
 * A Fuobe server that a test or an e2e script starts asks no address outside this computer. An install run with
 * `next start` links to https://fuobe.com when FUOBE_REMOTE_URL isn't set, and asks it for the newest version soon
 * after it starts (a development server links to none by itself): so every start of the server in tests/ and
 * scripts/ takes its environment from serverEnv (tests/e2e/_env.mjs), which sets that to none whatever the shell
 * says. This reads every such file and fails for a start that doesn't.
 */

const ROOT = path.resolve(__dirname, "..");
/** A start of the server's program: a process started with its path (a file that only writes to that path isn't one). */
const NEXT = /\b(?:spawn|spawnSync|execFile|execFileSync|fork)\([^;]{0,300}?(?:dist\/bin\/next"|"dist", "bin", "next"\))/g;

function filesIn(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const at = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === "node_modules" ? [] : filesIn(at);
    return /\.(mjs|cjs|js|ts|tsx)$/.test(e.name) ? [at] : [];
  });
}

/** Each start of the server in a file's text: what follows the program's name up to the end of its options. */
function starts(text: string): string[] {
  return [...text.matchAll(NEXT)].map((m) => {
    const from = m.index ?? 0;
    const end = text.indexOf("stdio", from);
    return text.slice(from, end < 0 || end - from > 2500 ? from + 2500 : end);
  });
}

const SELF = "tests/e2e-env.test.ts";
const files = [...filesIn("tests"), ...filesIn("scripts"), ...filesIn("bin")].filter((f) => f !== SELF);
const starting = files.map((f) => ({ file: f, starts: starts(fs.readFileSync(path.join(ROOT, f), "utf8")) })).filter((f) => f.starts.length);

describe("a server started for a test", () => {
  it("is started by the files this test knows of", () => {
    // Found by reading: a new way to start the server must be one this test can see.
    expect(starting.length).toBeGreaterThanOrEqual(18);
    expect(starting.map((s) => s.file)).not.toContain("tests/old-apps.test.ts");
    expect(starting.map((s) => s.file)).toEqual(expect.arrayContaining(["scripts/old-apps.mjs", "tests/e2e/update-check.mjs", "tests/e2e/where-it-runs.mjs", "tests/e2e/worker.mjs", "scripts/kinetic/render-covers.mjs"]));
  });

  it.each(starting.map((s) => [s.file, s] as const))("%s takes its environment from serverEnv, every time", (_file, s) => {
    for (const start of s.starts) {
      expect(start).toMatch(/\benv: serverEnv\(/);
      // Nothing is spread over what serverEnv gave.
      expect(start).not.toMatch(/\benv: \{/);
    }
  });

  it.each(starting.map((s) => [s.file, s] as const))("%s listens on this computer only", (_file, s) => {
    // Next's own default is every address: a server a test starts is never open to the network.
    for (const start of s.starts) expect(start).toMatch(/"-H", "(?:127\.0\.0\.1|localhost)"/);
  });

  it("no other file starts the server through a package script", () => {
    // `pnpm dev`, `pnpm start` and `next dev` as a command would take this process's environment as it is.
    const COMMAND = /(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\(\s*(?:`|"|')(?:pnpm(?:\.cmd)?|npm|npx|next)(?:`|"|')?[^)]{0,120}\b(?:dev|start)\b/;
    const by = files.filter((f) => COMMAND.test(fs.readFileSync(path.join(ROOT, f), "utf8")));
    expect(by).toEqual([]);
  });

  it("links to no Fuobe unless the script names one on this computer", () => {
    const shell = { PATH: "x", FUOBE_REMOTE_URL: "https://fuobe.com", FUOBE_DATA_DIR: "shell" };
    // What the shell says of the linked Fuobe is not used.
    expect(serverEnv({}, shell)).toEqual({ PATH: "x", FUOBE_DATA_DIR: "shell", FUOBE_REMOTE_URL: "", NEXT_TELEMETRY_DISABLED: "1" });
    expect(serverEnv({ FUOBE_DATA_DIR: "mine" }, shell).FUOBE_DATA_DIR).toBe("mine");
    expect(serverEnv({ FUOBE_REMOTE_URL: "http://localhost:3471" }, shell).FUOBE_REMOTE_URL).toBe("http://localhost:3471");
    expect(serverEnv({}, {}).FUOBE_REMOTE_URL).toBe("");
    for (const outside of ["https://fuobe.com", "https://www.fuobe.com/", "http://example.com:3000", "http://192.168.1.20:3000", "http://localhost.example.com", "http://127.0.0.1.example.com", "//localhost", "localhost:3000", "file:///tmp/x"]) {
      expect(() => serverEnv({ FUOBE_REMOTE_URL: outside }, shell), outside).toThrow("a server started for a test asks only addresses on this computer");
    }
  });

  it("is given only addresses on this computer, whatever the setting", () => {
    expect(() => serverEnv({ COMFYUI_URL: "https://comfy.example.com" })).toThrow("COMFYUI_URL is https://comfy.example.com");
    expect(() => serverEnv({ FUOBE_DEV_FAL_URL: "https://fal.run" })).toThrow("FUOBE_DEV_FAL_URL");
    expect(serverEnv({ COMFYUI_URL: "http://127.0.0.1:9", OLLAMA_URL: "http://[::1]:11434", FUOBE_DEV_FAL_URL: "http://localhost:4010", FUOBE_BILLING_URL: "" }, {})).toMatchObject({ COMFYUI_URL: "http://127.0.0.1:9", FUOBE_BILLING_URL: "" });
    for (const here of ["", "http://localhost", "http://localhost:3471/", "https://LOCALHOST:8443", "http://app.localhost:3000", "http://127.0.0.1:9", "http://127.8.9.10", "http://[::1]:3000", "ws://127.0.0.1:8188"]) expect(onThisComputer(here), here).toBe(true);
    for (const away of ["https://fuobe.com", "http://10.0.0.1", "http://0.0.0.0:3000", "http://[::2]", "http://1270.0.0.1", "ftp://localhost", "nonsense"]) expect(onThisComputer(away), away).toBe(false);
  });

  it("and the tests themselves run with no linked Fuobe", async () => {
    // vitest.config.ts sets it for every test file, and for each process a test starts from this one.
    expect(process.env.FUOBE_REMOTE_URL).toBe("");
    expect(fs.readFileSync(path.join(ROOT, "vitest.config.ts"), "utf8")).toMatch(/FUOBE_REMOTE_URL: ""/);
  });
});
