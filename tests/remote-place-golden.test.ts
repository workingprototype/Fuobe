import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatusInfo, ViewerInfo } from "@/lib/api";
import type { Generation } from "@/lib/catalog/types";
import type { RemoteStatus } from "@/lib/remote-place";
import { tempDir } from "./helpers/temp-dir";

/*
 * A self-hosted install with a linked Fuobe (FUOBE_REMOTE_URL set): what its owner and its accounts see where the
 * install without one shows its own words (tests/self-host-unchanged.test.ts keeps those as they were). The golden
 * files under tests/golden/self-host/linked hold the first start, Settings, the home steps, the feed's tiles and
 * header, a Library card, the composer and every word this place adds. A difference here is a change they would see.
 */

process.env.FUOBE_DATA_DIR = tempDir("fuobe-linked-golden-");
process.env.FUOBE_PUBLIC_SIGNUP = "1";
for (const k of ["FUOBE_PASSWORD", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE", "FUOBE_BILLING_URL", "FUOBE_MODERATION_URL", "FUOBE_PLACE_NAME"]) delete process.env[k];

const state = vi.hoisted(() => ({
  hydrated: true,
  viewer: undefined as ViewerInfo | undefined,
  status: undefined as StatusInfo | undefined,
  engine: undefined as "open" | "cloud" | undefined,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: () => {}, push: () => {}, replace: () => {}, back: () => {}, refresh: () => {} }),
  usePathname: () => "/image",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/api", async (load) => {
  const real = await load<typeof import("@/lib/api")>();
  return {
    ...real,
    useEngine: () => (state.engine ? ([state.engine, () => {}, "both"] as const) : real.useEngine()),
    useHydrated: () => state.hydrated,
    useViewer: () => ({ data: state.viewer }),
    useStatus: () => ({ data: state.status }),
    useEngineMode: () => "both",
  };
});

const { PendingTile, FailedTile, Feed } = await import("@/components/studio/feed");
const { StatusCover } = await import("@/components/library/asset-card");
const { StartSteps } = await import("@/components/home/home-islands");
const { GetStarted } = await import("@/components/get-started");
const { AccountGpuSection } = await import("@/components/gpu/account-gpu-section");
const { WhereRunsGo } = await import("@/components/gpu/where-runs-go");
const { LinkedAccount, UseLinkedFuobe } = await import("@/components/link/linked-fuobe");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const words = await import("@/lib/remote-place");

const GOLDEN = "./golden/self-host/linked";
const NOW = Date.parse("2026-11-01T12:00:00Z");
const PLACE = "Ana's render box";
const HOST = "https://render.example";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());

const render = (node: ReactNode) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, node)));
/** One element per line, so a golden file's difference reads as the words that changed. */
const lines = (html: string) => html.replace(/></g, ">\n<").replace(/ (id|for|aria-controls|aria-labelledby|aria-describedby)="[^"]*"/g, ' $1="_"');

const gen = (o: Partial<Generation> = {}): Generation =>
  ({
    id: "g1",
    batchId: null,
    feature: "image",
    presetId: null,
    modelId: "oss-z-image-turbo",
    engine: "open",
    provider: "remote",
    // (A run there reads as a run away from this computer does: src/server/generations.ts.)
    place: "pool",
    op: "t2i",
    kind: "image",
    status: "queued",
    progress: null,
    message: null,
    prompt: "a fox in the snow",
    request: { feature: "image", modelId: "oss-z-image-turbo", prompt: "a fox in the snow" },
    outputs: [],
    error: null,
    costUsd: null,
    favorite: false,
    createdAt: NOW - 90_000,
    updatedAt: NOW - 30_000,
    completedAt: null,
    ...o,
  }) as Generation;

/** A run that waits for something other than its turn, as its row reads (src/server/remote-run-view.ts). */
const waits = (waitsFor: string) => ({ place: 0, etaSeconds: null, waitsFor });

const remote = (o: Partial<RemoteStatus> = {}): RemoteStatus => ({ placeName: PLACE, hostName: "render.example", origin: HOST, state: "none", runs: false, own: false, browser: true, ...o }) as RemoteStatus;
const signedIn = (o: Partial<RemoteStatus> = {}) => remote({ state: "linked", name: "an••••@example.com", accountUrl: `${HOST}/settings#account`, runs: true, ...o });

const ownerViewer: ViewerInfo = { signedIn: true, owner: true, publicSignup: true };
const accountViewer: ViewerInfo = { signedIn: true, owner: false, publicSignup: true, account: { email: "ana@example.com" } };

/** The owner's status: nothing connected, or ComfyUI connected. */
const ownerStatus = (r: RemoteStatus, comfy = false): StatusInfo =>
  ({ providers: { comfyui: { label: "ComfyUI", configured: comfy } }, demoMode: "off", engineMode: "both", cloudProvider: "auto", onboarded: comfy, remote: r }) as StatusInfo;
/** An account's status on an install that keeps no GPUs for its accounts. */
const accountStatus = (r: RemoteStatus, gpu = false): StatusInfo =>
  ({
    providers: { comfyui: { label: "Your GPU", configured: true } },
    demoMode: "off",
    engineMode: "both",
    cloudProvider: "auto",
    onboarded: true,
    viewer: { kind: "account", gpu: gpu ? { connected: true, mode: "link", online: true } : { connected: false }, keys: [], paidAllowed: true },
    remote: r,
  }) as StatusInfo;

beforeEach(() => {
  state.hydrated = true;
  state.viewer = ownerViewer;
  state.status = undefined;
  state.engine = undefined;
});

describe("a self-hosted install with a linked Fuobe", () => {
  it("first start: one button to use it, the line under it, and the way to one's own GPU a tap away", async () => {
    const out: string[] = [];
    for (const r of [remote(), remote({ state: "again", runs: true })]) {
      state.status = ownerStatus(r);
      out.push(lines(render(createElement(GetStarted, { status: state.status, prices: "about $0.04 a picture", intents: false } as ComponentProps<typeof GetStarted>))));
    }
    // Signed in: the guide is today's.
    state.status = ownerStatus(signedIn());
    const after = render(createElement(GetStarted, { status: state.status, intents: false } as ComponentProps<typeof GetStarted>));
    expect(after).not.toContain("data-linked-lead");
    expect(after).toContain("The ways to make things with Fuobe.");
    await expect(out.join("\n\n")).toMatchFileSnapshot(`${GOLDEN}/first-start.html`);
    // The lead holds no word about a price.
    expect(render(createElement(UseLinkedFuobe, { remote: remote(), onOwn: () => {} }))).not.toMatch(/free|price|\$|credit|plan|limit/i);
  });

  it("the home steps: the first step leads to it, and is done once signed in", async () => {
    const out: string[] = [];
    for (const [viewer, status] of [
      [ownerViewer, ownerStatus(remote())],
      [ownerViewer, ownerStatus(signedIn())],
      [accountViewer, accountStatus(remote())],
      [accountViewer, accountStatus(signedIn())],
    ] as const) {
      state.viewer = viewer;
      state.status = status;
      out.push(lines(render(createElement(StartSteps))));
    }
    await expect(out.join("\n\n")).toMatchFileSnapshot(`${GOLDEN}/home-steps.html`);
  });

  it("Settings: the sign-in to it, and Where your runs go once signed in", async () => {
    const out: string[] = [];
    for (const [name, status] of [
      ["the owner, not signed in", ownerStatus(remote())],
      ["the owner, signed in, nothing of their own", ownerStatus(signedIn())],
      ["the owner, signed in, with ComfyUI", ownerStatus(signedIn({ own: true }), true)],
      ["the owner, with ComfyUI picked and the switch on", ownerStatus(signedIn({ own: true, pick: "own", auto: "on", runs: false }), true)],
      ["the owner, asked to sign in again", ownerStatus(remote({ state: "again", runs: true }))],
    ] as const) {
      state.status = status;
      out.push(`<!-- ${name} -->\n${lines(render(createElement("div", null, createElement(LinkedAccount), createElement(WhereRunsGo))))}`);
    }
    state.viewer = accountViewer;
    for (const [name, status] of [
      ["an account, not signed in", accountStatus(remote())],
      ["an account, signed in, with its GPU", accountStatus(signedIn({ own: true }), true)],
    ] as const) {
      state.status = status;
      out.push(`<!-- ${name} -->\n${lines(render(createElement(AccountGpuSection)))}`);
    }
    await expect(out.join("\n\n")).toMatchFileSnapshot(`${GOLDEN}/settings.html`);
  });

  it("the feed's tiles for a run there: in line, held, reconnecting, sign in again, working, a newer version", async () => {
    state.status = ownerStatus(signedIn());
    const html = [
      render(createElement(PendingTile, { g: gen({ status: "queued", message: "In line", queue: { place: 3, etaSeconds: 95 } } as Partial<Generation>), ratio: 1 })),
      render(createElement(PendingTile, { g: gen({ status: "queued", message: "In line", queue: waits("One quick step") } as Partial<Generation>), ratio: 1 })),
      render(createElement(PendingTile, { g: gen({ status: "queued", queue: waits(words.reconnecting(PLACE)) } as Partial<Generation>), ratio: 1 })),
      render(createElement(PendingTile, { g: gen({ status: "queued", queue: waits(words.REMOTE_WORDS.signInAgain) } as Partial<Generation>), ratio: 1 })),
      render(createElement(PendingTile, { g: gen({ status: "running", message: "Generating", progress: 0.42 }), ratio: 1 })),
      render(createElement(FailedTile, { g: gen({ status: "failed", error: words.REMOTE_WORDS.update }), ratio: 1, onRetry: () => {} })),
      render(createElement(FailedTile, { g: gen({ status: "canceled" }), ratio: 1, onRetry: () => {} })),
    ].map(lines);
    await expect(html.join("\n\n")).toMatchFileSnapshot(`${GOLDEN}/feed-tiles.html`);
  });

  it("the feed's header names the linked Fuobe for a result made there, and a failed own run offers it", async () => {
    state.status = ownerStatus(signedIn({ own: true }), true);
    const out = { url: "/api/files/a1", kind: "image" as const, contentType: "image/png", width: 1024, height: 1024 };
    const items = [
      gen({ id: "g-linked", status: "succeeded", outputs: [out], completedAt: NOW - 20_000 }),
      gen({ id: "g-own", provider: "comfyui", place: undefined, status: "succeeded", outputs: [out], completedAt: NOW - 20_000 }),
      gen({ id: "g-own-failed", provider: "comfyui", place: undefined, status: "failed", error: "Your GPU ran out of memory. Try a smaller size or a shorter clip." }),
    ];
    const html = render(createElement(Feed, { items, view: "large", empty: createElement("p", null, "Nothing yet") }));
    expect(html).toContain("Ana&#x27;s render box</span>");
    expect(html).toContain("Run on Ana&#x27;s render box");
    await expect(lines(html)).toMatchFileSnapshot(`${GOLDEN}/feed.html`);
  });

  it("a Library card's cover for a run there in each state", async () => {
    state.status = ownerStatus(signedIn());
    const html = [
      render(createElement(StatusCover, { g: gen({ status: "queued", message: "In line", queue: { place: 3, etaSeconds: 95 } } as Partial<Generation>) })),
      render(createElement(StatusCover, { g: gen({ status: "queued", queue: waits(words.reconnecting(PLACE)) } as Partial<Generation>) })),
      render(createElement(StatusCover, { g: gen({ status: "running", message: "Generating", progress: 0.42 }) })),
      render(createElement(StatusCover, { g: gen({ status: "failed", error: words.REMOTE_WORDS.update }) })),
    ].map(lines);
    await expect(html.join("\n\n")).toMatchFileSnapshot(`${GOLDEN}/library-cover.html`);
  });

  it("the composer for the owner in the Image studio: signed in, with ComfyUI picked, and not signed in", async () => {
    const { Composer } = await import("@/components/studio/composer");
    const { StudioProvider } = await import("@/components/studio/studio-context");
    const { CatalogProvider } = await import("@/components/studio/catalog");
    const { initialDraft } = await import("@/components/studio/draft");
    const { studioCatalog } = await import("@/lib/studio-catalog");
    const { IMAGE_STUDIO } = await import("@/lib/studios");
    const catalog = await import("@/lib/catalog");
    const out: string[] = [];
    state.engine = "open";
    for (const status of [ownerStatus(signedIn()), ownerStatus(signedIn({ own: true, pick: "own", runs: false }), true), ownerStatus(remote())]) {
      state.status = status;
      const initial = initialDraft(IMAGE_STUDIO, new URLSearchParams(), "open", catalog);
      const html = render(
        createElement(
          CatalogProvider,
          { catalog: studioCatalog(IMAGE_STUDIO), config: IMAGE_STUDIO } as ComponentProps<typeof CatalogProvider>,
          createElement(StudioProvider, { config: IMAGE_STUDIO, initial } as ComponentProps<typeof StudioProvider>, createElement(Composer, { docked: false })),
        ),
      );
      out.push(lines(html));
    }
    await expect(out.join("\n\n")).toMatchFileSnapshot(`${GOLDEN}/composer.html`);
  });

  it("the words this place adds: none is a price, a limit or a blame", async () => {
    const all = {
      fixed: words.REMOTE_WORDS,
      lead: words.leadWords(PLACE),
      signedInAs: words.signedInAs("an••••@example.com"),
      signedInTo: words.signedInTo(PLACE),
      reconnecting: words.reconnecting(PLACE),
      continueOn: words.continueOn("render.example"),
      accountOn: words.accountOn("render.example"),
      signInTo: words.signInTo(PLACE),
      codePage: words.codePageWords(`${HOST}/link/code`),
      runOn: words.runOnWords(PLACE),
      autoQuestion: words.autoQuestion(PLACE),
      autoLabel: words.autoLabel(PLACE),
    };
    const text = JSON.stringify(all);
    expect(text).not.toMatch(/free|price|\$|credit|upgrade|boost|plan\b|limit|failed to|wrong|sorry|error/i);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    await expect(`${JSON.stringify(all, null, 2)}\n`).toMatchFileSnapshot(`${GOLDEN}/words.json`);
  });
});
