"use client";

import { SWAP_STAGES, type SwapStage } from "@/lib/catalog/swap-studio";

/** A stage named in a note: one tap opens it. */
export function StageLink({ to, goStage }: { to: SwapStage; goStage: (stage: SwapStage) => void }) {
  return (
    <button
      type="button"
      onClick={() => goStage(to)}
      className="rounded-sm font-medium text-brand-text underline underline-offset-2 outline-none hover:decoration-2 focus-visible:ring-2 focus-visible:ring-ring"
    >
      {SWAP_STAGES.find((s) => s.id === to)?.label}
    </button>
  );
}
