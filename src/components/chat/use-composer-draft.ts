"use client";

import { useEffect, useRef } from "react";
import { readComposerDraft, saveComposerDraft, type ComposerDraft } from "@/lib/chat/composer-draft";

const NONE: ComposerDraft = { text: "", files: [] };

/**
 * A message box's draft kept in this tab under `scope` (src/lib/chat/composer-draft.ts; no scope keeps nothing). When
 * the box opens, and when it moves to another scope (another chat), `restore` gets what was kept there. `given`: the
 * box opened with words of its own (a link's or a picked skill's), which stay instead of the kept ones.
 */
export function useComposerDraft(scope: string | undefined, draft: ComposerDraft, restore: (d: ComposerDraft) => void, given = false) {
  const shown = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!scope || shown.current === scope) return;
    const first = shown.current === undefined;
    shown.current = scope;
    if (first && given) return;
    const kept = readComposerDraft(scope);
    if (kept || !first) restore(kept ?? NONE);
    // Only a new scope brings a draft back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  const files = draft.files.map((f) => `${f.kind}:${f.url}`).join("\n");
  useEffect(() => {
    if (scope && shown.current === scope) saveComposerDraft(scope, draft);
    // `files` stands for draft.files.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, draft.text, files]);
}
