import "server-only";
import crypto from "node:crypto";
import { db } from "./db";

/**
 * The id an install sends when it asks for the newest version: random, made once and kept. It is not the install id
 * that a linked app's calls carry (install-id.ts), and nothing is worked out from that one, so the Fuobe that is asked
 * can't tell which account's app an asker is. It names no person, address or computer.
 */

const KEY = "update.id";

const read = () => (db().prepare("SELECT value FROM settings WHERE key = ?").get(KEY) as { value: string } | undefined)?.value;

/** The id this install asks with, when it ever asked: null for an install that never did. */
export function knownUpdateId(): string | null {
  const id = read();
  return id && /^[0-9a-f]{32}$/.test(id) ? id : null;
}

/** The id this install asks with, made at the first ask. */
export function updateId(): string {
  const known = knownUpdateId();
  if (known) return known;
  const id = crypto.randomBytes(16).toString("hex");
  db().prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KEY, id);
  return id;
}
