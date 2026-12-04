import { afterEach, describe, expect, it, vi } from "vitest";
import { claimForPage } from "@/lib/viewer-storage";
import {
  builderBlocker,
  CHARACTER_DRAFT_KEY,
  clearCharacterDraft,
  parseCharacterDraft,
  readCharacterDraft,
  saveCharacterDraft,
  type CharacterDraft,
} from "@/lib/chat/character-draft";

const BASE: CharacterDraft = { name: "", tagline: "", persona: "", scenario: "", greeting: "", mature: false, accent: ["#241a3a", "#6a5ee7"], portrait: null };

describe("builderBlocker", () => {
  it("asks for a name first", () => {
    expect(builderBlocker({ name: "  ", persona: "" }, false)).toBe("Add a name");
  });
  it("counts the persona characters still needed", () => {
    expect(builderBlocker({ name: "Ava", persona: "" }, false)).toBe("Persona: 10 more characters");
    expect(builderBlocker({ name: "Ava", persona: "  warm  " }, false)).toBe("Persona: 6 more characters");
    expect(builderBlocker({ name: "Ava", persona: "123456789" }, false)).toBe("Persona: 1 more character");
  });
  it("waits for a picture that is still uploading", () => {
    expect(builderBlocker({ name: "Ava", persona: "Precise and warm." }, true)).toBe("Waiting for the picture");
  });
  it("is null when Save can be pressed", () => {
    expect(builderBlocker({ name: "Ava", persona: "1234567890" }, false)).toBeNull();
  });
});

describe("parseCharacterDraft", () => {
  it("reads a stored draft back", () => {
    const d = { ...BASE, name: "Ava", persona: "Warm", mature: true, accent: ["#111111", "#222222"], portrait: "/api/files/a.png" };
    expect(parseCharacterDraft(JSON.stringify(d), BASE)).toEqual(d);
  });
  it("tolerates junk", () => {
    for (const raw of [null, undefined, "", "{", "null", "[]", "42", '"text"']) expect(parseCharacterDraft(raw, BASE)).toBeNull();
  });
  it("drops unknown and wrong-typed fields", () => {
    const raw = JSON.stringify({ name: "Ava", persona: 7, mature: "yes", accent: ["red", "#fff"], portrait: 3, extra: "x", builtIn: true });
    expect(parseCharacterDraft(raw, BASE)).toEqual({ ...BASE, name: "Ava" });
  });
  it("never brings back a blob: or protocol-relative portrait", () => {
    expect(parseCharacterDraft(JSON.stringify({ name: "A", portrait: "blob:http://x/1" }), BASE)?.portrait).toBeNull();
    expect(parseCharacterDraft(JSON.stringify({ name: "A", portrait: "//evil.example/a.png" }), BASE)?.portrait).toBeNull();
    expect(parseCharacterDraft(JSON.stringify({ name: "A", portrait: "https://x.example/a.png" }), BASE)?.portrait).toBe("https://x.example/a.png");
  });
  it("is null for a draft with nothing in it", () => {
    expect(parseCharacterDraft(JSON.stringify({ name: "  ", mature: true }), BASE)).toBeNull();
    expect(parseCharacterDraft(JSON.stringify({ portrait: "/api/files/a.png" }), BASE)).not.toBeNull();
  });
});

describe("character draft storage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("saves, reads and clears; an empty draft is taken out", () => {
    const m = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    });
    saveCharacterDraft({ ...BASE, persona: "Warm" });
    // Nothing comes back before the page knows who is here.
    expect(readCharacterDraft(BASE)).toBeNull();
    claimForPage("guest");
    expect(readCharacterDraft(BASE)?.persona).toBe("Warm");
    saveCharacterDraft(BASE);
    expect(m.has(CHARACTER_DRAFT_KEY)).toBe(false);
    saveCharacterDraft({ ...BASE, name: "Ava" });
    clearCharacterDraft();
    expect(readCharacterDraft(BASE)).toBeNull();
  });

  it("never throws when storage is missing or blocked", () => {
    expect(readCharacterDraft(BASE)).toBeNull();
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => saveCharacterDraft({ ...BASE, name: "Ava" })).not.toThrow();
    expect(readCharacterDraft(BASE)).toBeNull();
    expect(() => clearCharacterDraft()).not.toThrow();
  });
});
