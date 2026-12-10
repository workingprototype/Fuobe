import "server-only";
import { believe, parseKeyChanges, type KeyChange, type KeyState, type Release } from "../../scripts/lib/release.mjs";
import { ownKeyChanges, ownReleaseKeys } from "./app-version";
import { db } from "./db";

/**
 * Which releases this install believes. Its own files say which keys it trusts (release-keys.pub, after the changes in
 * release-keys.changes.json). A signed release it is handed may carry later changes of that list, each signed by a
 * key trusted before it. The install keeps the longest list of changes it ever checked (the setting below), and from
 * then on believes only an answer that holds all of them, the same ones in the same places: a key that was taken away
 * stays away, also for an answer that leaves the change out or puts another in its place.
 *
 * Everything that acts on a release goes through believeRelease: the check for a newer version, and bringing one in.
 */

const CHAIN_KEY = "update.keyChanges";

const readKey = (key: string) => (db().prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;

function keptChanges(): KeyChange[] {
  const raw = readKey(CHAIN_KEY);
  if (!raw) return [];
  try {
    return parseKeyChanges(JSON.parse(raw)) ?? [];
  } catch {
    return [];
  }
}

/** What this install knows of the trusted keys: its files' list and changes, and the longest list of changes it kept. */
export function keyState(): KeyState {
  return { keys: ownReleaseKeys(), own: ownKeyChanges(), known: keptChanges() };
}

/**
 * A signed release this install was handed ({ release, signature, keys? }): its fields when the install believes it,
 * null otherwise. The list of key changes it checked on the way is kept from now on: it holds every change the
 * install knew that still stands on its files, so what is kept never gets shorter than what stands.
 */
export function believeRelease(signed: unknown): Release | null {
  const state = keyState();
  const believed = believe(signed, state);
  if (!believed) return null;
  // The files' own changes need no copy: only what goes beyond them is kept.
  const text = believed.chain.length > (state.own?.length ?? 0) ? JSON.stringify(believed.chain) : null;
  if (text !== (readKey(CHAIN_KEY) ?? null)) {
    if (text === null) db().prepare("DELETE FROM settings WHERE key = ?").run(CHAIN_KEY);
    else db().prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(CHAIN_KEY, text);
  }
  return believed.release;
}
