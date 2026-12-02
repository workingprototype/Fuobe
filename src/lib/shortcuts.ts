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

const COMPOSER: ShortcutGroup = {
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

/** Pages whose prompt box is the studio composer: Home, and the create pages and studios except those with their own. */
const OWN_COMPOSER = new Set(["chat", "canvas", "live-edit"]);

function hasComposer(pathname: string): boolean {
  if (pathname === "/") return true;
  const e = activeEntry(pathname, new URLSearchParams());
  return !!e && (e.kind === "create" || e.kind === "studio" || e.kind === "tool") && !OWN_COMPOSER.has(e.id) && !OWN_COMPOSER.has(e.parent ?? "");
}

const isLibrary = (pathname: string) => pathname === "/library" || pathname.startsWith("/library/");

/** The page's own groups by route, before any a page adds while mounted. */
export function routeShortcuts(pathname: string): ShortcutGroup[] {
  if (isLibrary(pathname)) return [LIBRARY, VIEWER];
  if (hasComposer(pathname)) return [COMPOSER, VIEWER];
  return [];
}

/**
 * What the sheet lists on `pathname`: the page's groups first (a group a page added replaces the route's group with the
 * same id), then the keys that work everywhere.
 */
export function shortcutGroups(pathname: string, added: readonly ShortcutGroup[] = []): ShortcutGroup[] {
  const ids = new Set(added.map((g) => g.id));
  const page = [...routeShortcuts(pathname).filter((g) => !ids.has(g.id)), ...added].filter((g) => g.items.length);
  return [...page, GLOBAL_SHORTCUTS];
}

/** A key as this keyboard writes it: "Ctrl+Shift+Enter" on a PC, "⇧⌘Enter" on a Mac, "Shift+C" and "⇧C" without mod. */
export function keyLabel(spec: KeySpec, mod: "⌘" | "Ctrl"): string {
  if (mod === "⌘") return `${spec.shift ? "⇧" : ""}${spec.mod ? "⌘" : ""}${spec.key}`;
  return `${spec.mod ? "Ctrl+" : ""}${spec.shift ? "Shift+" : ""}${spec.key}`;
}

/** The words a screen reader says for a key: "Control Shift Enter", "Command K". */
export function keySpoken(spec: KeySpec, mod: "⌘" | "Ctrl"): string {
  const names: Record<string, string> = { "↑": "Up arrow", "↓": "Down arrow", "←": "Left arrow", "→": "Right arrow", Esc: "Escape", ",": "Comma", ".": "Period", "<": "Less than", ">": "Greater than", "/": "Slash", "?": "Question mark" };
  return [spec.mod ? (mod === "⌘" ? "Command" : "Control") : "", spec.shift ? "Shift" : "", names[spec.key] ?? spec.key].filter(Boolean).join(" ");
}
