import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CANVAS_SHORTCUTS, COMPOSER_SHORTCUTS, EDITOR_UNDO, GLOBAL_SHORTCUTS, keyLabel, keySpoken, LAYERS_SHORTCUTS, RESULTS_SHORTCUTS, routeShortcuts, RUN_SHORTCUTS, shortcutGroups, type ShortcutGroup } from "@/lib/shortcuts";

const { questionOpens, shortcutsOpener, slashOpens } = await import("@/components/nav/search-context");
const { addShortcuts } = await import("@/components/nav/shortcut-registry");

const el = (inside: string[] = []) => ({ closest: (sel: string) => (inside.some((s) => sel.includes(s)) ? {} : null) }) as unknown as EventTarget;
const key = (k: string, over: Partial<KeyboardEvent> = {}) =>
  ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, target: el(), ...over }) as KeyboardEvent;
const noDialog = { querySelector: () => null };
const dialogOpen = { querySelector: () => ({}) as Element };
const ids = (groups: ShortcutGroup[]) => groups.map((g) => g.id);

describe("the ? key", () => {
  it("opens the sheet when nothing else wants it, with Shift held as it must be", () => {
    expect(questionOpens(key("?", { shiftKey: true }), noDialog)).toBe(true);
    expect(questionOpens(key("/"), noDialog)).toBe(false);
    expect(slashOpens(key("?", { shiftKey: true }), noDialog)).toBe(false);
  });

  it("types a question mark in a field, an editor or a workspace with keys of its own", () => {
    for (const where of ["input", "textarea", "[contenteditable]", "[data-hotkeys-off]"]) expect(questionOpens(key("?", { target: el([where]) }), noDialog), where).toBe(false);
    expect(questionOpens(key("?", { ctrlKey: true }), noDialog)).toBe(false);
    expect(questionOpens(key("?", { metaKey: true }), noDialog)).toBe(false);
    expect(questionOpens(key("?", { defaultPrevented: true }), noDialog)).toBe(false);
    expect(questionOpens(key("?", { isComposing: true }), noDialog)).toBe(false);
    expect(questionOpens(key("?"), dialogOpen)).toBe(false);
  });

  it("gives focus back to what opened the sheet: the button, or the menu's or sheet's own button when opened from one", () => {
    const body = { closest: () => null } as unknown as Element;
    const trigger = { id: "avatar" } as unknown as Element;
    const menu = { id: "radix-menu-1" } as unknown as Element;
    const doc = { body, querySelector: (sel: string) => (sel === '[aria-controls="radix-menu-1"]' ? trigger : null) } as unknown as Document;
    const button = { closest: () => null } as unknown as Element;
    expect(shortcutsOpener(button, doc)).toBe(button);
    const row = { closest: (sel: string) => (sel.includes('[role="menu"]') ? menu : null) } as unknown as Element;
    expect(shortcutsOpener(row, doc)).toBe(trigger);
    const loose = { closest: () => ({ id: "" }) } as unknown as Element;
    expect(shortcutsOpener(loose, doc)).toBeNull();
    expect(shortcutsOpener(body, doc)).toBeNull();
    expect(shortcutsOpener(null, doc)).toBeNull();
    const src = fs.readFileSync(path.join(__dirname, "..", "src/components/nav/search-context.tsx"), "utf8");
    expect(src).toContain("onCloseAutoFocus={shortcutsClosed}");
    const sheet = fs.readFileSync(path.join(__dirname, "..", "src/components/nav/shortcuts-sheet.tsx"), "utf8");
    expect(sheet.match(/onCloseAutoFocus=\{onCloseAutoFocus\}/g)).toHaveLength(2);
  });

  it("leaves the key to a page that shows its own shortcuts (Live edit), so only one list opens", () => {
    const ownList = { querySelector: (sel: string) => (sel === "[data-own-shortcuts]" ? ({} as Element) : null) };
    expect(questionOpens(key("?", { shiftKey: true }), ownList)).toBe(false);
    expect(slashOpens(key("/"), ownList)).toBe(true);
    const live = fs.readFileSync(path.join(__dirname, "..", "src/components/live/live-editor.tsx"), "utf8");
    expect(live).toMatch(/data-live-editor\s+data-own-shortcuts/);
    expect(live).toContain('k === "?"');
  });
});

describe("key labels", () => {
  it("writes keys as each keyboard does", () => {
    expect(keyLabel({ key: "K", mod: true }, "Ctrl")).toBe("Ctrl+K");
    expect(keyLabel({ key: "K", mod: true }, "⌘")).toBe("⌘K");
    expect(keyLabel({ key: "Enter", shift: true }, "Ctrl")).toBe("Shift+Enter");
    expect(keyLabel({ key: "Enter", shift: true }, "⌘")).toBe("⇧Enter");
    expect(keyLabel({ key: "Z", mod: true, shift: true }, "Ctrl")).toBe("Ctrl+Shift+Z");
    expect(keyLabel({ key: "Z", mod: true, shift: true }, "⌘")).toBe("⇧⌘Z");
    expect(keyLabel({ key: "/" }, "Ctrl")).toBe("/");
  });

  it("says keys in words for screen readers", () => {
    expect(keySpoken({ key: "K", mod: true }, "Ctrl")).toBe("Control K");
    expect(keySpoken({ key: "K", mod: true }, "⌘")).toBe("Command K");
    expect(keySpoken({ key: "C", shift: true }, "Ctrl")).toBe("Shift C");
    expect(keySpoken({ key: "↑" }, "Ctrl")).toBe("Up arrow");
    expect(keySpoken({ key: "?" }, "Ctrl")).toBe("Question mark");
  });
});

describe("what the sheet lists", () => {
  it("always ends with the keys that work everywhere: /, Ctrl+K and ?", () => {
    for (const p of ["/", "/library", "/settings", "/image", "/cinema"]) expect(shortcutGroups(p).at(-1)).toBe(GLOBAL_SHORTCUTS);
    expect(GLOBAL_SHORTCUTS.items.flatMap((s) => s.keys.map((k) => keyLabel(k, "Ctrl")))).toEqual(["/", "Ctrl+K", "?"]);
  });

  it("puts the page's keys first, by route", () => {
    expect(ids(routeShortcuts("/library"))).toEqual(["library", "viewer"]);
    expect(ids(routeShortcuts("/"))).toEqual(["viewer"]);
    expect(ids(routeShortcuts("/image"))).toEqual(["viewer"]);
    expect(ids(routeShortcuts("/video"))).toEqual(["viewer"]);
    for (const p of ["/settings", "/settings/models", "/chat", "/canvas", "/studios", "/live-edit", "/layers", "/layers/x"]) expect(routeShortcuts(p), p).toEqual([]);
  });

  it("lists the prompt box's keys only where the composer is on the page, and a tool's Run where it has one", () => {
    // No page lists the prompt box by its route: /virality and the audio tools have none.
    for (const p of ["/", "/image", "/virality", "/kinetic", "/audio/split", "/apps/app-fix-faces"]) expect(ids(shortcutGroups(p)), p).not.toContain("composer");
    expect(ids(shortcutGroups("/image", [COMPOSER_SHORTCUTS]))).toEqual(["composer", "viewer", "everywhere"]);
    // Several Run shortcuts mounted at once: listed once.
    expect(ids(shortcutGroups("/audio/split", [RUN_SHORTCUTS, RUN_SHORTCUTS]))).toEqual(["tool", "viewer", "everywhere"]);
    expect(RUN_SHORTCUTS.items.map((s) => s.keys.map((x) => keyLabel(x, "Ctrl")).join())).toEqual(["Ctrl+Enter"]);
    const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
    expect(read("src/components/studio/composer.tsx")).toContain("useShortcuts(COMPOSER_SHORTCUTS)");
    expect(read("src/components/run-shortcut.tsx")).toContain("useShortcuts(RUN_SHORTCUTS)");
  });

  it("lets a page's own group replace the route's one with the same id, and add new ones", () => {
    const mine: ShortcutGroup = { id: "viewer", title: "Viewer", items: [{ keys: [{ key: "Q" }], what: "Quit" }] };
    const extra: ShortcutGroup = { id: "editor", title: "Editor", items: [{ keys: [{ key: "B" }], what: "Brush" }] };
    const groups = shortcutGroups("/library", [mine, extra]);
    expect(ids(groups)).toEqual(["library", "viewer", "editor", "everywhere"]);
    expect(groups[1]).toBe(mine);
    // A group with nothing in it is left out.
    expect(ids(shortcutGroups("/settings", [{ id: "x", title: "X", items: [] }]))).toEqual(["everywhere"]);
  });

  it("names each key once per group, in plain words", () => {
    for (const p of ["/", "/library"])
      for (const g of shortcutGroups(p)) {
        const whats = g.items.map((s) => s.what);
        expect(new Set(whats).size, g.id).toBe(whats.length);
        for (const w of whats) expect(w, w).toMatch(/^[A-Z][^.!]*$/);
      }
  });

  it("lists the editors' own keys first: Canvas, Layers and the Kinetic editor, each while it is open", () => {
    // Layers keeps its own keys: the result viewer's do nothing there.
    expect(ids(routeShortcuts("/layers/x"))).not.toContain("viewer");
    expect(ids(shortcutGroups("/canvas/x", [CANVAS_SHORTCUTS]))).toEqual(["canvas", "everywhere"]);
    expect(ids(shortcutGroups("/layers/x", [LAYERS_SHORTCUTS]))).toEqual(["layers", "everywhere"]);
    expect(ids(shortcutGroups("/kinetic", [RUN_SHORTCUTS, EDITOR_UNDO]))).toEqual(["editor-undo", "tool", "viewer", "everywhere"]);
    const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
    expect(read("src/components/canvas/canvas-editor.tsx")).toContain("useShortcuts(isMobile ? undefined : CANVAS_SHORTCUTS)");
    expect(read("src/components/layers/layers-editor.tsx")).toContain("useShortcuts(isMobile ? undefined : LAYERS_SHORTCUTS)");
    expect(read("src/components/kinetic/use-editor.ts")).toContain("useShortcuts(EDITOR_UNDO)");
  });

  it("names every Canvas tool letter, and Shift+T for the table", () => {
    const toolbar = fs.readFileSync(path.join(__dirname, "../src/components/canvas/toolbar.tsx"), "utf8");
    const letters = [...(toolbar.match(/TOOL_KEYS[^=]*=\s*\{([^}]*)\}/)?.[1] ?? "").matchAll(/(\w):/g)].map((m) => m[1].toUpperCase());
    expect(letters.length).toBeGreaterThan(5);
    const plain = CANVAS_SHORTCUTS.items.flatMap((s) => s.keys.filter((x) => !x.mod && !x.shift).map((x) => x.key));
    for (const l of letters) expect(plain, l).toContain(l);
    expect(CANVAS_SHORTCUTS.items.some((s) => s.keys.some((x) => x.key === "T" && x.shift && !x.mod))).toBe(true);
    for (const g of [CANVAS_SHORTCUTS, LAYERS_SHORTCUTS, EDITOR_UNDO, RESULTS_SHORTCUTS]) {
      const whats = g.items.map((s) => s.what);
      expect(new Set(whats).size, g.id).toBe(whats.length);
      for (const w of whats) expect(w, w).toMatch(/^[A-Z][^.!]*$/);
    }
  });

  it("lists the viewer's A (all actions), and a studio feed's arrows while it shows results", () => {
    const viewer = routeShortcuts("/library").find((g) => g.id === "viewer");
    expect(viewer?.items.some((s) => s.keys.some((x) => x.key === "A" && !x.mod))).toBe(true);
    expect(ids(shortcutGroups("/image", [COMPOSER_SHORTCUTS, RESULTS_SHORTCUTS]))).toEqual(["composer", "results", "viewer", "everywhere"]);
  });

  it("registers a page's group while it is mounted and takes it away after", () => {
    const g: ShortcutGroup = { id: "t", title: "T", items: [{ keys: [{ key: "T" }], what: "Test" }] };
    const off = addShortcuts(g);
    expect(typeof off).toBe("function");
    off();
  });

  it("keeps the shortcuts sheet out of every page's first load", () => {
    const ctx = fs.readFileSync(path.join(__dirname, "../src/components/nav/search-context.tsx"), "utf8");
    expect(ctx).toMatch(/dynamic\(\(\) => import\("\.\/shortcuts-sheet"\)/);
  });
});
