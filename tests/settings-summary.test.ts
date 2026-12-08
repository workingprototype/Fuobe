import { describe, expect, it } from "vitest";
import { preferencesSummary, sectionStartsOpen, settingsSummaries, type SettingsFacts } from "@/lib/settings-summary";
import { samePageHash } from "@/components/use-hash-anchor";

// The owner's Settings fold each section to its name and what it is set to now. Engine mode and a section that still
// needs a key, an address or a choice start open.

const facts = (o: Partial<SettingsFacts> = {}): SettingsFacts => ({
  mode: "both",
  modeName: "Open source + paid APIs",
  fal: false,
  replicate: false,
  cloudProvider: "auto",
  comfy: { ok: false, label: "ComfyUI", text: "Offline" },
  comfyUrl: "http://127.0.0.1:8188",
  civitai: false,
  hfToken: false,
  helper: { label: "Automatic", value: "auto", ready: false },
  placeholders: false,
  failureDetail: "full",
  autoImageOwn: false,
  ...o,
});

describe("each section's line", () => {
  it("a new install: the keys, ComfyUI and the AI helper still need setting up, and start open with Engine mode", () => {
    const s = settingsSummaries(facts());
    expect(s.engine).toEqual({ text: "Open source + paid APIs" });
    expect(s.cloud).toEqual({ text: "Add a fal.ai key or a Replicate token", todo: true });
    expect(s.comfyui).toEqual({ text: "http://127.0.0.1:8188 · Offline", todo: true });
    expect(s["text-ai"]).toEqual({ text: "Use: Automatic · Add a key or a local model", todo: true });
    const open = Object.entries(s)
      .filter(([id, v]) => sectionStartsOpen(id, v))
      .map(([id]) => id);
    expect(open).toEqual(["engine", "cloud", "comfyui", "text-ai"]);
  });

  it("set up: says what is set, and only Engine mode starts open", () => {
    const s = settingsSummaries(
      facts({
        fal: true,
        replicate: true,
        cloudProvider: "replicate",
        comfy: { ok: true, label: "ComfyUI", text: "Online" },
        lorasDir: "/srv/loras",
        civitai: true,
        aiToolkitUrl: "http://127.0.0.1:8675",
        helper: { label: "Claude", value: "anthropic", ready: true },
        connectors: 2,
        security: { password: true, tokens: 1 },
        uploads: { off: 1, total: 5 },
        placeholders: true,
        failureDetail: "friendly",
        autoImageOwn: true,
      }),
    );
    expect(s.cloud.text).toBe("fal.ai key set · Replicate token set · Replicate first");
    expect(s.comfyui.text).toBe("http://127.0.0.1:8188 · Online");
    expect(s.loras.text).toBe("Folder: /srv/loras · Civitai key set");
    expect(s.training.text).toBe("AI-Toolkit at http://127.0.0.1:8675");
    expect(s["text-ai"].text).toBe("Use: Claude · Ready");
    expect(s["assist-connectors"].text).toBe("2 connectors");
    expect(s.security.text).toBe("Password on · 1 API token");
    expect(s.uploads.text).toBe("1 step off");
    expect(s.demo.text).toBe("On: every run makes a placeholder");
    expect(s["failed-runs"].text).toBe("Friendly only");
    expect(s["auto-image"].text).toBe("Your own lists");
    expect(Object.entries(s).filter(([id, v]) => sectionStartsOpen(id, v))).toEqual([["engine", s.engine]]);
  });

  it("a section the engine mode doesn't use says so, and needs nothing", () => {
    const open = settingsSummaries(facts({ mode: "open" }));
    expect(open.cloud).toEqual({ text: "Not used in Open source only mode" });
    const cloud = settingsSummaries(facts({ mode: "cloud", fal: true }));
    for (const id of ["comfyui", "training", "auto-image"]) expect(cloud[id], id).toEqual({ text: "Not used in Paid APIs only mode" });
  });

  it("the offline rewriter is a choice made, not a step left", () => {
    expect(settingsSummaries(facts({ helper: { label: "Offline rewriter", value: "none", ready: false } }))["text-ai"]).toEqual({ text: "Use: Offline rewriter", todo: false });
  });

  it("while the state loads: a line without it, and nothing opens for it yet", () => {
    const s = settingsSummaries(facts({ comfy: undefined, helper: { label: "Automatic", value: "auto" } }));
    expect(s.comfyui).toEqual({ text: "http://127.0.0.1:8188" });
    expect(s["text-ai"]).toEqual({ text: "Use: Automatic", todo: false });
    expect(s.security.text).toBe("");
    expect(s.uploads.text).toBe("");
    expect(s["assist-connectors"].text).toBe("");
  });

  it("the GPU on the owner's computer reads as the strip at the top says it", () => {
    const s = settingsSummaries(facts({ comfyUrl: undefined, comfy: { ok: true, label: "Your GPU", text: "Your computer · Online" } }));
    expect(s.comfyui).toEqual({ text: "Your GPU · Your computer · Online", todo: false });
  });

  it("nothing set in the optional sections reads plainly", () => {
    const s = settingsSummaries(facts({ connectors: 0, security: { password: false, tokens: 0 }, uploads: { off: 0, total: 5 } }));
    expect(s.loras.text).toBe("No LoRA folder set");
    expect(s.training.text).toBe("AI-Toolkit not connected yet");
    expect(s["assist-connectors"].text).toBe("No connectors yet");
    expect(s.security.text).toBe("Password off · No API tokens");
    expect(s.uploads.text).toBe("All 5 steps on");
    expect(s.demo.text).toBe("Off");
    expect(s["failed-runs"].text).toBe("Full details");
  });

  it("Storage says where the files are kept, and a move's step", () => {
    const line = (storage: Parameters<typeof facts>[0]["storage"]) => settingsSummaries(facts({ storage })).storage;
    expect(line(undefined)).toEqual({ text: "" });
    expect(line({ active: "disk" })).toEqual({ text: "On this server's disk" });
    expect(line({ active: "s3" })).toEqual({ text: "In S3-compatible storage" });
    expect(line({ active: "disk", move: "copying" }).text).toBe("On this server's disk · Moving");
    expect(line({ active: "disk", move: "copying", paused: true }).text).toBe("On this server's disk · A move is paused");
    expect(line({ active: "s3", move: "switched" }).text).toBe("In S3-compatible storage · Old copies kept");
    expect(line({ active: "s3", move: "removing" }).text).toBe("In S3-compatible storage · Removing the old copies");
  });
});

describe("Preferences' line", () => {
  it("names the theme, notifications and previews", () => {
    expect(preferencesSummary("dark", true, false)).toBe("Dark theme · Notifications on · Previews play");
    expect(preferencesSummary("system", false, true)).toBe("System theme · Notifications off · Previews paused");
  });
});

describe("a link to a section of the open page", () => {
  const here = { href: "http://x.test/settings", pathname: "/settings", search: "" };
  it("is told apart from a link to another page", () => {
    expect(samePageHash("/settings#cloud", here)).toBe("cloud");
    expect(samePageHash("#engine", here)).toBe("engine");
    expect(samePageHash("/settings", here)).toBe("");
    expect(samePageHash("/library#x", here)).toBe("");
    expect(samePageHash("/settings?tab=a#cloud", here)).toBe("");
  });
});
