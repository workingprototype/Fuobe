/**
 * A cleared list put back with Undo: the items that were there, in their order, ahead of any added since, up to `max`.
 * Items still uploading when it was cleared are left out (their upload no longer lands in the list).
 */
export function clearedBack<T extends { id?: string; uploading?: boolean }>(before: readonly T[], now: readonly T[], max: number): T[] {
  const back = before.filter((x) => !x.uploading);
  const ids = new Set(back.map((x) => x.id).filter((id): id is string => !!id));
  return [...back, ...now.filter((x) => !x.id || !ids.has(x.id))].slice(0, Math.max(0, max));
}
