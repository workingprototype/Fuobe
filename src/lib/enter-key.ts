import { useSyncExternalStore } from "react";

/**
 * Enter in a text box that sends (a prompt, a chat message): with a keyboard Enter sends and Shift+Enter starts a new
 * line; on a touch screen (no mouse to hover with) Enter starts a new line and the box's own button sends. Ctrl or
 * ⌘+Enter sends everywhere, and nothing sends while an input method is still composing a word.
 */

export const TOUCH_TYPING = "(pointer: coarse) and (hover: none)";

function subscribeTouch(cb: () => void) {
  const mq = window.matchMedia(TOUCH_TYPING);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

/** A touch screen. False on the server and the first render, so the page hydrates as it was rendered. */
export function useTouchTyping(): boolean {
  return useSyncExternalStore(subscribeTouch, () => window.matchMedia(TOUCH_TYPING).matches, () => false);
}

type EnterEvent = Pick<KeyboardEvent, "key" | "shiftKey" | "metaKey" | "ctrlKey"> & ({ isComposing: boolean } | { nativeEvent: { isComposing: boolean } });

/** Whether this key press sends (a DOM or a React keyboard event). */
export function enterSends(e: EnterEvent, touch: boolean): boolean {
  const composing = "nativeEvent" in e ? e.nativeEvent.isComposing : e.isComposing;
  return e.key === "Enter" && !e.shiftKey && !composing && (!touch || e.metaKey || e.ctrlKey);
}

/** What a phone's keyboard shows on its Enter key: a new line on a touch screen, Send with a keyboard. */
export const enterKeyHintFor = (touch: boolean): "enter" | "send" => (touch ? "enter" : "send");

/**
 * For a text box that sends on Enter: spread `enterKeyHint` on it and call `onEnter(e)` first in its onKeyDown (true when
 * it sent, the key's default stopped).
 */
export function useEnterToSend(send: () => void): {
  touch: boolean;
  enterKeyHint: "enter" | "send";
  onEnter: (e: EnterEvent & { preventDefault: () => void }) => boolean;
} {
  const touch = useTouchTyping();
  return {
    touch,
    enterKeyHint: enterKeyHintFor(touch),
    onEnter: (e) => {
      if (!enterSends(e, touch)) return false;
      e.preventDefault();
      send();
      return true;
    },
  };
}
