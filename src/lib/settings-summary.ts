/*
 * The line under each section's name in the owner's Settings: what it is set to now, so a folded section still says
 * where things stand. `todo` marks a section that still needs a key, an address or a choice: it starts open.
 */

export type EngineMode = "both" | "open" | "cloud";

export interface SectionSummary {
  text: string;
  todo?: boolean;
}

export interface SettingsFacts {
  mode: EngineMode;
  /** The engine mode's own name ("Open source + paid APIs"). */
  modeName: string;
  fal: boolean;
  replicate: boolean;
  /** Preferred provider: "auto", "fal" or "replicate". */
  cloudProvider: string;
  /** The GPU line as the strip at the top shows it; unknown while the status loads. */
  comfy?: { ok: boolean; label: string; text: string };
  comfyUrl?: string;
  lorasDir?: string;
  civitai: boolean;
  hfToken: boolean;
  aiToolkitUrl?: string;
  /** The helper's "Use" choice as its picker names it, its value, and whether a model answers; unknown while loading. */
  helper: { label: string; value: string; ready?: boolean };
  /** Assist connectors added; unknown while loading. */
  connectors?: number;
  /** Sign-in password on, and API tokens; unknown while loading. */
  security?: { password: boolean; tokens: number };
  /** Upload steps switched off, of how many; unknown while loading. */
  uploads?: { off: number; total: number };
  /** Where the stored files are kept, and a move's step; unknown while loading. */
  storage?: { active: "disk" | "s3"; move?: "copying" | "switched" | "removing"; paused?: boolean };
  placeholders: boolean;
  /** "full" or "friendly". */
  failureDetail: string;
  /** The Auto image lists differ from the built-in ones. */
  autoImageOwn: boolean;
  /** Updates' line (src/lib/updates.ts updatesSummary); empty while loading. */
  updates?: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const join = (parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" · ");
const NOT_USED_OPEN = "Not used in Open source only mode";
const NOT_USED_CLOUD = "Not used in Paid APIs only mode";

/** Each owner section's line, by its id (settings-form.tsx SETTINGS_JUMPS). */
export function settingsSummaries(f: SettingsFacts): Record<string, SectionSummary> {
  const keyless = !f.fal && !f.replicate;
  const first = f.cloudProvider === "fal" ? "fal.ai first" : f.cloudProvider === "replicate" ? "Replicate first" : null;
  const helperTodo = f.helper.ready === false && f.helper.value !== "none";
  return {
    engine: { text: f.modeName },
    cloud:
      f.mode === "open"
        ? { text: NOT_USED_OPEN }
        : keyless
          ? { text: "Add a fal.ai key or a Replicate token", todo: true }
          : { text: join([f.fal && "fal.ai key set", f.replicate && "Replicate token set", first]) },
    comfyui:
      f.mode === "cloud"
        ? { text: NOT_USED_CLOUD }
        : !f.comfy
          ? { text: f.comfyUrl ?? "" }
          : f.comfy.label === "ComfyUI"
            ? { text: join([f.comfyUrl, f.comfy.text]), todo: !f.comfy.ok }
            : { text: join([f.comfy.label, f.comfy.text]), todo: !f.comfy.ok },
    loras: { text: join([f.lorasDir ? `Folder: ${f.lorasDir}` : "No LoRA folder set", f.civitai && "Civitai key set", f.hfToken && "Hugging Face token set"]) },
    training: f.mode === "cloud" ? { text: NOT_USED_CLOUD } : { text: f.aiToolkitUrl ? `AI-Toolkit at ${f.aiToolkitUrl}` : "AI-Toolkit not connected yet" },
    "text-ai": {
      text: join([`Use: ${f.helper.label}`, f.helper.ready === true ? "Ready" : helperTodo ? "Add a key or a local model" : null]),
      todo: helperTodo,
    },
    "assist-connectors": { text: f.connectors === undefined ? "" : f.connectors ? plural(f.connectors, "connector") : "No connectors yet" },
    security: {
      text: f.security ? join([f.security.password ? "Password on" : "Password off", f.security.tokens ? plural(f.security.tokens, "API token") : "No API tokens"]) : "",
    },
    uploads: { text: !f.uploads ? "" : f.uploads.off ? `${plural(f.uploads.off, "step")} off` : `All ${f.uploads.total} steps on` },
    storage: {
      text: !f.storage
        ? ""
        : join([
            f.storage.active === "s3" ? "In S3-compatible storage" : "On this server's disk",
            f.storage.move === "copying" ? (f.storage.paused ? "A move is paused" : "Moving") : f.storage.move === "removing" ? "Removing the old copies" : f.storage.move === "switched" && "Old copies kept",
          ]),
    },
    demo: { text: f.placeholders ? "On: every run makes a placeholder" : "Off" },
    "failed-runs": { text: f.failureDetail === "friendly" ? "Friendly only" : "Full details" },
    "auto-image": f.mode === "cloud" ? { text: NOT_USED_CLOUD } : { text: f.autoImageOwn ? "Your own lists" : "The built-in lists" },
    models: { text: "Switch models, licences and node packs on or off" },
    updates: { text: f.updates ?? "" },
    about: { text: "Thanks & licences, and the source code" },
  };
}

/** Preferences' line: the theme, notifications and previews. */
export function preferencesSummary(theme: "light" | "dark" | "system", notifications: boolean, previewsPaused: boolean): string {
  const t = theme === "light" ? "Light theme" : theme === "dark" ? "Dark theme" : "System theme";
  return join([t, notifications ? "Notifications on" : "Notifications off", previewsPaused ? "Previews paused" : "Previews play"]);
}

/** A section starts open when it is Engine mode or still needs setting up; the person's own open or closed wins (Disclosure). */
export function sectionStartsOpen(id: string, s: SectionSummary | undefined): boolean {
  return id === "engine" || !!s?.todo;
}
