import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DENIED_NODES, graphCheck, vetGraph } from "../bin/lib/worker/checks.mjs";
import { ruleProblem, verifiedIndex } from "../bin/lib/worker/rules.mjs";
import { missingRules, REQUIRED_RULES } from "../scripts/lib/worker-catalog.mjs";
import { CUSTOM_NODE_REPOS, PACK_CLASSES } from "../scripts/comfy/library.spec.mjs";
import { NODE_PACKS } from "@/lib/licences";

// Kandinsky ImageSR 2.0: Kandinsky Lab's kandinsky-imagesr pack (its upscale node) and Fuobe's loader pack, which reads the
// pinned model files from diffusion_models/Kandinsky-ImageSR-2.0. The pack's own loader is never run by a worker.
const root = path.resolve(__dirname, "..");
const read = <T>(f: string) => JSON.parse(fs.readFileSync(path.join(root, f), "utf8")) as T;
type Pack = { repo: string; commit: string; registry: { id: string; version: string } | null; requirementsTxt: boolean; pip?: string[]; isolated: boolean; subdir: string | null; folders: string[] };
const packs = read<Record<string, Pack>>("workflows/comfyui/packs.json");
const pins = read<Record<string, { revision: string; sizeBytes: number; sha256: string }>>("workflows/comfyui/model-pins.json");
const streamNeeds = read<{ noStream: { packs: string[] } }>("workflows/comfyui/stream-needs.json");

const PACK = "kandinsky-imagesr";
const LOADER = "ComfyUI-KandinskyImageSR-Loader";
const BF16 = "Kandinsky-ImageSR-2.0/transformer/diffusion_pytorch_model.safetensors";
const GGUF = "Kandinsky-ImageSR-2.0/Kandinsky-ImageSR-2.0-x1-Q8_0.gguf";
const loaderSource = fs.readFileSync(path.join(root, "comfy-nodes", LOADER, "nodes.py"), "utf8");

describe("Kandinsky ImageSR 2.0's packs", () => {
  it("pins the pack's whole repository at a commit, with its requirements file off and two exact packages instead", () => {
    expect(packs[PACK]).toEqual({
      repo: "https://github.com/kandinskylab/kandinsky-image-sr",
      commit: "908daa1a26cf942b1ecb06a0b02cab5776e39bb6",
      registry: { id: "kandinsky-imagesr", version: "" },
      requirementsTxt: false,
      pip: ["diffusers==0.41.0", "huggingface-hub==1.32.0"],
      isolated: false,
      subdir: null,
      folders: [],
    });
  });

  it("pins the loader pack in this repository, and the folder holds its node", () => {
    const p = packs[LOADER];
    expect(p).toMatchObject({ repo: "https://github.com/workingprototype/Fuobe", registry: null, requirementsTxt: false, subdir: `comfy-nodes/${LOADER}`, folders: [] });
    expect(p.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(p.pip).toBeUndefined();
    for (const f of ["__init__.py", "nodes.py", "README.md", "LICENSE"]) expect(fs.existsSync(path.join(root, "comfy-nodes", LOADER, f)), f).toBe(true);
    expect((CUSTOM_NODE_REPOS as Record<string, string>)[LOADER]).toBe(`https://github.com/workingprototype/Fuobe/tree/${p.commit}/comfy-nodes/${LOADER}`);
    expect((CUSTOM_NODE_REPOS as Record<string, string>)[PACK]).toBe(`https://github.com/kandinskylab/kandinsky-image-sr/tree/${packs[PACK].commit}`);
  });

  // Workers install the loader at its pin (comfy-nodes/ComfyUI-KandinskyImageSR-Loader at that commit): the pin must be a
  // commit of this branch with the pack exactly as it is here, and the same everywhere it is written.
  it("pins the loader at a commit of this branch that holds the loader as it is here", () => {
    const pin = packs[LOADER].commit;
    expect(NODE_PACKS.find((p) => p.name === LOADER)?.repo).toContain(`/tree/${pin}/`);
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    let full = false;
    try {
      full = git("rev-parse", "--is-inside-work-tree").trim() === "true" && git("rev-parse", "--is-shallow-repository").trim() === "false";
    } catch {}
    if (!full) return;
    expect(() => git("merge-base", "--is-ancestor", pin, "HEAD")).not.toThrow();
    expect(() => git("diff", "--quiet", pin, "HEAD", "--", `comfy-nodes/${LOADER}`)).not.toThrow();
  });

  it("names each pack's classes and licence, and neither streams from RAM", () => {
    const classes = PACK_CLASSES as Record<string, RegExp>;
    for (const c of ["LoadKandinskyImageSR", "KandinskyImageSRUpscale"]) expect(classes[PACK].test(c), c).toBe(true);
    expect(classes[LOADER].test("KandinskyImageSRModelLoader")).toBe(true);
    expect(classes[PACK].test("KandinskyImageSRModelLoader")).toBe(false);
    for (const name of [PACK, LOADER]) {
      expect(NODE_PACKS.find((p) => p.name === name)?.licence).toMatchObject({ name: "MIT", class: "commercial" });
      expect(streamNeeds.noStream.packs, name).toContain(name);
    }
  });
});

describe("Kandinsky ImageSR 2.0 on a worker", () => {
  const verified = [
    { folder: "diffusion_models", name: BF16 },
    { folder: "diffusion_models", name: GGUF },
  ];
  const rule = { kind: "model-file", folders: ["diffusion_models"] };
  const rules = { inputs: { KandinskyImageSRModelLoader: { weights: rule } }, text: {}, closed: {} };
  const allowed = new Set(["LoadImage", "KandinskyImageSRModelLoader", "KandinskyImageSRUpscale", "SaveImage", "LoadKandinskyImageSR"]);
  const graph = (loader: Record<string, unknown>) => ({
    "1": { class_type: "LoadImage", inputs: { image: "fuobe_abcdefgh01.png" } },
    "2": loader,
    "3": { class_type: "KandinskyImageSRUpscale", inputs: { imagesr_model: ["2", 0], image: ["1", 0], scale: "x2", creativity: 4 } },
    "4": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "fuobe_abcdefgh" } },
  });

  it("refuses the pack's own loader, whatever it is given", () => {
    expect(DENIED_NODES.has("LoadKandinskyImageSR")).toBe(true);
    for (const inputs of [{ model: "kandinskylab/Kandinsky-ImageSR-2.0", transformer_weights: "" }, { model: "C:/models/x", transformer_weights: "C:/x.gguf", attention: "flash3" }]) {
      expect(graphCheck(graph({ class_type: "LoadKandinskyImageSR", inputs }), allowed, verified, { rules, staged: ["fuobe_abcdefgh01.png"] })).toMatchObject({ reason: "unknown-node", cls: "LoadKandinskyImageSR" });
    }
  });

  it("needs rules for the pack loader's path inputs whenever it is allowed", () => {
    expect(REQUIRED_RULES).toEqual(expect.arrayContaining([["LoadKandinskyImageSR", "model"], ["LoadKandinskyImageSR", "transformer_weights"]]));
    expect(missingRules({ inputs: {} }, ["LoadKandinskyImageSR"])).toEqual(["LoadKandinskyImageSR.model", "LoadKandinskyImageSR.transformer_weights"]);
  });

  it("takes only a weight file the worker verified in diffusion_models", () => {
    const run = (weights: unknown, have = verified) => vetGraph(graph({ class_type: "KandinskyImageSRModelLoader", inputs: { weights } }), allowed, have, { rules, staged: ["fuobe_abcdefgh01.png"] });
    expect(run(BF16)).toBeNull();
    expect(run(GGUF)).toBeNull();
    expect(run(BF16, verified.filter((v) => v.name !== BF16))).toBe("model-unverified");
    expect(run("Kandinsky-ImageSR-2.0/vae/diffusion_pytorch_model.safetensors")).toBe("model-unverified");
    expect(run("kandinskylab/Kandinsky-ImageSR-2.0")).not.toBeNull();
    for (const v of [`../${BF16}`, `C:/models/${BF16}`, "/etc/passwd"]) expect(run(v), v).toBe("unsafe-path");
    expect(run(["9", 0])).toBe("unsafe-path");
    expect(ruleProblem(rule, BF16, { byName: verifiedIndex([{ folder: "vae", name: BF16 }]), staged: [] })).toBe("model-unverified");
  });

  it("loads local files only, with PyTorch attention and no compile", () => {
    // One input, a list of the files in the bundle folder: no free text, so no path or Hugging Face id reaches it.
    expect(loaderSource.match(/io\.\w+\.Input\(/g)).toEqual(["io.Combo.Input("]);
    expect(loaderSource).toContain('"weights"');
    expect(loaderSource).toContain('"local_files_only": True');
    expect(loaderSource).toContain("AttentionBackend.NATIVE");
    expect(loaderSource).not.toMatch(/torch\.compile|compile_|flash3|_flash_3_hub|hf_hub_download|snapshot_download|requests|urllib/);
  });
});

describe("Kandinsky ImageSR 2.0's model files", () => {
  const base = "https://huggingface.co/kandinskylab/Kandinsky-ImageSR-2.0/resolve/124c46dec91d01085e2f13cb791bb8ca04ff5722/";
  it("are pinned at one revision with their sizes and SHA-256, the GGUF transformer too", () => {
    const files: [string, number][] = [
      ["model_index.json", 477],
      ["transformer/config.json", 737],
      ["transformer/diffusion_pytorch_model.safetensors", 7_929_931_224],
      ["vae/config.json", 824],
      ["vae/diffusion_pytorch_model.safetensors", 167_666_902],
    ];
    for (const [file, size] of files) {
      expect(pins[base + file], file).toMatchObject({ revision: "124c46dec91d01085e2f13cb791bb8ca04ff5722", sizeBytes: size, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    }
    expect(pins[base + "transformer/diffusion_pytorch_model.safetensors"].sha256).toBe("ec04f8d456b197bb0281d0ea7bb263f096d4ba3899233fa5c2ff8aceea8796af");
    const gguf = "https://huggingface.co/kandinskylab/Kandinsky-ImageSR-2.0-GGUF/resolve/a7404c7cee2ea0d3dc216dd181102543dc906f5c/Kandinsky-ImageSR-2.0-x1-Q8_0.gguf";
    expect(pins[gguf]).toEqual({ revision: "a7404c7cee2ea0d3dc216dd181102543dc906f5c", sizeBytes: 4_243_504_000, sha256: "4e56a9da4e37f0114283d2a62bdcf240a7047a3e2252d9fd73568b8f4aff5ac7" });
  });
});
