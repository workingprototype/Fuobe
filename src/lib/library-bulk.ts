/** What the Library's selection bar offers for the results selected: Retry for failed runs, Compare for two pictures. */
import type { Generation } from "./catalog/types";

/** A failed or canceled run that can be sent again as it was (its card's own Retry). */
export function retryable(g: Pick<Generation, "status" | "deletedAt" | "movedTo" | "moving" | "feature">): boolean {
  return (g.status === "failed" || g.status === "canceled") && !g.deletedAt && !g.movedTo && !g.moving && g.feature !== "upload";
}

/** Two finished pictures, older first (the slider's Before), or null when the selection isn't exactly that. */
export function compareSides<T extends Pick<Generation, "status" | "outputs" | "createdAt">>(gs: T[]): [T, T] | null {
  if (gs.length !== 2) return null;
  if (!gs.every((g) => g.status === "succeeded" && g.outputs[0]?.kind === "image")) return null;
  const [a, b] = gs;
  return a.createdAt <= b.createdAt ? [a, b] : [b, a];
}

/** Send runs again one at a time; stop at the first one refused. How many went, and the refusal if one stopped it. */
export async function retryInTurn<T>(runs: T[], send: (g: T) => Promise<unknown>): Promise<{ sent: number; error?: unknown }> {
  let sent = 0;
  for (const g of runs) {
    try {
      await send(g);
      sent++;
    } catch (error) {
      return { sent, error };
    }
  }
  return { sent };
}
