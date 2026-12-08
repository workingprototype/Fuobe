import "server-only";
import crypto from "node:crypto";
import { db } from "./db";

/**
 * The runs linked apps asked for (the linked apps' API, `POST /api/v1/runs`). An app gives every run an id of its own
 * (`requestId`), and a linked app's request id is in `linked_runs` once: the table's unique key (the app's grant and
 * the id), so the same id answers with the same run however often it is sent, from two requests at once, and after a
 * restart. The ids are the app's own: the same id from another app of the account, or from its browser, is another
 * request.
 *
 * The row is written in the step that makes the run's rows (POST /api/generations, inside its one transaction): `claim`
 * before they are made, `keep` with their ids after. A second request with the same id finds the key taken there, and
 * nothing is made for it.
 */

export interface LinkRun {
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

const toRun = (r: Row): LinkRun => ({ id: r.id, accountId: r.account_id, grantId: r.grant_id, requestId: r.request_id, generationIds: idsOf(r.generation_ids), createdAt: r.created_at });

const newId = () => crypto.randomBytes(10).toString("hex");

/**
 * The id this Fuobe's own run route knows a linked app's request by (its press id, run-requests.ts): made from the
 * app's grant and its request id, so it is never the id a browser's press or another app sent.
 */
export const linkPressId = (grantId: string, requestId: string): string => `app_${crypto.createHash("sha256").update(`${grantId}\n${requestId}`).digest("hex").slice(0, 40)}`;

declare global {
  var __fuobeLinkRunsSwept: number | undefined;
}

const SWEEP_MS = 60 * 60_000;
/** A request id whose run is gone is the same request for this long; then the id is free again. */
export const GONE_KEEP_MS = 30 * 24 * 3_600_000;

/** Rows whose runs are gone leave with the next run asked for, once an hour. */
function sweepGone(now: number): void {
  if (now - (globalThis.__fuobeLinkRunsSwept ?? 0) < SWEEP_MS) return;
  globalThis.__fuobeLinkRunsSwept = now;
  forgetGoneLinkRuns(now);
}

/** Forget the runs none of whose rows are stored any more, asked for more than GONE_KEEP_MS ago. How many went. */
export function forgetGoneLinkRuns(now = Date.now()): number {
  return db()
    .prepare(
      "DELETE FROM linked_runs WHERE created_at <= ? AND NOT EXISTS (SELECT 1 FROM json_each(COALESCE(linked_runs.generation_ids, '[]')) j JOIN generations g ON g.id = j.value)",
    )
    .run(now - GONE_KEEP_MS).changes;
}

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
      const now = Date.now();
      sweepGone(now);
      const made = db()
        .prepare("INSERT INTO linked_runs (id, account_id, grant_id, request_id, generation_ids, created_at) VALUES (?, ?, ?, ?, NULL, ?) ON CONFLICT (grant_id, request_id) DO NOTHING")
        .run(newId(), ask.accountId, ask.grantId, ask.requestId, now);
      ask.claimed = made.changes === 1;
      return ask.claimed;
    },
    keep(generationIds) {
      db().prepare("UPDATE linked_runs SET generation_ids = ? WHERE grant_id = ? AND request_id = ?").run(JSON.stringify(generationIds), ask.grantId, ask.requestId);
    },
  };
}

/**
 * The run of a request id, with the rows this Fuobe answered it with: kept when the id has no run yet (an answer that
 * came from rows made before, which the claim above never saw), else the one it has is the answer.
 */
export function linkRunFor(ask: LinkAsk, generationIds: string[], now = Date.now()): LinkRun | null {
  db()
    .prepare("INSERT INTO linked_runs (id, account_id, grant_id, request_id, generation_ids, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (grant_id, request_id) DO NOTHING")
    .run(newId(), ask.accountId, ask.grantId, ask.requestId, JSON.stringify(generationIds), now);
  return linkRunByRequest(ask);
}

/** The run a linked app's request id has, or null. */
export function linkRunByRequest(ask: Pick<LinkAsk, "accountId" | "grantId" | "requestId">): LinkRun | null {
  const r = db().prepare("SELECT * FROM linked_runs WHERE grant_id = ? AND request_id = ? AND account_id = ?").get(ask.grantId, ask.requestId, ask.accountId) as Row | undefined;
  return r ? toRun(r) : null;
}

/** An account's run by its id on the linked apps' API, or null (also for another account's). */
export function linkRunById(accountId: string, id: string): LinkRun | null {
  const r = db().prepare("SELECT * FROM linked_runs WHERE id = ? AND account_id = ?").get(id, accountId) as Row | undefined;
  return r ? toRun(r) : null;
}

/** Where a list goes on from: the last run an earlier page ended with (none: from the first). */
export interface LinkRunsAfter {
  createdAt: number;
  id: string;
}

/**
 * The runs one linked app asked for, oldest first, after `after`: at most `limit`. Only the app's own rows are walked,
 * and a run none of whose rows are in the account's library any more is left out.
 */
export function linkRunsOfGrant(accountId: string, grantId: string, after: LinkRunsAfter | null, limit: number): LinkRun[] {
  const rows = db()
    .prepare(
      `SELECT * FROM linked_runs
       WHERE grant_id = ? AND account_id = ? AND (created_at > ? OR (created_at = ? AND id > ?))
         AND EXISTS (
           SELECT 1 FROM json_each(COALESCE(linked_runs.generation_ids, '[]')) j JOIN generations g ON g.id = j.value
           WHERE NOT EXISTS (SELECT 1 FROM generation_trash t WHERE t.generation_id = g.id AND t.deleted_at IS NOT NULL)
         )
       ORDER BY created_at, id LIMIT ?`,
    )
    .all(grantId, accountId, after?.createdAt ?? -1, after?.createdAt ?? -1, after?.id ?? "", Math.max(1, Math.min(500, Math.floor(limit)))) as Row[];
  return rows.map(toRun);
}

/**
 * A run this Fuobe made again by itself (in another place, or with the account's key) goes on as the same run for the
 * app that asked for it: the rows that were replaced (`from`) leave it, and the rows made in their place (`to`) join
 * it. The run keeps its id, and reads as waiting or working again.
 */
export function linkRunsFollow(accountId: string, from: readonly string[], to: readonly string[]): void {
  if (!from.length || !to.length) return;
  const rows = db()
    .prepare(`SELECT DISTINCT l.id, l.generation_ids FROM linked_runs l, json_each(COALESCE(l.generation_ids, '[]')) j WHERE l.account_id = ? AND j.value IN (${from.map(() => "?").join(",")})`)
    .all(accountId, ...from) as Pick<Row, "id" | "generation_ids">[];
  const set = db().prepare("UPDATE linked_runs SET generation_ids = ? WHERE id = ?");
  for (const r of rows) {
    const kept = idsOf(r.generation_ids).filter((id) => !from.includes(id));
    set.run(JSON.stringify([...kept, ...to.filter((id) => !kept.includes(id))]), r.id);
  }
}

/** An account that is deleted takes its runs' request ids with it. */
export function forgetLinkRuns(accountId: string): void {
  db().prepare("DELETE FROM linked_runs WHERE account_id = ?").run(accountId);
}
