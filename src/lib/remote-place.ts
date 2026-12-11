/**
 * The linked Fuobe: another Fuobe this one signs in to and runs on (FUOBE_REMOTE_URL). The words both sides of the
 * screen share, and what the status says of it. Pure: no DOM and no `node:` modules.
 *
 * Every line about a run's price, usage or limits is the linked Fuobe's own, shown as it was sent: none is written here.
 */
import type { HostedBalance } from "./hosted";

/** The name of a Fuobe from its address, used until it says its own: "studio.example", "studio.lan:3000". */
export function hostNameOf(origin: string | null | undefined): string {
  if (!origin) return "";
  try {
    return new URL(origin).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Where a link stands: not signed in, signed in, or signed in before and asked to again. */
export type RemoteLinkState = "none" | "linked" | "again";

/** A code that waits to be typed on the linked Fuobe. */
export interface RemoteCode {
  /** As shown: "BCDF-GHJK". */
  code: string;
  /** The page to open there. */
  page: string;
  /** When it ends (epoch ms). */
  until: number;
}

/** Where a person's runs go, by their own pick: the linked Fuobe, or their own GPU or key. */
export type RemotePick = "linked" | "own";

/** What the status says of the linked Fuobe (`remote`; absent while linking is off). */
export interface RemoteStatus {
  /** The name people read for it. */
  placeName: string;
  /** Its name as an address ("studio.example"), for links that open it. */
  hostName: string;
  /** Its address: a link it gives to one of its own pages is opened as given. */
  origin: string;
  state: RemoteLinkState;
  /** Signed in: the name "Signed in as" shows. */
  name?: string;
  /** Signed in: the account's page there, when it gave one. */
  accountUrl?: string;
  /** The person's own pick of where runs go (none: the linked Fuobe once signed in). */
  pick?: RemotePick;
  /** Its answer to moving a run there when its own GPU can't finish it. */
  auto?: "on" | "off";
  /** Runs go there now: signed in, and not picked away. */
  runs: boolean;
  /** It can't be reached right now. */
  away?: boolean;
  /** Something of the person's own is connected here (a GPU or a key). */
  own: boolean;
  /** The account menu's lines, as it gave them. */
  balance?: HostedBalance;
}

export const REMOTE_WORDS = {
  works: "Works on any computer. Sign in once.",
  ownGpu: "Run on your own GPU (advanced)",
  useCode: "Use a code",
  signIn: "Sign in",
  signInAgain: "Sign in again",
  signOut: "Sign out",
  codeTitle: "Type this code",
  codeWaiting: "Waiting for the code to be typed.",
  newCode: "Get a new code",
  signInFirst: "Sign in to run this.",
  againTitle: "Sign in again to keep going",
  againText: "Your draft and your waiting runs stay as they are, and go on once you're signed in.",
  update: "This needs a newer version of Fuobe. Update the app, then run it again.",
  library: "Everything you make is in your Library.",
  draftStays: "Your draft stays as it is, and the run starts once you're signed in.",
  codeEnded: "That code has run out. Get a new one to keep going.",
  notNow: "Sign-in wasn't finished. You can sign in any time.",
  startAgain: "Start the sign-in once more to keep going.",
} as const;

export const leadWords = (placeName: string): string => `Use ${placeName}`;
export const signedInAs = (name: string): string => `Signed in as ${name}`;
export const signedInTo = (placeName: string): string => (placeName ? `Signed in to ${placeName}` : "Signed in");
export const reconnecting = (placeName: string): string => `Reconnecting to ${placeName}`;
/** Where a browser keeps the runs whose move to the linked Fuobe it showed already (the last few). */
export const MOVES_SHOWN_KEY = "fuobe.linked.moves";

/**
 * Is this the first time this browser shows a run's move (Generation.moveAsks)? True once for a run, in whichever tab
 * asks first; false with nowhere to keep that.
 */
export function firstShow(id: string, storage: Pick<Storage, "getItem" | "setItem"> | null | undefined): boolean {
  if (!storage) return false;
  try {
    const kept: unknown = JSON.parse(storage.getItem(MOVES_SHOWN_KEY) ?? "[]");
    const seen = Array.isArray(kept) ? kept.filter((x): x is string => typeof x === "string") : [];
    if (seen.includes(id)) return false;
    storage.setItem(MOVES_SHOWN_KEY, JSON.stringify([...seen, id].slice(-40)));
    return true;
  } catch {
    return false;
  }
}

/** A result the linked Fuobe made that weighs more than this install keeps. */
export const resultTooLarge = (placeName: string): string => `This result is larger than this install keeps. It's in your account on ${placeName}.`;
/** A run that went to a Fuobe this install doesn't link to any more. */
export const notLinkedNow = (placeName: string): string => `This run went to ${placeName}, which isn't linked here now. What it makes is in your account there.`;
export const continueOn = (hostName: string): string => `Continue on ${hostName}`;
export const accountOn = (hostName: string): string => `Your account on ${hostName}`;
export const signInTo = (placeName: string): string => `Sign in to ${placeName}`;
export const codePageWords = (page: string): string => `Open ${page.replace(/^https?:\/\//, "")} on any device and type it there.`;

/** The offer after a run its own GPU couldn't finish, and the question that follows a yes. */
export const runOnWords = (placeName: string): string => `Run on ${placeName}`;
export const autoQuestion = (placeName: string): string => `Next time, run on ${placeName} automatically when your GPU can't?`;
export const autoLabel = (placeName: string): string => `Run on ${placeName} automatically when your GPU can't`;

/**
 * How long to wait before the next try of something the linked Fuobe didn't answer: 2 s, 4 s, 8 s … up to 2 minutes,
 * or what it asked for (`retryAfterS`) when that is longer, up to 10 minutes.
 */
export function retryDelayMs(tries: number, retryAfterS?: number | null): number {
  const step = Math.min(120_000, 2000 * 2 ** Math.max(0, Math.min(10, Math.floor(tries))));
  const asked = retryAfterS && Number.isFinite(retryAfterS) && retryAfterS > 0 ? Math.min(600_000, retryAfterS * 1000) : 0;
  return Math.max(step, asked);
}

/** The id this app gives a run it asks the linked Fuobe for: the local run's id, in the shape that Fuobe takes. */
export const requestIdFor = (generationId: string): string => `run_${generationId}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 64).padEnd(8, "0");

/** A link the linked Fuobe gave, kept when it is one of its own pages (`origin`) or a plain https one. */
export function linkedLink(url: string | undefined, origin: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return (origin && u.origin === origin) || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** The header an answer carries when the linked Fuobe asks for a sign-in ("sign-in": first; "again": once more). */
export const LINK_HEADER = "x-fuobe-link";
/** Fired for such an answer (watchGuestRefusals): the sign-in card opens, and the run goes on after it. */
export const LINK_EVENT = "fuobe:link";
export interface LinkEventDetail {
  again: boolean;
  /** The same run sent again once signed in (absent: it is kept and goes on by itself). */
  run?: () => Promise<boolean>;
  /** That run as its address and body, kept while the browser is away at the sign-in page. */
  request?: { url: string; body: string };
  /** Open on the code way. */
  code?: boolean;
}

/**
 * Where a run goes on an install with a linked Fuobe, in one order: a place the run names, then what only one place
 * can run, then the person's own pick, then the default (the linked Fuobe, once signed in).
 * - `wish`: the place the run names ("pool": the linked Fuobe);
 * - `takes`: what the linked Fuobe says of the run (null: it hasn't said);
 * - `own`: something of the person's own is connected here;
 * - `api`: the run came with an API token (a script, the CLI, MCP). With no place named it stays on the person's own
 *   GPU or key, as before they signed in, unless they picked the linked Fuobe: no page is there to show its lines.
 * "sign-in": the run names the linked Fuobe and nobody is signed in yet.
 */
export function decideRemotePlace(f: { wish?: "own" | "pool"; state: RemoteLinkState; takes: boolean | null; own: boolean; pick?: RemotePick; api?: boolean }): "linked" | "own" | "sign-in" {
  if (f.wish === "own") return "own";
  if (f.wish === "pool") return f.state === "none" ? "sign-in" : "linked";
  if (f.state === "none") return "own";
  if (f.takes === false) return "own";
  if (f.api && f.pick !== "linked") return "own";
  if (!f.own) return "linked";
  return f.pick === "own" ? "own" : "linked";
}
