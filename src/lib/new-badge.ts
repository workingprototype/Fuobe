/**
 * "New" for 30 days from the day a thing went live: the studios in the navigation (nav-model.ts) and every model
 * (ModelDef.added). Pure: whoever shows a badge passes its own clock, so a page made days ago drops the badge on time and
 * the server and the browser agree.
 */

export const NEW_DAYS = 30;
const DAY_MS = 86_400_000;

/**
 * The time a "New" badge is read at, as with a launch price (catalog/promo.ts PriceClock): a time in ms; undefined, the
 * clock now (the server at request time); null where no clock may be read (a page prerendering at build time, the browser
 * before it hydrates): then nothing is new.
 */
export type NewClock = number | null | undefined;

/** The day a "New" badge that started on `added` (YYYY-MM-DD, UTC) ends: 30 days on. */
export const newUntil = (added: string): string => new Date(Date.parse(added) + NEW_DAYS * DAY_MS).toISOString().slice(0, 10);

/** Whether something that went live on `added` (YYYY-MM-DD, UTC) is new at `now`: for 30 days from that day. */
export function isNewSince(added: string | undefined, now: NewClock): boolean {
  if (!added || now === null) return false;
  const start = Date.parse(added);
  const at = now ?? Date.now();
  return Number.isFinite(start) && start <= at && at < start + NEW_DAYS * DAY_MS;
}

/** Whether a model shows "New" at `now`: for 30 days from the day it went live (ModelDef.added). */
export const isNewModel = (m: { added?: string }, now: NewClock): boolean => isNewSince(m.added, now);
