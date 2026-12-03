import { afterEach, describe, expect, it, vi } from "vitest";
import { dotCircle, OWN_HREF, pointIconsAt, restoreIcons, sourceIcon } from "@/lib/favicon-dot";
import { readyCue } from "@/lib/job-watch";
import { CLAIM_MS, claimFrom } from "@/lib/ready-cue";

describe("the sound and buzz for a finished run", () => {
  const base = { enabled: true, outcome: "ready" as const, visible: true, leader: false, otherVisible: false, touch: false };

  it("stays silent while the switch is off, and for a run that failed", () => {
    expect(readyCue({ ...base, enabled: false })).toEqual({ sound: false, vibrate: false });
    expect(readyCue({ ...base, outcome: "failed" })).toEqual({ sound: false, vibrate: false });
    expect(readyCue({ ...base, outcome: "failed", touch: true, leader: true })).toEqual({ sound: false, vibrate: false });
  });

  it("plays in the tab on screen, and buzzes there on a touch screen", () => {
    expect(readyCue(base)).toEqual({ sound: true, vibrate: false });
    expect(readyCue({ ...base, touch: true })).toEqual({ sound: true, vibrate: true });
  });

  it("hidden, plays only in the tab that sends the notification, and never buzzes", () => {
    const hidden = { ...base, visible: false, touch: true };
    expect(readyCue({ ...hidden, leader: true })).toEqual({ sound: true, vibrate: false });
    expect(readyCue({ ...hidden, leader: false })).toEqual({ sound: false, vibrate: false });
    expect(readyCue({ ...hidden, leader: true, otherVisible: true })).toEqual({ sound: false, vibrate: false });
  });

  it("is played once per run across tabs", () => {
    const first = claimFrom(null, "job-1", 1000);
    expect(first.ok).toBe(true);
    expect(claimFrom(first.next, "job-1", 2000).ok).toBe(false);
    const second = claimFrom(first.next, "job-2", 2000);
    expect(second.ok).toBe(true);
    expect(second.next).toBe("job-1@1000,job-2@2000");
    // Long past, or unreadable: forgotten.
    expect(claimFrom(first.next, "job-1", 1000 + CLAIM_MS).ok).toBe(true);
    expect(claimFrom("junk,@,x@y", "job-1", 5).ok).toBe(true);
    // Separators in a key can't break the list.
    expect(claimFrom(null, "a,b@c", 1).next).toBe("abc@1");
    // The list stays short.
    let raw: string | null = null;
    for (let i = 0; i < 50; i++) raw = claimFrom(raw, `k${i}`, 100 + i).next;
    expect(raw!.split(",")).toHaveLength(20);
  });
});

describe("the chime", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  function fakeAudio(state: "running" | "suspended", resumes: boolean) {
    const made: { freq: number; started: number }[] = [];
    class FakeContext {
      state = state;
      currentTime = 0;
      destination = {};
      resume() {
        if (resumes) this.state = "running";
        return resumes ? Promise.resolve() : Promise.reject(new Error("not allowed"));
      }
      createOscillator() {
        const o = { type: "", frequency: { value: 0 }, connect: (n: unknown) => n, start: (t: number) => made.push({ freq: o.frequency.value, started: t }), stop: () => {} };
        return o;
      }
      createGain() {
        const param = { setValueAtTime: () => {}, linearRampToValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} };
        return { gain: param, connect: (n: unknown) => n };
      }
    }
    vi.stubGlobal("window", { AudioContext: FakeContext });
    return made;
  }

  it("plays two soft notes once sound is allowed", async () => {
    const made = fakeAudio("suspended", true);
    const { playChime, CHIME_NOTES } = await import("@/lib/ready-cue");
    expect(await playChime()).toBe(true);
    expect(made.map((m) => m.freq)).toEqual(CHIME_NOTES.map((n) => n.freq));
  });

  it("stays quiet, without an error, where the browser holds sound back or has none", async () => {
    const made = fakeAudio("suspended", false);
    const { playChime } = await import("@/lib/ready-cue");
    expect(await playChime()).toBe(false);
    expect(made).toHaveLength(0);
    vi.resetModules();
    vi.stubGlobal("window", {});
    expect(await (await import("@/lib/ready-cue")).playChime()).toBe(false);
  });

  it("is off until turned on, and a phone without vibrate stays still", async () => {
    const { readyCueOn, vibrateReady } = await import("@/lib/ready-cue");
    expect(readyCueOn()).toBe(false);
    vi.stubGlobal("navigator", {});
    expect(vibrateReady()).toBe(false);
    const vibrate = vi.fn(() => true);
    vi.stubGlobal("navigator", { vibrate });
    expect(vibrateReady()).toBe(true);
    expect(vibrate).toHaveBeenCalledOnce();
  });
});

describe("the tab icon's dot", () => {
  const link = (attrs: Record<string, string>) => {
    const a = new Map(Object.entries(attrs));
    return {
      getAttribute: (k: string) => a.get(k) ?? null,
      setAttribute: (k: string, v: string) => void a.set(k, v),
      removeAttribute: (k: string) => void a.delete(k),
    };
  };

  it("draws from the SVG icon when there is one", () => {
    expect(sourceIcon([link({ href: "/favicon.ico" }), link({ href: "/icon.svg?x=1", type: "image/svg+xml" })])).toBe("/icon.svg?x=1");
    expect(sourceIcon([link({ href: "/favicon.ico" })])).toBe("/favicon.ico");
    expect(sourceIcon([])).toBeNull();
    // Already showing the dot: still the page's own icon.
    expect(sourceIcon([link({ href: "data:image/png;base64,x", [OWN_HREF]: "/icon.svg" })])).toBe("/icon.svg");
  });

  it("points every icon at the dot and puts each one's own back", () => {
    const links = [link({ href: "/favicon.ico" }), link({ href: "/icon.svg" })];
    pointIconsAt(links, "data:dot");
    pointIconsAt(links, "data:dot");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["data:dot", "data:dot"]);
    restoreIcons(links);
    expect(links.map((l) => [l.getAttribute("href"), l.getAttribute(OWN_HREF)])).toEqual([
      ["/favicon.ico", null],
      ["/icon.svg", null],
    ]);
  });

  it("keeps the dot inside the icon's corner", () => {
    const d = dotCircle(64);
    expect(d.x + d.r + d.ring).toBeLessThanOrEqual(64);
    expect(d.y - d.r - d.ring).toBeGreaterThanOrEqual(0);
    expect(d.x).toBeGreaterThan(32);
  });
});
