/**
 * Buttons on a card that show when a mouse is over the card, and are always shown on a touch screen (nothing to hover
 * with) and while the keyboard is on the card or on them. Put REVEAL_GROUP on the card and HOVER_REVEAL on each button.
 */
export const REVEAL_GROUP = "group/reveal";

export const HOVER_REVEAL =
  "transition-opacity motion-reduce:transition-none pointer-fine:opacity-0 pointer-fine:group-hover/reveal:opacity-100 pointer-fine:group-focus-within/reveal:opacity-100 pointer-fine:focus-visible:opacity-100";
