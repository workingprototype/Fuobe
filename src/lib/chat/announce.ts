/** How much of a finished reply a screen reader is given (the whole reply stays on the page). */
export const ANNOUNCE_CHARS = 300;

/**
 * What a chat's status line says for a screen reader when a reply is done: its words, without markdown marks, cut at a
 * word near ANNOUNCE_CHARS. Said once, never every word as it streams in (the typing dots say who is writing).
 */
export function replyAnnouncement(text: string): string {
  const plain = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>~|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= ANNOUNCE_CHARS) return plain;
  const cut = plain.slice(0, ANNOUNCE_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${(space > ANNOUNCE_CHARS * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, "")}…`;
}
