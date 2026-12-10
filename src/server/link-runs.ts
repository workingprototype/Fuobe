import "server-only";
import crypto from "node:crypto";
import { db } from "./db";

/**
 * The runs linked apps asked for (the linked apps' API, `POST /api/v1/runs`). An app gives every run an id of its own
 * (`requestId`), and a linked app's request id is in `linked_runs` once: the table's unique key (the app's key and the
 * id), so the same id answers with the same run however often it is sent, from two requests at once, after a restart,
 * and after the app signs in again. The app's key is the same for every link of one install of an app to the account
 * (account-apps.ts appKeyOf; an app that names no install: its link). The ids are the app's own: the same id from
 * another app of the account, or from its browser, is another request.
 *
 * The row is written in the step that makes the run's rows (POST /api/generations, inside its one transaction): `claim`
 * before they are made, `keep` with their ids after. A second request with the same id finds the key taken there, and
 * nothing is made for it. That step reads and writes single rows by their keys only: nothing in it grows with the
 * table. `linked_run_rows` says which run a row belongs to, so a run that is made again is found by its row.
 */

export interface LinkRun {
  /** The run's id on the linked apps' API. */
  id: string;
  accountId: string;
  /** The link of the app that asked. */
  grantId: string;
  /** The app that asked, across its links (account-apps.ts appKeyOf). */
  appKey: string;
  requestId: string;
  /** The rows this Fuobe made for it. */
  generationIds: string[];
  createdAt: number;
}

interface Row {
  id: string;
  account_id: string;
  grant_id: string;
  app_key: string | null;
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

const toRun = (r: Row): LinkRun => ({
  id: r.id,
  accountId: r.account_id,
  grantId: r.grant_id,
  appKey: r.app_key ?? r.grant_id,
  requestId: r.request_id,
  generationIds: idsOf(r.generation_ids),
  createdAt: r.created_at,
});

const newId = () => crypto.randomBytes(10).toString("hex");

/**
 * The id this Fuobe's own run route knows a linked app's request by (its press id, run-requests.ts): made from the
 * app's key and its request id, so it is never the id a browser's press or another app sent.
 */
export const linkPressId = (appKey: string, requestId: string): string => `app_${crypto.createHash("sha256").update(`${appKey}\n${requestId}`).digest("hex").slice(0, 40)}`;

/** Where a list, or the walk that forgets gone runs, goes on from: the last run before (none: from the first). */
export interface LinkRunsAfter {
  createdAt: number;
  id: string;
}

/** The reads here that go through many rows, each along an index from where the last one stopped (tests hold their plans). */
export const LINK_RUN_SQL = {
  /** One app's runs, oldest first, after a run (the app's key, after: created_at and id, account, how many). */
  list: `SELECT * FROM linked_runs
     WHERE app_key = ? AND (created_at, id) > (?, ?) AND account_id = ?
       AND EXISTS (
         SELECT 1 FROM json_each(COALESCE(linked_runs.generation_ids, '[]')) j JOIN generations g ON g.id = j.value
         WHERE NOT EXISTS (SELECT 1 FROM generation_trash t WHERE t.generation_id = g.id AND t.deleted_at IS NOT NULL)
       )
     ORDER BY created_at, id LIMIT ?`,
  /** A part of every app's runs asked for before a time, oldest first, each with whether all its rows are gone (after: created_at and id, before, how many). */
  part: `SELECT l.id, l.created_at, NOT EXISTS (SELECT 1 FROM json_each(COALESCE(l.generation_ids, '[]')) j JOIN generations g ON g.id = j.value) AS gone
     FROM linked_runs l WHERE (l.created_at, l.id) > (?, ?) AND l.created_at <= ? ORDER BY l.created_at, l.id LIMIT ?`,
  /**
   * The runs of an account that hold one of these rows (account, then the rows). CROSS JOIN: the rows are looked up
   * first and each one's run after, whatever the database would choose (it may read all the account's runs instead).
   */
  holders: (rows: number) =>
    `SELECT DISTINCT l.id, l.generation_ids FROM linked_run_rows r CROSS JOIN linked_runs l ON l.id = r.run_id WHERE l.account_id = ? AND r.generation_id IN (${Array.from({ length: rows }, () => "?").join(",")})`,
};

declare global {
  /** The walk that forgets gone runs: when its last part ran, where the next part goes on from, and when a walk last reached the end. */
  var __fuobeLinkRunsSweep: { at: number; after: LinkRunsAfter | null; doneAt: number } | undefined;
}

/** A walk starts an hour after the last one ended, and goes on a part at a time. */
const SWEEP_MS = 60 * 60_000;
const SWEEP_PART = 500;
const SWEEP_PART_MS = 5000;
/** A request id whose run is gone is the same request for this long; then the id is free again. */
export const GONE_KEEP_MS = 30 * 24 * 3_600_000;

/** Which run a row belongs to. */
function noteRows(runId: string, generationIds: readonly string[]): void {
  const note = db().prepare("INSERT INTO linked_run_rows (generation_id, run_id) VALUES (?, ?) ON CONFLICT DO NOTHING");
  for (const id of generationIds) note.run(id, runId);
}

/** One part of the walk: the runs in it none of whose rows are stored any more are forgotten. Where the next part goes on from (null: the walk is at its end). */
function sweepPart(now: number, after: LinkRunsAfter | null, limit: number): { forgotten: number; next: LinkRunsAfter | null } {
  return db().transaction(() => {
    const rows = db().prepare(LINK_RUN_SQL.part).all(after?.createdAt ?? -1, after?.id ?? "", now - GONE_KEEP_MS, limit) as { id: string; created_at: number; gone: number }[];
    const gone = rows.filter((r) => r.gone);
    const forgetRows = db().prepare("DELETE FROM linked_run_rows WHERE run_id = ?");
    const forget = db().prepare("DELETE FROM linked_runs WHERE id = ?");
    for (const r of gone) {
      forgetRows.run(r.id);
      forget.run(r.id);
    }
    const last = rows.at(-1);
    return { forgotten: gone.length, next: last && rows.length >= limit ? { createdAt: last.created_at, id: last.id } : null };
  })();
}

/**
 * Rows whose runs are gone leave a part at a time, as apps ask for runs: never in the step that makes a run, and never
 * the whole table at once.
 */
function sweepGone(now: number): void {
  const s = (globalThis.__fuobeLinkRunsSweep ??= { at: 0, after: null, doneAt: 0 });
  if (s.after ? now - s.at < SWEEP_PART_MS : now - s.doneAt < SWEEP_MS) return;
  s.at = now;
  try {
    s.after = sweepPart(now, s.after, SWEEP_PART).next;
  } catch (e) {
    s.after = null;
    console.warn(`[fuobe] Couldn't forget linked apps' runs that are gone: ${(e as Error).message}`);
  }
  if (!s.after) s.doneAt = now;
}

/** Forget the runs none of whose rows are stored any more, asked for more than GONE_KEEP_MS ago: all of them, part by part. How many went. */
export function forgetGoneLinkRuns(now = Date.now(), part = SWEEP_PART): number {
  let forgotten = 0;
  let after: LinkRunsAfter | null = null;
  do {
    const p = sweepPart(now, after, Math.max(1, part));
    forgotten += p.forgotten;
    after = p.next;
  } while (after);
  return forgotten;
}

/** Who asks for a run (the account, the app's link and the app across its links), and by which id. */
export interface LinkAsk {
  accountId: string;
  grantId: string;
  appKey: string;
  requestId: string;
}

/** A request's part in the step that makes its run. */
export interface LinkClaim {
  /** Take the request id for this run. False when it has a run already: nothing is to be made. */
  claim(): boolean;
  /** The rows made for it, kept with the claim. */
  keep(generationIds: string[]): void;
}

const ASKS = new WeakMap<Request, LinkAsk & { claimed?: boolean; runId?: string }>();

/** Note on a request this server makes for a linked app which run it asks for (the request id is the app's). */
export function askLinkRun(request: Request, ask: LinkAsk): void {
  ASKS.set(request, { ...ask });
  sweepGone(Date.now());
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
      const id = newId();
      // Taken already under the app's key (by any of its links), or by this link: nothing is made.
      const made = db()
        .prepare("INSERT INTO linked_runs (id, account_id, grant_id, app_key, request_id, generation_ids, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?) ON CONFLICT DO NOTHING")
        .run(id, ask.accountId, ask.grantId, ask.appKey, ask.requestId, Date.now());
      ask.claimed = made.changes === 1;
      if (ask.claimed) ask.runId = id;
      return ask.claimed;
    },
    keep(generationIds) {
      db().prepare("UPDATE linked_runs SET generation_ids = ? WHERE app_key = ? AND request_id = ? AND account_id = ?").run(JSON.stringify(generationIds), ask.appKey, ask.requestId, ask.accountId);
      const runId =
        ask.runId ?? (db().prepare("SELECT id FROM linked_runs WHERE app_key = ? AND request_id = ? AND account_id = ?").pluck().get(ask.appKey, ask.requestId, ask.accountId) as string | undefined);
      if (runId) noteRows(runId, generationIds);
    },
  };
}

/**
 * The run of a request id, with the rows this Fuobe answered it with: kept when the id has no run yet (an answer that
 * came from rows made before, which the claim above never saw), else the one it has is the answer.
 */
export function linkRunFor(ask: LinkAsk, generationIds: string[], now = Date.now()): LinkRun | null {
  const id = newId();
  db().transaction(() => {
    const made = db()
      .prepare("INSERT INTO linked_runs (id, account_id, grant_id, app_key, request_id, generation_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
      .run(id, ask.accountId, ask.grantId, ask.appKey, ask.requestId, JSON.stringify(generationIds), now);
    if (made.changes === 1) noteRows(id, generationIds);
  })();
  return linkRunByRequest(ask);
}

/** The run a linked app's request id has (asked for by any of the app's links), or null. */
export function linkRunByRequest(ask: Pick<LinkAsk, "accountId" | "appKey" | "requestId">): LinkRun | null {
  const r = db().prepare("SELECT * FROM linked_runs WHERE app_key = ? AND request_id = ? AND account_id = ?").get(ask.appKey, ask.requestId, ask.accountId) as Row | undefined;
  return r ? toRun(r) : null;
}

/** An account's run by its id on the linked apps' API, or null (also for another account's). */
export function linkRunById(accountId: string, id: string): LinkRun | null {
  const r = db().prepare("SELECT * FROM linked_runs WHERE id = ? AND account_id = ?").get(id, accountId) as Row | undefined;
  return r ? toRun(r) : null;
}

/**
 * The runs one linked app asked for (by any of its links: its key), oldest first, after `after`: at most `limit`. The
 * app's own rows are read from where the last page stopped, and a run none of whose rows are in the account's library
 * any more is left out.
 */
export function linkRunsOfApp(accountId: string, appKey: string, after: LinkRunsAfter | null, limit: number): LinkRun[] {
  const rows = db()
    .prepare(LINK_RUN_SQL.list)
    .all(appKey, after?.createdAt ?? -1, after?.id ?? "", accountId, Math.max(1, Math.min(500, Math.floor(limit)))) as Row[];
  return rows.map(toRun);
}

/**
 * A run this Fuobe made again by itself (in another place, or with the account's key) goes on as the same run for the
 * app that asked for it: the rows that were replaced (`from`) leave it, and the rows made in their place (`to`) join
 * it. The run keeps its id, and reads as waiting or working again.
 */
export function linkRunsFollow(accountId: string, from: readonly string[], to: readonly string[]): void {
  if (!from.length || !to.length) return;
  // Found by the rows themselves: only the runs that hold one of them are read.
  const rows = db().prepare(LINK_RUN_SQL.holders(from.length)).all(accountId, ...from) as Pick<Row, "id" | "generation_ids">[];
  const set = db().prepare("UPDATE linked_runs SET generation_ids = ? WHERE id = ?");
  const leave = db().prepare("DELETE FROM linked_run_rows WHERE run_id = ? AND generation_id = ?");
  for (const r of rows) {
    const kept = idsOf(r.generation_ids).filter((id) => !from.includes(id));
    set.run(JSON.stringify([...kept, ...to.filter((id) => !kept.includes(id))]), r.id);
    for (const id of from) leave.run(r.id, id);
    noteRows(r.id, to);
  }
}

/** An account that is deleted takes its runs' request ids with it. */
export function forgetLinkRuns(accountId: string): void {
  db().transaction(() => {
    db().prepare("DELETE FROM linked_run_rows WHERE run_id IN (SELECT id FROM linked_runs WHERE account_id = ?)").run(accountId);
    db().prepare("DELETE FROM linked_runs WHERE account_id = ?").run(accountId);
  })();
}
