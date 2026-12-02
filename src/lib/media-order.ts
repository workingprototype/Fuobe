/** A library list with the newest first (by when it was added), the order kept for equal times. Pure. */
export function newestFirst<T extends { createdAt: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => b.createdAt - a.createdAt);
}
