import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActionSet, actionSections, allActionsLabel, matchesAction, OTHER_GROUP, pickPrimary, type ActionItem } from "@/components/ui/action-set";
import type { Generation, OutputFile } from "@/lib/catalog/types";
import { frameHandOffs, OUTPUT_ACTION_GROUPS, outputActionGroup, outputActions } from "@/lib/output-actions";

// A row of the first actions, then "All N actions": labelled sections in order, a field to find one when there are
// many, the key beside an action, a destructive one last after a line. And every result action names its section.

const noop = () => {};
const item = (id: string, group?: string, extra: Partial<ActionItem> = {}): ActionItem => ({ id, label: id[0].toUpperCase() + id.slice(1), group, onSelect: noop, ...extra });

const SOME: ActionItem[] = [
  item("animate", "Video & motion"),
  item("edit", "Edit"),
  item("delete", "Share & organise", { destructive: true }),
  item("upscale", "Edit", { shortcut: "U" }),
  item("download", "Share & organise", { shortcut: "D" }),
  item("lipsync", "Sound"),
  item("loose"),
];

describe("which actions lead the row", () => {
  it("takes the first few that aren't destructive, or the ids asked for in order", () => {
    expect(pickPrimary(SOME, 3).map((a) => a.id)).toEqual(["animate", "edit", "upscale"]);
    expect(pickPrimary(SOME, ["upscale", "delete", "nope", "animate"]).map((a) => a.id)).toEqual(["upscale", "animate"]);
    expect(pickPrimary(SOME, 0)).toEqual([]);
  });
});

describe("the list's sections", () => {
  it("follows the order given, then other groups as they come, then actions with no group, destructive apart", () => {
    const { sections, destructive } = actionSections(SOME, ["Edit", "Video & motion", "Sound", "Make again", "Share & organise"]);
    expect(sections.map((s) => s.name)).toEqual(["Edit", "Video & motion", "Sound", "Share & organise", OTHER_GROUP]);
    expect(sections[0].items.map((a) => a.id)).toEqual(["edit", "upscale"]);
    expect(destructive.map((a) => a.id)).toEqual(["delete"]);
    expect(actionSections(SOME).sections.map((s) => s.name)).toEqual(["Video & motion", "Edit", "Share & organise", "Sound", OTHER_GROUP]);
  });

  it("says how many there are", () => {
    expect(allActionsLabel(23)).toBe("All 23 actions");
  });
});

describe("the rendered set", () => {
  const html = (actions: ActionItem[], primary: number | string[] = 2) => renderToStaticMarkup(createElement(ActionSet, { id: "test.actions", actions, primary, groups: ["Edit", "Video & motion"] }));
  const at = (s: string, word: string) => s.indexOf(word);

  it("shows the row, then every action behind 'All N actions', the destructive one last after a line", () => {
    const out = html(SOME);
    expect(out).toContain("All 7 actions");
    expect(out).toContain('data-disclosure="test.actions"');
    // Few actions: plain buttons in labelled sections, no field.
    expect(out).not.toContain("Find an action");
    expect(out).toContain('role="group"');
    expect(at(out, ">Edit</p>")).toBeLessThan(at(out, ">Video &amp; motion</p>"));
    expect(at(out, ">Video &amp; motion</p>")).toBeLessThan(at(out, `>${OTHER_GROUP}</p>`));
    expect(at(out, 'data-slot="separator"')).toBeGreaterThan(at(out, `>${OTHER_GROUP}</p>`));
    expect(at(out, ">Delete</span>")).toBeGreaterThan(at(out, 'data-slot="separator"'));
    // The key beside an action, and named for assistive tech.
    expect(out).toMatch(/aria-keyshortcuts="U"[\s\S]*?>Upscale<\/span><kbd[^>]*>U<\/kbd>/);
  });

  it("offers a field to find one when there are many", () => {
    const many = Array.from({ length: 12 }, (_, i) => item(`action${i}`, i % 2 ? "Edit" : "Sound"));
    const out = html([...many, item("bin", undefined, { destructive: true })]);
    expect(out).toContain("All 13 actions");
    expect(out).toContain('placeholder="Find an action"');
    expect(out).toContain("cmdk-group-heading");
    expect(at(out, ">Bin</span>")).toBeGreaterThan(at(out, "cmdk-separator"));
  });

  it("finds an action by the words of its name or section, in any order", () => {
    const relight = { label: "Relight", group: "Edit" };
    expect(matchesAction(relight, "reli")).toBe(true);
    expect(matchesAction(relight, "  EDIT  light ")).toBe(true);
    expect(matchesAction(relight, "")).toBe(true);
    expect(matchesAction(relight, "sound")).toBe(false);
  });

  it("has no list when the row holds them all", () => {
    expect(html(SOME.slice(0, 2), 5)).not.toContain("All 2 actions");
  });
});

const gen = (outputs: OutputFile[], p: Partial<Generation> = {}): Generation =>
  ({
    id: "g1",
    batchId: null,
    feature: "image",
    presetId: null,
    modelId: "oss-z-image",
    engine: "open",
    provider: "comfyui",
    op: "t2i",
    kind: outputs[0].kind,
    status: "succeeded",
    progress: null,
    message: null,
    prompt: "a perfume bottle on marble",
    request: { feature: "image", modelId: "oss-z-image", prompt: "a perfume bottle on marble" },
    outputs,
    error: null,
    costUsd: 0,
    favorite: false,
    createdAt: 1,
    updatedAt: 1,
    completedAt: 1,
    ...p,
  }) as Generation;

describe("a result's actions name their section", () => {
  const cases: [string, Generation][] = [
    ["picture", gen([{ url: "/api/files/a.png", kind: "image" } as OutputFile])],
    ["clip", gen([{ url: "/api/files/a.mp4", kind: "video" } as OutputFile], { op: "v2a" })],
    ["song", gen([{ url: "/api/files/a.mp3", kind: "audio" } as OutputFile], { op: "music" })],
    ["text", gen([{ url: "/api/files/a.srt", kind: "text", text: "hi", meta: { cues: [{ start: 0, end: 1, text: "hi" }] } } as OutputFile])],
    ["3D", gen([{ url: "/api/files/a.glb", kind: "model3d" } as OutputFile])],
    ["upload", gen([{ url: "/api/files/a.mp4", kind: "video" } as OutputFile], { feature: "upload", prompt: null })],
    ["trash", gen([{ url: "/api/files/a.png", kind: "image" } as OutputFile], { deletedAt: 5 })],
  ];

  it("gives every action one of the five sections", () => {
    for (const [name, g] of cases) {
      for (const ctx of [{}, { account: true, visitor: true, reuse: true, compare: true, runAgain: true, copyImage: true }]) {
        for (const a of outputActions(g, 0, ctx)) {
          expect(OUTPUT_ACTION_GROUPS, `${name}: ${a.id}`).toContain(a.group);
          expect(a.group).toBe(outputActionGroup(a.id));
        }
      }
    }
    for (const a of frameHandOffs("/api/files/f.png")) expect(OUTPUT_ACTION_GROUPS).toContain(a.group);
  });

  it("puts each kind of action where a person looks for it", () => {
    const sections = (g: Generation) => Object.fromEntries(outputActions(g, 0, { account: true }).map((a) => [a.id, a.group]));
    expect(sections(cases[0][1])).toMatchObject({ animate: "Video & motion", edit: "Edit", upscale: "Edit", download: "Share & organise", "delete-own": "Share & organise", "make-skill": "Make again" });
    expect(sections(cases[1][1])).toMatchObject({ extend: "Video & motion", "add-sound": "Sound", "split-soundtrack": "Sound" });
    expect(sections(cases[2][1])).toMatchObject({ lipsync: "Sound", "voice-change": "Sound" });
  });
});
