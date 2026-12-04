import { describe, expect, it } from "vitest";
import { ANNOUNCE_CHARS, replyAnnouncement } from "@/lib/chat/announce";

describe("replyAnnouncement", () => {
  it("names who is writing when a reply starts", () => {
    expect(replyAnnouncement("start", "", "Aurelie")).toBe("Aurelie is writing");
    expect(replyAnnouncement("start", "ignored", null)).toBe("Writing a reply");
  });
  it("gives the finished words without markdown marks", () => {
    expect(replyAnnouncement("done", "*smiles* **Welcome** to the `shop`.\n\n# Hours\n- [Open](https://x.example) now")).toBe("smiles Welcome to the shop. Hours - Open now");
    expect(replyAnnouncement("done", "![a picture](/f/a.png) Here it is")).toBe("Here it is");
  });
  it("cuts a long reply at a word", () => {
    const long = "word ".repeat(200);
    const said = replyAnnouncement("done", long);
    expect(said.length).toBeLessThanOrEqual(ANNOUNCE_CHARS + 1);
    expect(said.endsWith("word…")).toBe(true);
    const solid = "x".repeat(400);
    expect(replyAnnouncement("done", solid)).toBe(`${"x".repeat(ANNOUNCE_CHARS)}…`);
  });
  it("is empty for an empty reply", () => {
    expect(replyAnnouncement("done", "  \n ")).toBe("");
  });
});
