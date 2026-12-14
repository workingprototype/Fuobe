import { describe, expect, it } from "vitest";
import { balanceOf, buttonOf, cardOf, checkOf, fullUrl, linesOf, linkOf, shownOf, words } from "@/lib/link-lines";

/**
 * What this Fuobe says for a person, as the linked apps' API passes it on (src/lib/link-lines.ts): the words as they
 * were given, every address a full one, and anything that isn't words or an address to open left out.
 */

const SITE = "https://fuobe.example.com";

describe("addresses", () => {
  it("a path on this Fuobe becomes a full address on it", () => {
    expect(fullUrl(SITE, "/settings#account")).toBe(`${SITE}/settings#account`);
    expect(fullUrl(`${SITE}/some/page?x=1`, "/a?b=1")).toBe(`${SITE}/a?b=1`);
    expect(fullUrl("http://localhost:3000", "/a")).toBe("http://localhost:3000/a");
  });

  it("an https address stays as it is", () => {
    expect(fullUrl(SITE, "https://pay.example.com/step?x=1")).toBe("https://pay.example.com/step?x=1");
  });

  it("anything else is dropped", () => {
    for (const raw of ["javascript:alert(1)", "//elsewhere.example.com/x", "http://plain.example.com/", "data:text/html,x", "mailto:a@example.com", "settings", "", " /a", "/a b", "/a\\b", "/\u0000", null, 7, {}, "/" + "a".repeat(600)]) {
      expect(fullUrl(SITE, raw), String(raw)).toBeUndefined();
    }
    // A picture is only ever one of this Fuobe's own.
    expect(fullUrl(SITE, "https://pay.example.com/a.png", { sameSite: true })).toBeUndefined();
    expect(fullUrl(SITE, "/a.png", { sameSite: true })).toBe(`${SITE}/a.png`);
    // With no address of its own to make a path whole, a path is dropped too.
    expect(fullUrl("not an address", "/a")).toBeUndefined();
  });

  it("a link needs its words and an address to open; a button needs its key and its words", () => {
    expect(linkOf(SITE, { label: "Open", url: "/a" })).toEqual({ label: "Open", url: `${SITE}/a` });
    expect(linkOf(SITE, { label: "Open", url: "javascript:alert(1)" })).toBeUndefined();
    expect(linkOf(SITE, { url: "/a" })).toBeUndefined();
    expect(buttonOf({ key: "more.please", label: "Tell me", text: "A line." })).toEqual({ key: "more.please", label: "Tell me", text: "A line." });
    expect(buttonOf({ key: "more please", label: "Tell me" })).toBeUndefined();
    expect(buttonOf({ key: "more.please" })).toBeUndefined();
  });

  it("words are passed on trimmed, and never with control characters", () => {
    expect(words("  A line.  ", 80)).toBe("A line.");
    expect(words("Two\nlines", 80)).toBe("Two\nlines");
    expect(words("A\u0007line", 80)).toBeUndefined();
    expect(words("x".repeat(81), 80)).toBeUndefined();
    expect(words(7, 80)).toBeUndefined();
    expect(words("   ", 80)).toBeUndefined();
  });
});

/** A maker of the value to send back, as the server's (which signs it) is: here it marks the price it was given. */
const mark = (price: { amount: number; priceVersion: string }) => ({ ...price, sign: "made-here" });

describe("beside Run", () => {
  const quote = { allowed: true, amount: 7, priceVersion: "v7", text: "7 units", sub: "from your test balance", etaS: 7 };

  it("the lines are the ones given, and the value to send back is the one the run route reads", () => {
    expect(linesOf(quote)).toEqual([{ text: "7 units", sub: "from your test balance" }]);
    expect(linesOf({ ...quote, sub: undefined })).toEqual([{ text: "7 units" }]);
    expect(linesOf({})).toEqual([]);
    expect(shownOf(quote)).toEqual({ amount: 7, priceVersion: "v7" });
    expect(shownOf({ amount: "7", priceVersion: "v7" })).toBeUndefined();
    expect(shownOf({ amount: 7 })).toBeUndefined();
  });

  it("an answer that isn't about this Fuobe's GPUs has nothing to show, with Run on", () => {
    expect(checkOf(SITE, null, { shown: mark })).toEqual({ run: true, lines: [] });
    expect(checkOf(SITE, { modelId: "m", cost: 1 }, { shown: mark })).toEqual({ run: true, lines: [] });
    expect(checkOf(SITE, { place: "own", quote }, { shown: mark })).toEqual({ run: true, lines: [] });
  });

  it("the place in line, the wait when known, and a note under the lines", () => {
    expect(checkOf(SITE, { place: "pool", quote, line: { place: 3, etaSeconds: 41.6 } }, { shown: mark })).toEqual({
      run: true,
      lines: [{ text: "7 units", sub: "from your test balance" }],
      line: { place: 3, waitSeconds: 42 },
      shown: { amount: 7, priceVersion: "v7", sign: "made-here" },
    });
    // With nothing to make the value with (no service says what runs cost), there is none to send back.
    expect(checkOf(SITE, { place: "pool", quote, line: { place: 3, unknown: true, etaSeconds: 5, note: "A note." } }, {})).toEqual({
      run: true,
      lines: [{ text: "7 units", sub: "from your test balance" }, { text: "A note." }],
      line: { place: 3 },
    });
  });

  it("Run off: the words, the link and the button, and no value to send back", () => {
    const off = { ...quote, allowed: false, text: "Words for now.", sub: undefined, action: { label: "Open", url: "/a" }, offer: { key: "k", label: "Tell me" } };
    expect(checkOf(SITE, { place: "pool", quote: off, line: { place: 2 } }, { shown: mark, needs: { kind: "gpu" } })).toEqual({
      run: false,
      lines: [{ text: "Words for now." }],
      link: { label: "Open", url: `${SITE}/a` },
      button: { key: "k", label: "Tell me" },
      needs: { kind: "gpu" },
    });
  });
});

describe("the card", () => {
  it("every part as it was given, with full addresses, and at most two more links", () => {
    const card = cardOf(SITE, {
      title: "A title",
      text: "Words.",
      tone: "info",
      links: [{ label: "One", url: "/one" }, { label: "Two", url: "https://pay.example.com/two" }, { label: "Three", url: "/three" }],
      action: { label: "Open", url: "/a" },
      offer: { key: "k", label: "Tell me" },
    });
    expect(card).toEqual({
      title: "A title",
      text: "Words.",
      tone: "info",
      links: [{ label: "One", url: `${SITE}/one` }, { label: "Two", url: "https://pay.example.com/two" }],
      link: { label: "Open", url: `${SITE}/a` },
      button: { key: "k", label: "Tell me" },
    });
  });

  it("a look this API doesn't know is left out, and so is a card with nothing in it", () => {
    expect(cardOf(SITE, { text: "Words.", tone: "loud" })).toEqual({ text: "Words." });
    expect(cardOf(SITE, { tone: "loud", action: { label: "Open", url: "javascript:alert(1)" } })).toBeUndefined();
    expect(cardOf(SITE, {})).toBeUndefined();
  });

  it("a run that can be sent again as it is: the lines to show and the value to send back", () => {
    expect(cardOf(SITE, { text: "Words.", quote: { amount: 8, priceVersion: "v8", text: "8 units" } }, { shown: mark })).toEqual({ text: "Words.", lines: [{ text: "8 units" }], shown: { amount: 8, priceVersion: "v8", sign: "made-here" } });
    // A card is never given a value that wasn't made by the server: with no maker, it has the lines only.
    expect(cardOf(SITE, { text: "Words.", quote: { amount: 8, priceVersion: "v8", text: "8 units" } })).toEqual({ text: "Words.", lines: [{ text: "8 units" }] });
  });

  it("no value to send back for a run that isn't allowed, and never the empty value", () => {
    // A run that isn't allowed: its lines, and nothing to send back.
    expect(cardOf(SITE, { text: "Words.", quote: { allowed: false, amount: 0, priceVersion: "", text: "Not now." } }, { shown: mark })).toEqual({ text: "Words.", lines: [{ text: "Not now." }] });
    expect(cardOf(SITE, { text: "Words.", quote: { allowed: false, amount: 8, priceVersion: "v8", text: "Not now." } }, { shown: mark })).toEqual({ text: "Words.", lines: [{ text: "Not now." }] });
    // The empty value says nothing: it is never given, allowed or not, in a card or beside Run.
    expect(shownOf({ allowed: true, amount: 0, priceVersion: "" })).toBeUndefined();
    expect(cardOf(SITE, { text: "Words.", quote: { allowed: true, amount: 0, priceVersion: "", text: "" } }, { shown: mark })).toEqual({ text: "Words." });
    expect(checkOf(SITE, { place: "pool", quote: { allowed: true, amount: 0, priceVersion: "", text: "" }, line: { place: 1 } }, { shown: mark })).toEqual({ run: true, lines: [], line: { place: 1 } });
    // A value at nothing with a version of its own is a value.
    expect(shownOf({ allowed: true, amount: 0, priceVersion: "v0" })).toEqual({ amount: 0, priceVersion: "v0" });
  });

  it("the part only this Fuobe's own page can use is never in it", () => {
    const card = cardOf(SITE, { text: "Words.", waitFor: { url: "/ready-yet", everyMs: 4000 } } as never);
    expect(card).toEqual({ text: "Words." });
  });
});

describe("the account menu", () => {
  it("the lines as given: bar, look, note and picture, the link and the button", () => {
    const given = {
      amount: 70,
      chip: "70 units",
      text: "70 units left",
      sub: "A smaller line.",
      refillAt: 1_800_000_000_000,
      detail: [
        { label: "Today", text: "70 units", bar: 30, tone: "warn", note: "A note.", image: "/pictures/a.png" },
        { label: "Later", text: "More", bar: 140, tone: "loud", image: "https://elsewhere.example.com/a.png" },
        { label: "", text: "" },
        "not a line",
      ],
      action: { label: "Open", url: "/account" },
      offer: { key: "k", label: "Tell me", text: "A line." },
    };
    const b = balanceOf(SITE, given);
    expect(b).toEqual({
      chip: "70 units",
      text: "70 units left",
      sub: "A smaller line.",
      lines: [
        { label: "Today", text: "70 units", bar: 30, tone: "warn", note: "A note.", picture: `${SITE}/pictures/a.png` },
        { label: "Later", text: "More", bar: 100 },
      ],
      link: { label: "Open", url: `${SITE}/account` },
      button: { key: "k", label: "Tell me", text: "A line." },
    });
    // Nothing an app could count with: the words only.
    expect(Object.keys(b)).not.toContain("amount");
    expect(Object.keys(b)).not.toContain("refillAt");
  });

  it("nothing to show is the same shape, empty", () => {
    expect(balanceOf(SITE, null)).toEqual({ lines: [] });
    expect(balanceOf(SITE, { detail: "none" })).toEqual({ lines: [] });
  });
});
