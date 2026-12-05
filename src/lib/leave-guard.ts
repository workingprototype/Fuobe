/** How a dialog or sheet holding a form is asked to close: a tap outside it, or Esc, its X or Cancel. */
export type LeaveHow = "outside" | "close";

/**
 * What a form's dialog does when asked to close. Unchanged, it closes as always; changed, a tap outside keeps it open
 * and Esc, X or Cancel ask "Leave without saving?" first.
 */
export function leaveStep(changed: boolean, how: LeaveHow): "close" | "stay" | "ask" {
  if (!changed) return "close";
  return how === "outside" ? "stay" : "ask";
}

/** Whether any field differs from where the form started (a field left out counts as empty: undefined and null match). */
export function fieldsChanged<T extends object>(now: T, start: T): boolean {
  const a = now as Record<string, unknown>;
  const b = start as Record<string, unknown>;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].some((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
}
