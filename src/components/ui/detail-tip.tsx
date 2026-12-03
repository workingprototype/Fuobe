"use client";

import { Info } from "lucide-react";
import { useRef, useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * A small info icon beside plain words that holds the technical detail (which model or tool does it): shown on hover,
 * on keyboard focus and on tap. A screen reader reads the detail as the icon's name.
 */
export function DetailTip({ tip, className }: { tip?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  // The trigger closes the tip on pointer down; a tap then toggles from what it was before.
  const wasOpen = useRef(false);
  if (!tip) return null;
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        // A dialog that focuses the icon as it opens (not by keyboard) leaves the tip closed.
        const b = ref.current;
        if (next && b && document.activeElement === b && !b.matches(":focus-visible") && !b.matches(":hover")) return;
        setOpen(next);
      }}
    >
      <TooltipTrigger asChild>
        <button
          ref={ref}
          type="button"
          aria-label={tip}
          onPointerDown={() => {
            wasOpen.current = open;
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            // A key press (no pointer, detail 0) toggles from now.
            setOpen(e.detail === 0 ? !open : !wasOpen.current);
          }}
          className={cn(
            "relative inline-grid size-4 shrink-0 cursor-help place-items-center rounded-full align-[-3px] text-muted-foreground outline-none after:absolute after:-inset-1.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 pointer-coarse:after:-inset-3.5",
            className,
          )}
        >
          <Info aria-hidden className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  );
}
