"use client";

import { Maximize2 } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Viewer } from "@/components/studio/viewer";
import { outputIndex } from "@/lib/output-index";
import type { Generation, OutputFile } from "@/lib/catalog/types";
import { cn } from "@/lib/utils";

/**
 * A tool's result in the shared viewer (zoom, Copy image, compare, its keys). `open(g, output)` shows that output (the
 * first with none); `viewer` is the dialog to render while it is open, once `g` is there. It follows `g` as its query updates.
 */
export function useOpenInViewer(g: Generation | undefined) {
  const [at, setAt] = useState<number | null>(null);
  const open = useCallback((g?: Pick<Generation, "outputs">, o?: OutputFile) => setAt(g ? outputIndex(g, o) : 0), []);
  const viewer = g && at !== null ? <Viewer generation={g} index={Math.min(at, Math.max(0, g.outputs.length - 1))} onIndex={setAt} onClose={() => setAt(null)} /> : null;
  return { open, viewer };
}

/** The Open button beside a result's Download. `compact`: the label only from sm up (an icon with its name below). */
export function OpenButton({ onClick, compact, disabled, className, size = "sm" }: { onClick: () => void; compact?: boolean; disabled?: boolean; className?: string; size?: "sm" | "default" }) {
  return (
    <Button variant="outline" size={size} className={cn("rounded-full pointer-coarse:h-11", className)} onClick={onClick} disabled={disabled} data-open-result>
      <Maximize2 className="size-3.5" />
      <span className={cn(compact && "max-sm:sr-only")}>Open</span>
    </Button>
  );
}
