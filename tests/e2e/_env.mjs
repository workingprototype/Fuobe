// The environment of every Fuobe server a test or an e2e script starts: `env: serverEnv({ FUOBE_DATA_DIR: data, ... })`.
// It is this process's environment and what the script adds, with one rule: a server started for a test asks no
// address outside this computer.
//   - FUOBE_REMOTE_URL (the Fuobe an install links to; when it isn't set, a server run with `next start` links to
//     https://fuobe.com) is "" unless the script names one, so the server links to none and asks none. What this
//     process's own environment says is not used.
//   - An address the script names (any name that ends in _URL) is on this computer: localhost, 127.x.x.x or [::1].
//     Another address stops the script before anything starts.
// tests/e2e-env.test.ts reads every script that starts a server and fails when one doesn't use this.

/** Whether an address is on this computer. "" (none) is too. */
export function onThisComputer(/** @type {string} */ address) {
  if (address === "") return true;
  let url;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "ws:" && url.protocol !== "wss:") return false;
  const host = url.hostname.toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * The environment for a server a test starts.
 * @param {Record<string, string | undefined>} [extra] what the script sets
 * @param {Record<string, string | undefined>} [base] the environment it starts from (this process's own)
 * @returns {NodeJS.ProcessEnv}
 */
export function serverEnv(extra = {}, base = process.env) {
  for (const [name, value] of Object.entries(extra)) {
    if (name.endsWith("_URL") && typeof value === "string" && !onThisComputer(value)) {
      throw new Error(`${name} is ${value}: a server started for a test asks only addresses on this computer.`);
    }
  }
  return /** @type {NodeJS.ProcessEnv} */ ({ ...base, NEXT_TELEMETRY_DISABLED: "1", FUOBE_REMOTE_URL: "", ...extra });
}
