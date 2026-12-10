import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Running Fuobe yourself: `pnpm dev`, `pnpm start` and start.bat answer on this computer only (127.0.0.1). Opening it to
 * the other devices on the network is a choice made by name (`pnpm dev:network`, `pnpm start:network`,
 * `start.bat network`), and the README and the self-hosting guide say how.
 */

const ROOT = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;

describe("the scripts that start Fuobe", () => {
  it("listen on this computer only", () => {
    for (const name of ["dev", "dev:clean", "start"]) expect(scripts[name], name).toMatch(/\bnext (?:dev|start) -H 127\.0\.0\.1$/);
    // No other script starts the server another way.
    const starting = Object.entries(scripts).filter(([, cmd]) => /\bnext (?:dev|start)\b/.test(cmd)).map(([name]) => name);
    expect(starting.sort()).toEqual(["dev", "dev:clean", "dev:network", "start", "start:network"]);
  });

  it("open it to the network only when asked by name, on every address as Next does", () => {
    expect(scripts["dev:network"]).toBe("next dev");
    expect(scripts["start:network"]).toBe("next start");
  });

  it("start.bat runs those scripts, the network ones only with the word network", () => {
    const bat = read("start.bat");
    expect(bat).toMatch(/if \/i "%%~a"=="network" set "NET=:network"/);
    expect(bat).toContain("call pnpm dev%NET% -p %PORT%");
    expect(bat).toContain("call pnpm start%NET% -p %PORT%");
    expect(bat).not.toMatch(/-H\b|0\.0\.0\.0/);
  });

  it("start.bat's free port is free on this computer's own address too", () => {
    expect(read("scripts/free-port.mjs")).toMatch(/freeOn\(port, "127\.0\.0\.1"\)/);
  });

  it("the README and the self-hosting guide say how to open it to the network", () => {
    for (const doc of ["README.md", "docs/SELF-HOSTING.md"]) {
      const text = read(doc);
      expect(text, doc).toContain("`pnpm dev:network`");
      expect(text, doc).toContain("`pnpm start:network`");
      expect(text, doc).toContain("`start.bat network`");
      expect(text, doc).toContain("on this computer only");
    }
  });
});
