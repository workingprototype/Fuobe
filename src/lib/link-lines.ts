/**
 * What this Fuobe says about a run before and after Run, and in the account menu, as the linked apps' API (`/api/v1/`)
 * passes it on: lines, links and buttons to show as they are. Pure: no DOM and no `node:` modules.
 *
 * Nothing here is worked out and no word is added. Every text is one this Fuobe's own pages show in the same place,
 * and every address is a full one: a path on this Fuobe made whole with its own address, or the https address it was
 * given. Anything else is left out.
 */
import type { V1Needs } from "./link-v1";

/** A line to show, with the smaller line under it when there is one. */
export interface V1Line {
  text: string;
  sub?: string;
}

/** A link to open in a browser: its words and its full address. */
export interface V1Link {
  label: string;
  url: string;
}

/** A button: its words, the line shown with it, and the key a press sends (`POST /api/v1/button`). */
export interface V1Button {
  key: string;
  label: string;
  text?: string;
}

/** A value an app keeps as it is and sends back unchanged with the run it then starts. Never read by an app. */
export type V1Shown = Record<string, unknown>;

/** The price a value to send back is made from: what this Fuobe's run route reads beside a request. */
export interface V1Price {
  amount: number;
  priceVersion: string;
}

/** Makes the value an app sends back with a run from the price this Fuobe showed for it (the server signs it). */
export type ShownMaker = (price: V1Price) => V1Shown;

/** How a card looks, when this Fuobe says. */
export const V1_CARD_TONES = ["info"] as const;
/** How a line of the account menu looks, when this Fuobe says. */
export const V1_LINE_TONES = ["normal", "warn", "full", "calm"] as const;

/**
 * The card this Fuobe's own page opens when a run isn't started as asked: every part is optional. `lines` and `shown`
 * come with a run that can be sent again as it is: the lines to show, and the value to send back with it.
 */
export interface V1Card {
  title?: string;
  text?: string;
  tone?: (typeof V1_CARD_TONES)[number];
  /** Up to two more links, shown before `link`. */
  links?: V1Link[];
  link?: V1Link;
  button?: V1Button;
  lines?: V1Line[];
  shown?: V1Shown;
}

/** `POST /api/v1/runs/check`: what this Fuobe says of a run before it is started. */
export interface V1Check {
  /** Whether Run is on for this run now. */
  run: boolean;
  /** The lines beside Run (none: nothing to show). */
  lines: V1Line[];
  /** Where the run would stand in line (1 is next) and, when known, the wait in seconds, about. */
  line?: { place: number; waitSeconds?: number };
  link?: V1Link;
  button?: V1Button;
  /** Sent back unchanged as the run's `shown`. */
  shown?: V1Shown;
  /** Run is off because the run goes elsewhere: what it runs on. */
  needs?: V1Needs;
}

/** A line of the account menu: its label and words, a bar (0 to 100), a note under it, a picture's full address. */
export interface V1BalanceLine {
  label: string;
  text: string;
  bar?: number;
  tone?: (typeof V1_LINE_TONES)[number];
  note?: string;
  picture?: string;
}

/** `GET /api/v1/balance`: the account menu's lines as this Fuobe gives them (nothing to show: `lines` is empty). */
export interface V1Balance {
  chip?: string;
  text?: string;
  sub?: string;
  lines: V1BalanceLine[];
  link?: V1Link;
  button?: V1Button;
}

// ---------------------------------------------------------------------------
// Words and addresses, checked

/** Words to show: a string within `max`, trimmed, with no control characters. */
export function words(v: unknown, max: number): string | undefined {
  if (typeof v !== "string" || v.length > max) return undefined;
  const t = v.trim();
  return t && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(t) ? t : undefined;
}

/** This Fuobe's own address as an origin (`https://host`), or null when it isn't one. */
function cleanOrigin(origin: string): string | null {
  try {
    const u = new URL(origin);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin !== "null" ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * An address as an app opens it: a path on this Fuobe made whole with `origin`, or an https address as it is.
 * `sameSite`: only a path on this Fuobe. Undefined for anything else.
 */
export function fullUrl(origin: string, raw: unknown, o: { sameSite?: boolean } = {}): string | undefined {
  if (typeof raw !== "string" || !raw || raw.length > 500 || /[\u0000- \u007f\\]/.test(raw)) return undefined;
  if (raw.startsWith("/")) {
    const site = cleanOrigin(origin);
    return site && !raw.startsWith("//") ? `${site}${raw}` : undefined;
  }
  if (o.sameSite) return undefined;
  try {
    return new URL(raw).protocol === "https:" ? raw : undefined;
  } catch {
    return undefined;
  }
}

export function linkOf(origin: string, v: unknown): V1Link | undefined {
  const a = (v ?? {}) as { label?: unknown; url?: unknown };
  const label = words(a.label, 80);
  const url = fullUrl(origin, a.url);
  return label && url ? { label, url } : undefined;
}

/** The key a button's press sends. */
export const BUTTON_KEY = /^[\w.:-]{1,80}$/;

export function buttonOf(v: unknown): V1Button | undefined {
  const o = (v ?? {}) as { key?: unknown; label?: unknown; text?: unknown };
  const label = words(o.label, 80);
  if (typeof o.key !== "string" || !BUTTON_KEY.test(o.key) || !label) return undefined;
  const text = words(o.text, 600);
  return { key: o.key, label, ...(text && { text }) };
}

// ---------------------------------------------------------------------------
// Beside Run

/** What this Fuobe's own check before Run answers of a run on its GPUs (the parts passed on). */
interface Quoted {
  allowed?: unknown;
  amount?: unknown;
  priceVersion?: unknown;
  text?: unknown;
  sub?: unknown;
  action?: unknown;
  offer?: unknown;
}

/** The lines beside Run, as given. */
export function linesOf(quote: unknown): V1Line[] {
  const q = (quote ?? {}) as Quoted;
  const text = words(q.text, 600);
  if (!text) return [];
  const sub = words(q.sub, 600);
  return [{ text, ...(sub && { sub }) }];
}

/**
 * The price a value to send back is made from: what the run route reads beside a request, as this Fuobe gave it. None
 * for a run that isn't allowed, and none when this Fuobe gave the empty value (it has nothing for the app to send back).
 */
export function shownOf(quote: unknown): V1Price | undefined {
  const q = (quote ?? {}) as Quoted;
  if (q.allowed === false) return undefined;
  if (!(typeof q.amount === "number" && Number.isFinite(q.amount) && q.amount >= 0 && typeof q.priceVersion === "string" && q.priceVersion.length <= 200)) return undefined;
  return q.amount === 0 && q.priceVersion === "" ? undefined : { amount: q.amount, priceVersion: q.priceVersion };
}

/** The place in line this Fuobe's own check before Run gives, for a run that would enter the line now. */
function lineOf(line: unknown): V1Check["line"] {
  const l = (line ?? {}) as { place?: unknown; etaSeconds?: unknown; unknown?: unknown; held?: unknown };
  if (l.held || typeof l.place !== "number" || !Number.isFinite(l.place) || l.place < 1) return undefined;
  const known = !l.unknown && typeof l.etaSeconds === "number" && Number.isFinite(l.etaSeconds);
  return { place: Math.round(l.place), ...(known && { waitSeconds: Math.max(0, Math.round(l.etaSeconds as number)) }) };
}

/**
 * The answer of `POST /api/v1/runs/check`, from this Fuobe's own check before Run for the run (`answer`: its body).
 * `shown`: makes the value for the app to send back, when this Fuobe has one (none: it gives none). `needs`: what the
 * run runs on, when it goes elsewhere.
 */
export function checkOf(origin: string, answer: unknown, o: { shown?: ShownMaker; needs?: V1Needs }): V1Check {
  const a = (answer ?? {}) as { place?: unknown; quote?: Quoted; line?: { note?: unknown } };
  const q = a.place === "pool" && a.quote && typeof a.quote === "object" ? a.quote : null;
  if (!q) return { run: true, lines: [] };
  const run = q.allowed !== false;
  const note = run ? words(a.line?.note, 600) : undefined;
  const line = run ? lineOf(a.line) : undefined;
  const link = linkOf(origin, q.action);
  const button = buttonOf(q.offer);
  const price = run && o.shown ? shownOf(q) : undefined;
  const shown = price && o.shown?.(price);
  return {
    run,
    lines: [...linesOf(q), ...(note ? [{ text: note }] : [])],
    ...(line && { line }),
    ...(link && { link }),
    ...(button && { button }),
    ...(shown && { shown }),
    ...(!run && o.needs && { needs: o.needs }),
  };
}

// ---------------------------------------------------------------------------
// The card

/** What a card is made from: this Fuobe's own answer for a run it didn't start as asked. */
export interface CardSource {
  text?: unknown;
  title?: unknown;
  tone?: unknown;
  links?: unknown;
  action?: unknown;
  offer?: unknown;
  /** A run that can be sent again as it is: this Fuobe's quote for it now. */
  quote?: unknown;
}

/**
 * The card as an app shows it, or undefined when there is nothing to show. `shown`: makes the value to send back with
 * a run that can be sent again as it is (none: the card gives none).
 */
export function cardOf(origin: string, src: CardSource, o: { shown?: ShownMaker } = {}): V1Card | undefined {
  const title = words(src.title, 80);
  const text = words(src.text, 1000);
  const links = (Array.isArray(src.links) ? src.links : [])
    .slice(0, 2)
    .map((l) => linkOf(origin, l))
    .filter((l): l is V1Link => !!l);
  const link = linkOf(origin, src.action);
  const button = buttonOf(src.offer);
  const lines = src.quote ? linesOf(src.quote) : [];
  const price = src.quote && o.shown ? shownOf(src.quote) : undefined;
  const shown = price && o.shown?.(price);
  const card: V1Card = {
    ...(title && { title }),
    ...(text && { text }),
    ...(src.tone === "info" && { tone: "info" as const }),
    ...(links.length && { links }),
    ...(link && { link }),
    ...(button && { button }),
    ...(lines.length && { lines }),
    ...(shown && { shown }),
  };
  return Object.keys(card).length ? card : undefined;
}

// ---------------------------------------------------------------------------
// The account menu

/** The answer of `GET /api/v1/balance`, from what this Fuobe's own account menu shows (null: nothing). */
export function balanceOf(origin: string, given: unknown): V1Balance {
  const b = (given ?? {}) as { chip?: unknown; text?: unknown; sub?: unknown; detail?: unknown; action?: unknown; offer?: unknown };
  const chip = words(b.chip, 80);
  const text = words(b.text, 600);
  const sub = words(b.sub, 600);
  const lines = (Array.isArray(b.detail) ? b.detail : []).slice(0, 40).flatMap((row): V1BalanceLine[] => {
    const r = (row ?? {}) as { label?: unknown; text?: unknown; bar?: unknown; tone?: unknown; note?: unknown; image?: unknown };
    const label = words(r.label, 200);
    const words_ = words(r.text, 600);
    if (!label && !words_) return [];
    const note = words(r.note, 600);
    const picture = fullUrl(origin, r.image, { sameSite: true });
    const tone = V1_LINE_TONES.find((t) => t === r.tone);
    return [
      {
        label: label ?? "",
        text: words_ ?? "",
        ...(typeof r.bar === "number" && Number.isFinite(r.bar) && { bar: Math.max(0, Math.min(100, r.bar)) }),
        ...(tone && { tone }),
        ...(note && { note }),
        ...(picture && { picture }),
      },
    ];
  });
  const link = linkOf(origin, b.action);
  const button = buttonOf(b.offer);
  return { ...(chip && { chip }), ...(text && { text }), ...(sub && { sub }), lines, ...(link && { link }), ...(button && { button }) };
}
