/**
 * What a studio keeps in this browser for the person using it (the prompts run, the last model, a tab's words and
 * attachments) belongs to that person only: it is cleared when they sign out, and when someone else is found using
 * the browser (another account, the owner, a guest).
 */

/** localStorage keys kept per person. */
export const PERSON_LOCAL_PREFIXES = ["fuobe.promptHistory.", "fuobe.studioMemory."] as const;
/** sessionStorage keys kept per person (the words typed per page, the attachments per page and studio). */
export const PERSON_SESSION_PREFIXES = ["fuobe:draft:", "fuobe:draft-files:"] as const;
/** Who the kept things belong to (viewerStamp). */
export const STORAGE_VIEWER_KEY = "fuobe:storage-viewer";

/** A short, stable stand-in for a text (FNV-1a): the browser keeps no address in the clear. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Who is using the browser: "owner", "account:<hash of the address>" or "guest". */
export function viewerStamp(v: { owner?: boolean; account?: { email: string } }): string {
  if (v.owner) return "owner";
  if (v.account?.email) return `account:${hash(v.account.email.trim().toLowerCase())}`;
  return "guest";
}

/** A guest keeps no prompt history (a shared computer's next person would see it). */
export const keepsHistory = (stamp: string | null): boolean => !!stamp && stamp !== "guest";

function removeWhere(store: Storage | undefined, prefixes: readonly string[]) {
  if (!store) return;
  const gone: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k && prefixes.some((p) => k.startsWith(p))) gone.push(k);
  }
  for (const k of gone) store.removeItem(k);
}

const local = (): Storage | undefined => {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
};
const session = (): Storage | undefined => {
  try {
    return sessionStorage;
  } catch {
    return undefined;
  }
};

/** Forgets everything kept per person in this browser (signing out). */
export function clearPersonStorage(stores: { local?: Storage; session?: Storage } = { local: local(), session: session() }): void {
  try {
    removeWhere(stores.local, PERSON_LOCAL_PREFIXES);
    removeWhere(stores.session, PERSON_SESSION_PREFIXES);
  } catch {}
}

/**
 * The browser's kept things are now this person's: when they were someone else's, they are forgotten first. True when
 * something was forgotten. A browser that never said whose they were keeps them (they were made before this was kept).
 */
export function claimStorage(stamp: string, stores: { local?: Storage; session?: Storage } = { local: local(), session: session() }): boolean {
  try {
    const was = stores.local?.getItem(STORAGE_VIEWER_KEY);
    stores.local?.setItem(STORAGE_VIEWER_KEY, stamp);
    if (was == null || was === stamp) return false;
    clearPersonStorage(stores);
    return true;
  } catch {
    return false;
  }
}

/** Signing out: nothing kept stays for whoever uses the browser next. */
export function forgetPerson(): void {
  clearPersonStorage();
  try {
    localStorage.setItem(STORAGE_VIEWER_KEY, "guest");
  } catch {}
}
