import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { boardLine, boardMaking, trainNote, trainPlain, type Moodboard } from "@/components/moodboards/logic";

const MODEL_NAMES = /Recraft|LoRA|Qwen|Z-Image|\bfal\b|AI-Toolkit/;

/** A source line without its tips' values (a tip may name the model). */
const stripTips = (l: string) => l.replace(/tip=\{`[^`]*`\}|tip=\{[^}]*\}|tip="[^"]*"/g, "");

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
      expect(l.text).not.toMatch(MODEL_NAMES);
      expect(l.text).not.toMatch(/most representative/);
      expect(l.tip).toBeTruthy();
    }
    expect(all[0].text).toMatch(/^Open source: the 10 images that show it best become collages/);
    expect(all[3].text).toMatch(/the 8 images that show it best · about \$0\.04$/);
    // Without a key, the way to a saved style is named, with a link to where the key goes.
    expect(all[4].text).toMatch(/To save the style too, add a cloud key in$/);
    expect(all[4].link).toEqual({ href: "/settings#fal", label: "Settings" });
    expect(all[4].tip).toMatch(/fal\.ai key/);
  });

  it("says where each training option runs in plain words", () => {
    for (const e of ["open", "cloud"] as const) {
      const t = trainPlain(e);
      expect(t.text).not.toMatch(MODEL_NAMES);
      expect(t.demo).not.toMatch(MODEL_NAMES);
    }
    expect(trainPlain("open").text).toMatch(/your own GPU/);
    expect(trainPlain("cloud").text).toMatch(/In the cloud/);
  });

  it("says what a training option still needs plainly, with the exact Settings step in the tip", () => {
    const fal = trainNote({ engine: "cloud", blocker: "Add a fal.ai key in Settings", demo: false });
    expect(fal).toEqual({ text: "Add a cloud key in Settings to train here.", tip: "Add a fal.ai key in Settings" });
    const gpu = trainNote({ engine: "open", blocker: "Set your AI-Toolkit URL in Settings → Training (or download the training kit)", demo: false });
    expect(gpu?.text).not.toMatch(MODEL_NAMES);
    expect(gpu?.tip).toMatch(/AI-Toolkit/);
    // The engine mode is the install's own setting: said as it is.
    const mode = "This install is set to open source only (Settings → Engine mode): train on your GPU";
    expect(trainNote({ engine: "cloud", blocker: mode, demo: false })).toEqual({ text: mode });
    expect(trainNote({ engine: "cloud", blocker: null, demo: true })?.text).toMatch(/runs as a demo/);
    expect(trainNote({ engine: "open", blocker: null, demo: false })).toBeNull();
  });

  it("checks the words beside a tip on the same line", () => {
    expect(stripTips("x · Recraft uses 5 <DetailTip tip={`Recraft ${n}`} />")).toMatch(/Recraft uses/);
    expect(stripTips("x <DetailTip tip={`Recraft ${n}`} />")).not.toMatch(/Recraft/);
    expect(stripTips('a <DetailTip tip={TIP} /> b <DetailTip tip="Qwen" />')).toBe("a <DetailTip  /> b <DetailTip  />");
  });

  it("keeps model names out of the moodboard and palette pages' own words", () => {
    const read = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
    // JSX text only: no comments, no tip constants, and each tip's own value taken out of its line.
    for (const f of [
      "src/components/moodboards/moodboards-view.tsx",
      "src/components/moodboards/moodboard-panel.tsx",
      "src/components/moodboards/train-board.tsx",
      "src/components/palettes/palette-editor.tsx",
    ]) {
      const text = read(f)
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && !/_TIP =/.test(l))
        .map(stripTips);
      expect(text.join("\n"), f).not.toMatch(/Recraft|LoRAs? |Qwen|Z-Image|\bfal\b|AI-Toolkit/);
    }
  });
});
