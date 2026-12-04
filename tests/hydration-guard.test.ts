import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * The server renders every page without the viewer or the status (no query data on the server). A part of the page that
 * hydrates after /api/auth/me or /api/status answered must render what the server rendered, or React throws #418 and
 * draws it again. So the viewer hooks answer as the server did until the page has hydrated (useHydrated), and a
 * component that reads useStatus().data or useViewer().data in a file without useHydrated is one of the files listed
 * below. The list only shrinks: a new file gates on useHydrated (or uses the gated hooks).
 */

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** The source without comments, so a hook named in a comment isn't a read. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** The body of `export function name(` up to the next top-level closing brace. */
function body(src: string, name: string): string {
  const start = src.indexOf(`export function ${name}(`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const end = src.indexOf("\n}\n", start);
  return src.slice(start, end);
}

const GATED_HOOKS: Record<string, string[]> = {
  "src/lib/api.ts": ["useIsGuest", "useIsAccount", "useSoundLive", "useTextHelper", "useIsOwner", "useLikelyVisitor", "usePlaceName", "useEngineMode"],
  "src/hooks/use-pool-rules.ts": ["usePoolRules", "useTryFree", "useHere"],
  "src/components/own-setup.tsx": ["useOwnSetupViewer"],
  "src/components/audio-tools/clean-voice-switch.tsx": ["useCleanVoiceAvailability"],
};

/** Files that read the viewer or the status in render without useHydrated (reads in dialogs, effects or handlers). */
const KNOWN = new Set([
  "src/components/any-angle/any-angle-tool.tsx",
  "src/components/assist/schedule-dialog.tsx",
  "src/components/billing-card.tsx",
  "src/components/canvas/canvas-editor.tsx",
  "src/components/cinema/blockout-panel.tsx",
  "src/components/cinema/prompt-bar.tsx",
  "src/components/cinema/scene-actions.tsx",
  "src/components/cinema/scene-props.tsx",
  "src/components/cinema/scene-viewer.tsx",
  "src/components/cinema/soul-builders.tsx",
  "src/components/cinema/world-panel.tsx",
  "src/components/connect-field.tsx",
  "src/components/demo-mode.tsx",
  "src/components/gpu/computer-runner.tsx",
  "src/components/gpu/connect-choice.tsx",
  "src/components/gpu/connect-gpu.tsx",
  "src/components/gpu/use-site-run.ts",
  "src/components/gpu/where-runs-go.tsx",
  "src/components/gpu/your-gpu.tsx",
  "src/components/guest-prompt.tsx",
  "src/components/keys/cloud-panel.tsx",
  "src/components/layers/layers-editor.tsx",
  "src/components/library-view.tsx",
  "src/components/model3d/splat-viewer.tsx",
  "src/components/nav/account-menu.tsx",
  "src/components/photodump/hooks.ts",
  "src/components/settings-form.tsx",
  "src/components/studio/feed.tsx",
  "src/components/studio/model-picker.tsx",
  "src/components/studio/result-actions.tsx",
  "src/components/studio/viewer.tsx",
]);

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...sources(rel));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(rel);
  }
  return out;
}

const READS = /\buse(Status|Viewer)\(\)\.data\b/;

describe("hydration guard", () => {
  it("the viewer hooks answer as the server rendered until the page has hydrated", () => {
    for (const [file, hooks] of Object.entries(GATED_HOOKS)) {
      const src = code(read(file));
      for (const h of hooks) {
        const b = body(src, h);
        expect(b, `${h} in ${file}`).toMatch(/\bconst hydrated = useHydrated\(\)/);
        // Read as well as made: the answer depends on it.
        expect(b.match(/\bhydrated\b/g)?.length ?? 0, `${h} in ${file} reads hydrated`).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it("a component that reads the viewer or the status in render gates on useHydrated", () => {
    const unguarded = ["src/components", "src/hooks", "src/app"]
      .flatMap(sources)
      .filter((f) => {
        const src = code(read(f));
        return READS.test(src) && !/\buseHydrated\(\)/.test(src);
      });
    const added = unguarded.filter((f) => !KNOWN.has(f));
    expect(added, "gate these reads on useHydrated (src/lib/api.ts) or use the gated hooks").toEqual([]);
  });

  it("the known list holds only files that still read without useHydrated", () => {
    const fixed = [...KNOWN].filter((f) => {
      if (!fs.existsSync(path.join(ROOT, f))) return true;
      const src = code(read(f));
      return !READS.test(src) || /\buseHydrated\(\)/.test(src);
    });
    expect(fixed, "remove these from KNOWN").toEqual([]);
  });
});
