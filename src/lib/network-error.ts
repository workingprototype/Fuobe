/** What a person reads when the browser couldn't reach the site at all (offline, a dropped connection). */
export const NETWORK_WORDS = "We couldn't reach Fuobe. Check your connection, then try again.";

/**
 * The browsers' whole messages for a request that never got an answer (Chrome, which may add the host in brackets,
 * Firefox, Safari, React Native). Whole messages only: a server's "Model load failed" keeps its own words.
 */
const NETWORK =
  /^(failed to fetch|load failed|networkerror when attempting to fetch resource\.?|network request failed|the network connection was lost\.?|the internet connection appears to be offline\.?)( \([^)]*\))?$/i;

/** A fetch that never reached the server: the browser's TypeError with its own words, not an answer the server gave. */
export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError && NETWORK.test(e.message.trim());
}

/** An error's message for a person: a dropped connection in plain words, else its own message, else `fallback`. */
export function plainErrorMessage(e: unknown, fallback?: string): string | undefined {
  if (isNetworkError(e)) return NETWORK_WORDS;
  const message = typeof e === "string" ? e : (e as { message?: unknown } | null)?.message;
  return (typeof message === "string" && message.trim()) || fallback;
}
