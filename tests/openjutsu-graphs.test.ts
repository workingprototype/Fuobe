import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { graphCheck } from "../bin/lib/worker/checks.mjs";
import { allowedNodeList, inputRules, readCatalog } from "../scripts/lib/worker-catalog.mjs";
import type { ComfyWorkflow } from "@/lib/comfy";
import {
  canvasSize,
  clampCanvas,
  danglingLinks,
  describeScene,
  detailFor,
  faceChunkCount,
  FRAME_RELIGHT_PROMPT,
  LIGHT_LOOKS,
  lightWords,
  nodeByTitle,
  openjutsuGraph,
  openjutsuLeftOut,
  OPENJUTSU_WORKFLOWS as W,
  paintBox,
  paintKeyframe,
  pictureFrames,
  pictureVideo,
  preparePicture,
  pruneColor,
  pruneFace,
  pruneGroupSwap,
  pruneSceneEdit,
  promptThing,
  sameKind,
  RELIGHT_PROMPT,
  SCENE_PLAN,
  rolesText,
  runName,
  toneFor,
} from "@/lib/openjutsu-graphs";

// The checks a worker runs on each graph it takes, built from the catalog as a worker's are.
const workerCatalog = readCatalog(process.cwd());
const workerRules = inputRules(workerCatalog);
const workerNodes = new Set(allowedNodeList(process.cwd(), workerCatalog));
const workerFiles = Object.values(workerCatalog.requirements.files as Record<string, { folder: string; file: string }>).map((f) => ({ folder: f.folder, name: f.file }));

// The Openjutsu graphs Genjutsu sends (Fuobe's copies of D3voz's graphs, as built into workflows/comfyui), with each
// request's settings written by node title.
const graph =(id: string) => JSON.parse(fs.readFileSync(path.join(process.cwd(), "workflows/comfyui", `${id}.json`), "utf8")) as ComfyWorkflow;
const byTitle = (g: ComfyWorkflow, t: string) => g[nodeByTitle(g, t)];
const titles = (g: ComfyWorkflow) => Object.values(g).map((n) => n._meta?.title ?? "");
const group = { pictures: 2, roles: ["the person on the left", ""], resolution: "736p", motion: 512 as const, hatFix: false, noLipSync: false, edge: "normal" as const, seed: 9, run: "fuobe_g1" };

describe("Group swap's graphs", () => {
  it("drop the pictures not sent (their shrink and describer too) and leave no dangling link", () => {
    for (const n of [1, 2, 3, 4]) {
      const g = pruneGroupSwap(graph(W.group), { ...group, pictures: n, roles: [] });
      expect(Object.values(g).filter((x) => x.class_type === "LoadImage").length).toBe(n);
      expect(danglingLinks(g)).toEqual([]);
      for (let k = n + 1; k <= 4; k++) expect(titles(g)).not.toContain(`Describe picture ${k}`);
    }
    expect(() => pruneGroupSwap(graph(W.group), { ...group, pictures: 5 })).toThrow(/1–4/);
    // One by one takes exactly two.
    expect(danglingLinks(pruneGroupSwap(graph(W.groupOneByOne), group))).toEqual([]);
  });

  it("roles: one line per character, the empty ones named by screen time; none at all lets the describer name them", () => {
    expect(rolesText(["the person on the left", ""], 2)).toBe("the person on the left\nthe person with the second most screen time");
    expect(rolesText(["", ""], 2)).toBe("");
    expect(rolesText(["the dancer"], 1)).toBe("the dancer");
    const plan = byTitle(pruneGroupSwap(graph(W.group), group), "Swap Plan (roles, seed, size)").inputs;
    expect(plan).toMatchObject({ roles: "the person on the left\nthe person with the second most screen time", seed: 9, resolution: "736p", clip_seconds: 6 });
  });

  it("hats off and mouths following the sound take their nodes out; each job has its own run name", () => {
    const g = pruneGroupSwap(graph(W.group), group);
    expect(titles(g).some((t) => /\bhats?\b/i.test(t))).toBe(false);
    expect(titles(g)).not.toContain("No lip-sync in the prompt");
    expect(titles(g)).not.toContain("Mute the clip audio H3 hears");
    const withAll = pruneGroupSwap(graph(W.group), { ...group, hatFix: true, noLipSync: true });
    expect(titles(withAll)).toContain("SAM 3.1 track hats");
    expect(titles(withAll)).toContain("No lip-sync in the prompt");
    const plan = Object.values(g).find((n) => n.class_type === "MiniMaxH3ChainPlanModern")!;
    expect(plan.inputs.run_name).toBe("fuobe_g1");
    expect(runName("abc-12_x/..")).toBe("fuobe_abc-12_x");
    expect(runName("a")).not.toBe(runName("b"));
    // Context Loop refuses a name that ends with "_" or "-" (generation ids can).
    expect(runName("fr2LxUpzHwD_")).toBe("fuobe_fr2LxUpzHwD_x");
    expect(runName("abc-")).toBe("fuobe_abc-x");
    expect(runName("abc-")).not.toBe(runName("abc_"));
  });

  it("edge and motion detail", () => {
    const g = pruneGroupSwap(graph(W.group), { ...group, edge: "loose", motion: 768 });
    expect(Object.values(g).filter((n) => n.class_type === "GrowMaskWithBlur" && / grow mask /.test(n._meta?.title ?? "")).every((n) => n.inputs.expand === 60)).toBe(true);
    expect(Object.values(g).filter((n) => /motion reference/i.test(n._meta?.title ?? "") && n.class_type === "ImageScaleToMaxDimension").every((n) => n.inputs.largest_size === 768)).toBe(true);
  });
});

describe("Scene edit's graph", () => {
  const base = { target: "her coat", becomes: "a crimson velvet tailored blazer", picture: true, biggestOnly: false, keepShape: false, edge: "normal" as const, motion: 512 as const, resolution: "736p", seed: 3, run: "fuobe_g2" };
  it("change with a picture keeps the picture; without the outline the grey reference video goes", () => {
    const g = pruneSceneEdit(graph(W.scene), { ...base, action: "change" });
    expect(titles(g)).toContain("Picture 1");
    const ref = byTitle(g, "Reference Conditioning").inputs;
    expect(ref["ref_images.ref_image_0"]).toBeDefined();
    expect(ref["ref_videos.ref_video_0"]).toBeUndefined();
    // A coat that becomes a blazer is another kind of thing: H3 reads no old kind (see below).
    expect(byTitle(g, "Object Swap Plan (what to change)").inputs).toMatchObject({ mode: "change", target: "the original item", change_to: "a crimson velvet tailored blazer", seed: 3 });
    expect(byTitle(g, "SAM: what to change").inputs.text).toBe("her coat");
    expect(danglingLinks(g)).toEqual([]);
    expect(byTitle(pruneSceneEdit(graph(W.scene), { ...base, action: "change", keepShape: true }), "Reference Conditioning").inputs["ref_videos.ref_video_0"]).toBeDefined();
  });

  it("remove drops the picture; background flips the grown mask and reaches only a little into what stays", () => {
    const r = pruneSceneEdit(graph(W.scene), { ...base, action: "remove" });
    expect(titles(r)).not.toContain("Picture 1");
    expect(danglingLinks(r)).toEqual([]);
    const b = pruneSceneEdit(graph(W.scene), { ...base, action: "background", target: "the people", edge: "loose" });
    expect(byTitle(b, "Grow mask").inputs).toMatchObject({ flip_input: true, expand: 8, fill_holes: false });
    expect(byTitle(pruneSceneEdit(graph(W.scene), { ...base, action: "background", target: "the people", edge: "tight" }), "Grow mask").inputs.expand).toBe(0);
    expect(byTitle(pruneSceneEdit(graph(W.scene), { ...base, action: "change", edge: "loose" }), "Grow mask").inputs.expand).toBe(40);
    expect(danglingLinks(b)).toEqual([]);
  });

  it("change names the thing to H3 without its old look; SAM still finds it by it", () => {
    const g = pruneSceneEdit(graph(W.scene), { ...base, action: "change", target: "the white shirt", becomes: "a tailored navy linen shirt" });
    expect(byTitle(g, "SAM: what to change").inputs.text).toBe("the white shirt");
    expect(byTitle(g, "Object Swap Plan (what to change)").inputs.target).toBe("the shirt");
    expect(promptThing("the man's light-blue striped shirt, black and white sneakers")).toBe("the man's shirt, sneakers");
    expect(promptThing("dark green")).toBe("dark green");
    expect(promptThing("the handbag")).toBe("the handbag");
    // What stays in New background keeps its words.
    expect(byTitle(pruneSceneEdit(graph(W.scene), { ...base, action: "background", target: "the woman in the pink dress" }), "Object Swap Plan (what to change)").inputs.target).toBe("the woman in the pink dress");
  });

  it("remove reaches further and tells the shot list the hands are empty", () => {
    const r = pruneSceneEdit(graph(W.scene), { ...base, action: "remove", target: "the phone" });
    expect(byTitle(r, "Grow mask").inputs.expand).toBe(30);
    const hands = byTitle(r, "Shot list: the hands are empty");
    expect(hands.inputs.find).toBe("Never mention the phone.");
    expect(byTitle(r, "Find this clip's cuts").inputs.shot_prompt).toEqual([Object.keys(r).find((k) => r[k] === hands), 0]);
    expect(danglingLinks(r)).toEqual([]);
    expect(byTitle(pruneSceneEdit(graph(W.scene), { ...base, action: "remove", target: "The cup,  a  laptop" }), "Shot list: the hands are empty").inputs.find).toBe("Never mention the cup and laptop.");
  });

  it("new background's grey reference gives only the camera's movement", () => {
    const b = pruneSceneEdit(graph(W.scene), { ...base, action: "background", target: "the people" });
    const blobs = byTitle(b, "Camera movement only (grey blobs)");
    const keep = byTitle(b, "What stays, sharp, over the blobs");
    const key = (n: unknown) => Object.keys(b).find((k) => b[k] === n);
    expect(keep.inputs).toMatchObject({ destination: [key(blobs), 0], source: [nodeByTitle(b, "Turn it grey (shape and movement only)"), 0], mask: [nodeByTitle(b, "Tracked area, tight (for the grey shape)"), 0] });
    expect(byTitle(b, "Reference Conditioning").inputs["ref_videos.ref_video_0"]).toEqual([key(keep), 0]);
    expect(byTitle(b, "Old layout, shrunk to blobs").inputs.largest_size).toBe(32);
    const words = byTitle(b, "The grey reference gives only the camera's movement");
    expect(byTitle(b, "Production Plan (filled by Object Swap Plan)").inputs.plan_json_input).toEqual([Object.keys(b).find((k) => b[k] === words), 0]);
    expect(danglingLinks(b)).toEqual([]);
    // The other actions keep the plan's layout words.
    const c = pruneSceneEdit(graph(W.scene), { ...base, action: "change" });
    expect(titles(c)).not.toContain("The grey reference gives only the camera's movement");
  });

  it("a thing that becomes another kind is named by no kind in H3's plan; the shot list still keeps the old one out", () => {
    expect(sameKind("the white shirt", "a tailored navy linen shirt")).toBe(true);
    expect(sameKind("the sneakers", "chunky white sneaker")).toBe(true);
    expect(sameKind("the phone", "a small glossy cream ceramic espresso cup")).toBe(false);
    expect(sameKind("the shirt, the shoes", "a linen shirt")).toBe(false);
    expect(sameKind("", "a cup")).toBe(false);
    const cup = { ...base, action: "change" as const, target: "the phone", becomes: "a small glossy cream ceramic espresso cup" };
    const g = pruneSceneEdit(graph(W.scene), cup);
    expect(byTitle(g, "SAM: what to change").inputs.text).toBe("the phone");
    expect(byTitle(g, "Object Swap Plan (what to change)").inputs.target).toBe("the original item");
    const never = byTitle(g, "Shot list: the old thing by its own name");
    expect(never.inputs).toMatchObject({ find: "Never mention the original item.", replace: "Never mention the phone." });
    expect(byTitle(g, "Find this clip's cuts").inputs.shot_prompt).toEqual([Object.keys(g).find((key) => g[key] === never), 0]);
    // The picture shows the new thing: the describer reads its main subject, not "the phone".
    expect(byTitle(g, "Describe picture 1").inputs.prompt).toMatch(/^Describe the main subject in this picture/);
    expect(danglingLinks(g)).toEqual([]);
    // Keep shape keeps the kind; a shirt that stays a shirt keeps its name (without its old colour).
    const kept = pruneSceneEdit(graph(W.scene), { ...cup, keepShape: true });
    expect(byTitle(kept, "Object Swap Plan (what to change)").inputs.target).toBe("the phone");
    expect(titles(kept)).not.toContain("Shot list: the old thing by its own name");
    const shirt = pruneSceneEdit(graph(W.scene), { ...base, action: "change", target: "the white shirt", becomes: "a tailored navy linen shirt" });
    expect(byTitle(shirt, "Describe picture 1").inputs.prompt).toMatch(/^Describe the white shirt in this picture/);
  });

  it("every action passes a worker's checks (a worker refuses any value outside the catalog's rules)", () => {
    for (const o of [{ action: "change" as const }, { action: "change" as const, keepShape: true }, { action: "remove" as const, target: "the phone" }, { action: "background" as const, target: "the people", edge: "loose" as const }]) {
      const g = pruneSceneEdit(graph(W.scene), { ...base, ...o });
      const sent = Object.values(g).flatMap((n) => Object.values(n.inputs ?? {}).filter((v): v is string => typeof v === "string" && /.(png|mp4|wav)$/.test(v)));
      expect(graphCheck(g, workerNodes, workerFiles, { rules: workerRules, staged: sent }), JSON.stringify(o)).toBeNull();
    }
  });

  it("change without the outline gives the new one its own shape; with the outline the plan is as written", () => {
    const c = pruneSceneEdit(graph(W.scene), { ...base, action: "change" });
    const shape = byTitle(c, "The new one has its own shape");
    expect(shape.inputs.find).toBe("with only the colours, patterns and details of the new one.");
    expect(byTitle(c, "Production Plan (filled by Object Swap Plan)").inputs.plan_json_input).toEqual([Object.keys(c).find((k) => c[k] === shape), 0]);
    expect(danglingLinks(c)).toEqual([]);
    const kept = pruneSceneEdit(graph(W.scene), { ...base, action: "change", keepShape: true });
    expect(titles(kept)).not.toContain("The new one has its own shape");
    expect(byTitle(kept, "Production Plan (filled by Object Swap Plan)").inputs.plan_json_input).toEqual([nodeByTitle(kept, SCENE_PLAN), 0]);
    expect(titles(pruneSceneEdit(graph(W.scene), { ...base, action: "remove" }))).not.toContain("The new one has its own shape");
  });

  it("a painted keyframe is run-length encoded at <= 256 px and follows the tracked area", () => {
    const w = 512;
    const h = 288;
    const data = new Uint8Array(w * h * 4);
    for (let y = 100; y < 150; y++) for (let x = 200; x < 300; x++) data[(y * w + x) * 4] = 255;
    const k = paintKeyframe({ width: w, height: h, data });
    expect([k.width, k.height]).toEqual([256, 144]);
    expect(k.runs.length % 2).toBe(0);
    expect(k.runs.length).toBeGreaterThan(0);
    const g = pruneSceneEdit(graph(W.scene), { ...base, action: "change", paint: [k] });
    expect(g.object_paint.class_type).toBe("H3PaintedEditArea");
    expect(byTitle(g, "Grow mask").inputs.mask).toEqual(["object_paint_clip", 0]);
    expect(danglingLinks(g)).toEqual([]);
    // With words, the words name it.
    expect(titles(g)).not.toContain("The painted thing's name");
  });

  it("paint with no words: Qwen3-VL names what the paint covers, for SAM and the plan", () => {
    const w = 512;
    const h = 288;
    const data = new Uint8Array(w * h * 4);
    for (let y = 100; y < 150; y++) for (let x = 200; x < 300; x++) data[(y * w + x) * 4] = 255;
    const k = paintKeyframe({ width: w, height: h, data });
    // x 200-300 of 512, y 100-150 of 288, grown by a tenth of its own size: it stays the paint's box, not the frame's.
    expect(paintBox(k)).toEqual([371, 330, 605, 538]);
    expect(paintBox({ frame: 0, width: 4, height: 4, runs: [] })).toBeUndefined();
    for (const picture of [true, false]) {
      const g = pruneSceneEdit(graph(W.scene), { ...base, picture, action: "change", target: " , ", biggestOnly: true, paint: [k] });
      const nameKey = Object.keys(g).find((key) => g[key]._meta?.title === "The painted thing's name")!;
      expect(g[nameKey].class_type).toBe("RegexReplace");
      expect(byTitle(g, "SAM: what to change").inputs.text).toEqual([nameKey, 0]);
      // Without Keep shape the plan names no kind (the name could be the old kind); with it, the plan reads the name.
      expect(byTitle(g, "Object Swap Plan (what to change)").inputs.target).toBe("the original item");
      expect(byTitle(pruneSceneEdit(graph(W.scene), { ...base, picture, action: "change", target: "", keepShape: true, paint: [k] }), "Object Swap Plan (what to change)").inputs.target).toEqual([nameKey, 0]);
      const ask = byTitle(g, "Name the painted thing (Qwen3-VL)").inputs;
      expect(ask.prompt).toContain("[371, 330, 605, 538]");
      expect(ask.prompt).not.toMatch(/[{}]/);
      expect(byTitle(g, "Painted frame").inputs).toMatchObject({ image: [nodeByTitle(g, "Source video"), 0], batch_index: 0, length: 1 });
      expect(byTitle(g, "Tracked area").inputs.max_people).toBe(1);
      expect(danglingLinks(g)).toEqual([]);
      if (picture) expect(byTitle(g, "Describe picture 1").inputs.prompt).toMatch(/^Describe the main subject in this picture/);
    }
    // The cleanup keeps only the name.
    const named = pruneSceneEdit(graph(W.scene), { ...base, action: "change", target: "", paint: [k] });
    const trim = new RegExp(byTitle(named, "The painted thing's name").inputs.regex_pattern as string, "g");
    for (const raw of ['"The biscuit pack."', " the biscuit pack.\n", "'the biscuit pack'", "the biscuit pack"]) expect(raw.replace(trim, "")).toMatch(/^[Tt]he biscuit pack$/);
    // A worker takes the whole graph (it refuses any value outside the catalog's rules).
    const sent = Object.values(named).flatMap((n) => Object.values(n.inputs ?? {}).filter((v): v is string => typeof v === "string" && /\.(png|mp4|wav)$/.test(v)));
    expect(graphCheck(named, workerNodes, workerFiles, { rules: workerRules, staged: sent })).toBeNull();
  });
});

describe("From picture's graphs", () => {
  it("the first frame: the clip's shape at 768 px, the seed, the positive request", () => {
    const g = preparePicture(graph(W.prepare), { width: 1920, height: 1080, seed: 5, light: "", ownPerson: false, keepCrop: false });
    expect([g["3"].inputs.width, g["3"].inputs.height]).toEqual(canvasSize(1920, 1080, "768p"));
    expect(g["19"].inputs.seed).toBe(5);
    expect(String(g["6"].inputs.value)).toMatch(/^Show the character from <image 1> in exactly the pose/);
    expect(danglingLinks(g)).toEqual([]);
  });

  it("a light makes it one pass (the character only, at 3 MP); the clip's own person is relit, keeping the crop at denoise 0.9", () => {
    const light = lightWords({ look: "golden-halo" });
    const lit = preparePicture(graph(W.prepare), { width: 1280, height: 720, seed: 1, light, ownPerson: false, keepCrop: false, adjust: "arms crossed" });
    expect(String(lit["6"].inputs.value)).toContain("Arms crossed.");
    expect(String(lit["6"].inputs.value)).toContain(light);
    expect(lit["15"].inputs["images.image1"]).toBeUndefined();
    expect(lit.relight_latent.class_type).toBe("EmptyFlux2LatentImage");
    expect(danglingLinks(lit)).toEqual([]);
    const own = preparePicture(graph(W.prepare), { width: 1280, height: 720, seed: 1, light, ownPerson: true, keepCrop: true });
    expect(own["4"]).toBeUndefined();
    expect(own["19"].inputs.denoise).toBe(0.9);
    expect(own.relight_start.class_type).toBe("VAEEncode");
    expect(String(own["6"].inputs.value)).toContain(FRAME_RELIGHT_PROMPT.replace(" {look}", ""));
    expect(danglingLinks(own)).toEqual([]);
    expect(preparePicture(graph(W.prepare), { width: 1280, height: 720, seed: 1, light, ownPerson: true, keepCrop: false })["19"].inputs.denoise).toBe(1);
    expect(() => preparePicture(graph(W.prepare), { width: 1280, height: 720, seed: 1, light: "", ownPerson: true, keepCrop: false })).toThrow(/light/);
  });

  it("17 looks with plain names; own words travel as a sentence", () => {
    expect(LIGHT_LOOKS).toHaveLength(17);
    expect(new Set(LIGHT_LOOKS.map((l) => l.id)).size).toBe(17);
    expect(LIGHT_LOOKS.map((l) => l.name)).not.toContain("Magenta club · mostly the background");
    expect(lightWords({ words: "soft pearl light from a high window." })).toBe("Light the new photo this way: soft pearl light from a high window.");
    expect(lightWords(undefined)).toBe("");
  });

  it("what happens: the part's frames, and pass 1 alone for the clip's own person", () => {
    const g = describeScene(graph(W.describe), { frames: pictureFrames(6), ownPerson: false });
    expect(g["1"].inputs.frame_load_cap).toBe(141);
    const own = describeScene(graph(W.describe), { frames: 141, ownPerson: true });
    expect(own["74"]).toBeUndefined();
    expect(own["79"].inputs.source).toEqual(["73", 0]);
    expect(danglingLinks(own)).toEqual([]);
  });

  it("the video: frames on H3's grid, the canvas clamped at 2048, the description opening the shot", () => {
    expect([pictureFrames(6), pictureFrames(5.9), pictureFrames(15)]).toEqual([141, 141, 345]);
    expect(clampCanvas([2624, 1088])).toEqual([2048, 832]);
    const g = pictureVideo(graph(W.solar), { renderer: "solar", seconds: 6, width: 1920, height: 1080, quality: "720p", motion: 0, seed: 4, description: "The character turns to camera." });
    expect(g["56"].inputs).toMatchObject({ length: 141 });
    expect(Math.max(Number(g["56"].inputs.width), Number(g["56"].inputs.height))).toBeLessThanOrEqual(2048);
    expect(String(g["56"].inputs.prompt)).toContain("[Shot 1] The shot begins from <Video 2>. The character turns to camera. ");
    expect(g["60"].inputs.steps).toBe(4);
    expect(g["65"].inputs.seed).toBe(4);
    expect(pictureVideo(graph(W.h3), { renderer: "h3", seconds: 6, width: 1280, height: 720, quality: "480p", motion: 512, seed: 4 })["60"].inputs.steps).toBe(6);
    expect(() => pictureVideo(graph(W.solar), { renderer: "solar", seconds: 0.5, width: 1280, height: 720, quality: "480p", motion: 0, seed: 1 })).toThrow();
  });
});

describe("Motion transfer's MiniMax H3 graph", () => {
  it("is From picture's H3 graph with the character photo as Picture 1, in the photo's setting", () => {
    const g = graph(W.motionH3);
    const picture = graph(W.h3);
    expect(Object.keys(g).sort()).toEqual(Object.keys(picture).sort());
    for (const id of Object.keys(g)) expect(g[id].class_type, id).toBe(picture[id].class_type);
    expect(g["20"]).toMatchObject({ class_type: "LoadImage", _meta: { title: "Character photo" } });
    expect(g["56"].inputs["ref_images.ref_image_0"]).toEqual(["20", 0]);
    expect(g["56"].inputs.ref_image_size).toBe("match");
    const prompt = String(g["56"].inputs.prompt);
    expect(prompt).toMatch(/^subject_definitions:\n<Picture 1> defines the character's identity, face, hair, body and complete outfit, and the setting/);
    expect(prompt).toContain("inside the setting of <Picture 1>");
    expect(prompt).toContain("overall_soundscape:\nReuse <Audio 1> exactly as it is.");
    // Only what is wanted: the picture is never called a first frame, and no negatives.
    expect(prompt).not.toMatch(/first frame you|approved|prepared|\bno\b|\bnot\b|\bwithout\b|\bavoid\b/i);
    expect(danglingLinks(g)).toEqual([]);
  });

  it("takes the settings as From picture's H3 video does: frames on the grid, the clip's shape, the words opening the description", () => {
    const g = openjutsuGraph(W.motionH3, graph(W.motionH3), { seconds: 5.17, quality: "720p", motion: 0, seed: 1001, scene: "She lifts her hat at the end." }, { generationId: "g1", clip: { width: 1024, height: 768 } });
    expect(g["1"].inputs.frame_load_cap).toBe(124);
    expect(g["56"].inputs).toMatchObject({ width: 992, height: 736, length: 124 });
    expect(g["33"].inputs).toMatchObject({ width: 992, height: 736 });
    expect(g["58"].inputs.noise_seed).toBe(1001);
    expect(g["60"].inputs.steps).toBe(6);
    expect(String(g["56"].inputs.prompt)).toContain("detailed_description:\nShe lifts her hat at the end. From the first frame the character holds the motion guide's first pose");
    const small = openjutsuGraph(W.motionH3, graph(W.motionH3), { seconds: 15, quality: "480p" }, { generationId: "g2", clip: { width: 1920, height: 1080 } });
    expect(small["56"].inputs).toMatchObject({ width: 864, height: 480, length: 345 });
    expect(() => openjutsuGraph(W.motionH3, graph(W.motionH3), {}, { generationId: "g3" })).toThrow(/clip's size/);
    expect(openjutsuLeftOut(W.motionH3, {})).toEqual([]);
  });
});

describe("Finish's graphs", () => {
  it("Fix faces: match the photo drops the blurred face; largest_face; sections", () => {
    const photo = pruneFace(graph(W.faces), { style: "photo", seed: 2, chunkSeconds: 4 });
    expect(titles(photo)).not.toContain("Blurred face (follow the mouth)");
    expect(byTitle(photo, "Reference Conditioning").inputs["ref_videos.ref_video_0"]).toBeUndefined();
    expect(byTitle(photo, "Face Fix Chunks").inputs.chunk_seconds).toBe(4);
    expect(Object.values(photo).filter((n) => n.class_type === "H3FaceTrackCrop").every((n) => n.inputs.select === "largest_face")).toBe(true);
    expect(danglingLinks(photo)).toEqual([]);
    const mouth = pruneFace(graph(W.faces), { style: "mouth", seed: 2, chunkSeconds: 6.5 });
    expect(titles(mouth)).toContain("Blurred face (follow the mouth)");
    expect([faceChunkCount(5.8, 6.5), faceChunkCount(6, 6.5), faceChunkCount(17, 6.5)]).toEqual([1, 2, 4]);
  });

  it("Fix colours: a step turned off goes; the tone travels in raw_settings", () => {
    const off = pruneColor(graph(W.colours), { detail: null, tone: null });
    expect(Object.values(off).map((n) => n.class_type).sort()).toEqual(["VHS_BatchManager", "VHS_LoadVideoFFmpeg", "VHS_VideoCombine"]);
    expect(danglingLinks(off)).toEqual([]);
    const soft = pruneColor(graph(W.colours), { detail: detailFor(0.33), tone: toneFor("soft", 0.4) });
    expect(byTitle(soft, "Detail contrast").inputs.detail_contrast).toBeCloseTo(-0.198, 3);
    expect(JSON.parse(String(byTitle(soft, "Tone mapper").inputs.raw_settings)).settings).toMatchObject({ mode: "Reinhard", strength: 0.2 });
    expect(toneFor("rich", 0.1)).toMatchObject({ mode: "Filmic Strong", strength: 0.35 });
    expect(detailFor(0)).toBeNull();
  });
});

describe("the provider's branch", () => {
  it("one settings object per workflow; the pictures left out", () => {
    const g = openjutsuGraph(W.group, graph(W.group), { pictures: 2, roles: ["a", "b"], quality: "720p", seed: 1 }, { generationId: "gen1" });
    expect(byTitle(g, "Swap Plan (roles, seed, size)").inputs.resolution).toBe("736p");
    expect(openjutsuLeftOut(W.group, { pictures: 2 })).toEqual(["image3", "image4"]);
    expect(openjutsuLeftOut(W.scene, { action: "remove", picture: true })).toEqual(["image"]);
    expect(openjutsuLeftOut(W.prepare, { ownPerson: true })).toEqual(["image"]);
    expect(() => openjutsuGraph(W.prepare, graph(W.prepare), {}, { generationId: "g" })).toThrow(/size/);
  });

  it("no image or video prompt names what isn't wanted (Fuobe's rule)", () => {
    const NEG = /\b(do not|don't|never|no other|without|not replaced)\b/i;
    const prompts: string[] = [RELIGHT_PROMPT, ...LIGHT_LOOKS.map((l) => l.light), String(graph(W.prepare)["6"].inputs.value), String(graph(W.solar)["56"].inputs.prompt), String(graph(W.h3)["56"].inputs.prompt)];
    for (const p of prompts) expect(p, p.slice(0, 60)).not.toMatch(NEG);
  });
});
