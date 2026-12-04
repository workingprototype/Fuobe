import { describe, expect, it } from "vitest";
import { boardKey, parseBoardKey, type Board } from "@/components/canvas/visitor-boards";

describe("visitor board delete keys", () => {
  it("names an account's board and a browser draft apart, and reads them back", () => {
    const a = { where: "account", c: { id: "x1" } } as Board;
    const b = { where: "browser", d: { id: "x1" } } as Board;
    expect(boardKey(a)).toBe("account:x1");
    expect(boardKey(b)).toBe("browser:x1");
    expect(parseBoardKey(boardKey(a))).toEqual({ where: "account", id: "x1" });
    expect(parseBoardKey("browser:id:with:colons")).toEqual({ where: "browser", id: "id:with:colons" });
  });

  it("ignores junk", () => {
    expect(parseBoardKey("")).toBeNull();
    expect(parseBoardKey("x1")).toBeNull();
    expect(parseBoardKey("other:x1")).toBeNull();
    expect(parseBoardKey("account:")).toBeNull();
  });
});
