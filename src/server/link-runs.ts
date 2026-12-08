import "server-only";
import crypto from "node:crypto";
import { db } from "./db";

/**
 * The runs linked apps asked for (the linked apps' API, `POST /api/v1/runs`). An app gives every run an id of its own
 * (`requestId`), and an account's request id is in `link_runs` once: the table's unique key, so the same id answers with
 * the same run however often it is sent, from two requests at once, and after a restart.
 *
 * The row is written in the step that makes the run's rows (POST /api/generations, inside its one transaction): `claim`
 * before they are made, `keep` with their ids after. A second request with the same id finds the key taken there, and
 * nothing is made for it.
 */

export interface LinkRun {
  /** Its place in the order runs were asked for: the list's cursor. */
  seq: number;
  /** The run's id on the linked apps' API. */
  id: string;
  accountId: string;
  /** The linked app that asked. */
  grantId: string;
  requestId: string;
  /** The rows this Fuobe made for it. */
  generationIds: string[];
  createdAt: number;
}

interface Row {
  seq: number;
  id: string;
  account_id: string;
  grant_id: string;
  request_id: string;
  generation_ids: string | null;
  created_at: number;
}

function idsOf(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const toRun = (r: Row): LinkRun => ({ seq: r.seq, id: r.id, accountId: r.account_id, grantId: r.grant_id, requestId: r.request_id, generationIds: idsOf(r.generation_ids), createdAt: r.created_at });

const newId = () => crypto.randomBytes(10).toString("hex");

/** Who asks for a run, and by which id. */
export interface LinkAsk {
  accountId: string;
  grantId: string;
  requestId: string;
}

/** A request's part in the step that makes its run. */
export interface LinkClaim {
  /** Take the request id for this run. False when it has a run already: nothing is to be made. */
  claim(): boolean;
  /** The rows made for it, kept with the claim. */
  keep(generationIds: string[]): void;
}

const ASKS = new WeakMap<Request, LinkAsk & { claimed?: boolean }>();

/** Note on a request this server makes for a linked app which run it asks for (the request id is the app's). */
export function askLinkRun(request: Request, ask: LinkAsk): void {
  ASKS.set(request, { ...ask });
}

/** Whether this request's own claim made the run (false: it was there already, or nothing was made). */
export const linkRunClaimed = (request: Request): boolean => !!ASKS.get(request)?.claimed;

/**
 * For the step that makes a run's rows: the claim of the linked app's request id, when the request is one a linked app
 * asked for. Undefined for every other request.
 */
export function linkClaimOf(request: Request): LinkClaim | undefined {
  const ask = ASKS.get(request);
  if (!ask) return undefined;
  return {
    claim() {
      const made = db()
        .prepare("INSERT INTO link_runs (id, account_id, grant_id, request_id, generation_ids, created_at) VALUES (?, ?, ?, ?, NULL, ?) ON CONFLICT (account_id, request_id) DO NOTHING")
        .run(newId(), ask.accountId, ask.grantId, ask.requestId, Date.now());
      ask.claimed = made.changes === 1;
      return ask.claimed;
    },
    keep(generationIds) {
      db().prepare("UPDATE link_runs SET generation_ids = ? WHERE account_id = ? AND request_id = ?").run(JSON.stringify(generationIds), ask.accountId, ask.requestId);
    },
  };
}

/**
 * The run of a request id, with the rows this Fuobe answered it with: kept when the id has no run yet (an answer that
 * came from rows made before, which the claim above never saw), else the one it has is the answer.
 */
export function linkRunFor(ask: LinkAsk, generationIds: string[], now = Date.now()): LinkRun | null {
  db()
    .prepare("INSERT INTO link_runs (id, account_id, grant_id, request_id, generation_ids, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (account_id, request_id) DO NOTHING")
    .run(newId(), ask.accountId, ask.grantId, ask.requestId, JSON.stringify(generationIds), now);
  return linkRunByRequest(ask.accountId, ask.requestId);
}

/** The run an account's request id has, or null. */
export function linkRunByRequest(accountId: string, requestId: string): LinkRun | null {
  const r = db().prepare("SELECT * FROM link_runs WHERE account_id = ? AND request_id = ?").get(accountId, requestId) as Row | undefined;
  return r ? toRun(r) : null;
}

/** An account's run by its id on the linked apps' API, or null (also for another account's). */
export function linkRunById(accountId: string, id: string): LinkRun | null {
  const r = db().prepare("SELECT * FROM link_runs WHERE id = ? AND account_id = ?").get(id, accountId) as Row | undefined;
  return r ? toRun(r) : null;
}

/** The runs one linked app asked for, oldest first, after `afterSeq`: at most `limit`. */
export function linkRunsOfGrant(accountId: string, grantId: string, afterSeq: number, limit: number): LinkRun[] {
  const rows = db()
    .prepare("SELECT * FROM link_runs WHERE grant_id = ? AND account_id = ? AND seq > ? ORDER BY seq LIMIT ?")
    .all(grantId, accountId, afterSeq, Math.max(1, Math.min(500, Math.floor(limit)))) as Row[];
  return rows.map(toRun);
}

/** An account that is deleted takes its runs' request ids with it. */
export function forgetLinkRuns(accountId: string): void {
  db().prepare("DELETE FROM link_runs WHERE account_id = ?").run(accountId);
}
