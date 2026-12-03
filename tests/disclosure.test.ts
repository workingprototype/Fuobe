import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Disclosure as DisclosureFn, disclosureLabel, disclosureScript, openKey, readOpen, useOpenState, writeOpen } from "@/components/ui/disclosure";
import { LearnMore, splitFirstSentence } from "@/components/ui/learn-more";

// The shared "open with a tap" part: its button names what is inside, open or closed is remembered per id, it opens by
// itself when something inside is changed or the address points in, and what is inside stays in the page while closed.
// LearnMore: the first sentence of a help text, the rest a tap away.

const html = (node: ReactNode) => renderToStaticMarkup(node);
// The part as createElement types it with its children passed after the props.
type DisclosureProps = Parameters<typeof DisclosureFn>[0];
const Disclosure = DisclosureFn as (p: Omit<DisclosureProps, "children"> & { children?: ReactNode }) => ReactNode;

function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    m,
  };
}

describe("the button's words", () => {
  it("names the part, what is inside and how many are changed", () => {
    expect(disclosureLabel("Advanced", ["Seed", "negative prompt"], 1)).toBe("Advanced · Seed, negative prompt · 1 changed");
    expect(disclosureLabel("Advanced", "Seed, negative prompt")).toBe("Advanced · Seed, negative prompt");
    expect(disclosureLabel("All 23 actions")).toBe("All 23 actions");
    expect(disclosureLabel("More", [], 0)).toBe("More");
  });
});

describe("the remembered choice", () => {
  let storage: ReturnType<typeof fakeStorage>;
  beforeEach(() => {
    storage = fakeStorage();
    vi.stubGlobal("localStorage", storage);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is kept under fuobe:open:<id>, and unknown until chosen", () => {
    expect(openKey("viewer.actions")).toBe("fuobe:open:viewer.actions");
    expect(readOpen("viewer.actions")).toBeNull();
    writeOpen("viewer.actions", true);
    expect(storage.m.get("fuobe:open:viewer.actions")).toBe("1");
    expect(readOpen("viewer.actions")).toBe(true);
    writeOpen("viewer.actions", false);
    expect(readOpen("viewer.actions")).toBe(false);
  });

  it("reads anything else as never chosen, and a browser without storage as never chosen", () => {
    storage.m.set(openKey("x"), "yes");
    expect(readOpen("x")).toBeNull();
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(readOpen("x")).toBeNull();
    expect(() => writeOpen("x", true)).not.toThrow();
  });

  it("renders the default on the server, whatever was chosen", () => {
    storage.m.set(openKey("x"), "1");
    function Probe({ fallback }: { fallback: boolean }) {
      const [open] = useOpenState("x", fallback);
      return createElement("i", null, String(open));
    }
    expect(html(createElement(Probe, { fallback: false }))).toBe("<i>false</i>");
    expect(html(createElement(Probe, { fallback: true }))).toBe("<i>true</i>");
  });
});

describe("the server-rendered part", () => {
  const render = (props: Partial<DisclosureProps> = {}) =>
    html(createElement(Disclosure, { id: "adv", label: "Advanced", contents: ["Seed", "negative prompt"], ...props }, createElement("span", { id: "seed" }, "Seed field")));

  it("starts closed, names what is inside, and keeps what is inside in the page, hidden", () => {
    const out = render();
    expect(out).toContain('data-disclosure="adv"');
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain("Advanced · Seed, negative prompt");
    expect(out).toMatch(/<div[^>]*data-state="closed"[^>]*hidden=""[^>]*><div class="pt-3"><span id="seed">Seed field<\/span>/);
    // The script that applies the remembered choice before the first paint.
    expect(out).toContain('<script type="text/javascript">');
  });

  it("opens with defaultOpen, and by itself when something inside is changed, with a dot", () => {
    const open = render({ defaultOpen: true });
    expect(open).toContain('aria-expanded="true"');
    expect(open).not.toMatch(/hidden=""/);
    const changed = render({ changed: 2 });
    expect(changed).toContain('aria-expanded="true"');
    // The words wrap rather than being cut off, and "2 changed" stays in one piece on a narrow screen.
    expect(changed.replace(/<[^>]+>/g, "")).toContain("Advanced · Seed, negative prompt · 2 changed");
    expect(changed).toContain('<span class="whitespace-nowrap"> · 2 changed</span>');
    expect(changed).not.toContain("truncate");
    expect(changed).toContain("rounded-full bg-brand-text");
    expect(render()).not.toContain("bg-brand-text");
  });

  it("heads a section: the button inside an h2, the name large and what is inside on its own line", () => {
    const out = render({ heading: 2, label: "Paid API configuration", contents: "fal.ai key set · Automatic" });
    expect(out).toMatch(/<h2 class="min-w-0"><button[^>]*aria-expanded="false"/);
    expect(out).toContain('<span class="block text-[15px] font-semibold">Paid API configuration</span>');
    expect(out).toMatch(/<span class="mt-0\.5 block[^"]*">fal\.ai key set · Automatic<\/span>/);
    expect(out.replace(/<[^>]+>/g, "")).not.toContain("Paid API configuration ·");
    const changed = render({ heading: 3, label: "Training", contents: "", changed: 1 });
    expect(changed).toMatch(/<h3 class="min-w-0"><button/);
    expect(changed.replace(/<[^>]+>/g, "")).toContain("Training1 changed");
    // Without a heading, as before.
    expect(render()).not.toMatch(/<h[23]/);
  });
});

/** The elements the pre-paint script touches, as plain objects. */
function page(o: { state: "open" | "closed"; stored?: string; hash?: string; untilFound?: boolean; inside?: string[]; outside?: string[] }) {
  const el = (init: Record<string, string>) => {
    const m = new Map(Object.entries(init));
    return { m, getAttribute: (k: string) => m.get(k) ?? null, setAttribute: (k: string, v: string) => void m.set(k, String(v)), removeAttribute: (k: string) => void m.delete(k) };
  };
  const ids = new Map<string, object>();
  const inside = new Set<object>();
  for (const id of o.inside ?? []) {
    const x = {};
    ids.set(id, x);
    inside.add(x);
  }
  for (const id of o.outside ?? []) ids.set(id, {});
  const trigger = el({ "data-state": o.state, "aria-expanded": String(o.state === "open") });
  const content = Object.assign(el({ "data-state": o.state, ...(o.state === "closed" ? { hidden: "" } : {}) }), { contains: (x: object) => inside.has(x) }, o.untilFound === false ? {} : { onbeforematch: null });
  const root = Object.assign(el({ "data-state": o.state }), {
    // The button is the part's own child, or its heading's (a section's part).
    querySelector: (sel: string) => (sel === ":scope>button,:scope>h2>button,:scope>h3>button" ? trigger : sel === ':scope>[data-slot="collapsible-content"]' ? content : null),
  });
  const document = { currentScript: { parentElement: root }, getElementById: (id: string) => ids.get(id) ?? null };
  const localStorage = fakeStorage(o.stored === undefined ? {} : { [openKey("adv")]: o.stored });
  const location = { hash: o.hash ?? "" };
  return {
    run: (canClose = true) => new Function("document", "localStorage", "location", disclosureScript("adv", canClose))(document, localStorage, location),
    root,
    trigger,
    content,
  };
}

describe("the pre-paint script", () => {
  it("opens a part the person left open", () => {
    const p = page({ state: "closed", stored: "1" });
    p.run();
    expect(p.root.m.get("data-state")).toBe("open");
    expect(p.trigger.m.get("aria-expanded")).toBe("true");
    expect(p.trigger.m.get("data-state")).toBe("open");
    expect(p.content.m.get("data-state")).toBe("open");
    expect(p.content.m.has("hidden")).toBe(false);
  });

  it("closes one the person closed, with until-found where the browser has it", () => {
    const p = page({ state: "open", stored: "0" });
    p.run();
    expect(p.root.m.get("data-state")).toBe("closed");
    expect(p.trigger.m.get("aria-expanded")).toBe("false");
    expect(p.content.m.get("hidden")).toBe("until-found");
    const old = page({ state: "open", stored: "0", untilFound: false });
    old.run();
    expect(old.content.m.get("hidden")).toBe("");
  });

  it("keeps one open while something inside is changed", () => {
    const p = page({ state: "open", stored: "0" });
    p.run(false);
    expect(p.root.m.get("data-state")).toBe("open");
    expect(p.content.m.has("hidden")).toBe(false);
  });

  it("opens for an address that points to it or inside it, not elsewhere", () => {
    for (const hash of ["#adv", "#seed"]) {
      const p = page({ state: "closed", stored: "0", hash, inside: ["seed"], outside: ["other"] });
      p.run();
      expect(p.root.m.get("data-state"), hash).toBe("open");
    }
    const p = page({ state: "closed", hash: "#other", inside: ["seed"], outside: ["other"] });
    p.run();
    expect(p.root.m.get("data-state")).toBe("closed");
  });

  it("leaves the page as rendered when nothing was chosen", () => {
    const p = page({ state: "closed" });
    p.run();
    expect(p.root.m.get("data-state")).toBe("closed");
    expect(p.content.m.get("hidden")).toBe("");
  });

  it("can't be broken out of by an id", () => {
    expect(disclosureScript("a</script><script>alert(1)", true)).not.toContain("</script>");
  });
});

describe("LearnMore", () => {
  it("splits the first sentence from the rest", () => {
    expect(splitFirstSentence("Runs on your GPU. It takes a minute.")).toEqual(["Runs on your GPU.", "It takes a minute."]);
    expect(splitFirstSentence("One sentence only.")).toEqual(["One sentence only.", ""]);
    expect(splitFirstSentence("Takes 1.5 s per frame. Then more.")).toEqual(["Takes 1.5 s per frame.", "Then more."]);
    expect(splitFirstSentence("Picks a look, e.g. warm light. Then renders.")).toEqual(["Picks a look, e.g. warm light.", "Then renders."]);
    expect(splitFirstSentence("What is it? A short clip.")).toEqual(["What is it?", "A short clip."]);
    expect(splitFirstSentence("  ")).toEqual(["", ""]);
  });

  it("shows the first sentence and a More button for the rest", () => {
    const out = html(createElement(LearnMore, { text: "Runs on your GPU. It takes a minute." }));
    expect(out).toMatch(/^<p[^>]*>Runs on your GPU\.<span id="[^"]+" hidden=""> It takes a minute\.<\/span> <button type="button" aria-expanded="false" aria-controls="[^"]+"/);
    expect(out).toContain(">More</button>");
    expect(html(createElement(LearnMore, { text: "One sentence only." }))).not.toContain("<button");
    expect(html(createElement(LearnMore, { text: "A. B.", as: "span" }))).toMatch(/^<span/);
  });

  it("takes the rest as children, links and all, and shows the text whole", () => {
    const out = html(createElement(LearnMore, { text: "Lead one. Lead two." }, "Then ", createElement("a", { href: "/x" }, "this"), "."));
    expect(out).toMatch(/^<p[^>]*>Lead one\. Lead two\.<span id="[^"]+" hidden=""> Then <a href="\/x">this<\/a>\.<\/span> <button/);
  });
});
