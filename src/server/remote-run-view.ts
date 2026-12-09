import "server-only";
import { remoteDb, remoteTablesExist } from "./remote-link";

/**
 * What a run on the linked Fuobe shows beside its own row while it goes (remote-runs.ts keeps it): its place in line
 * or what it waits for, and the address of its latest preview picture.
 */
export interface RemoteRunView {
  queue?: { place: number; etaSeconds: number | null; waitsFor?: string };
  preview?: string;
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
