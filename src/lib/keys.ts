import { useSyncExternalStore } from "react";

/** Apple keyboards say ⌘ where everyone else says Ctrl. */
export function isApplePlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platform);
}

/** The modifier key's name for this browser: "⌘" on Apple devices, "Ctrl" elsewhere (and on the server). */
export function modKey(): "⌘" | "Ctrl" {
  return typeof navigator !== "undefined" && isApplePlatform(navigator.platform) ? "⌘" : "Ctrl";
}

/**
 * A shortcut as this keyboard writes it: "⌘D" / "⇧⌘Z" on Apple devices, "Ctrl+D" / "Ctrl+Shift+Z"
 * elsewhere. `mod` defaults to this browser's (modKey).
 */
export function keyCombo(key: string, opts: { shift?: boolean; mod?: "⌘" | "Ctrl" } = {}): string {
  const mod = opts.mod ?? modKey();
  if (mod === "⌘") return `${opts.shift ? "⇧" : ""}⌘${key}`;
  return `Ctrl+${opts.shift ? "Shift+" : ""}${key}`;
}

const noop = () => () => {};

/**
 * The modifier key's name, after hydration: the server and the first client render say "Ctrl", so a
 * keycap never makes the HTML and the first render disagree.
 */
export function useModKey(): "⌘" | "Ctrl" {
  return useSyncExternalStore(noop, modKey, () => "Ctrl");
}

/** Ctrl+Enter (⌘Enter on Apple keyboards): a tool's Run, from anywhere on its page, a text field included. */
export function isRunShortcut(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing" | "repeat">): boolean {
  return e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.isComposing && !e.repeat;
}

/** Where the Run shortcut stays quiet: a part of the page that keeps its keys (data-hotkeys-off), or a dialog or menu open over the tool. */
export const RUN_SHORTCUT_OFF = '[data-hotkeys-off],[role="dialog"],[role="alertdialog"],[role="menu"]';
