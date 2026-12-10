import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { settingsSummaries, type SettingsFacts } from "@/lib/settings-summary";
import { releaseDay, shortCommit, updateCommands, updateLabel, updatesSummary, type UpdateInfo } from "@/lib/updates";

/** The words of updates: the top bar's button, the panel, Settings → Updates and About. */

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const NEWEST = { version: "0.2.0", date: "2026-01-31T09:00:00Z", notes: ["One.", "Two.", "Three."], database: false, node: "22.0.0", pnpm: "10.34.9", minFrom: "0.1.0" };
const info = (o: Partial<UpdateInfo> = {}): UpdateInfo => ({ version: "0.1.0", commit: "a".repeat(40), asks: true, ...o });

describe("the words of updates", () => {
  it("the button says Update available and the version", () => {
    expect(updateLabel("0.2.0")).toBe("Update available · 0.2.0");
  });

  it("the panel ends with the two commands that update by hand, to the release it tells of and nothing newer", () => {
    expect([...updateCommands("0.2.0")]).toEqual(["git pull --ff-only origin v0.2.0", "pnpm install"]);
    expect([...updateCommands("1.10.3")][0]).toBe("git pull --ff-only origin v1.10.3");
    const panel = read("src/components/updates.tsx");
    // The commands are those of the version the panel shows.
    expect(panel).toContain("updateCommands(update.version)");
    expect(panel).not.toMatch(/git pull(?! --ff-only origin v)/);
    expect(panel).toContain("What&rsquo;s new");
    expect(panel).toContain("To update, run these two commands in Fuobe&rsquo;s folder, then start Fuobe again.");
  });

  it("a release's day reads as a day, and a date that doesn't read says nothing", () => {
    expect(releaseDay("2026-01-31T09:00:00Z")).toBe("31 January 2026");
    expect(releaseDay("2026-01-31T23:59:59Z")).toBe("31 January 2026");
    expect(releaseDay("soon")).toBe("");
    expect(shortCommit("0123456789abcdef0123456789abcdef01234567")).toBe("0123456789ab");
    expect(shortCommit(null)).toBe("");
  });

  it("Settings → Updates' line: the version, and the newer one or that this is the newest", () => {
    expect(updatesSummary(undefined)).toBe("");
    expect(updatesSummary(info({ newest: NEWEST }))).toBe("Fuobe 0.1.0 · Update available · 0.2.0");
    expect(updatesSummary(info({ askedAt: 1 }))).toBe("Fuobe 0.1.0 · The newest version");
    expect(updatesSummary(info())).toBe("Fuobe 0.1.0");
    expect(updatesSummary(info({ asks: false }))).toBe("Fuobe 0.1.0");
    const facts = { mode: "both", modeName: "x", fal: true, replicate: false, cloudProvider: "auto", civitai: false, hfToken: false, helper: { label: "Automatic", value: "auto" }, placeholders: false, failureDetail: "full", autoImageOwn: false } satisfies SettingsFacts;
    expect(settingsSummaries({ ...facts, updates: "Fuobe 0.1.0" }).updates).toEqual({ text: "Fuobe 0.1.0" });
    expect(settingsSummaries(facts).updates).toEqual({ text: "" });
  });

  it("nothing it shows is alarming, and only the owner's pages ask for it", () => {
    const words = read("src/components/updates.tsx") + read("src/lib/updates.ts");
    expect(words).not.toMatch(/\b(urgent|critical|warning|danger|out of date|outdated|must update|failed)\b/i);
    // The button and the section read /api/update only once the viewer is known to be the owner.
    expect(read("src/components/updates.tsx")).toMatch(/enabled: hydrated && owner/);
  });

  it("the self-hosting table has a row for the linked Fuobe, with how to ask none, and one for the release files' folder", () => {
    const rows = read("docs/SELF-HOSTING.md").split(/\r?\n/).filter((l) => l.startsWith("| `"));
    const remote = rows.find((r) => r.startsWith("| `FUOBE_REMOTE_URL` |"));
    expect(remote).toContain("default `https://fuobe.com`; a development server, `pnpm dev`, is linked to none unless this is set");
    expect(remote).toContain("`FUOBE_REMOTE_URL=`");
    expect(remote).toContain("asks none");
    // What it says is sent is what is sent: the three parameters, by their plain names.
    expect(remote).toContain("its own version, a random id it made for this question, and whether its files were changed, and nothing else");
    expect(read("src/server/update-check.ts")).toMatch(/url\.searchParams\.set\("v"[\s\S]{0,200}"install"[\s\S]{0,200}"changed"/);
    expect(rows.some((r) => r.startsWith("| `FUOBE_RELEASE_DIR` |"))).toBe(true);
  });

  it("the admin API page says how many rows are kept, as the code keeps them", () => {
    const most = Number(/export const MAX_INSTALLS = ([\d_]+);/.exec(read("src/server/update-offers.ts"))?.[1].replaceAll("_", ""));
    expect(most).toBeGreaterThan(0);
    expect(read("docs/admin-api.md")).toContain(`At most ${most.toLocaleString("en-US")} rows are kept: a new one then takes the place of the one that asked longest ago`);
  });
});
