import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Generation, OutputFile } from "@/lib/catalog/types";
import { nextCard, type CardBox } from "@/lib/card-nav";
import {
  DEFAULT_RESULTS_VIEW,
  expectedTiles,
  gridMove,
  gridSpans,
  gridTiles,
  keepGoingPick,
  keptTiles,
  LIST_THUMBS,
  listThumbs,
  parseResultsView,
  RESULTS_VIEW_KEY,
  RESULTS_VIEWS,
  runTiles,
  wideTile,
} from "@/lib/results-view";

/*
 * A studio's results show as a Grid (the usual view), a List or Large (each run at full size). The pick is kept in this
 * browser for every studio. The Grid keeps a run's tiles together, newest run first; the List shows a run in one row.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: () => {}, push: () => {}, replace: () => {}, back: () => {}, refresh: () => {} }),
  usePathname: () => "/image",
  useSearchParams: () => new URLSearchParams(),
}));

const { Feed } = await import("@/components/studio/feed");
const { keepResultsView, readResultsView, subscribeResultsView } = await import("@/components/studio/results-view");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const { CREATE_GENERATION_KEY } = await import("@/lib/api");

const render = (node: ReactNode) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, node)));
const count = (html: string, s: string) => html.split(s).length - 1;

const pic = (n: number): OutputFile => ({ url: `/api/files/p${n}.png`, kind: "image", contentType: "image/png", width: 1024, height: 1024 });

const gen = (o: Partial<Generation> = {}): Generation =>
  ({
    id: "g1",
    batchId: null,
    feature: "image",
    presetId: null,
    modelId: "oss-qwen-image-21",
    modelName: "Qwen Image",
    engine: "open",
    provider: "comfyui",
    op: "t2i",
    kind: "image",
    status: "succeeded",
    progress: null,
    message: null,
    prompt: "a model in a red coat",
    request: { feature: "image", modelId: "oss-qwen-image-21", prompt: "a model in a red coat" },
    outputs: [pic(1)],
    error: null,
    costUsd: null,
    favorite: false,
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    completedAt: Date.now() - 50_000,
    ...o,
  }) as Generation;

describe("the results view", () => {
  it("is Grid unless this browser kept another, and anything else kept reads as Grid", () => {
    expect(DEFAULT_RESULTS_VIEW).toBe("grid");
    expect(RESULTS_VIEWS.map((v) => v.label)).toEqual(["Grid", "List", "Large"]);
    for (const v of ["grid", "list", "large"] as const) expect(parseResultsView(v)).toBe(v);
    for (const bad of [null, undefined, "", "Grid", "masonry", "{}", 3]) expect(parseResultsView(bad)).toBe("grid");
  });

  describe("kept in this browser", () => {
    afterEach(() => vi.unstubAllGlobals());

    const browser = (store: Map<string, string>, blocked = false) => {
      vi.stubGlobal("window", new EventTarget());
      vi.stubGlobal("localStorage", {
        getItem: (k: string) => {
          if (blocked) throw new Error("blocked");
          return store.get(k) ?? null;
        },
        setItem: (k: string, v: string) => {
          if (blocked) throw new Error("blocked");
          store.set(k, v);
        },
      });
    };

    it("for every studio: a pick is kept, read back, and shown in every feed on the page and in other tabs", () => {
      const store = new Map<string, string>();
      browser(store);
      expect(readResultsView()).toBe("grid");
      const seen: string[] = [];
      const stop = subscribeResultsView(() => seen.push(readResultsView()));
      keepResultsView("list");
      expect(store.get(RESULTS_VIEW_KEY)).toBe("list");
      expect(readResultsView()).toBe("list");
      // Another tab picks Large.
      store.set(RESULTS_VIEW_KEY, "large");
      window.dispatchEvent(Object.assign(new Event("storage"), { key: RESULTS_VIEW_KEY }));
      expect(seen).toEqual(["list", "large"]);
      stop();
      keepResultsView("grid");
      expect(seen).toHaveLength(2);
      expect(readResultsView()).toBe("grid");
    });

    it("a browser that keeps nothing still shows the pick while the page is open", () => {
      browser(new Map(), true);
      expect(readResultsView()).toBe("grid");
      keepResultsView("large");
      expect(readResultsView()).toBe("large");
      keepResultsView("grid");
      expect(readResultsView()).toBe("grid");
    });
  });
});

describe("the Grid's tiles", () => {
  it("one tile a result, a run's tiles together, in the feed's order (newest run first)", () => {
    const four = gen({ id: "four", outputs: [pic(1), pic(2), pic(3), pic(4)] });
    const going = gen({ id: "going", status: "running", outputs: [], request: { feature: "image", modelId: "m", prompt: "p", params: { numOutputs: 2 } } });
    const failed = gen({ id: "failed", status: "failed", outputs: [], error: "That one didn't come out right." });
    const stopped = gen({ id: "stopped", status: "canceled", outputs: [] });
    const one = gen({ id: "one" });
    const tiles = gridTiles([going, four, failed, stopped, one]);
    expect(tiles.map((t) => `${t.g.id}:${t.kind}:${t.kind === "result" ? t.index : t.kind === "pending" ? t.slot : ""}`)).toEqual([
      "going:pending:0",
      "going:pending:1",
      "four:result:0",
      "four:result:1",
      "four:result:2",
      "four:result:3",
      "failed:failed:",
      "stopped:failed:",
      "one:result:0",
    ]);
  });

  it("a run on its way keeps a tile for each result asked for (one when it doesn't say, eight at most)", () => {
    expect(runTiles(gen({ status: "queued", outputs: [] }))).toHaveLength(1);
    expect(runTiles(gen({ status: "queued", outputs: [], request: { feature: "image", modelId: "m", params: { numOutputs: 4 } } }))).toHaveLength(4);
    expect(runTiles(gen({ status: "running", outputs: [], request: { feature: "image", modelId: "m", params: { numOutputs: 40 } } }))).toHaveLength(8);
  });

  it("layers of one picture are one stacked tile", () => {
    const layers = gen({ op: "layers", outputs: [pic(1), pic(2), pic(3)].map((o, i) => ({ ...o, meta: { layer: `Layer ${i}`, z: i } })) });
    expect(runTiles(layers)).toEqual([{ kind: "result", g: layers, index: 0, layered: true }]);
  });

  it("the arrow keys go to the tile that way on screen, and on into the next row", () => {
    // Three columns of 100 px tiles, two rows (the last one short).
    const boxes: CardBox[] = [0, 1, 2, 3, 4].map((i) => ({ left: (i % 3) * 110, top: Math.floor(i / 3) * 110, width: 100, height: 100 }));
    expect(nextCard(boxes, 0, "right")).toBe(1);
    expect(nextCard(boxes, 1, "down")).toBe(4);
    expect(nextCard(boxes, 4, "up")).toBe(1);
    expect(nextCard(boxes, 2, "right")).toBe(3);
    expect(nextCard(boxes, 3, "left")).toBe(2);
    expect(nextCard(boxes, 0, "up")).toBe(-1);
    expect(gridMove(boxes, 0, "right")).toBe(1);
    expect(gridMove(boxes, 1, "down")).toBe(4);
    expect(gridMove(boxes, 2, "right")).toBe(3);
    expect(gridMove(boxes, 0, "up")).toBe(-1);
  });

  it("the arrow keys stay in the row (or column) when a tile is that way in it, past tiles that open nothing", () => {
    // Five columns; in the first row only the 1st and the 5th tile open a result (the rest are runs that made nothing).
    const at = (col: number, row: number, height = 100): CardBox => ({ left: col * 110, top: row * 110, width: 100, height });
    const boxes = [at(0, 0), at(4, 0), at(3, 1), at(4, 1)];
    expect(nextCard(boxes, 1, "left")).toBe(2);
    expect(gridMove(boxes, 1, "left")).toBe(0);
    // A taller tile in the row (a run's words that need the room) is still in it.
    const tall = [at(0, 0, 180), at(1, 0), at(0, 2)];
    expect(gridMove(tall, 1, "left")).toBe(0);
    expect(gridMove(tall, 0, "down")).toBe(2);
  });

  it("a run on its way that doesn't say how many it makes keeps as many tiles as the last such run made", () => {
    const stems = (id: string, status: Generation["status"], n: number) =>
      gen({ id, status, modelId: "split", op: "separate-audio", request: { feature: "split", modelId: "split" }, outputs: Array.from({ length: n }, (_, i) => pic(i)) });
    const going = stems("going", "running", 0);
    expect(expectedTiles(going, [going, stems("done", "succeeded", 4)])).toBe(4);
    expect(expectedTiles(going, [going])).toBe(1);
    // Asked for: what it asked for.
    const asked = gen({ status: "running", outputs: [], request: { feature: "image", modelId: "m", params: { numOutputs: 2 } } });
    expect(expectedTiles(asked, [asked, gen({ outputs: [pic(1), pic(2), pic(3)] })])).toBe(2);
    expect(gridTiles([going, stems("done", "succeeded", 4)]).filter((t) => t.kind === "pending")).toHaveLength(4);
  });

  it("a run on its way never gives up tiles it has shown, and a like run must have its settings (Split: mono or each channel)", () => {
    const split = (id: string, status: Generation["status"], n: number, channels: string) =>
      gen({ id, status, modelId: "split", op: "separate-audio", request: { feature: "split", modelId: "split", params: { extra: { channels, sourceChannels: 2 } } }, outputs: Array.from({ length: n }, (_, i) => pic(i)) });
    const going = split("going", "running", 0, "mono");
    expect(expectedTiles(going, [going, split("each", "succeeded", 8, "each channel"), split("mono", "succeeded", 4, "mono")])).toBe(4);
    expect(expectedTiles(going, [going, split("each", "succeeded", 8, "each channel")])).toBe(1);
    // 4 shown: a like run that lands with 2, or the like runs leaving the feed, doesn't take them away.
    expect(keptTiles(going, [going, split("newer", "succeeded", 2, "mono")], 4)).toBe(4);
    expect(keptTiles(going, [going], 4)).toBe(4);
    expect(keptTiles(going, [going, split("mono", "succeeded", 4, "mono")], undefined)).toBe(4);
  });

  it("a run's reason or where it waits takes two columns (the row on a phone); the tile before it fills what would be left empty", () => {
    const failed = gen({ status: "failed", outputs: [], error: "It stopped." });
    const waiting = gen({ status: "queued", outputs: [], waiting: { cause: "gpu-stopped", words: "x", actions: [], retryable: true } } as Partial<Generation>);
    expect(runTiles(failed).map(wideTile)).toEqual([true]);
    expect(runTiles(gen({ status: "canceled", outputs: [] })).map(wideTile)).toEqual([false]);
    expect(runTiles(waiting, 3).map(wideTile)).toEqual([true, false, false]);
    expect(runTiles(gen({ status: "running", outputs: [] })).map(wideTile)).toEqual([false]);
    const W = true, _ = false;
    // Two columns: a single picture, then a failed run: the picture takes the row, so no cell is left empty.
    expect(gridSpans([_, W], 2)).toEqual([2, 2]);
    expect(gridSpans([_, _, W, W, W, _], 2)).toEqual([1, 1, 2, 2, 2, 1]);
    // Three columns: the last tile of a row widens to fill it; several failed runs in a row, each its own place.
    expect(gridSpans([_, _, W], 3)).toEqual([1, 2, 2]);
    expect(gridSpans([W, W, W], 3)).toEqual([3, 3, 2]);
    expect(gridSpans([_, W, W], 3)).toEqual([1, 2, 2]);
    // Five columns: a row is always full before the next one starts.
    for (const wide of [[_, _, _, _, W], [_, W, _, W, _, W, W], [W, _, _, _, _, W, W, W]])
      for (const cols of [2, 3, 4, 5, 6]) {
        const spans = gridSpans(wide, cols);
        let col = 0;
        spans.forEach((n, i) => {
          expect(n).toBeGreaterThanOrEqual(wide[i] ? Math.min(2, cols) : 1);
          // A tile never starts where it doesn't fit.
          expect(col + n).toBeLessThanOrEqual(cols);
          col = (col + n) % cols;
        });
      }
  });
});

describe("Keep going, in the Grid and the List", () => {
  it("is for the newest finished run's first result, and none while nothing has finished", () => {
    const newest = gen({ id: "new", outputs: [pic(1), pic(2)] });
    expect(keepGoingPick([gen({ id: "going", status: "running", outputs: [] }), newest, gen({ id: "old" })])).toEqual({ g: newest, index: 0 });
    expect(keepGoingPick([gen({ id: "going", status: "running", outputs: [] }), gen({ id: "failed", status: "failed", outputs: [] })])).toBeNull();
    const layers = gen({ op: "layers", outputs: [pic(1), pic(2)].map((o, i) => ({ ...o, meta: { layer: `Layer ${i}`, z: i } })) });
    expect(keepGoingPick([layers])).toBeNull();
  });
});

describe("the List's thumbnails", () => {
  it("the first four results of a run, and how many more it has", () => {
    expect(LIST_THUMBS).toBe(4);
    expect(listThumbs(gen({ outputs: [pic(1), pic(2)] }))).toEqual({ shown: [0, 1], more: 0 });
    expect(listThumbs(gen({ outputs: [1, 2, 3, 4, 5, 6].map(pic) }))).toEqual({ shown: [0, 1, 2, 3], more: 2 });
    expect(listThumbs(gen({ status: "running", outputs: [] }))).toEqual({ shown: [], more: 0 });
  });
});

const LONG =
  "Your GPU ran out of memory. Try a smaller size or a shorter clip, close other apps that use the GPU, or pick a model that needs less memory, then run it again from here.";

describe("the feed in each view", () => {
  const items = [
    gen({ id: "going", status: "running", progress: 0.4, message: "Making your picture · step 3 of 8", outputs: [], request: { feature: "image", modelId: "m", prompt: "a model on a balcony", params: { numOutputs: 2 } } }),
    gen({ id: "four", prompt: "four takes", request: { feature: "image", modelId: "m", prompt: "four takes" }, outputs: [pic(1), pic(2), pic(3), pic(4)] }),
    gen({ id: "failed", status: "failed", outputs: [], error: LONG }),
  ];

  it("Grid first: the switch at the top with Grid picked, one tile a result, the runs on their way and the failed run as tiles", () => {
    const html = render(createElement(Feed, { items }));
    expect(html).toContain('aria-label="Show results as"');
    expect(html).toMatch(/aria-checked="true"[^>]*>(<svg[^>]*>.*?<\/svg>)?Grid</);
    expect(html).toContain('data-feed="grid"');
    expect(count(html, "data-feed-open")).toBe(4);
    expect(count(html, 'data-gen-id="going"')).toBe(2);
    expect(count(html, 'data-gen-id="four"')).toBe(4);
    expect(count(html, 'data-gen-id="failed"')).toBe(1);
    // The same words as in Large: the run's progress, the failed run's reason and its way on.
    expect(html).toContain("Making your picture");
    expect(html).toContain("Retry");
    // Each tile opens its own result, and says which of the run's results it is.
    expect(html).toContain("Open “four takes” · 3 of 4");
    // The failed run's whole reason, never cut; its tile names its run and has the run's menu, as the run on its way.
    expect(html).toMatch(new RegExp(`<p class="(?![^"]*line-clamp)[^"]*">${LONG}</p>`));
    expect(count(html, 'aria-label="More"')).toBe(2);
    expect(html).toMatch(/<p aria-hidden="true" title="[^"]*" class="line-clamp-2[^"]*">a model on a balcony</);
    // One "Keep going" row, above the results, for the newest finished result.
    expect(count(html, "Keep going with this")).toBe(1);
    expect(html.indexOf("Keep going with this")).toBeLessThan(html.indexOf('data-feed="grid"'));
  });

  it("a heading shares its line with the switch", () => {
    const heading = createElement("h3", { id: "made" }, "Your results");
    const html = render(createElement(Feed, { items, heading }));
    expect(html).toMatch(/<div class="mb-3 flex[^"]*justify-between[^"]*"><h3 id="made">Your results<\/h3><div role="radiogroup"/);
    // No results: the heading alone, then what the studio shows instead.
    expect(render(createElement(Feed, { items: [], heading, empty: "Nothing yet" }))).toBe('<div class="mb-3"><h3 id="made">Your results</h3></div>Nothing yet');
  });

  it("List: one row a run, its results as thumbnails, its words and its menu", () => {
    const html = render(createElement(Feed, { items, view: "list" }));
    expect(html).toContain('data-feed="list"');
    expect(html).not.toContain('aria-label="Show results as"');
    for (const id of ["going", "four", "failed"]) expect(count(html, `data-gen-id="${id}"`)).toBe(1);
    expect(count(html, "data-feed-open")).toBe(4);
    expect(html).toMatch(/>Qwen Image<\/span><span[^>]*>Text to image<\/span><span[^>]*>\d+m ago</);
    expect(count(html, 'aria-label="More"')).toBe(3);
    expect(html).toContain("Making your picture");
    expect(html).toContain("Retry");
    expect(html).toContain(LONG);
    // A run on its way and a failed run take the room their words need.
    expect(html).not.toMatch(/class="(?:[^"]*\s)?h-(20|24|36)\b/);
    expect(count(html, "Keep going with this")).toBe(1);
  });

  it("Large is the feed as it was: each run under its title, at full size", () => {
    const html = render(createElement(Feed, { items, view: "large" }));
    expect(html).toContain('data-feed=""');
    expect(html).not.toContain('aria-label="Show results as"');
    expect(html).toContain("--tile-h");
    expect(count(html, "data-feed-open")).toBe(4);
    // Under its newest result when that run made one; a run of several takes has it on each take's menu.
    expect(html).not.toContain("Keep going with this");
    expect(count(render(createElement(Feed, { items: [gen({ id: "one" })], view: "large" })), "Keep going with this")).toBe(1);
  });

  it("a press of Run shows its tiles first in the Grid, one for each result asked for", () => {
    const client = new QueryClient();
    void client
      .getMutationCache()
      .build(client, { mutationKey: CREATE_GENERATION_KEY, mutationFn: () => new Promise(() => {}) })
      .execute({ feature: "image", modelId: "m", prompt: "a flying cat", params: { numOutputs: 3 } });
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, createElement(Feed, { items: [gen()] }))));
    expect(count(html, "data-making")).toBe(3);
    expect(html.indexOf("data-making")).toBeLessThan(html.indexOf('data-gen-id="g1"'));
  });
});
