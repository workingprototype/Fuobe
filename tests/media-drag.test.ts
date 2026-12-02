import { describe, expect, it } from "vitest";
import { carriesMedia, draggableMedia, MEDIA_MIME, ownFile, readMediaDrag, setMediaDrag } from "@/lib/media-drag";

describe("dragging a result into a composer", () => {
  const origin = "https://example.test";
  it("only this site's own pictures, clips and sounds", () => {
    expect(ownFile("/api/files/x.png", origin)).toBe("/api/files/x.png");
    expect(ownFile("https://example.test/api/files/x.png?v=1", origin)).toBe("/api/files/x.png?v=1");
    expect(ownFile("https://elsewhere.test/api/files/x.png", origin)).toBeNull();
    expect(ownFile("/other/x.png", origin)).toBeNull();
    expect(draggableMedia({ url: "/api/files/x.txt", kind: "text" }, origin)).toBe(false);
    expect(draggableMedia({ url: "/api/files/x.mp4", kind: "video" }, origin)).toBe(true);
  });

  it("carries its address and kind, and reads them back on drop", () => {
    const data: Record<string, string> = {};
    const dt = { setData: (k: string, v: string) => void (data[k] = v), getData: (k: string) => data[k] ?? "", effectAllowed: "all" as DataTransfer["effectAllowed"] };
    setMediaDrag(dt, { url: "/api/files/a.png", kind: "image" }, origin);
    expect(data["text/uri-list"]).toBe("https://example.test/api/files/a.png");
    expect(dt.effectAllowed).toBe("copy");
    expect(carriesMedia(Object.keys(data))).toBe(true);
    expect(readMediaDrag(dt, origin)).toEqual({ url: "/api/files/a.png", kind: "image" });
  });

  it("ignores anything malformed or from elsewhere", () => {
    const of = (v: string) => ({ getData: (k: string) => (k === MEDIA_MIME ? v : "") });
    expect(readMediaDrag(of("{bad"), origin)).toBeNull();
    expect(readMediaDrag(of(JSON.stringify({ url: "https://evil.test/a.png", kind: "image" })), origin)).toBeNull();
    expect(readMediaDrag(of(JSON.stringify({ url: "/api/files/a.png", kind: "model" })), origin)).toBeNull();
    expect(readMediaDrag(of(""), origin)).toBeNull();
    expect(carriesMedia(["Files"])).toBe(false);
  });
});
