import { describe, expect, it } from "vitest";
import { kindOfFile } from "@/components/studio/media-slot";
import { newestFirst } from "@/lib/media-order";
import { clipboardFile, filesOfKind, pastedFiles, pastedName } from "@/lib/media-paste";

const file = (name: string, type: string) => new File(["x"], name, { type });

describe("pasting into a drop", () => {
  it("keeps only the files of the drop's kind", () => {
    const files = [file("a.png", "image/png"), file("b.mp4", "video/mp4"), file("c.wav", "audio/wav")];
    expect(filesOfKind(files, "audio", kindOfFile).map((f) => f.name)).toEqual(["c.wav"]);
    expect(pastedFiles({ files: files as unknown as FileList }, "image", kindOfFile).map((f) => f.name)).toEqual(["a.png"]);
    expect(pastedFiles(null, "image", kindOfFile)).toEqual([]);
  });

  it("keeps the files of any kind a drop takes", () => {
    const files = [file("a.png", "image/png"), file("b.mp4", "video/mp4"), file("c.wav", "audio/wav")];
    expect(filesOfKind(files, ["audio", "video"], kindOfFile).map((f) => f.name)).toEqual(["b.mp4", "c.wav"]);
    expect(pastedFiles({ files: files as unknown as FileList }, ["image"], kindOfFile).map((f) => f.name)).toEqual(["a.png"]);
  });

  it("names a pasted file by its type", () => {
    expect(pastedName("image/png")).toBe("pasted-image.png");
    expect(pastedName("image/jpeg")).toBe("pasted-image.jpg");
    expect(pastedName("audio/x-wav")).toBe("pasted-audio.xwav");
  });

  it("reads the first clipboard item of the kind as a file", async () => {
    const items = [
      { types: ["text/plain"], getType: async () => new Blob(["hi"]) },
      { types: ["text/html", "image/png"], getType: async (t: string) => new Blob(["png"], { type: t }) },
    ];
    const f = await clipboardFile(items, "image");
    expect(f?.name).toBe("pasted-image.png");
    expect(f?.type).toBe("image/png");
    expect(await clipboardFile(items.slice(0, 1), "image")).toBeNull();
    expect((await clipboardFile(items, ["audio", "image"]))?.type).toBe("image/png");
  });
});

describe("the library picker's order", () => {
  it("puts the newest first", () => {
    expect(newestFirst([{ id: "a", createdAt: 1 }, { id: "b", createdAt: 3 }, { id: "c", createdAt: 2 }]).map((x) => x.id)).toEqual(["b", "c", "a"]);
  });
});
