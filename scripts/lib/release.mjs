import crypto from "node:crypto";

/**
 * A release of Fuobe, as files at the repository's root: what it is (release.json), its signature (release.json.sig),
 * the keys an install trusts (release-keys.pub) and the signed changes of that list (release-keys.changes.json).
 * Plain Node with node:crypto only: the app, the release script and the tests read the same code.
 *
 * - release.json: the fields of RELEASE_FIELDS, as releaseText writes them. A reader takes the fields it knows and
 *   leaves any other alone.
 * - release.json.sig: one line, the Ed25519 signature of release.json in base64. What is signed is the file's text with
 *   line ends as "\n" (canon), so a checkout that turned them into "\r\n" still checks.
 * - release-keys.pub: one key per line, a name and the key's 32 bytes in base64. Lines that start with # are notes.
 * - release-keys.changes.json: a list, oldest first. Each entry is a list of keys and a signature of keysStatement
 *   for its place in the list, made with a key that was trusted before it. The list only ever grows at its end.
 *
 * What a release.json signs of the code: the commit of main it was made from (`commit`), and a fingerprint of every
 * file of the tagged commit except release.json and its signature (`filesSha256`, see filesDigest). A commit can't
 * name itself, so the tag's commit is held by those two: it has that one parent, and its files have that fingerprint.
 * scripts/lib/release-files.mjs checks both for a tag and for an unpacked archive.
 */

export const RELEASE_FILE = "release.json";
export const SIGNATURE_FILE = "release.json.sig";
export const KEYS_FILE = "release-keys.pub";
export const KEY_CHANGES_FILE = "release-keys.changes.json";

/** The fields of release.json, in the order they are written. */
export const RELEASE_FIELDS = /** @type {const} */ (["version", "commit", "date", "node", "pnpm", "database", "notes", "minFrom", "packageSha256", "filesSha256"]);

/** The most a release.json, a signature and a list of key changes may hold. */
export const MAX_RELEASE_BYTES = 16_384;
export const MAX_KEYS = 8;
export const MAX_KEY_CHANGES = 32;
export const NOTES_MIN = 3;
export const NOTES_MAX = 6;
export const NOTE_MAX = 200;

/**
 * @typedef {object} Release
 * @property {string} version The version, as 1.2.3.
 * @property {string} commit The commit of main the release was made from (40 hex digits): the tagged commit's parent.
 * @property {string} date When it was made, as 2026-01-31T09:00:00Z.
 * @property {string} node The lowest Node version it runs on, as 22.0.0.
 * @property {string} pnpm The lowest pnpm version it installs with, as 10.34.9.
 * @property {boolean} database Whether it changes the database.
 * @property {string[]} notes What's new: three to six plain lines.
 * @property {string} minFrom The oldest version that may update straight to it.
 * @property {string} packageSha256 The SHA-256 of the tagged commit's package.json (its text with "\n" line ends).
 * @property {string} filesSha256 The fingerprint of the tagged commit's files (filesDigest): all but release.json and
 *   release.json.sig.
 */

/**
 * @typedef {object} KeyChange
 * @property {string[]} keys The trusted keys from this change on.
 * @property {string} signature The signature of keysStatement(place, keys), by a key trusted before it.
 */

/**
 * @typedef {object} SignedRelease
 * @property {string} release The text of release.json.
 * @property {string} signature Its signature, in base64.
 * @property {KeyChange[]} [keys] The signed changes of the trusted keys, oldest first, when there are any.
 */

const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const KEY = /^[A-Za-z0-9+/]{43}=$/;
const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/;
const KEY_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** A version as this file reads it: three numbers. */
export const isVersion = (/** @type {unknown} */ v) => typeof v === "string" && VERSION.test(v);

/** -1 when a is older than b, 1 when newer, 0 when the same. Both are versions (isVersion). */
export function compareVersions(/** @type {string} */ a, /** @type {string} */ b) {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/** The version after this one: its last number, one higher. */
export function nextVersion(/** @type {string} */ v) {
  const [a, b, c] = v.split(".").map(Number);
  return `${a}.${b}.${c + 1}`;
}

/** A text with its line ends as "\n": what is signed and what is hashed. */
export const canon = (/** @type {string} */ text) => text.replace(/\r\n/g, "\n");

/** The SHA-256 of a text file, whatever its line ends are. */
export const textSha256 = (/** @type {string} */ text) => crypto.createHash("sha256").update(canon(text), "utf8").digest("hex");

/** A file's bytes with each "\r\n" as "\n": what a file's fingerprint is made over, so a checkout or an archive that turned line ends still checks. */
export function canonBytes(/** @type {Uint8Array} */ bytes) {
  const src = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = src.indexOf("\r\n");
  if (at < 0) return src;
  const out = Buffer.allocUnsafe(src.length);
  let from = 0;
  let to = 0;
  while (at >= 0) {
    to += src.copy(out, to, from, at);
    from = at + 1;
    at = src.indexOf("\r\n", from);
  }
  to += src.copy(out, to, from);
  return out.subarray(0, to);
}

/**
 * Whether a file's bytes are not text: there is a zero byte among them. Git never turns the line ends of such a file
 * by itself, in a checkout or in an archive, so every byte of it counts.
 */
export function isBinary(/** @type {Uint8Array} */ bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).indexOf(0) >= 0;
}

/**
 * The SHA-256 of a file's bytes. A text file's is the same whatever its line ends are (textSha256 of its text): a
 * checkout or an archive may have turned them. A file that isn't text (isBinary) is taken byte for byte.
 */
export const bytesSha256 = (/** @type {Uint8Array} */ bytes) => crypto.createHash("sha256").update(isBinary(bytes) ? bytes : canonBytes(bytes)).digest("hex");

/** The files a fingerprint of the files leaves out: they hold it, or sign what holds it. */
export const UNSIGNED_FILES = [RELEASE_FILE, SIGNATURE_FILE];

/**
 * The fingerprint of a set of files: the SHA-256 of one line for each, "<its SHA-256>  <its path>\n", in the order
 * of their paths (paths with "/", compared as text). release.json and release.json.sig are left out. A file's own
 * SHA-256 is bytesSha256 of what it holds: line ends don't count in a text file, and every byte counts in any other.
 */
export function filesDigest(/** @type {Iterable<readonly [string, string]>} */ files) {
  const lines = [...files]
    .filter(([file]) => !UNSIGNED_FILES.includes(file))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, sha]) => `${sha}  ${file}\n`);
  return crypto.createHash("sha256").update(lines.join(""), "utf8").digest("hex");
}

const oneLine = (/** @type {unknown} */ s, /** @type {number} */ max) => typeof s === "string" && s.trim() === s && s.length >= 1 && s.length <= max && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(s);

/** What is wrong with a release's fields, in plain words: none when it can be written. */
export function releaseProblems(/** @type {Record<string, unknown>} */ r) {
  /** @type {string[]} */
  const out = [];
  if (!isVersion(r.version)) out.push("The version is three numbers, such as 1.2.0.");
  if (typeof r.commit !== "string" || !COMMIT.test(r.commit)) out.push("The commit is 40 hex digits.");
  if (typeof r.date !== "string" || !DATE.test(r.date) || Number.isNaN(Date.parse(r.date))) out.push("The date is a time such as 2026-01-31T09:00:00Z.");
  if (!isVersion(r.node)) out.push("The Node version is three numbers, such as 22.0.0.");
  if (!isVersion(r.pnpm)) out.push("The pnpm version is three numbers, such as 10.34.9.");
  if (typeof r.database !== "boolean") out.push("Whether it changes the database is true or false.");
  if (!Array.isArray(r.notes) || r.notes.length < NOTES_MIN || r.notes.length > NOTES_MAX) out.push(`What's new is ${NOTES_MIN} to ${NOTES_MAX} lines.`);
  else if (!r.notes.every((n) => oneLine(n, NOTE_MAX))) out.push(`Each line of what's new is one line of at most ${NOTE_MAX} characters.`);
  if (!isVersion(r.minFrom)) out.push("The oldest version that may update to it is three numbers.");
  else if (isVersion(r.version) && compareVersions(/** @type {string} */ (r.minFrom), /** @type {string} */ (r.version)) > 0) out.push("The oldest version that may update to it can't be newer than the release.");
  if (typeof r.packageSha256 !== "string" || !SHA256.test(r.packageSha256)) out.push("The fingerprint of package.json is 64 hex digits.");
  if (typeof r.filesSha256 !== "string" || !SHA256.test(r.filesSha256)) out.push("The fingerprint of the files is 64 hex digits.");
  return out;
}

/** release.json's text for a release: its fields in order, two spaces deep, ending in a new line. */
export function releaseText(/** @type {Release} */ release) {
  const problems = releaseProblems(release);
  if (problems.length) throw new Error(problems.join(" "));
  return `${JSON.stringify(Object.fromEntries(RELEASE_FIELDS.map((f) => [f, release[f]])), null, 2)}\n`;
}

/** A release.json's fields, or null when the text isn't one. Fields this code doesn't know are left out. */
export function parseRelease(/** @type {unknown} */ text) {
  if (typeof text !== "string" || !text || Buffer.byteLength(text) > MAX_RELEASE_BYTES) return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || releaseProblems(value).length) return null;
  return /** @type {Release} */ (Object.fromEntries(RELEASE_FIELDS.map((f) => [f, value[f]])));
}

/** The keys of a release-keys.pub, each with its name. A line that isn't a name and a key is left out. */
export function parseKeys(/** @type {unknown} */ text) {
  /** @type {{ name: string, key: string }[]} */
  const out = [];
  if (typeof text !== "string") return out;
  for (const line of text.split(/\r?\n/)) {
    const [name, key, more] = line.trim().split(/\s+/);
    if (!name || name.startsWith("#") || more !== undefined || !KEY_NAME.test(name) || !isKey(key)) continue;
    if (out.length < MAX_KEYS && !out.some((k) => k.key === key)) out.push({ name, key });
  }
  return out;
}

/** release-keys.pub's text for these keys. */
export function keysText(/** @type {{ name: string, key: string }[]} */ keys) {
  return `# The keys this Fuobe trusts for releases: a name and an Ed25519 public key on each line.\n${keys.map((k) => `${k.name} ${k.key}\n`).join("")}`;
}

/** A public key as the files hold it: 32 bytes in base64. */
export const isKey = (/** @type {unknown} */ key) => typeof key === "string" && KEY.test(key) && Buffer.from(key, "base64").length === 32;

/** Ed25519 public keys in DER start with these bytes; the key's 32 follow. */
const SPKI = Buffer.from("302a300506032b6570032100", "hex");

function publicKey(/** @type {string} */ key) {
  return crypto.createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(key, "base64")]), format: "der", type: "spki" });
}

/** A private key from the text that holds it: PEM, or its PKCS#8 bytes in base64 on one line. Throws when it is neither. */
export function privateKeyOf(/** @type {string} */ secret) {
  const text = secret.trim();
  const key = text.startsWith("-----") ? crypto.createPrivateKey(text) : crypto.createPrivateKey({ key: Buffer.from(text, "base64"), format: "der", type: "pkcs8" });
  if (key.asymmetricKeyType !== "ed25519") throw new Error("not an Ed25519 key");
  return key;
}

/** The public half of a private key, as the files hold it. */
export function publicKeyOf(/** @type {crypto.KeyObject} */ privateKey) {
  const der = crypto.createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return der.subarray(der.length - 32).toString("base64");
}

/** A new pair: the private half as one base64 line (PKCS#8), the public half as the files hold it. */
export function newKeyPair() {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  return { secret: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), key: publicKeyOf(privateKey) };
}

/** The signature of a text, in base64. */
export function signText(/** @type {string} */ text, /** @type {crypto.KeyObject} */ privateKey) {
  return crypto.sign(null, Buffer.from(canon(text), "utf8"), privateKey).toString("base64");
}

/** Whether one of `keys` made this signature of the text. */
export function verifyText(/** @type {string} */ text, /** @type {unknown} */ signature, /** @type {readonly string[]} */ keys) {
  if (typeof signature !== "string") return false;
  const line = signature.trim();
  if (!SIGNATURE.test(line)) return false;
  const data = Buffer.from(canon(text), "utf8");
  const sig = Buffer.from(line, "base64");
  return keys.some((key) => {
    try {
      return isKey(key) && crypto.verify(null, data, publicKey(key), sig);
    } catch {
      return false;
    }
  });
}

/** What a change of the trusted keys signs: its place in the list of changes (from 1) and the keys from then on. */
export function keysStatement(/** @type {number} */ place, /** @type {readonly string[]} */ keys) {
  return `fuobe release keys\n${place}\n${keys.join("\n")}\n`;
}

/** A list of key changes as read from a file or an answer: the entries that have the right shape, or null. */
export function parseKeyChanges(/** @type {unknown} */ value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_KEY_CHANGES) return null;
  /** @type {KeyChange[]} */
  const out = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const { keys, signature } = /** @type {{ keys?: unknown, signature?: unknown }} */ (entry);
    if (!Array.isArray(keys) || keys.length < 1 || keys.length > MAX_KEYS || !keys.every(isKey) || new Set(keys).size !== keys.length) return null;
    if (typeof signature !== "string" || !SIGNATURE.test(signature)) return null;
    out.push({ keys: /** @type {string[]} */ (keys), signature });
  }
  return out;
}

/**
 * The keys an install trusts once it has read a list of key changes. It holds `trusted` and has already taken the
 * first `have` changes: each later one counts only when a key trusted just before it signed it, and the first that
 * doesn't ends the walk.
 */
export function trustedAfter(/** @type {readonly string[]} */ trusted, /** @type {number} */ have, /** @type {readonly KeyChange[]} */ changes) {
  let now = [...trusted];
  for (let i = Math.max(0, have); i < changes.length; i++) {
    if (!verifyText(keysStatement(i + 1, changes[i].keys), changes[i].signature, now)) break;
    now = [...changes[i].keys];
  }
  return now;
}

/** Whether two key changes are the same change. */
const sameChange = (/** @type {KeyChange} */ a, /** @type {KeyChange} */ b) => a.signature === b.signature && a.keys.length === b.keys.length && a.keys.every((k, i) => k === b.keys[i]);

/**
 * What an install knows of the trusted keys.
 * @typedef {object} KeyState
 * @property {readonly string[]} keys The keys in its own release-keys.pub.
 * @property {readonly KeyChange[]} [own] The changes its own release-keys.changes.json holds: `keys` is the list after them.
 * @property {readonly KeyChange[]} [known] The longest list of changes it ever checked, from the first on, as it kept it.
 */

/**
 * The keys an install trusts once it has read the changes an answer offers (`offered`: the whole list from the first
 * change on, or none), and the list of changes it should keep from now on.
 *
 * It starts from its own files. A list it kept earlier counts when it goes on from the files' own and each further
 * change was signed by a key trusted just before it; else the files stand alone. The offered list must then hold every
 * change the install already knows, the same ones in the same places, and each further change must be signed by a key
 * trusted just before it. Null when it is shorter, differs, or holds a change nobody trusted signed: the install then
 * believes nothing of that answer.
 * @returns {{ trusted: string[], chain: KeyChange[] } | null}
 */
export function followKeys(/** @type {KeyState} */ state, /** @type {readonly KeyChange[]} */ offered = []) {
  const own = state.own ?? [];
  let trusted = [...state.keys];
  /** @type {KeyChange[]} */
  let chain = [...own];
  const known = state.known ?? [];
  if (known.length > own.length && own.every((c, i) => sameChange(c, known[i]))) {
    for (let i = own.length; i < known.length; i++) {
      if (!verifyText(keysStatement(i + 1, known[i].keys), known[i].signature, trusted)) break;
      trusted = [...known[i].keys];
      chain.push(known[i]);
    }
  }
  if (!offered.length && !chain.length) return { trusted, chain };
  if (offered.length < chain.length) return null;
  for (let i = 0; i < chain.length; i++) if (!sameChange(offered[i], chain[i])) return null;
  for (let i = chain.length; i < offered.length; i++) {
    if (!verifyText(keysStatement(i + 1, offered[i].keys), offered[i].signature, trusted)) return null;
    trusted = [...offered[i].keys];
  }
  if (offered.length > chain.length) chain = [...offered];
  return { trusted, chain };
}

/**
 * A signed release an install was handed, checked against what the install knows of the trusted keys. The release's
 * fields and the list of key changes to keep when the signature is by a trusted key; null for anything else: no
 * signature, another key, a changed text, a text that isn't a release, a list of key changes that is shorter than or
 * differs from the one the install knows.
 * @returns {{ release: Release, chain: KeyChange[] } | null}
 */
export function believe(/** @type {unknown} */ signed, /** @type {KeyState} */ state) {
  if (!signed || typeof signed !== "object") return null;
  const { release, signature, keys } = /** @type {{ release?: unknown, signature?: unknown, keys?: unknown }} */ (signed);
  if (typeof release !== "string" || typeof signature !== "string" || !state.keys.length) return null;
  const parsed = parseRelease(release);
  const changes = parseKeyChanges(keys);
  if (!parsed || !changes) return null;
  const now = followKeys(state, changes);
  if (!now || !verifyText(release, signature, now.trusted)) return null;
  return { release: parsed, chain: now.chain };
}

/**
 * The same check for a reader that holds only its keys and how many changes its list already took (`have`): the
 * release's fields, or null. An install uses believe, which also holds every change it knows against the answer's.
 */
export function verifyRelease(/** @type {unknown} */ signed, /** @type {readonly string[]} */ trusted, have = 0) {
  if (!signed || typeof signed !== "object") return null;
  const changes = parseKeyChanges(/** @type {{ keys?: unknown }} */ (signed).keys);
  if (!changes || (have > 0 && changes.length < have)) return null;
  return believe(signed, { keys: trusted, own: changes.slice(0, Math.max(0, have)) })?.release ?? null;
}
