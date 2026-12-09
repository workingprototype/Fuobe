import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { settingsSummaries, type SettingsFacts } from "@/lib/settings-summary";
import { releaseDay, shortCommit, UPDATE_COMMANDS, updateLabel, updatesSummary, type UpdateInfo } from "@/lib/updates";

/** The words of updates: the top bar's button, the panel, Settings → Updates and About. */

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const NEWEST = { version: "0.2.0", date: "2026-01-31T09:00:00Z", notes: ["One.", "Two.", "Three."], database: false, node: "22.0.0", pnpm: "10.34.9", minFrom: "0.1.0" };
const info = (o: Partial<UpdateInfo> = {}): UpdateInfo => ({ version: "0.1.0", commit: "a".repeat(40), asks: true, ...o });

describe("the words of updates", () => {
  it("the button says Update available and the version", () => {
    expect(updateLabel("0.2.0")).toBe("Update available · 0.2.0");
  });

  it("the panel ends with the two commands that update by hand", () => {
    expect([...UPDATE_COMMANDS]).toEqual(["git pull", "pnpm install"]);
    const panel = read("src/components/updates.tsx");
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
});
