/**
 * Where an opened result sits in the list it browses with in the viewer, and its neighbours. `lists`: the lists it may
 * belong to (a timeline's pictures, then its clips), the first holding it wins; null when none does (it opens alone).
 */
export function browseAt(lists: readonly (readonly string[])[], id: string): { list: readonly string[]; at: number; prev: string | null; next: string | null } | null {
  for (const list of lists) {
    const i = list.indexOf(id);
    if (i >= 0) return { list, at: i, prev: i > 0 ? list[i - 1] : null, next: i < list.length - 1 ? list[i + 1] : null };
  }
  return null;
}

/** The viewer's "3 / 12", only when there is more than one to browse. */
export const browsePosition = (b: { list: readonly string[]; at: number } | null): { at: number; of: number } | undefined => (b && b.list.length > 1 ? { at: b.at + 1, of: b.list.length } : undefined);
