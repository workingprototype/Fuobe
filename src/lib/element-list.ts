import type { ElementKind, StudioElement } from "@/lib/catalog/elements";

/** What stops an element from being saved yet, in the words shown beside Save; null when it can be saved. */
export function elementBlocker(f: { name: string; refs: number; description: string; uploading: boolean }): string | null {
  if (!f.name.trim()) return "Add a name";
  if (f.uploading) return "Waiting for uploads";
  if (!f.refs && !f.description.trim()) return "Add a photo or a short description";
  return null;
}

export type ElementTab = ElementKind | "all";

/** Search the list from this many elements on. */
export const ELEMENT_SEARCH_FROM = 9;

const matches = (e: Pick<StudioElement, "name" | "handle" | "description">, q: string) =>
  [e.name, e.handle, `@${e.handle}`, e.description ?? ""].some((s) => s.toLowerCase().includes(q));

/**
 * The elements a kind chip and a search show, and how many each chip holds (counted after the search, so a chip says
 * what picking it would show).
 */
export function elementsView<T extends Pick<StudioElement, "kind" | "name" | "handle" | "description">>(list: readonly T[], o: { kind: ElementTab; q?: string }): { shown: T[]; counts: Record<ElementTab, number> } {
  const q = (o.q ?? "").trim().toLowerCase();
  const found = q ? list.filter((e) => matches(e, q)) : [...list];
  const counts = { all: found.length } as Record<ElementTab, number>;
  for (const e of found) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
  return { shown: o.kind === "all" ? found : found.filter((e) => e.kind === o.kind), counts };
}

/** The ?kind= of the address, when it names a kind. */
export function tabFromParam(v: string | null, kinds: readonly ElementKind[]): ElementTab {
  return v && (kinds as readonly string[]).includes(v) ? (v as ElementKind) : "all";
}
