import { describe, expect, it } from "vitest";
import {
  MOVES_SHOWN_KEY,
  REMOTE_WORDS,
  accountOn,
  autoLabel,
  autoQuestion,
  codePageWords,
  continueOn,
  decideRemotePlace,
  firstShow,
  hostNameOf,
  leadWords,
  linkedLink,
  notLinkedNow,
  reconnecting,
  requestIdFor,
  resultTooLarge,
  retryDelayMs,
  runOnWords,
  signInTo,
  signedInAs,
  signedInTo,
} from "@/lib/remote-place";

/**
 * A linked Fuobe as a place for runs: where a run goes (the one order of docs/public-signup.md, with the linked Fuobe as
 * the place beside the person's own), how long a call that wasn't answered waits, the id a run is asked for by, and
 * the words people read.
 */

describe("where a run goes on an install with a linked Fuobe", () => {
  const signedIn = { state: "linked", takes: true, own: true } as const;

  it("1. a place the run names comes first: the person's own, whatever else is set", () => {
    expect(decideRemotePlace({ ...signedIn, wish: "own", pick: "linked" })).toBe("own");
    expect(decideRemotePlace({ ...signedIn, wish: "own", own: false })).toBe("own");
    expect(decideRemotePlace({ wish: "own", state: "none", takes: null, own: false })).toBe("own");
  });

  it("1. a place the run names comes first: the linked Fuobe, over the person's pick of their own", () => {
    expect(decideRemotePlace({ ...signedIn, wish: "pool", pick: "own" })).toBe("linked");
    // What only one place runs is said by the linked Fuobe itself then (its answer names the setup).
    expect(decideRemotePlace({ ...signedIn, wish: "pool", takes: false })).toBe("linked");
    // A link that asks for a new sign-in keeps the run: it waits for it.
    expect(decideRemotePlace({ wish: "pool", state: "again", takes: null, own: true })).toBe("linked");
  });

  it("1. a run that names the linked Fuobe before anyone signed in asks for the sign-in", () => {
    expect(decideRemotePlace({ wish: "pool", state: "none", takes: null, own: true })).toBe("sign-in");
    expect(decideRemotePlace({ wish: "pool", state: "none", takes: null, own: false })).toBe("sign-in");
  });

  it("2. then what only one place can run: an item the linked Fuobe doesn't take runs on the person's own", () => {
    expect(decideRemotePlace({ ...signedIn, takes: false, pick: "linked" })).toBe("own");
    expect(decideRemotePlace({ ...signedIn, takes: false, own: false })).toBe("own");
  });

  it("2. with nothing of the person's own connected, the linked Fuobe is the only place there is", () => {
    expect(decideRemotePlace({ ...signedIn, own: false, pick: "own" })).toBe("linked");
    expect(decideRemotePlace({ ...signedIn, own: false })).toBe("linked");
  });

  it("3. then the person's own pick, which always wins over the default", () => {
    expect(decideRemotePlace({ ...signedIn, pick: "own" })).toBe("own");
    expect(decideRemotePlace({ ...signedIn, pick: "linked" })).toBe("linked");
    // The linked Fuobe hasn't said yet what it takes: the pick still stands.
    expect(decideRemotePlace({ ...signedIn, takes: null, pick: "own" })).toBe("own");
  });

  it("a script's run (an API token) that names no place stays on the person's own unless they picked the linked Fuobe", () => {
    const api = { ...signedIn, api: true } as const;
    expect(decideRemotePlace(api)).toBe("own");
    expect(decideRemotePlace({ ...api, own: false })).toBe("own");
    expect(decideRemotePlace({ ...api, takes: null })).toBe("own");
    expect(decideRemotePlace({ ...api, state: "again", takes: null })).toBe("own");
    expect(decideRemotePlace({ ...api, pick: "own" })).toBe("own");
    // Picked, or named by the run: the linked Fuobe.
    expect(decideRemotePlace({ ...api, pick: "linked" })).toBe("linked");
    expect(decideRemotePlace({ ...api, own: false, pick: "linked" })).toBe("linked");
    expect(decideRemotePlace({ ...api, wish: "pool" })).toBe("linked");
    // What the linked Fuobe doesn't take stays where it can run, picked or not.
    expect(decideRemotePlace({ ...api, takes: false, pick: "linked" })).toBe("own");
  });

  it("4. then the default: the linked Fuobe once signed in, the person's own before", () => {
    expect(decideRemotePlace(signedIn)).toBe("linked");
    expect(decideRemotePlace({ ...signedIn, takes: null })).toBe("linked");
    expect(decideRemotePlace({ state: "again", takes: null, own: true })).toBe("linked");
    expect(decideRemotePlace({ state: "none", takes: null, own: true })).toBe("own");
    expect(decideRemotePlace({ state: "none", takes: null, own: false, pick: "linked" })).toBe("own");
  });

  it("a person who never signs in gets their own place for every run that names none", () => {
    for (const own of [true, false]) {
      for (const pick of [undefined, "own", "linked"] as const) {
        for (const takes of [null, true, false]) expect(decideRemotePlace({ state: "none", takes, own, pick })).toBe("own");
      }
    }
  });
});

describe("the wait before the next try", () => {
  it("doubles from 2 seconds up to 2 minutes", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 20].map((n) => retryDelayMs(n))).toEqual([2000, 4000, 8000, 16_000, 32_000, 64_000, 120_000, 120_000, 120_000]);
  });

  it("takes what the linked Fuobe asked for when that is longer, up to 10 minutes", () => {
    expect(retryDelayMs(0, 30)).toBe(30_000);
    expect(retryDelayMs(5, 30)).toBe(64_000);
    expect(retryDelayMs(0, 86_400)).toBe(600_000);
  });

  it("reads a count or a wait that isn't a number as none", () => {
    expect(retryDelayMs(-3)).toBe(2000);
    expect(retryDelayMs(1.9)).toBe(4000);
    expect(retryDelayMs(0, Number.NaN)).toBe(2000);
    expect(retryDelayMs(0, -5)).toBe(2000);
    expect(retryDelayMs(0, null)).toBe(2000);
  });
});

describe("the id a run is asked for by", () => {
  it("is made from the local run's id, so every try of one run asks by the same id", () => {
    expect(requestIdFor("abc123DEF456")).toBe("run_abc123DEF456");
    expect(requestIdFor("abc123DEF456")).toBe(requestIdFor("abc123DEF456"));
    expect(requestIdFor("abc123DEF456")).not.toBe(requestIdFor("abc123DEF457"));
  });

  it("has the shape the linked Fuobe takes: 8 to 64 letters, digits, dashes and underscores", () => {
    for (const id of ["a", "", "with spaces and / slashes", "x".repeat(200), "é-ü"]) expect(requestIdFor(id)).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});

describe("links and names", () => {
  it("names a Fuobe by its address until it has said its own name", () => {
    expect(hostNameOf("https://studio.example")).toBe("studio.example");
    expect(hostNameOf("http://localhost:3441")).toBe("localhost:3441");
    expect(hostNameOf("https://www.example.org:8443/x")).toBe("example.org:8443");
    expect(hostNameOf(null)).toBe("");
    expect(hostNameOf("not an address")).toBe("");
  });

  it("opens a link the linked Fuobe gave only when it is one of its own pages or a plain https one", () => {
    const origin = "http://localhost:3441";
    expect(linkedLink("http://localhost:3441/account", origin)).toBe("http://localhost:3441/account");
    expect(linkedLink("https://elsewhere.example/page", origin)).toBe("https://elsewhere.example/page");
    expect(linkedLink("http://elsewhere.example/page", origin)).toBeUndefined();
    expect(linkedLink("javascript:alert(1)", origin)).toBeUndefined();
    expect(linkedLink("/account", origin)).toBeUndefined();
    expect(linkedLink(undefined, origin)).toBeUndefined();
    expect(linkedLink("http://localhost:3441/account", undefined)).toBeUndefined();
  });
});

describe("the words people read", () => {
  it("are the approved ones, with the place's name in them", () => {
    expect(leadWords("Fuobe")).toBe("Use Fuobe");
    expect(REMOTE_WORDS.works).toBe("Works on any computer. Sign in once.");
    expect(REMOTE_WORDS.ownGpu).toBe("Run on your own GPU (advanced)");
    expect(REMOTE_WORDS.useCode).toBe("Use a code");
    expect(signedInAs("Ana")).toBe("Signed in as Ana");
    expect(REMOTE_WORDS.library).toBe("Everything you make is in your Library.");
    expect(reconnecting("Fuobe")).toBe("Reconnecting to Fuobe");
    expect(continueOn("studio.example")).toBe("Continue on studio.example");
    expect(accountOn("studio.example")).toBe("Your account on studio.example");
    expect(REMOTE_WORDS.signInAgain).toBe("Sign in again");
    expect(REMOTE_WORDS.signOut).toBe("Sign out");
    expect(runOnWords("Fuobe")).toBe("Run on Fuobe");
    expect(signInTo("Fuobe")).toBe("Sign in to Fuobe");
    expect(signedInTo("Fuobe")).toBe("Signed in to Fuobe");
    expect(signedInTo("")).toBe("Signed in");
    expect(codePageWords("https://studio.example/link/code")).toBe("Open studio.example/link/code on any device and type it there.");
    expect(autoQuestion("Fuobe")).toContain("run on Fuobe automatically");
    expect(autoLabel("Fuobe")).toContain("Run on Fuobe automatically");
    expect(resultTooLarge("Fuobe")).toBe("This result is larger than this install keeps. It's in your account on Fuobe.");
    expect(notLinkedNow("Fuobe")).toBe("This run went to Fuobe, which isn't linked here now. What it makes is in your account there.");
  });

  it("say nothing of a price, a plan or a limit, and blame nobody", () => {
    const all = [...Object.values(REMOTE_WORDS), leadWords("X"), signedInAs("X"), reconnecting("X"), continueOn("X"), accountOn("X"), runOnWords("X"), signInTo("X"), autoQuestion("X"), autoLabel("X"), codePageWords("https://x/link/code"), resultTooLarge("X"), notLinkedNow("X")];
    for (const words of all) {
      expect(words).not.toMatch(/\b(free|price|plan|credit|upgrade|boost|limit|quota|pay|paid|\$)\b/i);
      expect(words).not.toMatch(/failed|error|wrong|invalid|can't reach|unable/i);
      expect(words).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});

describe("a run whose move waits for the person", () => {
  const store = () => {
    const kept = new Map<string, string>();
    return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  };

  it("is shown once in a browser, whichever tab asks first", () => {
    const s = store();
    expect(firstShow("run-1", s)).toBe(true);
    expect(firstShow("run-1", s)).toBe(false);
    expect(firstShow("run-2", s)).toBe(true);
    expect(JSON.parse(s.kept.get(MOVES_SHOWN_KEY)!)).toEqual(["run-1", "run-2"]);
  });

  it("keeps the last few runs only, and reads over what isn't a list", () => {
    const s = store();
    for (let i = 0; i < 60; i++) expect(firstShow(`run-${i}`, s)).toBe(true);
    const kept = JSON.parse(s.kept.get(MOVES_SHOWN_KEY)!) as string[];
    expect(kept).toHaveLength(40);
    expect(kept.at(-1)).toBe("run-59");
    s.kept.set(MOVES_SHOWN_KEY, '{"not":"a list"}');
    expect(firstShow("run-x", s)).toBe(true);
    s.kept.set(MOVES_SHOWN_KEY, "not json");
    expect(firstShow("run-y", s)).toBe(false);
  });

  it("with nowhere to keep that it was shown, nothing opens by itself", () => {
    expect(firstShow("run-1", null)).toBe(false);
    expect(firstShow("run-1", undefined)).toBe(false);
    const full = { getItem: () => null, setItem: () => { throw new Error("full"); } };
    expect(firstShow("run-1", full)).toBe(false);
  });
});
