import { describe, expect, it } from "vitest";
import { listPlace } from "@/components/studio/use-list-viewer";

// Lists that open the viewer (Mixed Media history, the Made in Kinetic and Made with this template strips, the public
// share page's pictures) browse it with these neighbours and say "3 / 12".

describe("listPlace", () => {
  it("has no previous at the first and no next at the last", () => {
    expect(listPlace(0, 5)).toEqual({ prev: null, next: 1, at: 1, of: 5 });
    expect(listPlace(4, 5)).toEqual({ prev: 3, next: null, at: 5, of: 5 });
  });

  it("has both neighbours in the middle, counted from 1", () => {
    expect(listPlace(2, 12)).toEqual({ prev: 1, next: 3, at: 3, of: 12 });
  });

  it("has neither for a list of one", () => {
    expect(listPlace(0, 1)).toEqual({ prev: null, next: null, at: 1, of: 1 });
  });

  it("is nothing for a place outside the list (an item gone from it)", () => {
    expect(listPlace(-1, 3)).toBeNull();
    expect(listPlace(3, 3)).toBeNull();
    expect(listPlace(0, 0)).toBeNull();
    expect(listPlace(1.5, 3)).toBeNull();
  });
});
