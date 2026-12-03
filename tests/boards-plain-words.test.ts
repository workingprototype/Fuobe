import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { boardLine, boardMaking, type Moodboard } from "@/components/moodboards/logic";

const MODEL_NAMES = /Recraft|LoRA|Qwen|Z-Image|\bfal\b/;

const board = (over: Partial<Moodboard> = {}): Pick<Moodboard, "status" | "error" | "lora" | "styleId" | "engine"> => ({
  status: "complete",
  error: null,
  lora: null,
  styleId: null,
  engine: "cloud",
  ...over,
});

describe("moodboards: plain words, model names in the tip", () => {
  it("says what a board card is in plain words", () => {
    const lines = [
      boardLine(board({ lora: { elementId: "e", handle: "teal_dusk", status: "ready" } })),
      boardLine(board({ lora: { elementId: "e", handle: "x", status: "training" } })),
      boardLine(board({ styleId: "s1" })),
      boardLine(board({ engine: "open" })),
      boardLine(board()),
    ];
    for (const l of lines) expect(l.text).not.toMatch(MODEL_NAMES);
    expect(lines[0]).toEqual({ text: "Trained as a look · @teal_dusk", tip: expect.stringMatching(/LoRA/) });
    expect(lines[1].text).toBe("Learning your style…");
    expect(lines[2].tip).toMatch(/Recraft V4/);
    expect(lines[3].tip).toMatch(/Qwen-Image-Edit/);
  });

  it("keeps a failed board's own reason", () => {
    expect(boardLine(board({ status: "failed", error: "The cover job didn't finish" })).text).toBe("The cover job didn't finish");
    expect(boardLine(board({ status: "failed" })).text).toBe("Failed");
  });

  it("says what making a board does on each engine, with the model in the tip", () => {
    const all = [
      boardMaking("open", 10, "unknown"),
      boardMaking("cloud", 10, "unknown"),
      boardMaking("cloud", 10, "placeholder"),
      boardMaking("cloud", 8, "style"),
      boardMaking("cloud", 10, "references"),
    ];
    for (const l of all) {
      expect(l.text).not.toMatch(/Recraft|Qwen|LoRA|most representative/);
      expect(l.tip).toBeTruthy();
    }
    expect(all[0].text).toMatch(/^Open source: the 10 images that show it best become collages/);
    expect(all[3].text).toMatch(/the 8 images that show it best · about \$0\.04$/);
    // Without a key, the way to a saved style is named.
    expect(all[4].text).toMatch(/Add a fal key to save the style too/);
  });

  it("keeps model names out of the moodboard and palette pages' own words", () => {
    const read = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
    // JSX text only: lines that are neither comments nor tip strings.
    for (const f of ["src/components/moodboards/moodboards-view.tsx", "src/components/moodboards/moodboard-panel.tsx", "src/components/moodboards/train-board.tsx", "src/components/palettes/palette-editor.tsx"]) {
      const text = read(f)
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && !/tip=|_TIP =/.test(l));
      expect(text.join("\n"), f).not.toMatch(/Recraft|LoRAs? |Qwen/);
    }
  });
});
