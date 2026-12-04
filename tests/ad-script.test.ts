import { describe, expect, it } from "vitest";
import { parseScriptDraft, scriptAfterChange, scriptDraftKey } from "@/lib/ad-script";

// Click to Ad: a script the person edited survives a settings change; the per-product draft tolerates junk.

describe("scriptAfterChange", () => {
  it("keeps an edited script", () => {
    expect(scriptAfterChange("My own words", true)).toBe("My own words");
  });
  it("drops a written script so it is written again for the new settings", () => {
    expect(scriptAfterChange("Written for me", false)).toBeNull();
    expect(scriptAfterChange(null, true)).toBeNull();
  });
});

describe("parseScriptDraft", () => {
  it("reads a stored draft", () => {
    expect(parseScriptDraft(JSON.stringify({ instructions: "mention free shipping", script: "Hi there", edited: true }))).toEqual({ instructions: "mention free shipping", script: "Hi there", edited: true });
  });
  it("is not edited without a script", () => {
    expect(parseScriptDraft(JSON.stringify({ instructions: "eco", script: null, edited: true }))).toEqual({ instructions: "eco", script: null, edited: false });
  });
  it("tolerates junk", () => {
    for (const raw of [null, "", "{", "[]", "42", "null", '"text"', JSON.stringify({ instructions: 3, script: {} }), JSON.stringify({})]) expect(parseScriptDraft(raw)).toBeNull();
    expect(parseScriptDraft(JSON.stringify({ script: "ok", edited: "yes" }))).toEqual({ instructions: "", script: "ok", edited: false });
  });
  it("caps very long text", () => {
    expect(parseScriptDraft(JSON.stringify({ instructions: "x".repeat(50_000), script: null }))?.instructions).toHaveLength(20_000);
  });
  it("keys by product", () => {
    expect(scriptDraftKey("p1")).not.toBe(scriptDraftKey("p2"));
  });
});
