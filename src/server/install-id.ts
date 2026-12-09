import "server-only";
import crypto from "node:crypto";
import { db } from "./db";

/**
 * This install's id: random, made once and kept with the install's settings. It names no person, address or computer.
 */
export function installId(): string {
  const d = db();
  const read = () => (d.prepare("SELECT value FROM settings WHERE key = 'install.id'").get() as { value: string } | undefined)?.value;
  let id = read();
  if (!id) {
    d.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('install.id', ?)").run(crypto.randomBytes(16).toString("hex"));
    id = read();
  }
  return id!;
}
