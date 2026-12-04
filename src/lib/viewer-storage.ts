/**
 * What a studio keeps in this browser for the person using it (the prompts run, the last model, a tab's words and
 * attachments) belongs to that person only: it is cleared when they sign out, and when someone else is found using
 * the browser (another account, the owner, a guest). A guest's go on with whoever signs in.
 */

/** localStorage keys kept per person. */
export const PERSON_LOCAL_PREFIXES = ["fuobe.promptHistory.", "fuobe.studioMemory."] as const;
/** sessionStorage keys kept per person (the words typed per page, the attachments per page and studio, a studio form not run yet). */
export const PERSON_SESSION_PREFIXES = ["fuobe:draft:", "fuobe:draft-files:", "fuobe:kept:", "fuobe:composer-draft:"] as const;
/** Who the kept things belong to (viewerStamp): in localStorage for the browser, and in each tab's sessionStorage for its own. */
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

function removeWhere(store: Storage | undefined, prefixes: readonly string[]): number {
  if (!store) return 0;
  const gone: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k && prefixes.some((p) => k.startsWith(p))) gone.push(k);
  }
  for (const k of gone) store.removeItem(k);
  return gone.length;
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

/** Whether what was kept for `was` stays for `now`: the same person, a guest's (it goes on with whoever signs in), or
 * things kept before anyone said whose they were. */
export const keptFor = (was: string | null, now: string): boolean => was == null || was === now || was === "guest";

/**
 * The browser's kept things, and this tab's, are now this person's: when they were someone else's, they are forgotten
 * first. True when something was forgotten. Each tab says whose its words and attachments are, so a tab left open by
 * someone who has since signed out (or someone else signed in) forgets them too.
 */
export function claimStorage(stamp: string, stores: { local?: Storage; session?: Storage } = { local: local(), session: session() }): boolean {
  try {
    const was = stores.local?.getItem(STORAGE_VIEWER_KEY) ?? null;
    // A tab that never said whose its things are, in a browser that did: they may be anyone's.
    const tabWas = stores.session?.getItem(STORAGE_VIEWER_KEY) ?? (was == null ? null : "");
    stores.local?.setItem(STORAGE_VIEWER_KEY, stamp);
    stores.session?.setItem(STORAGE_VIEWER_KEY, stamp);
    let gone = 0;
    if (!keptFor(was, stamp)) gone += removeWhere(stores.local, PERSON_LOCAL_PREFIXES);
    if (!keptFor(tabWas, stamp)) gone += removeWhere(stores.session, PERSON_SESSION_PREFIXES);
    return gone > 0;
  } catch {
    return false;
  }
}

/** Who this page has claimed the browser's kept things for (claimForPage), or null until the viewer is known. */
let pageClaim: string | null = null;
const claimListeners = new Set<() => void>();

/** Claims the kept things for whoever uses this page (StorageClaim, once the viewer is known); drafts read only after. */
export function claimForPage(stamp: string): void {
  claimStorage(stamp);
  if (pageClaim === stamp) return;
  pageClaim = stamp;
  claimListeners.forEach((l) => l());
}

/** True once this page knows who is here and has forgotten what was kept for anyone else. */
export const storageClaimed = (): boolean => pageClaim !== null;

export function subscribeClaim(l: () => void): () => void {
  claimListeners.add(l);
  return () => void claimListeners.delete(l);
}

/** Signing out: nothing kept stays for whoever uses the browser next. */
export function forgetPerson(): void {
  clearPersonStorage();
  try {
    localStorage.setItem(STORAGE_VIEWER_KEY, "guest");
    sessionStorage.setItem(STORAGE_VIEWER_KEY, "guest");
  } catch {}
}
