import { describe, expect, it } from "vitest";
import { claimStorage, clearPersonStorage, keepsHistory, keptFor, STORAGE_VIEWER_KEY, viewerStamp } from "@/lib/viewer-storage";
import { promptHistoryKey } from "@/lib/studio-memory";

// What a studio keeps in this browser is the person's own: gone when they sign out or someone else is found using it.

function store(init: Record<string, string> = {}): Storage {
  const m = new Map(Object.entries(init));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

const kept = () => ({
  local: store({ "fuobe.promptHistory.owner.image": '["a"]', "fuobe.studioMemory.video": "{}", "fuobe:open:viewer.actions": "1", "fuobe.recentModels": "[]" }),
  session: store({ "fuobe:draft:/image": "words", "fuobe:draft-files:/image|image": "{}", "fuobe:guest-draft:/image": "{}" }),
});

describe("whose the kept things are", () => {
  it("says owner, an account by a stand-in for its address, or guest", () => {
    expect(viewerStamp({ owner: true, account: { email: "a@b.c" } })).toBe("owner");
    const a = viewerStamp({ account: { email: "A@b.c " } });
    expect(a).toMatch(/^account:/);
    expect(a).not.toContain("b.c");
    expect(a).toBe(viewerStamp({ account: { email: "a@b.c" } }));
    expect(a).not.toBe(viewerStamp({ account: { email: "x@b.c" } }));
    expect(viewerStamp({})).toBe("guest");
  });

  it("keeps prompts per person, none for a guest", () => {
    expect(promptHistoryKey("image", "owner")).toBe("fuobe.promptHistory.owner.image");
    expect(promptHistoryKey("image", null)).toBe("fuobe.promptHistory.guest.image");
    expect(keepsHistory("owner")).toBe(true);
    expect(keepsHistory("guest")).toBe(false);
    expect(keepsHistory(null)).toBe(false);
  });
});

describe("clearing", () => {
  it("forgets prompts, memory, words and attachments, and leaves the rest", () => {
    const s = kept();
    clearPersonStorage(s);
    expect(s.local.getItem("fuobe.promptHistory.owner.image")).toBeNull();
    expect(s.local.getItem("fuobe.studioMemory.video")).toBeNull();
    expect(s.session.getItem("fuobe:draft:/image")).toBeNull();
    expect(s.session.getItem("fuobe:draft-files:/image|image")).toBeNull();
    expect(s.local.getItem("fuobe:open:viewer.actions")).toBe("1");
    expect(s.local.getItem("fuobe.recentModels")).toBe("[]");
    expect(s.session.getItem("fuobe:guest-draft:/image")).toBe("{}");
  });

  it("forgets them when someone else uses the browser, not when the same person comes back", () => {
    const s = kept();
    expect(claimStorage("owner", s)).toBe(false);
    expect(s.local.getItem(STORAGE_VIEWER_KEY)).toBe("owner");
    expect(s.local.getItem("fuobe.promptHistory.owner.image")).not.toBeNull();
    expect(claimStorage("owner", s)).toBe(false);
    expect(claimStorage("account:x", s)).toBe(true);
    expect(s.local.getItem("fuobe.promptHistory.owner.image")).toBeNull();
    expect(s.session.getItem("fuobe:draft:/image")).toBeNull();
    expect(s.local.getItem(STORAGE_VIEWER_KEY)).toBe("account:x");
  });

  it("lets a guest's words and choices go on with whoever signs in", () => {
    const s = kept();
    claimStorage("guest", s);
    expect(claimStorage("account:x", s)).toBe(false);
    expect(s.session.getItem("fuobe:draft:/image")).toBe("words");
    expect(s.local.getItem("fuobe.studioMemory.video")).toBe("{}");
    expect(keptFor("guest", "owner")).toBe(true);
    expect(keptFor("account:x", "guest")).toBe(false);
  });

  it("forgets a tab's words kept for someone else, though the browser already says whose it is now", () => {
    // Account x signed out in another tab: the browser says guest, this tab still holds x's words.
    const s = { local: store({ [STORAGE_VIEWER_KEY]: "guest" }), session: store({ [STORAGE_VIEWER_KEY]: "account:x", "fuobe:draft:/image": "words" }) };
    expect(claimStorage("guest", s)).toBe(true);
    expect(s.session.getItem("fuobe:draft:/image")).toBeNull();
    expect(s.session.getItem(STORAGE_VIEWER_KEY)).toBe("guest");
    // Another account signed in elsewhere.
    const t = { local: store({ [STORAGE_VIEWER_KEY]: "account:y" }), session: store({ [STORAGE_VIEWER_KEY]: "account:x", "fuobe:draft-files:/image|image": "{}" }) };
    expect(claimStorage("account:y", t)).toBe(true);
    expect(t.session.getItem("fuobe:draft-files:/image|image")).toBeNull();
    // A tab that never said whose its words are, in a browser that does.
    const u = { local: store({ [STORAGE_VIEWER_KEY]: "account:y" }), session: store({ "fuobe:draft:/image": "words" }) };
    expect(claimStorage("account:y", u)).toBe(true);
    // The same person in the same tab keeps them.
    const v = { local: store({ [STORAGE_VIEWER_KEY]: "account:y" }), session: store({ [STORAGE_VIEWER_KEY]: "account:y", "fuobe:draft:/image": "words" }) };
    expect(claimStorage("account:y", v)).toBe(false);
    expect(v.session.getItem("fuobe:draft:/image")).toBe("words");
  });
});
