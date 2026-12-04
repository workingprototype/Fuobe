"use client";

import { useEffect, useRef } from "react";
import { useStorageClaimed } from "@/components/storage-claim";
import { draftStep, readComposerDraft, saveComposerDraft, type ComposerDraft } from "@/lib/chat/composer-draft";

/**
 * A message box's draft kept in this tab under `scope` (src/lib/chat/composer-draft.ts; no scope keeps nothing). When
 * the box opens, and when it moves to another scope (another chat), `restore` gets what was kept there. `given`: the
 * box opened with words of its own (a link's or a picked skill's), which stay instead of the kept ones.
 */
export function useComposerDraft(scope: string | undefined, draft: ComposerDraft, restore: (d: ComposerDraft) => void, given = false) {
  const shown = useRef<string | undefined>(undefined);
  // Nothing comes back or is kept until the page knows who is here (what was kept may be someone else's).
  const claimed = useStorageClaimed();
  const where = claimed ? scope : undefined;
  const files = draft.files.map((f) => `${f.kind}:${f.url}`).join("\n");
  useEffect(() => {
    const step = draftStep(shown.current, where, given, readComposerDraft);
    shown.current = step.shown;
    if (step.restore) restore(step.restore);
    if (step.save && where) saveComposerDraft(where, draft);
    // Only a new scope or a change to the draft (`files` stands for draft.files) runs this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [where, draft.text, files]);
}
