import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  afterSend,
  clearComposerDraft,
  composerDraftKey,
  draftStep,
  editKey,
  emptyDraft,
  parseComposerDraft,
  readComposerDraft,
  saveComposerDraft,
} from "@/lib/chat/composer-draft";

class MemoryStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}

describe("composer drafts", () => {
  beforeEach(() => {
    (globalThis as { sessionStorage?: unknown }).sessionStorage = new MemoryStorage();
  });
  afterEach(() => {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  });

  it("keeps the words and uploaded files per box, and takes an empty draft out", () => {
    saveComposerDraft("chat-home:chat", { text: "Plan a beach shoot", files: [{ url: "/api/files/a.png", kind: "image" }] });
    saveComposerDraft("chat:t1", { text: "Another box", files: [] });
    expect(readComposerDraft("chat-home:chat")).toEqual({ text: "Plan a beach shoot", files: [{ url: "/api/files/a.png", kind: "image" }] });
    expect(readComposerDraft("chat:t1")?.text).toBe("Another box");
    saveComposerDraft("chat:t1", { text: "   ", files: [] });
    expect(sessionStorage.getItem(composerDraftKey("chat:t1"))).toBeNull();
    clearComposerDraft("chat-home:chat");
    expect(readComposerDraft("chat-home:chat")).toBeNull();
  });

  it("reads back only real drafts: no blob previews, no unknown kinds, nothing broken", () => {
    expect(parseComposerDraft(null)).toBeNull();
    expect(parseComposerDraft("{not json")).toBeNull();
    expect(parseComposerDraft(JSON.stringify({ text: "", files: [] }))).toBeNull();
    expect(
      parseComposerDraft(
        JSON.stringify({
          text: "hi",
          files: [
            { url: "blob:http://x/1", kind: "image" },
            { url: "/api/files/v.mp4", kind: "video" },
            { url: "https://cdn.example/a.wav", kind: "audio" },
            { url: "/api/files/x", kind: "model" },
            null,
          ],
        }),
      ),
    ).toEqual({
      text: "hi",
      files: [
        { url: "/api/files/v.mp4", kind: "video" },
        { url: "https://cdn.example/a.wav", kind: "audio" },
      ],
    });
  });

  it("never throws without storage", () => {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    expect(() => saveComposerDraft("x", { text: "a", files: [] })).not.toThrow();
    expect(readComposerDraft("x")).toBeNull();
  });

  it("says when a draft is empty", () => {
    expect(emptyDraft({ text: " \n", files: [] })).toBe(true);
    expect(emptyDraft({ text: "", files: [{ url: "/a", kind: "image" }] })).toBe(false);
  });
});

describe("editKey", () => {
  const base = { editing: false, empty: true, canEditLast: true };
  it("Up in an empty box changes the last message", () => {
    expect(editKey({ key: "ArrowUp" }, base)).toBe("edit-last");
    expect(editKey({ key: "ArrowUp" }, { ...base, empty: false })).toBeNull();
    expect(editKey({ key: "ArrowUp" }, { ...base, canEditLast: false })).toBeNull();
    expect(editKey({ key: "ArrowUp", shiftKey: true }, base)).toBeNull();
    expect(editKey({ key: "ArrowUp", metaKey: true }, base)).toBeNull();
    expect(editKey({ key: "ArrowUp", isComposing: true }, base)).toBeNull();
    expect(editKey({ key: "ArrowUp" }, { ...base, editing: true })).toBeNull();
  });
  it("Esc stops changing it, and does nothing otherwise", () => {
    expect(editKey({ key: "Escape" }, { ...base, editing: true, empty: false })).toBe("cancel");
    expect(editKey({ key: "Escape" }, base)).toBeNull();
    expect(editKey({ key: "Enter" }, { ...base, editing: true })).toBeNull();
  });
  it("Esc stops a reply being written, unless a message is being changed", () => {
    expect(editKey({ key: "Escape" }, { ...base, busy: true })).toBe("stop");
    expect(editKey({ key: "Escape" }, { ...base, busy: true, empty: false })).toBe("stop");
    expect(editKey({ key: "Escape" }, { ...base, busy: true, editing: true })).toBe("cancel");
    expect(editKey({ key: "Escape", isComposing: true }, { ...base, busy: true })).toBeNull();
    expect(editKey({ key: "Escape", ctrlKey: true }, { ...base, busy: true })).toBeNull();
    expect(editKey({ key: "Escape" }, { ...base, busy: false })).toBeNull();
  });
});

// A box as useComposerDraft drives it: each render runs one step; a restore that changes the words renders again.
function driveBox(given = false, initial = "") {
  let shown: string | undefined;
  let text = initial;
  const render = (scope: string | undefined) => {
    const s = draftStep(shown, scope, given, readComposerDraft);
    shown = s.shown;
    let changed = false;
    if (s.restore) {
      changed = s.restore.text !== text;
      text = s.restore.text;
    }
    if (s.save && scope) saveComposerDraft(scope, { text, files: [] });
    if (changed) render(scope);
  };
  return {
    render,
    type: (scope: string | undefined, t: string) => {
      text = t;
      render(scope);
    },
    get text() {
      return text;
    },
  };
}

describe("a box's draft as it moves between chats", () => {
  let store: MemoryStorage;
  beforeEach(() => {
    store = new MemoryStorage();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = store;
  });
  afterEach(() => {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  });

  it("brings a kept draft back when the box opens, and keeps what is typed", () => {
    saveComposerDraft("chat:a", { text: "kept words", files: [] });
    const box = driveBox();
    box.render("chat:a");
    expect(box.text).toBe("kept words");
    box.type("chat:a", "kept words and more");
    expect(readComposerDraft("chat:a")?.text).toBe("kept words and more");
  });

  it("keeps a box's own words over a kept draft, and saves them", () => {
    saveComposerDraft("assist-new", { text: "old", files: [] });
    const box = driveBox(true, "from a link");
    box.render("assist-new");
    expect(box.text).toBe("from a link");
    expect(readComposerDraft("assist-new")?.text).toBe("from a link");
  });

  it("moving from chat A to chat B shows B's draft and never writes A's words under B", () => {
    saveComposerDraft("chat:b", { text: "for b", files: [] });
    const set = vi.spyOn(store, "setItem");
    const box = driveBox();
    box.render("chat:a");
    box.type("chat:a", "for a");
    box.render("chat:b");
    expect(box.text).toBe("for b");
    expect(readComposerDraft("chat:a")?.text).toBe("for a");
    expect(readComposerDraft("chat:b")?.text).toBe("for b");
    expect(set.mock.calls.some(([k, v]) => k === composerDraftKey("chat:b") && v.includes("for a"))).toBe(false);
  });

  it("moving to a chat with no draft empties the box and keeps nothing there", () => {
    const box = driveBox();
    box.render("chat:a");
    box.type("chat:a", "for a");
    box.render("chat:c");
    expect(box.text).toBe("");
    expect(readComposerDraft("chat:c")).toBeNull();
    expect(readComposerDraft("chat:a")?.text).toBe("for a");
  });

  it("keeps nothing while the box has no scope (changing a message), and brings nothing back after", () => {
    const box = driveBox();
    box.render("chat:a");
    box.type("chat:a", "typed first");
    box.type(undefined, "the old message");
    expect(readComposerDraft("chat:a")?.text).toBe("typed first");
    box.type("chat:a", "");
    expect(box.text).toBe("");
    expect(readComposerDraft("chat:a")).toBeNull();
  });
});

describe("afterSend", () => {
  it("keeps the message when onSend says false or throws", () => {
    const back = vi.fn();
    expect(afterSend(() => false, back)).toBe(false);
    expect(
      afterSend(() => {
        throw new Error("no");
      }, back),
    ).toBe(false);
    expect(back).not.toHaveBeenCalled();
  });

  it("empties the box when it went, and puts it back if a promise later says false or rejects", async () => {
    const back = vi.fn();
    expect(afterSend(() => undefined, back)).toBe(true);
    expect(afterSend(() => true, back)).toBe(true);
    expect(afterSend(() => Promise.resolve(true), back)).toBe(true);
    expect(afterSend(() => Promise.resolve(undefined), back)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(back).not.toHaveBeenCalled();
    expect(afterSend(() => Promise.resolve(false), back)).toBe(true);
    expect(afterSend(() => Promise.reject(new Error("offline")), back)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(back).toHaveBeenCalledTimes(2);
  });
});
