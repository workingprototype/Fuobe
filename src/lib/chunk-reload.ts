/**
 * A tab left open across a deploy asks for code files the new build no longer has: the page fails with a ChunkLoadError
 * ("Failed to load chunk …", "Loading chunk 12 failed", a dynamic import that couldn't be fetched). Drawing it again
 * can't fix that; loading the page again fetches the new build. The last such reload is kept for the tab
 * (sessionStorage), so a file that is really missing shows the error state instead of reloading over and over.
 */

export const CHUNK_RELOAD_KEY = "fuobe:chunk-reload";
/** One automatic reload per this long, per tab. */
export const CHUNK_RELOAD_GAP_MS = 60_000;

const CHUNK_WORDS = /Failed to load chunk|Loading (CSS )?chunk [\w-]+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i;

/** Whether an error is a code file that couldn't be loaded (a newer build replaced it). */
export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== "object") return typeof error === "string" && CHUNK_WORDS.test(error);
  const e = error as { name?: unknown; message?: unknown; cause?: unknown };
  if (e.name === "ChunkLoadError") return true;
  if (typeof e.message === "string" && CHUNK_WORDS.test(e.message)) return true;
  return !!e.cause && e.cause !== error && isChunkLoadError(e.cause);
}

/** Whether an automatic reload is allowed now: none yet in this tab, or the last one `gap` ms ago or more. */
export function chunkReloadDue(last: string | null, now: number, gap = CHUNK_RELOAD_GAP_MS): boolean {
  const at = last == null ? NaN : Number(last);
  return !Number.isFinite(at) || now - at >= gap || now < at;
}

/** The last reload's time; undefined when this tab can't keep the note (then it never reloads by itself). */
function read(): string | null | undefined {
  try {
    return window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
  } catch {
    return undefined;
  }
}

/** Whether this error should load the page again now (a chunk error, and no reload for one a moment ago). */
export function shouldReloadFor(error: unknown): boolean {
  if (typeof window === "undefined" || !isChunkLoadError(error)) return false;
  const last = read();
  return last !== undefined && chunkReloadDue(last, Date.now());
}

/** Load the page again for the newest build, noting when (the loop guard). False when storage refuses the note. */
export function reloadForNewBuild(): boolean {
  try {
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // Without the note a reload could repeat forever: leave the error state on screen.
    return false;
  }
  window.location.reload();
  return true;
}
