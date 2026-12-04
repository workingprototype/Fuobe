/** Click to Ad's voiceover script while its settings change, and the per-product draft kept for this tab. */

/** A setting changed (presenter, style, instructions): a script the person edited stays; a written one is written again. */
export function scriptAfterChange(script: string | null, edited: boolean): string | null {
  return edited ? script : null;
}

export interface ScriptDraft {
  instructions: string;
  script: string | null;
  edited: boolean;
}

export const scriptDraftKey = (productId: string) => `fuobe:kept:c2a-script:${productId}`;

const MAX = 20_000;

/** A stored draft, or null for anything that isn't one (missing, junk, the wrong shape). */
export function parseScriptDraft(raw: string | null): ScriptDraft | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const instructions = typeof o.instructions === "string" ? o.instructions.slice(0, MAX) : "";
  const script = typeof o.script === "string" ? o.script.slice(0, MAX) : null;
  if (!instructions && script === null) return null;
  return { instructions, script, edited: script !== null && o.edited === true };
}
