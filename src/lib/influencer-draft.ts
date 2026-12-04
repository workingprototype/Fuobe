import { keptText } from "@/lib/kept-draft";
import { categoriesFor, cleanState, INFLUENCER_START, isTier, MAX_CLOTHING, MAX_DIRECTION, type InfluencerStart, type InfluencerState } from "@/lib/influencer";

/** The AI Influencer build kept in this browser: the picks, the direction, how it starts and the files already uploaded. */
export interface InfluencerDraft {
  state: InfluencerState;
  direction: string;
  start: InfluencerStart;
  /** The rail's open category. */
  active: string;
  /** Uploaded files only (a server address), never one still uploading. */
  photo: string | null;
  clothing: string[];
}

export const INFLUENCER_DRAFT_KEY = "fuobe:influencer-draft";
const STARTS: readonly InfluencerStart[] = ["scratch", "reference", "face"];

/** An address a file came back with from its upload: this site's own path or a web address (not blob: or data:). */
export const uploadedUrl = (v: unknown): v is string => typeof v === "string" && v.length < 2000 && (/^\/(?!\/)/.test(v) || /^https:\/\//.test(v));

/** Nothing chosen: the start's picks, no words, no files. */
export function influencerDraftEmpty(d: InfluencerDraft): boolean {
  const s = d.state;
  return (
    s.tier === INFLUENCER_START.tier &&
    !Object.values(s.picks).some((p) => p.length) &&
    !s.locked.length &&
    !s.species &&
    !s.bodyColor &&
    !d.direction.trim() &&
    d.start === "scratch" &&
    !d.photo &&
    !d.clothing.length
  );
}

/**
 * A stored build read back: null for junk or an unknown character type; picks the type doesn't show (or no longer has)
 * are dropped (src/lib/influencer.ts cleanState), and an open category the type doesn't show goes back to Character type.
 */
export function parseInfluencerDraft(v: unknown): InfluencerDraft | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const raw = o.state && typeof o.state === "object" ? (o.state as Record<string, unknown>) : null;
  if (!raw || !isTier(raw.tier)) return null;
  const { state } = cleanState(raw);
  const active = typeof o.active === "string" && categoriesFor(state.tier).some((c) => c.id === o.active) ? o.active : "tier";
  const d: InfluencerDraft = {
    state,
    direction: keptText(o.direction, MAX_DIRECTION),
    start: STARTS.includes(o.start as InfluencerStart) ? (o.start as InfluencerStart) : "scratch",
    active,
    photo: uploadedUrl(o.photo) ? o.photo : null,
    clothing: (Array.isArray(o.clothing) ? o.clothing : []).filter(uploadedUrl).slice(0, MAX_CLOTHING),
  };
  return influencerDraftEmpty(d) ? null : d;
}
