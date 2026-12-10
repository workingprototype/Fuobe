import { describe, expect, it, vi } from "vitest";
import { tempDir } from "./helpers/temp-dir";

/*
 * A price check on an install with nothing connected (placeholder results off, the default): the pages don't ask a
 * question the server can only refuse, and the answers they do get are plain ones, so a fresh install's console stays
 * quiet. The 3D studio says what to connect itself (src/lib/connections.ts notConnectedWords), in the server's own
 * words; the storyboard's price check answers with a `blocker` (src/app/api/storyboards/estimate/route.ts).
 */

vi.setConfig({ testTimeout: 60_000 });
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

process.env.FUOBE_DATA_DIR = tempDir("fuobe-price-check-");
process.env.COMFYUI_URL = "http://127.0.0.1:9";
process.env.OLLAMA_URL = "http://127.0.0.1:9";
for (const k of ["FAL_KEY", "REPLICATE_API_TOKEN", "ANTHROPIC_API_KEY", "FUOBE_DEMO_MODE"]) delete process.env[k];

const { notConnectedWords } = await import("@/lib/connections");
const { getModel } = await import("@/lib/catalog");
const { MODELS_3D } = await import("@/lib/av/model3d");
const { setSetting } = await import("@/server/settings");
const { GET: statusRoute } = await import("@/app/api/status/route");
const generationsRoute = await import("@/app/api/generations/route");
const estimateRoute = await import("@/app/api/storyboards/estimate/route");

const post = (url: string, body: unknown) =>
  new Request(`http://localhost:3000${url}`, { method: "POST", headers: { host: "localhost:3000", "content-type": "application/json" }, body: JSON.stringify(body) });
const status = async () => (await statusRoute()).json();

const STATUS = {
  demoMode: "off",
  providers: { fal: { label: "fal.ai", configured: false }, replicate: { label: "Replicate", configured: false }, comfyui: { label: "ComfyUI", configured: false } },
};

describe("notConnectedWords", () => {
  it("says what to connect when none of the model's providers is connected", () => {
    expect(notConnectedWords(["fal"], STATUS)).toBe("Connect fal.ai in Settings to run this model");
    expect(notConnectedWords(["fal", "replicate", "fal"], STATUS)).toBe("Connect fal.ai or Replicate in Settings to run this model");
  });

  it("leaves the question to the server whenever something may answer it", () => {
    // One of them connected.
    expect(notConnectedWords(["fal", "replicate"], { ...STATUS, providers: { ...STATUS.providers, replicate: { label: "Replicate", configured: true } } })).toBeNull();
    // Placeholder results on: every run is priced as a placeholder.
    expect(notConnectedWords(["fal"], { ...STATUS, demoMode: "on" })).toBeNull();
    // A guest or an account: its own GPU and keys, which this status doesn't describe the same way.
    expect(notConnectedWords(["fal"], { ...STATUS, viewer: { kind: "guest" } })).toBeNull();
    // A provider the status doesn't list, no providers, or no status yet.
    expect(notConnectedWords(["worldcast"], STATUS)).toBeNull();
    expect(notConnectedWords([], STATUS)).toBeNull();
    expect(notConnectedWords(["fal"], undefined)).toBeNull();
  });
});

describe("a fresh install's price checks", () => {
  it("the 3D studio's default cloud model: the page's words are the ones the server's check would refuse with", async () => {
    const s = await status();
    expect(s.demoMode).toBe("off");
    const modelId = MODELS_3D.image.cloud[0].id;
    const words = notConnectedWords(getModel(modelId)!.routes.map((r) => r.provider), s);
    expect(words).toMatch(/^Connect .+ in Settings to run this model$/);
    // What the page no longer asks: the server would only say the same thing, as a refusal.
    const r = await generationsRoute.POST(post("/api/generations?preview=1", { feature: "image-to-3d", modelId, op: "image-to-3d", inputs: { images: ["/api/files/placeholder.png"] } }));
    expect(r.status).toBe(422);
    expect((await r.json()).error).toBe(words);
  });

  it("the storyboard's price check answers with what to connect, not a refusal", async () => {
    const r = await estimateRoute.POST(post("/api/storyboards/estimate", { engine: "cloud", frames: 4, references: [], aspectRatio: "16:9" }));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ costUsd: null, demo: false, blocker: "Connect fal.ai or Replicate in Settings to run this model" });
  });

  it("with placeholder results on, both are priced as placeholders and nothing blocks", async () => {
    setSetting("demoMode", "on");
    try {
      const s = await status();
      const modelId = MODELS_3D.image.cloud[0].id;
      expect(notConnectedWords(getModel(modelId)!.routes.map((r) => r.provider), s)).toBeNull();
      const r = await estimateRoute.POST(post("/api/storyboards/estimate", { engine: "cloud", frames: 4, references: [], aspectRatio: "16:9" }));
      expect(r.status).toBe(200);
      const e = await r.json();
      expect(e.demo).toBe(true);
      expect(e.blocker).toBeUndefined();
    } finally {
      setSetting("demoMode", "off");
    }
  });

  it("a request that is wrong in itself is still refused", async () => {
    const r = await estimateRoute.POST(post("/api/storyboards/estimate", { engine: "cloud", frames: "many" }));
    expect(r.status).toBe(400);
  });
});
