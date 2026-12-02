"use client";

import { History } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { ResponsivePanel } from "./responsive-panel";

/**
 * The prompts run in this studio, newest first: one tap puts a prompt back in the box. A popover above the composer, a
 * sheet on phones. Shown once there is a prompt to bring back.
 */
export function RecentPrompts({ prompts, onPick, onClear, className }: { prompts: readonly string[]; onPick: (prompt: string) => void; onClear: () => void; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!prompts.length) return null;
  return (
    <ResponsivePanel
      open={open}
      onOpenChange={setOpen}
      title="Recent prompts"
      tooltip="Recent prompts · ↑ in an empty prompt"
      className="w-[min(92vw,420px)] p-1.5"
      focusSelf
      trigger={
        <button
          type="button"
          aria-label="Recent prompts"
          className={cn(
            // A 44 px reach on touch screens, the chip itself staying the toolbar's size.
            "relative grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-secondary-foreground transition-colors outline-none before:absolute before:-inset-1.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 [@media(pointer:fine)]:before:hidden",
            className,
          )}
        >
          <History className="size-3.5" />
        </button>
      }
    >
      <ul className="flex flex-col" aria-label="Recent prompts">
        {prompts.map((p) => (
          <li key={p}>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onPick(p);
              }}
              title={p}
              className="block w-full rounded-lg px-2.5 py-2 text-left text-[13px] leading-snug outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 [@media(pointer:coarse)]:min-h-11"
            >
              <span className="line-clamp-2 break-words">{p}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-1 flex justify-end border-t px-1 pt-1.5">
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onClear();
          }}
          className="inline-flex min-h-7 items-center rounded-md px-1.5 text-[12px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 [@media(pointer:coarse)]:min-h-11"
        >
          Clear recent prompts
        </button>
      </div>
    </ResponsivePanel>
  );
}
