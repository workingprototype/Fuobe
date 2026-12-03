import { describe, expect, it } from "vitest";
import { currentOpenResult, RESULT_ACTIONS_SHOWN, resultActionHits, showOpenResult, type OpenResult } from "@/lib/open-result";

// The search palette's "In this result": the actions of the result open in the viewer, found by what is typed.

const actions = [
  { id: "animate", label: "Animate", group: "Video & motion" },
  { id: "edit", label: "Edit", group: "Edit" },
  { id: "upscale", label: "Upscale", group: "Edit" },
  { id: "download", label: "Download", group: "Share & organise" },
  { id: "favorite", label: "Favorite", group: "Share & organise" },
  { id: "add-sound", label: "Add sound", group: "Sound" },
  { id: "reference", label: "Use as reference", group: "Make again" },
  { id: "delete", label: "Move to Trash", group: "Share & organise" },
] as const;

describe("finding an action of the open result", () => {
  it("nothing typed: the first ones, in the viewer's order", () => {
    expect(resultActionHits(actions, "").map((a) => a.id)).toEqual(actions.slice(0, RESULT_ACTIONS_SHOWN).map((a) => a.id));
    expect(resultActionHits(actions, "   ", 2).map((a) => a.id)).toEqual(["animate", "edit"]);
  });

  it("each word typed starts a word of the name or the section", () => {
    expect(resultActionHits(actions, "upscale").map((a) => a.id)).toEqual(["upscale"]);
    expect(resultActionHits(actions, "UPS").map((a) => a.id)).toEqual(["upscale"]);
    expect(resultActionHits(actions, "sound").map((a) => a.id)).toEqual(["add-sound"]);
    expect(resultActionHits(actions, "as ref").map((a) => a.id)).toEqual(["reference"]);
    expect(resultActionHits(actions, "trash").map((a) => a.id)).toEqual(["delete"]);
    expect(resultActionHits(actions, "zzz")).toEqual([]);
  });

  it("a name that starts with what is typed comes first", () => {
    // "edit" is Edit's name, and the section of Edit and Upscale.
    expect(resultActionHits(actions, "edit").map((a) => a.id)).toEqual(["edit", "upscale"]);
  });

  it("lists every match while typing, past the first few", () => {
    expect(resultActionHits(actions, "share", 2)).toHaveLength(3);
  });
});

describe("the result open now", () => {
  const result = (title: string): OpenResult => ({ title, actions: [], run: () => {} });

  it("is the newest viewer's, and none once each has closed", () => {
    expect(currentOpenResult()).toBeNull();
    const a = result("a");
    const b = result("b");
    const closeA = showOpenResult(a);
    const closeB = showOpenResult(b);
    expect(currentOpenResult()).toBe(b);
    closeA();
    expect(currentOpenResult()).toBe(b);
    closeB();
    closeB();
    expect(currentOpenResult()).toBeNull();
  });
});
