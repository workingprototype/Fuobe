"use client";

import { useRunningGenerations } from "@/lib/api";
import { runningJobs } from "@/lib/job-watch";
import { cn } from "@/lib/utils";

/** How many runs are going (jobs, as the tab title counts them): 0 until the list has loaded. */
export function useRunningJobCount(): number {
  return runningJobs(useRunningGenerations().data ?? []);
}

/** For the item's accessible name: ", 2 running". */
export function runningWords(count: number): string {
  return count > 0 ? `, ${count} running` : "";
}

/**
 * A small dot on the Library item while runs are going, in the item's own padding (absolute: the bar never moves), and
 * its words for screen readers. Nothing while idle.
 */
export function RunningMark({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <>
      <span aria-hidden data-running={count} className={cn("pointer-events-none absolute size-1.5 rounded-full bg-primary motion-safe:animate-pulse", className)} />
      <span className="sr-only">{runningWords(count)}</span>
    </>
  );
}
