/**
 * The search palette's own keys (src/components/nav/search-palette.tsx), pure so they're testable: Esc clears what was
 * typed before it closes, Backspace in an empty field leaves an area's scope, and Ctrl+Enter (⌘Enter on a Mac) opens
 * the chosen page in a new tab.
 */

export type PaletteKey = "clear" | "unscope" | "new-tab" | null;

export function paletteKey(
  e: { key: string; ctrlKey: boolean; metaKey: boolean; isComposing?: boolean },
  s: { q: string; scope: boolean },
): PaletteKey {
  // An input method putting a word together keeps its keys.
  if (e.isComposing) return null;
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === "Enter") return mod ? "new-tab" : null;
  if (mod) return null;
  if (e.key === "Escape") return s.q ? "clear" : null;
  if (e.key === "Backspace") return !s.q && s.scope ? "unscope" : null;
  return null;
}
