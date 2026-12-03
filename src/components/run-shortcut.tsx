"use client";

import { useEffect, useRef } from "react";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { useShortcuts } from "@/components/nav/shortcut-registry";
import { isRunShortcut, RUN_SHORTCUT_OFF, useModKey } from "@/lib/keys";
import { RUN_SHORTCUTS } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

/**
 * Ctrl+Enter / ⌘Enter presses a tool's Run while `enabled` (its Run button can be pressed). It works in a text field
 * too (plain Enter stays a new line there), but not inside a dialog or menu over the tool, nor where keys are kept
 * (data-hotkeys-off).
 */
export function useRunShortcut(onRun: () => void, enabled: boolean) {
  // Listed in the keyboard shortcuts while the tool is mounted.
  useShortcuts(RUN_SHORTCUTS);
  const run = useRef(onRun);
  useEffect(() => {
    run.current = onRun;
  });
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isRunShortcut(e)) return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest(RUN_SHORTCUT_OFF)) return;
      e.preventDefault();
      run.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}

/** The shortcut's hint under a Run button: for a keyboard and mouse only (hidden on touch). */
export function RunShortcutHint({ className }: { className?: string }) {
  const mod = useModKey();
  return (
    <p className={cn("flex items-center justify-center gap-1.5 text-[12px] text-muted-foreground pointer-coarse:hidden", className)}>
      <KbdGroup>
        <Kbd>{mod}</Kbd>
        <Kbd>Enter</Kbd>
      </KbdGroup>
      to run
    </p>
  );
}

/** The shortcut and its hint together, for a Run button that shows only in some states: it works while this is mounted. */
export function RunShortcut({ onRun, enabled, className }: { onRun: () => void; enabled: boolean; className?: string }) {
  useRunShortcut(onRun, enabled);
  return <RunShortcutHint className={className} />;
}
