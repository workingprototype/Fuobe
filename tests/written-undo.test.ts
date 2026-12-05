import { describe, expect, it } from "vitest";
import { isUndoKey, wordsBefore, type Written } from "@/lib/written-undo";

describe("wordsBefore", () => {
  const w: Written<{ prompt: string; negative: string }> = {
    before: { prompt: "a train in 1896", negative: "modern cars" },
    wrote: { prompt: "a steam locomotive arriving at a rural station in 1896, overcast daylight", negative: "modern cars, scratches" },
    by: "you",
  };

  it("puts back every field still as it was written", () => {
    expect(wordsBefore(w, w.wrote, "prompt")).toEqual(w.before);
  });

  it("keeps a field the person changed since", () => {
    expect(wordsBefore(w, { ...w.wrote, negative: "my own words" }, "prompt")).toEqual({ prompt: "a train in 1896" });
  });

  it("puts back nothing once the main box was typed in", () => {
    expect(wordsBefore(w, { ...w.wrote, prompt: `${w.wrote.prompt}, at dusk` }, "prompt")).toBeNull();
  });

  it("puts back nothing without a write, or when the writer gave back the same words", () => {
    expect(wordsBefore(null, w.wrote, "prompt")).toBeNull();
    const same = { before: { direction: "rain" }, wrote: { direction: "rain" }, by: null };
    expect(wordsBefore(same, same.wrote, "direction")).toBeNull();
  });

  it("brings back an empty box", () => {
    const fromEmpty = { before: { direction: "" }, wrote: { direction: "the same walk through a night market" }, by: null };
    expect(wordsBefore(fromEmpty, fromEmpty.wrote, "direction")).toEqual({ direction: "" });
  });
});

describe("isUndoKey", () => {
  const key = (k: Partial<KeyboardEvent>) => ({ key: "z", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...k });
  it("reads Ctrl+Z and Cmd+Z, not redo or a plain z", () => {
    expect(isUndoKey(key({ ctrlKey: true }))).toBe(true);
    expect(isUndoKey(key({ metaKey: true, key: "Z" }))).toBe(true);
    expect(isUndoKey(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isUndoKey(key({}))).toBe(false);
    expect(isUndoKey(key({ ctrlKey: true, altKey: true }))).toBe(false);
  });
});
