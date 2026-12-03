/** What a person reads when the browser couldn't reach the site at all (offline, a dropped connection). */
export const NETWORK_WORDS = "We couldn't reach Fuobe. Check your connection, then try again.";

/** The browsers' own words for a request that never got an answer (Chrome, Firefox, Safari, React Native). */
const NETWORK = /failed to fetch|networkerror|network request failed|load failed|network connection was lost|internet connection appears to be offline/i;

/** A fetch that never reached the server: the browser's TypeError, not an answer the server gave. */
export function isNetworkError(e: unknown): boolean {
  const message = typeof e === "string" ? e : (e as { message?: unknown } | null)?.message;
  return typeof message === "string" && NETWORK.test(message);
}

/** An error's message for a person: a dropped connection in plain words, else its own message, else `fallback`. */
export function plainErrorMessage(e: unknown, fallback?: string): string | undefined {
  if (isNetworkError(e)) return NETWORK_WORDS;
  const message = typeof e === "string" ? e : (e as { message?: unknown } | null)?.message;
  return (typeof message === "string" && message.trim()) || fallback;
}
