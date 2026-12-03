import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { setThemeColor, THEME_COLORS, themeColorFor } from "@/lib/theme-color";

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

  it("sets the bar's colour again when a page change puts the device's colours back in the head", () => {
    const metas = [{ content: THEME_COLORS.light }, { content: THEME_COLORS.dark }];
    const head = { querySelectorAll: () => metas } as unknown as ParentNode;
    expect(setThemeColor(head, THEME_COLORS.dark)).toBe(1);
    expect(metas.map((m) => m.content)).toEqual([THEME_COLORS.dark, THEME_COLORS.dark]);
    // Nothing to change: nothing written, so watching the head settles.
    expect(setThemeColor(head, THEME_COLORS.dark)).toBe(0);
    // New tags after a page change get the chosen colour too.
    metas.push({ content: THEME_COLORS.light });
    expect(setThemeColor(head, THEME_COLORS.dark)).toBe(1);
    const sync = read("src/components/theme-color-sync.tsx");
    expect(sync).toMatch(/new MutationObserver\(sync\)/);
    expect(sync).toMatch(/observe\(document\.head, \{ childList: true, subtree: true/);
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
    // The owner's form folds it like the sections around it.
    expect(read("src/components/settings-form.tsx")).toContain("<PreferencesSection fold />");
    expect(read("src/components/settings-form.tsx")).not.toContain('id="notifications"');
    expect(read("src/components/preferences-section.tsx")).toContain('id="notifications"');
  });

  it("points the notifications toast at Preferences", () => {
    const toast = read("src/components/job-notifications.tsx");
    expect(toast).toContain("Settings → Preferences");
    expect(toast).not.toContain("Settings → Notifications");
  });
});

describe("a browser with no notifications", () => {
  it("tells visitors what keeps them posted, and only the owner how to turn them on", async () => {
    const { noNotificationsWords } = await import("@/lib/notification-prefs");
    const visitor = noNotificationsWords(false);
    expect(`${visitor.title} ${visitor.body}`).not.toMatch(/localhost|https?:|can't|cannot|not supported/i);
    expect(visitor.title).toMatch(/tab title/i);
    expect(noNotificationsWords(true).body).toMatch(/https:\/\/ or on localhost/);
    // Both places use the words by viewer, never their own copy of the owner's.
    for (const f of ["src/components/notification-settings.tsx", "src/components/nav/search-palette.tsx"]) {
      const src = read(f);
      expect(src, f).toContain("noNotificationsWords(owner)");
      expect(src, f).not.toMatch(/localhost/);
    }
  });
});
