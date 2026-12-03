import { isNetworkError, NETWORK_WORDS } from "./network-error";

/** How long the sign-in form waits for an answer before it says so (never a spinner that stays). */
export const LOGIN_WAIT_MS = 30_000;

const SLOW_WORDS = "Fuobe is taking a while to answer. Please try again in a moment.";

/**
 * What the sign-in form says when signing up or logging in didn't work: the server's own words when it sent some, a
 * dropped connection or a slow answer in plain words, else a calm "try again". `taken`: the email has an account (409),
 * so the form offers to log in with it instead.
 */
export function loginFailure(mode: "signup" | "login" | "owner", outcome: { status: number; error?: unknown } | { thrown: unknown }): { message: string; taken: boolean } {
  const fallback = mode === "signup" ? "Something went wrong. Try again in a moment." : "We couldn't log you in. Try again in a moment.";
  if ("thrown" in outcome) {
    const e = outcome.thrown;
    if (isNetworkError(e)) return { message: NETWORK_WORDS, taken: false };
    if ((e as { name?: unknown } | null)?.name === "TimeoutError") return { message: SLOW_WORDS, taken: false };
    return { message: fallback, taken: false };
  }
  const said = typeof outcome.error === "string" && outcome.error.trim() ? outcome.error : null;
  if (said) return { message: said, taken: mode === "signup" && outcome.status === 409 };
  if (outcome.status === 429) return { message: "Lots of sign-ins right now. Please try again in a minute.", taken: false };
  return { message: fallback, taken: mode === "signup" && outcome.status === 409 };
}
