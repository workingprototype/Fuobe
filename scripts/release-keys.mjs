#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KEY_CHANGES_FILE, KEYS_FILE, keysStatement, keysText, newKeyPair, parseKeyChanges, parseKeys, parseRelease, privateKeyOf, publicKeyOf, RELEASE_FILE, signText, trustedAfter } from "./lib/release.mjs";

/**
 * The keys that sign releases (scripts/lib/release.mjs). Plain Node, no packages. Run on the computer that keeps them.
 *
 *   node scripts/release-keys.mjs new <folder>
 *     Makes two Ed25519 pairs, "working" and "spare". The private halves go to <folder>, one file each
 *     (fuobe-release-working.key, fuobe-release-spare.key): a folder outside the repository. The public halves are
 *     written to release-keys.pub when it holds no key yet.
 *
 *   node scripts/release-keys.mjs new <folder> --name working
 *     Makes one pair with that name and prints its public line, to put in release-keys.pub in place of the old one.
 *
 *   node scripts/release-keys.mjs change --key <file>
 *     After release-keys.pub was edited: signs the new list with a key the last release trusts, and adds the signed
 *     change to release-keys.changes.json. Commit both files.
 *
 *   node scripts/release-keys.mjs show
 *     The keys release-keys.pub holds.
 *
 * A private half is written to its file and nowhere else: never printed.
 */

class Stop extends Error {}

const read = (/** @type {string} */ file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

const inside = (/** @type {string} */ parent, /** @type {string} */ child) => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** Make key pairs into a folder outside the repository. Returns the public lines. */
export function makeKeys(/** @type {{ root: string, folder: string, name?: string }} */ o) {
  const folder = path.resolve(o.folder);
  if (inside(fs.realpathSync(o.root), fs.existsSync(folder) ? fs.realpathSync(folder) : folder)) throw new Stop("Choose a folder outside the repository: a private key never goes in it.");
  if (o.name !== undefined && !/^[a-z][a-z0-9-]{0,31}$/.test(o.name)) throw new Stop("A key's name is lowercase letters, digits and hyphens.");
  const names = o.name ? [o.name] : ["working", "spare"];
  const files = names.map((n) => path.join(folder, `fuobe-release-${n}.key`));
  const there = files.find((f) => fs.existsSync(f));
  if (there) throw new Stop(`${there} is already there. Move it away first: a key is never written over.`);
  fs.mkdirSync(folder, { recursive: true });
  const made = names.map((name, i) => {
    const pair = newKeyPair();
    fs.writeFileSync(files[i], `${pair.secret}\n`, { mode: 0o600, flag: "wx" });
    return { name, key: pair.key, file: files[i] };
  });
  const keysFile = path.join(o.root, KEYS_FILE);
  const wrote = !o.name && parseKeys(read(keysFile)).length === 0;
  if (wrote) fs.writeFileSync(keysFile, keysText(made.map(({ name, key }) => ({ name, key }))));
  return { made, wrote };
}

/** The keys an install on the last release trusts, and how many changes it holds: what a new change is signed against. */
function before(/** @type {string} */ root, /** @type {import("./lib/release.mjs").KeyChange[]} */ changes) {
  if (changes.length) return changes[changes.length - 1].keys;
  const git = (/** @type {string[]} */ args) => {
    try {
      return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return "";
    }
  };
  const last = parseRelease(read(path.join(root, RELEASE_FILE)));
  const from = (last && git(["show", `v${last.version}:${KEYS_FILE}`])) || git(["show", `HEAD:${KEYS_FILE}`]);
  return parseKeys(from).map((k) => k.key);
}

/** Sign the list now in release-keys.pub with an older key, and add the change to release-keys.changes.json. */
export function signChange(/** @type {{ root: string, keyFile: string }} */ o) {
  const secret = read(o.keyFile);
  if (secret === null) throw new Stop("That key file can't be read.");
  let key;
  try {
    key = privateKeyOf(secret);
  } catch {
    throw new Stop("That file doesn't hold an Ed25519 private key.");
  }
  const changesFile = path.join(o.root, KEY_CHANGES_FILE);
  const text = read(changesFile);
  let changes;
  try {
    changes = parseKeyChanges(text === null ? [] : JSON.parse(text));
  } catch {
    changes = null;
  }
  if (!changes) throw new Stop(`${KEY_CHANGES_FILE} can't be read.`);
  const now = parseKeys(read(path.join(o.root, KEYS_FILE))).map((k) => k.key);
  if (!now.length) throw new Stop(`${KEYS_FILE} holds no key.`);
  const was = before(o.root, changes);
  if (!was.length) throw new Stop("No list of keys was trusted before this one, so there is nothing to change from.");
  if (was.length === now.length && was.every((k) => now.includes(k))) throw new Stop(`${KEYS_FILE} holds the same keys as before: edit it first.`);
  if (!was.includes(publicKeyOf(key))) throw new Stop("That key isn't one the list before this change trusts. Sign with the working key or the spare of that list.");
  const place = changes.length + 1;
  const next = [...changes, { keys: now, signature: signText(keysStatement(place, now), key) }];
  if (trustedAfter(was, changes.length, next).join() !== now.join()) throw new Stop("The signed change doesn't check.");
  fs.writeFileSync(changesFile, `${JSON.stringify(next, null, 2)}\n`);
  return { place, keys: now };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === "new") {
      const at = rest.indexOf("--name");
      const name = at >= 0 ? rest[at + 1] : undefined;
      const folder = rest.filter((_, i) => at < 0 || (i !== at && i !== at + 1))[0];
      if (!folder || (at >= 0 && !name)) throw new Stop("Give the folder for the private keys: node scripts/release-keys.mjs new <folder> [--name <name>]");
      const { made, wrote } = makeKeys({ root, folder, name });
      for (const k of made) console.log(`${k.name}: the private half is in ${k.file}`);
      if (wrote) console.log(`${KEYS_FILE} now holds the two public keys. Commit it.`);
      else for (const k of made) console.log(`Public line for ${KEYS_FILE}: ${k.name} ${k.key}`);
    } else if (command === "change") {
      const at = rest.indexOf("--key");
      if (at < 0 || !rest[at + 1]) throw new Stop("Give the key that signs the change: node scripts/release-keys.mjs change --key <file>");
      const { place, keys } = signChange({ root, keyFile: rest[at + 1] });
      console.log(`Change ${place} is signed: ${keys.length} trusted ${keys.length === 1 ? "key" : "keys"} from now on. Commit ${KEYS_FILE} and ${KEY_CHANGES_FILE}.`);
      console.log("An install that reads this change believes only a release signed with one of these keys: make the next release once it is on main.");
    } else if (command === "show") {
      const keys = parseKeys(read(path.join(root, KEYS_FILE)));
      if (!keys.length) console.log(`${KEYS_FILE} holds no key yet.`);
      for (const k of keys) console.log(`${k.name} ${k.key}`);
    } else throw new Stop("Commands: new <folder> [--name <name>], change --key <file>, show");
  } catch (e) {
    console.error(e instanceof Stop ? e.message : "That didn't work.");
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
