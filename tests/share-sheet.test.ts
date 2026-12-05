import { describe, expect, it, vi } from "vitest";
import { canShareSheet, openShareSheet } from "@/lib/share-sheet";

// Share hands a link to the phone's share sheet: a sheet the person closes says nothing, one the browser refuses falls
// back to copying the link.

describe("canShareSheet", () => {
  it("is true only where the browser has a share sheet", () => {
    expect(canShareSheet({ share: async () => {} })).toBe(true);
    expect(canShareSheet({})).toBe(false);
  });
});

describe("openShareSheet", () => {
  const data = { title: "Night city", url: "https://studio.example/s/abc" };

  it("hands the title and the link to the sheet", async () => {
    const share = vi.fn(async () => {});
    expect(await openShareSheet(data, { share })).toBe("shared");
    expect(share).toHaveBeenCalledWith(data);
  });

  it("is closed when the person closes the sheet", async () => {
    const share = async () => {
      throw new DOMException("Share canceled", "AbortError");
    };
    expect(await openShareSheet(data, { share })).toBe("closed");
  });

  it("is refused when the browser says no, or has no sheet", async () => {
    const share = async () => {
      throw new DOMException("Must be handling a user gesture", "NotAllowedError");
    };
    expect(await openShareSheet(data, { share })).toBe("refused");
    expect(await openShareSheet(data, {})).toBe("refused");
  });
});
