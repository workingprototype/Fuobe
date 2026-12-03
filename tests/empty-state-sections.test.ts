import { describe, expect, it } from "vitest";
import { sectionOf } from "@/components/empty-state";

// A dead link in a section offers the way back to that section.

describe("the way back from a dead link", () => {
  it("knows the newer sections, Assist before Chat", () => {
    expect(sectionOf("/layers/abc")?.href).toBe("/layers");
    expect(sectionOf("/moodboards/x")?.href).toBe("/moodboards");
    expect(sectionOf("/kinetic/old")?.href).toBe("/kinetic");
    expect(sectionOf("/genjutsu/x")?.href).toBe("/genjutsu");
    expect(sectionOf("/chat/gone-thread")?.href).toBe("/chat");
    expect(sectionOf("/chat/make/gone")?.label).toBe("Back to Assist");
    expect(sectionOf("/chatter")).toBeUndefined();
    expect(sectionOf("/canvas/1")?.href).toBe("/canvas");
  });
});
