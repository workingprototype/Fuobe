import { describe, expect, it, vi } from "vitest";
import { tempDir } from "./helpers/temp-dir";

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

const dir = tempDir("fuobe-library-order-");
process.env.FUOBE_DATA_DIR = dir;

const gens = await import("@/server/generations");
const lib = await import("@/server/library");
const { db } = await import("@/server/db");
const { cursorAfter, filterToSearch, listOrder, matchesFilter, matchesSearch, searchWords, containsPattern } = await import("@/lib/library");
const { MODELS, PRESETS } = await import("@/lib/catalog");

let n = 0;
/** A run straight in the table: its prompt, model, preset and creation time. */
function run(o: { prompt?: string; model?: string; preset?: string | null; at?: number; words?: string }) {
  const id = `r${++n}`;
  const at = o.at ?? 1_000 + n;
  db()
    .prepare(
      "INSERT INTO generations (id, feature, preset_id, model_id, engine, provider, op, kind, status, prompt, request_json, outputs_json, created_at, updated_at) VALUES (?, 'image', ?, ?, 'open', 'comfyui', 't2i', 'image', 'succeeded', ?, ?, '[]', ?, ?)",
    )
    .run(id, o.preset ?? null, o.model ?? "m", o.prompt ?? null, JSON.stringify({ feature: "image", modelId: o.model ?? "m", prompt: o.words ?? o.prompt }), at, at);
  return id;
}

const ids = (q: Record<string, string>) => gens.listGenerations({ ...lib.listOptionsFrom(new URLSearchParams(q)), limit: 200 }).map((g) => g.id);

/** Every page of a list, following the cursor the Library sends (the last row's time and id). */
function pageAll(q: Record<string, string>, limit: number): string[] {
  const seen: string[] = [];
  let before: string | undefined;
  for (let i = 0; i < 50; i++) {
    const sp = new URLSearchParams({ ...q, limit: String(limit), ...(before && { before }) });
    const page = gens.listGenerations(lib.listOptionsFrom(sp));
    seen.push(...page.map((g) => g.id));
    if (page.length < limit) break;
    before = cursorAfter(page.at(-1)!, {});
  }
  return seen;
}

describe("Oldest first", () => {
  it("reads order=oldest, and nothing else, from the query", () => {
    expect(lib.listOptionsFrom(new URLSearchParams({ order: "oldest" })).order).toBe("oldest");
    expect(lib.listOptionsFrom(new URLSearchParams({ order: "sideways" })).order).toBeUndefined();
    expect(lib.listOptionsFrom(new URLSearchParams()).order).toBeUndefined();
    expect(filterToSearch({ order: "oldest" }).get("order")).toBe("oldest");
    expect(filterToSearch({ order: "newest" }).get("order")).toBeNull();
  });

  it("pages every run once in both orders, ties in one millisecond included", () => {
    const made = [run({ prompt: "pagetest a", at: 500 }), run({ prompt: "pagetest b", at: 600 })];
    // Five made in the same millisecond, across a page boundary.
    for (let i = 0; i < 5; i++) made.push(run({ prompt: `pagetest tie ${i}`, at: 700 }));
    made.push(run({ prompt: "pagetest c", at: 800 }), run({ prompt: "pagetest d", at: 900 }));
    const newest = pageAll({ q: "pagetest" }, 3);
    const oldest = pageAll({ q: "pagetest", order: "oldest" }, 3);
    expect(newest).toHaveLength(made.length);
    expect(new Set(newest).size).toBe(made.length);
    expect(oldest).toEqual([...newest].reverse());
    expect(oldest[0]).toBe(made[0]);
    expect(newest[0]).toBe(made.at(-1));
  });

  it("orders cached lists the same way the server does", () => {
    const g = (id: string, createdAt: number) => ({ id, createdAt }) as never;
    const list = [g("a", 1), g("c", 2), g("b", 2), g("d", 3)];
    expect([...list].sort(listOrder({})).map((x: { id: string }) => x.id)).toEqual(["d", "c", "b", "a"]);
    expect([...list].sort(listOrder({ order: "oldest" })).map((x: { id: string }) => x.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("search", () => {
  it("splits a search into its words (each once, at most 8)", () => {
    expect(searchWords("  Koi   pond koi ")).toEqual(["koi", "pond"]);
    expect(searchWords("")).toEqual([]);
    expect(searchWords("1 2 3 4 5 6 7 8 9 10")).toHaveLength(8);
    expect(containsPattern("50%_off!")).toBe("%50!%!_off!!%");
  });

  it("finds runs with every word, in any order and anywhere in the words", () => {
    const both = run({ prompt: "a koi pond at night, neon rain" });
    const one = run({ prompt: "a koi in a bowl" });
    const own = run({ prompt: "model suffix text", words: "zebra crossing at dusk" });
    expect(ids({ q: "night koi" })).toEqual([both]);
    expect(ids({ q: "koi" }).sort()).toEqual([both, one].sort());
    expect(ids({ q: "dusk zebra" })).toEqual([own]);
    expect(ids({ q: "koi zebra" })).toEqual([]);
    // A run's own id still finds it.
    expect(ids({ q: one })).toEqual([one]);
  });

  it("takes % and _ as plain characters", () => {
    const pct = run({ prompt: "sale 50% off" });
    const plain = run({ prompt: "sale 50 off" });
    const under = run({ prompt: "snake_case name" });
    run({ prompt: "snakeXcase name" });
    expect(ids({ q: "50%" })).toEqual([pct]);
    expect(ids({ q: "sale off" }).sort()).toEqual([pct, plain].sort());
    expect(ids({ q: "snake_case" })).toEqual([under]);
  });

  it("finds runs by model id, model name and preset name", () => {
    const model = MODELS.find((m) => /^[a-z0-9 .-]+$/i.test(m.name) && m.name.length > 6)!;
    const preset = PRESETS.find((p) => /^[a-z0-9 .-]+$/i.test(p.name) && p.name.length > 6)!;
    const byModel = run({ prompt: "plain words", model: model.id });
    const byPreset = run({ prompt: "other words", preset: preset.id });
    expect(ids({ q: model.id })).toContain(byModel);
    expect(ids({ q: model.name.toLowerCase() })).toContain(byModel);
    expect(ids({ q: `${model.name.split(" ")[0]} plain` })).toContain(byModel);
    expect(ids({ q: preset.name })).toContain(byPreset);
    expect(ids({ q: `${preset.name} other` })).toEqual([byPreset]);
  });

  it("matches a cached run the same way (the live list)", () => {
    const g = { id: "x1", prompt: "a koi pond at night", request: { prompt: "koi" }, modelId: "flux-2", modelName: "FLUX 2", presetName: "Neon Look" } as never;
    expect(matchesSearch(g, "night koi")).toBe(true);
    expect(matchesSearch(g, "flux neon")).toBe(true);
    expect(matchesSearch(g, "koi zebra")).toBe(false);
    expect(matchesSearch(g, "x1")).toBe(true);
    expect(matchesFilter({ ...(g as object), kind: "image", feature: "image", status: "succeeded", deletedAt: null } as never, { q: "pond night" })).toBe(true);
  });
});

describe("Studio counts", () => {
  it("counts runs per feature", () => {
    db().prepare("UPDATE generations SET feature = 'video' WHERE id = ?").run(run({ prompt: "a clip" }));
    const f = lib.libraryFacets();
    expect(f.features.find((x) => x.id === "video")?.count).toBe(1);
    expect(f.features.find((x) => x.id === "image")?.count).toBeGreaterThan(1);
  });
});
