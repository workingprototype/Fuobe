/**
 * Updates, as the install's owner reads them: the version this Fuobe runs, and the newer one that is out when its
 * linked Fuobe told of one (GET /api/update). The words the top bar, the What's new panel and Settings share.
 */

/** A newer version, as GET /api/update answers it. */
export interface NewerVersion {
  version: string;
  /** When it was made, as 2026-01-31T09:00:00Z. */
  date: string;
  /** What's new: three to six lines. */
  notes: string[];
  database: boolean;
  node: string;
  pnpm: string;
  minFrom: string;
}

/** GET /api/update. */
export interface UpdateInfo {
  version: string;
  commit: string | null;
  /** Whether this install asks a linked Fuobe for the newest version. */
  asks: boolean;
  askedAt?: number;
  newest?: NewerVersion;
}

/**
 * The two commands that update a Fuobe by hand to a version, run in its folder. The first brings in that version's
 * own release, the tag v<version>, and nothing newer; it moves the folder forward only, and leaves it as it is when
 * it already holds that release.
 */
export const updateCommands = (version: string) => [`git pull --ff-only origin v${version}`, "pnpm install"] as const;

/** The top bar's button. */
export const updateLabel = (version: string) => `Update available · ${version}`;

/** A release's day as people read it ("31 January 2026"); nothing for a date that doesn't read. */
export function releaseDay(date: string): string {
  const t = Date.parse(date);
  if (Number.isNaN(t)) return "";
  return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** A commit as the pages show it: its first 12 characters. */
export const shortCommit = (commit: string | null | undefined) => (commit ? commit.slice(0, 12) : "");

/** Settings → Updates' line while folded. */
export function updatesSummary(u: UpdateInfo | undefined): string {
  if (!u) return "";
  if (u.newest) return `Fuobe ${u.version} · ${updateLabel(u.newest.version)}`;
  return u.asks && u.askedAt ? `Fuobe ${u.version} · The newest version` : `Fuobe ${u.version}`;
}
