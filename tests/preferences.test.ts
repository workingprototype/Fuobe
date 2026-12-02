import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { THEME_COLORS, themeColorFor } from "@/lib/theme-color";

const { THEME_CHOICES, themeChoice } = await import("@/components/preferences-section");
const { SETTINGS_JUMPS } = await import("@/components/settings-form");

const root = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");

describe("theme", () => {
  it("offers Light, Dark and System, and shows anything unknown as System", () => {
    expect(THEME_CHOICES.map((c) => c.label)).toEqual(["Light", "Dark", "System"]);
    expect(themeChoice("light")).toBe("light");
    expect(themeChoice("dark")).toBe("dark");
    expect(themeChoice("system")).toBe("system");
    expect(themeChoice(undefined)).toBe("system");
    expect(themeChoice("sepia")).toBe("system");
  });

  it("colours the phone's browser bar for the theme in use", () => {
    expect(themeColorFor("dark")).toBe(THEME_COLORS.dark);
    expect(themeColorFor("light")).toBe(THEME_COLORS.light);
    expect(themeColorFor(undefined)).toBeUndefined();
    // The same colours the page starts with, before the theme is known.
    expect(read("src/app/layout.tsx")).toContain("THEME_COLORS.dark");
  });
});

describe("Settings", () => {
  const form = read("src/components/settings-form.tsx") + read("src/components/preferences-section.tsx");

  it("jumps to sections that exist, each once", () => {
    const ids = SETTINGS_JUMPS.map(([id]) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(form, id).toMatch(new RegExp(`id="${id}"|id: "${id}"|<Section\s+id="${id}"`));
  });

  it("gives everyone Preferences, the owner's form included, and keeps #notifications working", () => {
    expect(read("src/components/owner-settings.tsx")).toContain("<PreferencesSection />");
    expect(read("src/components/settings-form.tsx")).toContain("<PreferencesSection />");
    expect(read("src/components/settings-form.tsx")).not.toContain('id="notifications"');
    expect(read("src/components/preferences-section.tsx")).toContain('id="notifications"');
  });

  it("points the notifications toast at Preferences", () => {
    const toast = read("src/components/job-notifications.tsx");
    expect(toast).toContain("Settings → Preferences");
    expect(toast).not.toContain("Settings → Notifications");
  });
});
