import { describe, expect, it } from "vitest";
import { RECREATE_MAX_QUERY, recreateHref } from "@/lib/share";

// Recreate on a share page opens the studio that makes the piece with its prompt filled in (?prompt=, which studios
// read), on the same model where that studio makes with it.

const q = (href: string | null) => (href ? Object.fromEntries(new URL(href, "http://x").searchParams) : null);
const path = (href: string | null) => (href ? new URL(href, "http://x").pathname : null);

describe("recreateHref", () => {
  it("opens the studio that makes this kind of piece, prompt filled in", () => {
    expect(path(recreateHref({ kind: "image", op: "t2i", modelId: "flux" }, "a red coat"))).toBe("/image");
    expect(path(recreateHref({ kind: "image", op: "edit" }, "make the coat red"))).toBe("/edit");
    expect(path(recreateHref({ kind: "video", op: "t2v" }, "a slow pan"))).toBe("/video");
    expect(path(recreateHref({ kind: "video", op: "i2v" }, "she turns"))).toBe("/video");
    expect(path(recreateHref({ kind: "audio", op: "tts" }, "Hello there"))).toBe("/audio/speech");
    expect(path(recreateHref({ kind: "audio", op: "sfx" }, "thunder"))).toBe("/audio/sfx");
    expect(path(recreateHref({ kind: "audio", op: "music" }, "lo-fi beat"))).toBe("/audio/music");
    expect(q(recreateHref({ kind: "image", op: "t2i" }, "  a red coat & hat  "))).toEqual({ prompt: "a red coat & hat" });
  });

  it("a piece no studio makes from its words alone gives null (Recreate copies the prompt then)", () => {
    for (const op of ["grade", "relight", "inpaint", "upscale-image", "reframe", "avatar", "face-swap"] as const) expect(recreateHref({ kind: "image", op }, "warm"), op).toBeNull();
    for (const op of ["lipsync", "motion", "motion-transfer", "upscale-video", "v2v"] as const) expect(recreateHref({ kind: "video", op }, "sing"), op).toBeNull();
    expect(recreateHref({ kind: "image" }, "no run kind")).toBeNull();
    expect(recreateHref({ kind: "audio", op: "v2a" }, "footsteps")).toBeNull();
    expect(recreateHref({ kind: "model3d" }, "a chair")).toBeNull();
    expect(recreateHref({ kind: "text" }, "a poem")).toBeNull();
    expect(recreateHref({ kind: "image", op: "t2i" }, "   ")).toBeNull();
  });

  it("names the model only when it is in the catalog and the studio makes with it", () => {
    expect(q(recreateHref({ kind: "image", op: "t2i", modelId: "flux" }, "x", true))).toEqual({ prompt: "x", model: "flux" });
    expect(q(recreateHref({ kind: "image", op: "t2i", modelId: "my-own" }, "x", false))).toEqual({ prompt: "x" });
    expect(q(recreateHref({ kind: "video", op: "flf2v", modelId: "flux" }, "x", true))).toEqual({ prompt: "x" });
    expect(q(recreateHref({ kind: "audio", op: "music", modelId: "oss-ace-step" }, "x", true))).toEqual({ prompt: "x", model: "oss-ace-step" });
  });

  it("gives null for a prompt too long for a link (Copy prompt is the way then)", () => {
    expect(recreateHref({ kind: "image", op: "t2i" }, "a".repeat(RECREATE_MAX_QUERY))).toBeNull();
    expect(recreateHref({ kind: "image", op: "t2i" }, "a".repeat(RECREATE_MAX_QUERY - 10))).not.toBeNull();
  });
});
