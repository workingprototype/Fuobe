import "server-only";
import { remoteDb, remotePlaceName, remoteTablesExist } from "./remote-link";

/**
 * What a run on the linked Fuobe shows beside its own row while it goes (remote-runs.ts keeps it): its place in line
 * or what it waits for, and the address of its latest preview picture.
 */
export interface RemoteRunView {
  queue?: { place: number; etaSeconds: number | null; waitsFor?: string };
  preview?: string;
}

/** The name of the linked Fuobe a run went to, as people read it. */
export function remotePlaceOf(id: string): string {
  const host = remoteTablesExist() ? (remoteDb().prepare("SELECT host FROM remote_runs WHERE id = ?").pluck().get(id) as string | undefined) : undefined;
  return host ? remotePlaceName(host) : "A linked Fuobe";
}

/** How long a failed run says that its move waits for the person (ASKS below). */
export const MOVE_ASKS_MS = 15 * 60_000;

/**
 * A run that failed on the person's own GPU and was made again on the linked Fuobe: the run made there (`movedTo`).
 * One the linked Fuobe would take once the person has read what it says of the run (`moveAsks`, for a while after it
 * failed): their page shows them that, and nothing is sent before their press.
 */
export function remoteMoved(id: string, now = Date.now()): { movedTo: string } | { moveAsks: true } | Record<string, never> {
  if (!remoteTablesExist()) return {};
  const to = remoteDb().prepare("SELECT id FROM remote_runs WHERE moved_from = ?").pluck().get(id) as string | undefined;
  if (to) return { movedTo: to };
  const asked = remoteDb().prepare("SELECT at FROM remote_asks WHERE id = ?").pluck().get(id) as number | undefined;
  return asked && now - asked < MOVE_ASKS_MS ? { moveAsks: true } : {};
}

export function remoteRunView(id: string, status: string): RemoteRunView {
  if (!remoteTablesExist()) return {};
  const row = remoteDb().prepare("SELECT line_json, held_json FROM remote_runs WHERE id = ?").get(id) as { line_json: string | null; held_json: string | null } | undefined;
  if (!row) return {};
  try {
    const line = row.line_json ? (JSON.parse(row.line_json) as { place?: unknown; etaSeconds?: unknown; waitsFor?: unknown; previewAt?: unknown }) : null;
    if (!line) return {};
    if (status === "running") return typeof line.previewAt === "string" && /^[\w-]{1,40}$/.test(line.previewAt) ? { preview: `/api/generations/${encodeURIComponent(id)}/preview?at=${line.previewAt}` } : {};
    if (status !== "queued") return {};
    const waitsFor = typeof line.waitsFor === "string" && line.waitsFor ? line.waitsFor.slice(0, 200) : undefined;
    const place = typeof line.place === "number" && Number.isFinite(line.place) ? line.place : 0;
    if (!waitsFor && place < 1) return {};
    return { queue: { place, etaSeconds: typeof line.etaSeconds === "number" && Number.isFinite(line.etaSeconds) ? line.etaSeconds : null, ...(waitsFor && { waitsFor }) } };
  } catch {
    return {};
  }
}
