import { describe, expect, it } from "vitest";
import { EXPLORE_KEY, EXPLORE_MAX, explorable, exploreProgress, newestFirst, nextToTry, parseExplored, parseRecent, RECENT_KEY, RECENT_MAX, withExplored, withRecent } from "@/lib/nav-explore";
import { entry, studioCount } from "@/lib/nav-model";

describe("explored list in storage", () => {
  it("is kept under one key", () => {
    expect(EXPLORE_KEY).toBe("fuobe:explored");
  });

  it("reads anything unexpected as nothing tried", () => {
    expect(parseExplored(null)).toEqual([]);
    expect(parseExplored(undefined)).toEqual([]);
    expect(parseExplored("")).toEqual([]);
    expect(parseExplored("{not json")).toEqual([]);
    expect(parseExplored('{"a":1}')).toEqual([]);
    expect(parseExplored("[1,2,3]")).toEqual([]);
    expect(parseExplored('["cinema", 3, null, "shorts", "cinema", ""]')).toEqual(["cinema", "shorts"]);
  });

  it("adds an id once, at the end, and keeps the newest", () => {
    const one = withExplored([], "cinema");
    expect(one).toEqual(["cinema"]);
    expect(withExplored(one, "cinema")).toBe(one);
    expect(withExplored(one, "shorts")).toEqual(["cinema", "shorts"]);
    expect(withExplored(one, "")).toBe(one);
    const full = Array.from({ length: EXPLORE_MAX }, (_, i) => `x${i}`);
    const more = withExplored(full, "cinema");
    expect(more).toHaveLength(EXPLORE_MAX);
    expect(more[0]).toBe("x1");
    expect(more.at(-1)).toBe("cinema");
    expect(parseExplored(JSON.stringify([...full, "a", "b"]))).toHaveLength(EXPLORE_MAX);
  });
});

describe("recently opened list (Jump back in)", () => {
  it("is kept under its own key, beside the explored one", () => {
    expect(RECENT_KEY).toBe("fuobe:recent");
    expect(RECENT_KEY).not.toBe(EXPLORE_KEY);
  });

  it("moves an id to the end on each visit, so the newest is last", () => {
    let list: string[] = [];
    for (const id of ["cinema", "shorts", "ads", "cinema"]) list = withRecent(list, id);
    expect(list).toEqual(["shorts", "ads", "cinema"]);
    expect(newestFirst(list)).toEqual(["cinema", "ads", "shorts"]);
    // The same last visit again changes nothing (the same array), and an empty id is ignored.
    expect(withRecent(list, "cinema")).toBe(list);
    expect(withRecent(list, "")).toBe(list);
  });

  it("keeps the newest RECENT_MAX", () => {
    let list: string[] = [];
    for (let i = 0; i < RECENT_MAX + 5; i++) list = withRecent(list, `s${i}`);
    expect(list).toHaveLength(RECENT_MAX);
    expect(list.at(-1)).toBe(`s${RECENT_MAX + 4}`);
    expect(list[0]).toBe("s5");
    expect(parseRecent(JSON.stringify(Array.from({ length: RECENT_MAX + 20 }, (_, i) => `x${i}`)))).toHaveLength(RECENT_MAX);
    expect(parseRecent("{nope")).toEqual([]);
  });

  it("keeps more than one area's worth, so an area's Jump back in outlasts visits elsewhere", () => {
    expect(RECENT_MAX).toBeGreaterThanOrEqual(30);
  });

  it("starts from the newest explored ids before it was ever written, and only then", () => {
    const explored = JSON.stringify(Array.from({ length: RECENT_MAX + 5 }, (_, i) => `e${i}`));
    const seeded = parseRecent(null, explored);
    expect(seeded).toHaveLength(RECENT_MAX);
    expect(seeded.at(-1)).toBe(`e${RECENT_MAX + 4}`);
    expect(parseRecent(null, JSON.stringify(["cinema", "shorts"]))).toEqual(["cinema", "shorts"]);
    // Written (even empty): its own list, never the explored one.
    expect(parseRecent("[]", explored)).toEqual([]);
    expect(parseRecent(JSON.stringify(["ads"]), explored)).toEqual(["ads"]);
    expect(parseRecent(null, null)).toEqual([]);
  });

  it("differs from the explored list, which keeps first visits in order", () => {
    let explored: string[] = [];
    let recent: string[] = [];
    for (const id of ["a", "b", "c", "a"]) {
      explored = withExplored(explored, id);
      recent = withRecent(recent, id);
    }
    expect(newestFirst(explored)[0]).toBe("c");
    expect(newestFirst(recent)[0]).toBe("a");
  });
});

describe("explore progress", () => {
  it("counts the studios a viewer sees, in the units shown everywhere else (28 studios)", () => {
    expect(exploreProgress("guest", []).total).toBe(studioCount());
    expect(exploreProgress("owner", []).total).toBe(studioCount());
    for (const e of explorable("guest")) expect(e.kind).toBe("studio");
    expect(explorable("guest").map((e) => e.id)).not.toContain("settings");
  });

  it("counts only what is explorable and visible", () => {
    expect(exploreProgress("guest", ["cinema", "shorts", "marketing"]).done).toBe(3);
    // Settings, tools and ids that don't exist don't count.
    expect(exploreProgress("guest", ["cinema", "settings", "audio-clean", "image", "nope"]).done).toBe(1);
  });
});

describe("next to try", () => {
  it("prefers what shares the most goals with the last one tried", () => {
    const next = nextToTry("guest", ["cinema"], "cinema")!;
    expect(next.goals).toContain("film");
    expect(next.id).not.toBe("cinema");
    const afterSell = nextToTry("guest", ["marketing"], "marketing")!;
    expect(afterSell.goals).toContain("sell");
  });

  it("skips what was tried, and starts with a group's lead (a premium studio)", () => {
    const first = nextToTry("guest", []);
    expect(first?.id).toBe("cinema");
    expect(first?.lead).toBe(true);
    const tried = ["image", "video"];
    const next = nextToTry("guest", tried);
    expect(tried).not.toContain(next?.id);
    expect(next?.popular).toBe(true);
  });

  it("never suggests settings or tools, and nothing once everything is tried", () => {
    const all = explorable("owner").map((e) => e.id);
    expect(nextToTry("owner", all)).toBeUndefined();
    let list: string[] = [];
    for (let i = 0; i < 45; i++) {
      const n = nextToTry("account", list, list.at(-1));
      if (!n) break;
      expect(n.kind).toBe("studio");
      expect(entry(n.id)?.visibility ?? ["account"]).toContain("account");
      list = withExplored(list, n.id);
    }
    expect(exploreProgress("account", list)).toEqual({ done: studioCount(), total: studioCount() });
  });
});
