import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { enterKeyHintFor, enterSends, TOUCH_TYPING, useEnterToSend } from "@/lib/enter-key";
import { HOVER_REVEAL, REVEAL_GROUP } from "@/lib/ui-classes";

// Enter in a box that sends: a keyboard sends on Enter (Shift+Enter is a new line); a touch screen adds a new line and
// sends with its button; Ctrl or ⌘+Enter sends everywhere; nothing sends mid-composition. And the shared classes for
// buttons that show on hover with a mouse and always on touch.

const key = (k: Partial<{ key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing: boolean }> = {}) => ({
  key: "Enter",
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  isComposing: false,
  ...k,
});

describe("Enter", () => {
  it("sends with a keyboard, and Shift+Enter is a new line", () => {
    expect(enterSends(key(), false)).toBe(true);
    expect(enterSends(key({ shiftKey: true }), false)).toBe(false);
    expect(enterSends(key({ key: "a" }), false)).toBe(false);
  });

  it("is a new line on a touch screen, where Ctrl or ⌘+Enter still sends", () => {
    expect(enterSends(key(), true)).toBe(false);
    expect(enterSends(key({ ctrlKey: true }), true)).toBe(true);
    expect(enterSends(key({ metaKey: true }), true)).toBe(true);
  });

  it("never sends while a word is being composed, from a DOM or a React event", () => {
    expect(enterSends(key({ isComposing: true }), false)).toBe(false);
    const rest = { key: "Enter", shiftKey: false, metaKey: false, ctrlKey: false };
    expect(enterSends({ ...rest, nativeEvent: { isComposing: true } }, false)).toBe(false);
    expect(enterSends({ ...rest, nativeEvent: { isComposing: false } }, false)).toBe(true);
  });

  it("labels the phone's Enter key for what it does", () => {
    expect(enterKeyHintFor(true)).toBe("enter");
    expect(enterKeyHintFor(false)).toBe("send");
    expect(TOUCH_TYPING).toBe("(pointer: coarse) and (hover: none)");
  });

  it("renders as a keyboard's on the server (Send), so the page hydrates as rendered", () => {
    function Box() {
      const enter = useEnterToSend(() => {});
      return createElement("textarea", { enterKeyHint: enter.enterKeyHint, readOnly: true, "data-touch": String(enter.touch) });
    }
    expect(renderToStaticMarkup(createElement(Box))).toBe('<textarea enterKeyHint="send" readOnly="" data-touch="false"></textarea>');
  });

  it("stops the key's own new line only when it sends", () => {
    let sent = 0;
    let stopped = 0;
    function Box() {
      const enter = useEnterToSend(() => sent++);
      const ev = (k: object) => ({ ...key(k), preventDefault: () => stopped++ });
      enter.onEnter(ev({}));
      enter.onEnter(ev({ shiftKey: true }));
      return null;
    }
    renderToStaticMarkup(createElement(Box));
    expect([sent, stopped]).toEqual([1, 1]);
  });
});

describe("buttons shown on hover with a mouse, always on touch", () => {
  it("hide only where the pointer is fine, and show on the card's hover or keyboard focus", () => {
    expect(REVEAL_GROUP).toBe("group/reveal");
    const cls = HOVER_REVEAL.split(" ");
    expect(cls).toContain("pointer-fine:opacity-0");
    expect(cls).toContain("pointer-fine:group-hover/reveal:opacity-100");
    expect(cls).toContain("pointer-fine:group-focus-within/reveal:opacity-100");
    expect(cls).toContain("pointer-fine:focus-visible:opacity-100");
    // Never hidden without the pointer-fine guard (a touch screen always sees them).
    expect(cls.filter((c) => c.includes("opacity-0") && !c.startsWith("pointer-fine:"))).toEqual([]);
  });
});
