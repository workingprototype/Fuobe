import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./db";

/**
 * This install's id: 22 random characters made the first time it is asked for, kept in data/install.id. It names no
 * person, address or computer: a linked Fuobe tells two installs of the same app apart by it.
 */

declare global {
  var __fuobeInstallId: { file: string; id: string } | undefined;
}

const SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

const idFile = () => path.join(DATA_DIR, "install.id");

function readId(file: string): string | null {
  try {
    const id = fs.readFileSync(file, "utf8").trim();
    return SHAPE.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function installId(): string {
  const file = idFile();
  const kept = globalThis.__fuobeInstallId;
  if (kept?.file === file) return kept.id;
  let id = readId(file);
  if (!id) {
    const made = crypto.randomBytes(16).toString("base64url");
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      // "wx": only when no other process made it first; then that one is read.
      fs.writeFileSync(file, made, { flag: "wx", mode: 0o600 });
    } catch (e) {
      // A file that is there and isn't an id is written over.
      if ((e as NodeJS.ErrnoException).code === "EEXIST" && !readId(file)) {
        try {
          fs.writeFileSync(file, made, { mode: 0o600 });
        } catch {
          // Kept for this process only.
        }
      }
    }
    id = readId(file) ?? made;
  }
  globalThis.__fuobeInstallId = { file, id };
  return id;
}
