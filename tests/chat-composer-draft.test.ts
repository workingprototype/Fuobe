import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearComposerDraft,
  composerDraftKey,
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
});
