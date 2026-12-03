"use client";

import { useEffect, useRef } from "react";
import { draftStep, readComposerDraft, saveComposerDraft, type ComposerDraft } from "@/lib/chat/composer-draft";

/**
 * A message box's draft kept in this tab under `scope` (src/lib/chat/composer-draft.ts; no scope keeps nothing). When
 * the box opens, and when it moves to another scope (another chat), `restore` gets what was kept there. `given`: the
 * box opened with words of its own (a link's or a picked skill's), which stay instead of the kept ones.
 */
export function useComposerDraft(scope: string | undefined, draft: ComposerDraft, restore: (d: ComposerDraft) => void, given = false) {
  const shown = useRef<string | undefined>(undefined);
  const files = draft.files.map((f) => `${f.kind}:${f.url}`).join("\n");
  useEffect(() => {
    const step = draftStep(shown.current, scope, given, readComposerDraft);
    shown.current = step.shown;
    if (step.restore) restore(step.restore);
    if (step.save && scope) saveComposerDraft(scope, draft);
    // Only a new scope or a change to the draft (`files` stands for draft.files) runs this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, draft.text, files]);
}
