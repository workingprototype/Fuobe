import { storageClaimed } from "@/lib/viewer-storage";

/** What the character builder holds while someone writes a character. */
export interface CharacterDraft {
  name: string;
  tagline: string;
  persona: string;
  scenario: string;
  greeting: string;
  mature: boolean;
  accent: [string, string];
  portrait: string | null;
}

/** The persona needs this many characters before the character can be saved. */
export const PERSONA_MIN = 10;

/** Why Save can't be pressed yet, in a few words, or null when it can. */
export function builderBlocker(d: Pick<CharacterDraft, "name" | "persona">, uploading: boolean): string | null {
  if (!d.name.trim()) return "Add a name";
  const left = PERSONA_MIN - d.persona.trim().length;
  if (left > 0) return `Persona: ${left} more character${left === 1 ? "" : "s"}`;
  if (uploading) return "Waiting for the picture";
  return null;
}

/** A new character not saved yet, kept in this tab's sessionStorage so closing the dialog or a reload keeps it. */
export const CHARACTER_DRAFT_KEY = "fuobe:kept:chat-character";

const TEXT = ["name", "tagline", "persona", "scenario", "greeting"] as const;
const COLOUR = /^#[0-9a-f]{3,8}$/i;

/** Nothing worth keeping: no words and no portrait. */
export function emptyCharacterDraft(d: CharacterDraft): boolean {
  return TEXT.every((k) => !d[k].trim()) && !d.portrait;
}

/**
 * A stored value read back onto `base` (the blank draft), or null when it is empty or not a draft. Unknown or wrong-typed
 * fields are dropped; only an uploaded portrait (an address, never a blob:) comes back.
 */
export function parseCharacterDraft(raw: string | null | undefined, base: CharacterDraft): CharacterDraft | null {
  if (!raw) return null;
  let v: Record<string, unknown>;
  try {
    const p: unknown = JSON.parse(raw);
    if (!p || typeof p !== "object" || Array.isArray(p)) return null;
    v = p as Record<string, unknown>;
  } catch {
    return null;
  }
  const d: CharacterDraft = { ...base };
  for (const k of TEXT) if (typeof v[k] === "string") d[k] = v[k];
  if (typeof v.mature === "boolean") d.mature = v.mature;
  const a = v.accent;
  if (Array.isArray(a) && a.length === 2 && a.every((c) => typeof c === "string" && COLOUR.test(c))) d.accent = [a[0], a[1]];
  if (typeof v.portrait === "string" && /^(\/(?!\/)|https?:)/.test(v.portrait)) d.portrait = v.portrait;
  return emptyCharacterDraft(d) ? null : d;
}

function store(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function readCharacterDraft(base: CharacterDraft): CharacterDraft | null {
  // Not before the page knows who is here: it could be someone else's.
  if (!storageClaimed()) return null;
  try {
    return parseCharacterDraft(store()?.getItem(CHARACTER_DRAFT_KEY), base);
  } catch {
    return null;
  }
}

/** Keep the draft (an empty one is taken out). Never throws. */
export function saveCharacterDraft(d: CharacterDraft): void {
  try {
    const s = store();
    if (!s) return;
    if (emptyCharacterDraft(d)) s.removeItem(CHARACTER_DRAFT_KEY);
    else s.setItem(CHARACTER_DRAFT_KEY, JSON.stringify(d));
  } catch {}
}

export function clearCharacterDraft(): void {
  try {
    store()?.removeItem(CHARACTER_DRAFT_KEY);
  } catch {}
}
