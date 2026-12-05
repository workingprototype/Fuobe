// The worker's own checks of a job before its ComfyUI sees it (docs/gpu-workers.md), and its cleanup after.
//
// 1. Every node type is on the allowlist built into this worker (dist/allowed-nodes.json), plus a file the PC's owner
//    passes with --allow-nodes. The studio can never add to it: a studio taken over can't run new code on this PC.
// 2. Every file the graph reads was sent with the job (the shared runner's graphProblem, and the input-file rule).
// 3. Every input keeps to its rule (dist/input-rules.json, see rules.mjs), and no link from another node reaches an
//    input that has one. Inputs with no rule that don't take free text hold no path (the second layer).
// 4. Every model file the graph names is one this worker verified (its inventory), by its exact name.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inputProblem, verifiedIndex } from "./rules.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Node types this worker never runs, whatever the allowlist or the PC owner's file says (the build leaves them out too:
 * scripts/lib/worker-catalog.mjs). InstantHMRLiveCapture: ComfyUI-InstantHMR's live capture, which reads recordings and
 * 3D files from the input folder and goes with a websocket that writes files and can send UDP. The pack the worker
 * installs doesn't register it; this refuses it again if a full copy loads (comfy_guard.py blocks its routes).
 *
 * H3FaceSelect: ComfyUI-H3-FaceRefine's video loader, which opens any path written into its `video` input. Fix faces
 * loads its clip with VideoHelperSuite instead.
 *
 * ComfyUI-Impact-Pack: Fix faces uses only SAMLoader, and the copy the worker installs registers nothing else. If a full
 * copy loads, these are refused again: nodes that install packages or download models (ONNX, CLIPSeg, the Hugging Face
 * classifier, the wildcard nodes), that drive a browser (queue triggers, widget values, mute state, remote values,
 * senders and receivers, the control bridge, the logger, the SEGS picker), that read or write paths outside ComfyUI's
 * folders (the preview bridges, the receivers, the preview hook), that only wait (ImpactSleep), and the SAM 2 video
 * detector, whose library the worker doesn't have.
 *
 * LoadKandinskyImageSR: the kandinsky-imagesr pack's own loader, whose inputs take a Hugging Face id or any path, download
 * on first use and can pick an attention backend that downloads compiled code. Kandinsky ImageSR 2.0 loads through
 * KandinskyImageSRModelLoader (ComfyUI-KandinskyImageSR-Loader) instead, which reads verified files from diffusion_models.
 */
export const DENIED_NODES = new Set([
  "InstantHMRLiveCapture",
  "H3FaceSelect",
  "ONNXDetectorProvider", "CLIPSegDetectorProvider", "ImpactHFTransformersClassifierProvider", "ImpactWildcardProcessor", "ImpactWildcardEncode",
  "ImpactQueueTrigger", "ImpactQueueTriggerCountdown", "ImpactSetWidgetValue", "ImpactNodeSetMuteState", "ImpactRemoteBoolean", "ImpactRemoteInt",
  "ImpactControlBridge", "ImpactConditionalStopIteration", "ImpactValueSender", "ImpactValueReceiver", "ImpactLogger", "ImpactSEGSPicker",
  "ImageSender", "ImageReceiver", "LatentSender", "LatentReceiver", "PreviewBridge", "PreviewBridgeLatent", "PreviewDetailerHookProvider",
  "ImpactSleep", "ImpactSAM2VideoDetectorSEGS",
  "LoadKandinskyImageSR",
]);

export function allowedNodes(extraFile, builtFile = path.join(here, "dist", "allowed-nodes.json")) {
  const built = JSON.parse(fs.readFileSync(builtFile, "utf8")).nodes;
  const extra = extraFile ? JSON.parse(fs.readFileSync(extraFile, "utf8")) : [];
  return new Set([...built, ...(Array.isArray(extra) ? extra : (extra.nodes ?? []))].filter((c) => !DENIED_NODES.has(c)));
}

/** The input rules built into this worker. Throws when they aren't built: the worker never runs without them. */
export function inputRules(file = path.join(here, "dist", "input-rules.json")) {
  const r = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!r || typeof r.inputs !== "object") throw new Error("The worker's input rules are unreadable. Run: node scripts/build-worker.mjs");
  return r;
}

/**
 * The first problem with a job's graph for this worker, or null: { reason, node, cls, input }. The reason is
 * "unknown-node", "unsafe-path" (an input outside its rule, a link into a ruled input, or a path) or "model-unverified".
 * `o`: { rules, staged } (the built rules, and the names of the files this job sent).
 */
export function graphCheck(graph, allowed, verified, o = {}) {
  for (const [id, node] of Object.entries(graph ?? {})) {
    if (!node || typeof node.class_type !== "string" || DENIED_NODES.has(node.class_type) || !allowed.has(node.class_type)) return { reason: "unknown-node", node: id, cls: typeof node?.class_type === "string" ? node.class_type : null, input: null };
  }
  const ctx = { rules: o.rules ?? null, staged: o.staged ?? [], byName: verifiedIndex(verified) };
  let unverified = null;
  for (const [id, node] of Object.entries(graph)) {
    const inputs = node.inputs && typeof node.inputs === "object" ? node.inputs : {};
    for (const [input, v] of Object.entries(inputs)) {
      const reason = inputProblem(node.class_type, input, v, ctx);
      if (reason === "unsafe-path") return { reason, node: id, cls: node.class_type, input };
      if (reason && !unverified) unverified = { reason, node: id, cls: node.class_type, input };
    }
  }
  return unverified;
}

/** The first problem with a job's graph for this worker (its reason), or null. */
export function vetGraph(graph, allowed, verified, o = {}) {
  return graphCheck(graph, allowed, verified, o)?.reason ?? null;
}

/**
 * Delete everything in a folder of the worker's, never the folder itself: it may be a junction into a spill folder
 * (spill.mjs), which deleting would turn back into a plain folder. Nothing when it isn't there.
 */
export function emptyDir(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const e of names) fs.rmSync(path.join(dir, e), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

/**
 * Delete a folder of the worker's with everything in it (its kept inputs, a finishing job's files). A spill junction
 * (spill.mjs) stays a junction and loses only what is in it, so the folder keeps its place on the spill folder's drive.
 */
export function clearDir(dir) {
  let link = false;
  try {
    link = fs.lstatSync(dir).isSymbolicLink();
  } catch {
    return;
  }
  if (link) emptyDir(dir);
  else fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

/** Delete everything in the worker's own input, output and temp folders (at start: whatever a crash left). */
export function emptyFolders(f) {
  for (const dir of [f.input, f.output, f.temp]) {
    fs.mkdirSync(dir, { recursive: true });
    emptyDir(dir);
  }
}

/**
 * After a job, however it ended: nothing of it stays in its ComfyUI (the queue emptied, a running prompt stopped, the
 * whole history cleared, a meta-batch's passes included), and its inputs and results leave this PC. Everything in these
 * folders is this worker's (its own ComfyUI writes only there), and it runs one job at a time.
 */
export async function cleanJob(f, comfyBase, fetchFn = fetch) {
  const post = (p, body) => fetchFn(`${comfyBase}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  await post("/queue", { clear: true });
  await post("/interrupt", {});
  await post("/history", { clear: true });
  for (const dir of [f.input, f.output, f.temp]) {
    if (!fs.existsSync(dir)) continue;
    for (const e of fs.readdirSync(dir)) fs.rmSync(path.join(dir, e), { recursive: true, force: true });
  }
}
