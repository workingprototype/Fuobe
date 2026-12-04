import { describe, expect, it } from "vitest";
import { ANNOUNCE_CHARS, replyAnnouncement } from "@/lib/chat/announce";

describe("replyAnnouncement", () => {
  it("gives the finished words without markdown marks", () => {
    expect(replyAnnouncement("*smiles* **Welcome** to the `shop`.\n\n# Hours\n- [Open](https://x.example) now")).toBe("smiles Welcome to the shop. Hours - Open now");
    expect(replyAnnouncement("![a picture](/f/a.png) Here it is")).toBe("Here it is");
  });
  it("cuts a long reply at a word", () => {
    const said = replyAnnouncement("word ".repeat(200));
    expect(said.length).toBeLessThanOrEqual(ANNOUNCE_CHARS + 1);
    expect(said.endsWith("word…")).toBe(true);
    expect(replyAnnouncement("x".repeat(400))).toBe(`${"x".repeat(ANNOUNCE_CHARS)}…`);
  });
  it("is empty for an empty reply", () => {
    expect(replyAnnouncement("  \n ")).toBe("");
  });
});
