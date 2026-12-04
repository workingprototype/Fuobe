import { describe, expect, it, vi } from "vitest";
import { pageTakesMessage, pickBox, tooBigMessage, type DropBox } from "@/lib/drop-boxes";
import { kindOfFile } from "@/lib/file-kind";
import { createUploadStore, percentOf, worthRetrying } from "@/lib/upload-progress";

const file = (name: string, type: string) => new File(["x"], name, { type });
const photo = file("a.png", "image/png");
const clip = file("b.mp4", "video/mp4");
const song = file("c.mp3", "audio/mpeg");

const box = (kinds: DropBox["kinds"], empty = true, more: Partial<DropBox> = {}): DropBox => ({ kinds, empty, ...more });

describe("pickBox", () => {
  it("gives a file to the newest empty box that takes its kind", () => {
    const older = box(["image"]);
    const newer = box(["image"]);
    expect(pickBox([older, newer], [photo], kindOfFile)?.box).toBe(newer);
  });

  it("passes over newer boxes that are filled or take another kind", () => {
    const photoBox = box(["image"]);
    const filled = box(["image"], false);
    const clipBox = box(["video"]);
    const pick = pickBox([photoBox, filled, clipBox], [photo], kindOfFile);
    expect(pick?.box).toBe(photoBox);
    expect(pick?.files).toEqual([photo]);
  });

  it("gives a box that takes one file only the first that fits, and one that takes several all of them", () => {
    const one = box(["image", "video"]);
    expect(pickBox([one], [song, clip, photo], kindOfFile)?.files).toEqual([clip]);
    const many = box(["image", "video"], true, { multiple: true });
    expect(pickBox([many], [song, clip, photo], kindOfFile)?.files).toEqual([clip, photo]);
  });

  it("asks a box with its own test whether it takes the file", () => {
    const soundFromClip = box(["audio"], true, { accepts: (f) => f.type.startsWith("video/") || f.type.startsWith("audio/") });
    expect(pickBox([soundFromClip], [clip], kindOfFile)?.box).toBe(soundFromClip);
  });

  it("gives nothing when no box takes it, or no file came", () => {
    expect(pickBox([box(["audio"])], [photo], kindOfFile)).toBeNull();
    expect(pickBox([], [photo], kindOfFile)).toBeNull();
    expect(pickBox([box(["image"])], [], kindOfFile)).toBeNull();
  });
});

describe("pageTakesMessage", () => {
  it("says what the page takes", () => {
    expect(pageTakesMessage([box(["image"]), box(["video", "audio"])], "model3d")).toBe("This page takes photos, clips or sound files");
    expect(pageTakesMessage([box(["audio"])], "image")).toBe("This page takes sound files");
  });

  it("says to replace the one there when every box of its kind is filled", () => {
    expect(pageTakesMessage([box(["image"], false)], "image")).toBe("To use this photo, replace or remove the one here");
  });

  it("says nothing on a page with no boxes", () => {
    expect(pageTakesMessage([], "image")).toBeNull();
  });
});

describe("tooBigMessage", () => {
  it("names the limit and what makes the file fit, by its kind", () => {
    expect(tooBigMessage("video", 200)).toEqual({ title: "That clip is over 200 MB", description: "A shorter part, or the clip exported at 1080p, fits: add that one." });
    expect(tooBigMessage("image", 200).description).toMatch(/JPG/);
    expect(tooBigMessage("audio", 200).description).toMatch(/MP3/);
    expect(tooBigMessage("text", 200).title).toBe("That text file is over 200 MB");
  });
});

describe("upload progress", () => {
  it("turns a fraction into a whole percent that waits at 99 for the server", () => {
    expect(percentOf(0)).toBe(0);
    expect(percentOf(0.426)).toBe(42);
    expect(percentOf(1)).toBe(99);
    expect(percentOf(Number.NaN)).toBe(0);
    expect(percentOf(-1)).toBe(0);
  });

  it("keeps Try again for a dropped connection or a busy server, not for a refused file", () => {
    expect(worthRetrying(undefined)).toBe(true);
    expect(worthRetrying(0)).toBe(true);
    expect(worthRetrying(503)).toBe(true);
    expect(worthRetrying(429)).toBe(true);
    expect(worthRetrying(413)).toBe(false);
    expect(worthRetrying(400)).toBe(false);
  });

  it("tells listeners only when the whole percent changes", () => {
    const store = createUploadStore();
    const heard = vi.fn();
    store.subscribe(heard);
    store.set("blob:a", { percent: 0, cancel: () => {} });
    expect(heard).toHaveBeenCalledTimes(1);
    store.progress("blob:a", 0.001);
    expect(heard).toHaveBeenCalledTimes(1);
    store.progress("blob:a", 0.5);
    expect(store.get("blob:a")?.percent).toBe(50);
    expect(heard).toHaveBeenCalledTimes(2);
    store.progress("blob:missing", 0.5);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("is busy while an upload runs, not once it failed or ended", () => {
    const store = createUploadStore();
    expect(store.busy()).toBe(false);
    store.set("blob:a", { percent: 10, cancel: () => {} });
    expect(store.busy()).toBe(true);
    store.set("blob:a", { percent: 10, failed: "No connection", cancel: () => {}, retry: () => {} });
    expect(store.busy()).toBe(false);
    store.progress("blob:a", 0.9);
    expect(store.get("blob:a")?.percent).toBe(10);
    store.delete("blob:a");
    expect(store.get("blob:a")).toBeUndefined();
    expect(store.get(undefined)).toBeUndefined();
  });

  it("knows while a box shows an upload, so only a shown failure waits with Try again", () => {
    const store = createUploadStore();
    expect(store.shown("blob:a")).toBe(false);
    const hideOne = store.show("blob:a");
    const hideTwo = store.show("blob:a");
    hideOne();
    expect(store.shown("blob:a")).toBe(true);
    hideTwo();
    expect(store.shown("blob:a")).toBe(false);
    expect(store.shown("blob:b")).toBe(false);
  });
});
