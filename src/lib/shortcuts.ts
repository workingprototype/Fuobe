/**
 * The keyboard shortcuts sheet's content ("?" opens it): the keys that work everywhere, and the keys of the page that
 * is open. Pages with keys of their own are listed here by route; a page can also add a group while it is mounted
 * (components/nav/shortcuts-sheet.tsx, useShortcuts). Pure, so the lists and the key labels are testable.
 */
import { activeEntry } from "./nav-model";

/** One key, with the modifiers held for it. `mod` is Ctrl on a PC and ⌘ on a Mac. */
export interface KeySpec {
  key: string;
  mod?: boolean;
  shift?: boolean;
}

/** A shortcut: any of its keys does `what`. */
export interface Shortcut {
  keys: KeySpec[];
  what: string;
}

export interface ShortcutGroup {
  id: string;
  title: string;
  items: Shortcut[];
}

const k = (key: string, opts: Omit<KeySpec, "key"> = {}): KeySpec => ({ key, ...opts });

export const GLOBAL_SHORTCUTS: ShortcutGroup = {
  id: "everywhere",
  title: "Everywhere",
  items: [
    { keys: [k("/")], what: "Search Fuobe" },
    { keys: [k("K", { mod: true })], what: "Open or close search" },
    { keys: [k("?")], what: "Show these shortcuts" },
  ],
};

/** The studio composer's keys: it lists them while it is mounted (components/studio/composer.tsx). */
export const COMPOSER_SHORTCUTS: ShortcutGroup = {
  id: "composer",
  title: "Prompt box",
  items: [
    { keys: [k("Enter")], what: "Run" },
    { keys: [k("Enter", { shift: true })], what: "New line" },
    { keys: [k("Enter", { mod: true })], what: "Run from anywhere in the composer" },
    { keys: [k("↑")], what: "Bring back your last prompt (empty box)" },
  ],
};

const VIEWER: ShortcutGroup = {
  id: "viewer",
  title: "Viewer (an open result)",
  items: [
    { keys: [k("←"), k("→")], what: "Previous or next result" },
    { keys: [k("Esc")], what: "Close" },
    { keys: [k("F")], what: "Favorite" },
    { keys: [k("P")], what: "Pin to top" },
    { keys: [k("C")], what: "Compare with original" },
    { keys: [k("C", { shift: true })], what: "Copy picture" },
    { keys: [k("D")], what: "Download" },
    { keys: [k("R")], what: "Reuse settings" },
    { keys: [k("V")], what: "Run again" },
    { keys: [k("Z")], what: "Zoom in or out" },
    { keys: [k("A")], what: "All actions" },
    { keys: [k(","), k(".")], what: "One frame back or forward" },
    { keys: [k("<"), k(">")], what: "Slower or faster" },
  ],
};

const LIBRARY: ShortcutGroup = {
  id: "library",
  title: "Library",
  items: [
    { keys: [k("←"), k("→"), k("↑"), k("↓")], what: "Move between creations" },
    { keys: [k("Enter")], what: "Open" },
    { keys: [k("X")], what: "Select" },
    { keys: [k("A", { mod: true })], what: "Select all" },
    { keys: [k("Esc")], what: "Clear the selection" },
  ],
};

/** A studio's feed of results: it lists its arrows while it shows results (components/studio/feed.tsx). */
export const RESULTS_SHORTCUTS: ShortcutGroup = {
  id: "results",
  title: "Results",
  items: [
    { keys: [k("←"), k("→"), k("↑"), k("↓")], what: "Move between results" },
    { keys: [k("Enter")], what: "Open" },
  ],
};

/** A Canvas board's keys: it lists them while it is open on a keyboard (components/canvas/canvas-editor.tsx). */
export const CANVAS_SHORTCUTS: ShortcutGroup = {
  id: "canvas",
  title: "Canvas",
  items: [
    { keys: [k("Enter", { mod: true })], what: "Run the selection, or everything" },
    { keys: [k("Enter", { mod: true, shift: true })], what: "Run the selection again from the start" },
    { keys: [k("D", { mod: true })], what: "Duplicate" },
    { keys: [k("G", { mod: true })], what: "Group" },
    { keys: [k("G", { mod: true, shift: true })], what: "Ungroup" },
    { keys: [k("Z", { mod: true })], what: "Undo" },
    { keys: [k("Z", { mod: true, shift: true })], what: "Redo" },
    { keys: [k("V")], what: "Select" },
    { keys: [k("H")], what: "Pan" },
    { keys: [k("D")], what: "Draw" },
    { keys: [k("E")], what: "Eraser" },
    { keys: [k("N")], what: "Sticky note" },
    { keys: [k("T", { shift: true })], what: "Table" },
    { keys: [k("R")], what: "Shapes (again for the next shape)" },
    { keys: [k("T")], what: "Text" },
    { keys: [k("C")], what: "Comment" },
    { keys: [k("Enter")], what: "Place the chosen note, shape, text or comment in the middle" },
    { keys: [k("Esc")], what: "Back to Select" },
  ],
};

/** The Layers editor's keys: it lists them while it is open on a keyboard (components/layers/layers-editor.tsx). */
export const LAYERS_SHORTCUTS: ShortcutGroup = {
  id: "layers",
  title: "Layers",
  items: [
    { keys: [k("Z", { mod: true })], what: "Undo" },
    { keys: [k("Z", { mod: true, shift: true })], what: "Redo" },
    { keys: [k("D", { mod: true })], what: "Duplicate the layer" },
    { keys: [k("Delete"), k("Backspace")], what: "Delete the layer" },
    { keys: [k("←"), k("→"), k("↑"), k("↓")], what: "Nudge the layer (with Shift: 10 px)" },
    { keys: [k("V")], what: "Select and move" },
    { keys: [k("H")], what: "Pan" },
    { keys: [k("Space")], what: "Pan while held" },
    { keys: [k("B")], what: "Brush" },
    { keys: [k("E")], what: "Eraser" },
    { keys: [k("+"), k("-")], what: "Zoom in or out" },
    { keys: [k("0")], what: "Fit to screen" },
    { keys: [k("Esc")], what: "Unselect, or put the brush down" },
  ],
};

/** An editor's undo and redo (the Kinetic editor lists them while it is open: components/kinetic/use-editor.ts). */
export const EDITOR_UNDO: ShortcutGroup = {
  id: "editor-undo",
  title: "Editor",
  items: [
    { keys: [k("Z", { mod: true })], what: "Undo" },
    { keys: [k("Z", { mod: true, shift: true })], what: "Redo" },
  ],
};

/** A tool's Run key (useRunShortcut): it lists it while the tool is mounted. */
export const RUN_SHORTCUTS: ShortcutGroup = {
  id: "tool",
  title: "This tool",
  items: [{ keys: [k("Enter", { mod: true })], what: "Run" }],
};

/** Pages with keys of their own that are not the studio's: their prompt box and results are their own. */
const OWN_KEYS = new Set(["chat", "canvas", "layers", "live-edit"]);

/** Home, and the create pages and studios with a feed of results that opens in the viewer. */
function hasFeed(pathname: string): boolean {
  if (pathname === "/") return true;
  const e = activeEntry(pathname, new URLSearchParams());
  return !!e && (e.kind === "create" || e.kind === "studio") && !OWN_KEYS.has(e.id) && !OWN_KEYS.has(e.parent ?? "");
}

const isLibrary = (pathname: string) => pathname === "/library" || pathname.startsWith("/library/");

/** The page's own groups by route, before any a page adds while mounted (the composer and a tool's Run add theirs). */
export function routeShortcuts(pathname: string): ShortcutGroup[] {
  if (isLibrary(pathname)) return [LIBRARY, VIEWER];
  if (hasFeed(pathname)) return [VIEWER];
  return [];
}

/**
 * The order of the page's groups: an editor's own keys first, then where you type, then the page's results, then the
 * viewer; others after, as added.
 */
const RANK: Record<string, number> = { canvas: 0, layers: 0, "editor-undo": 0, composer: 1, tool: 2, library: 3, results: 3, viewer: 4 };
const rank = (g: ShortcutGroup) => RANK[g.id] ?? 5;

/**
 * What the sheet lists on `pathname`: the page's groups first (a group a page added replaces the route's group with the
 * same id, and is listed once however many times it was added), then the keys that work everywhere.
 */
export function shortcutGroups(pathname: string, added: readonly ShortcutGroup[] = []): ShortcutGroup[] {
  const byId = new Map<string, ShortcutGroup>();
  for (const g of routeShortcuts(pathname)) byId.set(g.id, g);
  for (const g of added) byId.set(g.id, g);
  const page = [...byId.values()].filter((g) => g.items.length);
  return [...page.map((g, i) => ({ g, i })).sort((a, b) => rank(a.g) - rank(b.g) || a.i - b.i).map(({ g }) => g), GLOBAL_SHORTCUTS];
}

/** A key as this keyboard writes it: "Ctrl+Shift+Enter" on a PC, "⇧⌘Enter" on a Mac, "Shift+C" and "⇧C" without mod. */
export function keyLabel(spec: KeySpec, mod: "⌘" | "Ctrl"): string {
  if (mod === "⌘") return `${spec.shift ? "⇧" : ""}${spec.mod ? "⌘" : ""}${spec.key}`;
  return `${spec.mod ? "Ctrl+" : ""}${spec.shift ? "Shift+" : ""}${spec.key}`;
}

/** The words a screen reader says for a key: "Control Shift Enter", "Command K". */
export function keySpoken(spec: KeySpec, mod: "⌘" | "Ctrl"): string {
  const names: Record<string, string> = { "↑": "Up arrow", "↓": "Down arrow", "←": "Left arrow", "→": "Right arrow", Esc: "Escape", ",": "Comma", ".": "Period", "<": "Less than", ">": "Greater than", "/": "Slash", "?": "Question mark", "+": "Plus", "-": "Minus" };
  return [spec.mod ? (mod === "⌘" ? "Command" : "Control") : "", spec.shift ? "Shift" : "", names[spec.key] ?? spec.key].filter(Boolean).join(" ");
}
