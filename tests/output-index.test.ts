import { describe, expect, it } from "vitest";
import { outputIndex } from "@/lib/output-index";

describe("outputIndex", () => {
  const g = { outputs: [{ url: "/api/files/over.png", kind: "image" }, { url: "/api/files/body.glb", kind: "model3d" }, { url: "/api/files/pose.png", kind: "image" }] } as never;

  it("finds the output itself, or a copy of it by its URL", () => {
    const outputs = (g as { outputs: { url: string }[] }).outputs;
    expect(outputIndex(g, outputs[2])).toBe(2);
    expect(outputIndex(g, { url: "/api/files/body.glb" })).toBe(1);
  });

  it("falls back to the first output", () => {
    expect(outputIndex(g)).toBe(0);
    expect(outputIndex(g, null)).toBe(0);
    expect(outputIndex(g, { url: "/api/files/gone.png" })).toBe(0);
  });
});
