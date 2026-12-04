import type { MediaKind } from "@/lib/catalog/types";

/**
 * A message box's words not sent yet, with the files already uploaded for them: kept in this tab's sessionStorage per
 * box (`scope`), so a reload, a sign-up or a trip to another page brings them back. A file still uploading is left out.
 */
export interface ComposerDraft {
  text: string;
  files: { url: string; kind: MediaKind }[];
}

export const COMPOSER_DRAFT_PREFIX = "fuobe:composer-draft:";
export const composerDraftKey = (scope: string) => `${COMPOSER_DRAFT_PREFIX}${scope}`;

const KINDS: readonly MediaKind[] = ["image", "video", "audio"];

function store(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Nothing worth keeping: no words (spaces don't count) and no files. */
export function emptyDraft(d: ComposerDraft): boolean {
  return !d.text.trim() && d.files.length === 0;
}

/** A stored value read back, or null when it is empty or not a draft. Only uploaded files (an address) come back. */
export function parseComposerDraft(raw: string | null | undefined): ComposerDraft | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { text?: unknown; files?: unknown };
    const text = typeof v.text === "string" ? v.text : "";
    const files = (Array.isArray(v.files) ? v.files : []).flatMap((f) => {
      const { url, kind } = (f ?? {}) as { url?: unknown; kind?: unknown };
      return typeof url === "string" && /^(\/|https?:)/.test(url) && KINDS.includes(kind as MediaKind) ? [{ url, kind: kind as MediaKind }] : [];
    });
    const d = { text, files };
    return emptyDraft(d) ? null : d;
  } catch {
    return null;
  }
}

export function readComposerDraft(scope: string): ComposerDraft | null {
  try {
    return parseComposerDraft(store()?.getItem(composerDraftKey(scope)));
  } catch {
    return null;
  }
}

/** Keep the draft for this box (an empty one is taken out). Never throws: a full or blocked storage keeps nothing. */
export function saveComposerDraft(scope: string, d: ComposerDraft): void {
  try {
    const s = store();
    if (!s) return;
    if (emptyDraft(d)) s.removeItem(composerDraftKey(scope));
    else s.setItem(composerDraftKey(scope), JSON.stringify({ text: d.text, files: d.files }));
  } catch {}
}

export function clearComposerDraft(scope: string): void {
  try {
    store()?.removeItem(composerDraftKey(scope));
  } catch {}
}

/**
 * What a key press in a chat's message box does while one can change the last message:
 * - Esc while changing it: stop changing it (the box gets back what it held before);
 * - Esc while a reply is being written (and nothing is being changed): stop the reply;
 * - Up in an empty box (no modifier keys): change the last message.
 */
export function editKey(
  e: { key: string; shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean },
  s: { editing: boolean; empty: boolean; canEditLast: boolean; busy?: boolean },
): "cancel" | "stop" | "edit-last" | null {
  if (e.isComposing) return null;
  if (e.key === "Escape" && s.editing) return "cancel";
  if (e.key === "Escape" && s.busy && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) return "stop";
  if (e.key === "ArrowUp" && s.empty && !s.editing && s.canEditLast && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) return "edit-last";
  return null;
}

/**
 * One step of a box's draft as it renders under `scope` (`shown`: the scope whose draft the box shows). On a new scope
 * the kept draft comes back (`restore`), and nothing is saved in that same step: what the box holds still belongs to
 * the scope before. `given`: the box opened with words of its own, which stay instead of the kept ones.
 */
export function draftStep(
  shown: string | undefined,
  scope: string | undefined,
  given: boolean,
  read: (scope: string) => ComposerDraft | null,
): { shown: string | undefined; restore: ComposerDraft | null; save: boolean } {
  if (!scope) return { shown, restore: null, save: false };
  if (shown === scope) return { shown, restore: null, save: true };
  const first = shown === undefined;
  if (first && given) return { shown: scope, restore: null, save: true };
  const kept = read(scope);
  if (!kept && first) return { shown: scope, restore: null, save: true };
  return { shown: scope, restore: kept ?? { text: "", files: [] }, save: false };
}

/**
 * What a box does with what its `onSend` gave back. Returns false when the message didn't go (false, or a throw): the
 * box keeps it. Otherwise the box empties, and `back` runs if a promise later says false or rejects.
 */
export function afterSend(send: () => unknown, back: () => void): boolean {
  let sent: unknown;
  try {
    sent = send();
  } catch {
    return false;
  }
  if (sent === false) return false;
  if (sent instanceof Promise) sent.then((ok) => ok === false && back(), back);
  return true;
}

