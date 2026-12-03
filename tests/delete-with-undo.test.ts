import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createDeleteStore, defaultKeptText, defaultPendingText, DELETE_SAFETY_MS, deleteWithUndo, useDeleteWithUndo, useWaitingDeletes } from "@/components/use-delete-with-undo";
import { DELETE_WAIT_MS, flushWaitingDeletes } from "@/lib/delete-later";

// A delete with a moment to undo: the ids wait (hidden from lists), then go; Undo keeps them; leaving the page (pagehide,
// or the tab hidden) sends them at once with leaving set (fetch keepalive). The page is listened to only while
// something waits.

class FakeDocument extends EventTarget {
  visibilityState: "visible" | "hidden" = "visible";
}

describe("the wait list", () => {
  let win: EventTarget;
  let doc: FakeDocument;
  beforeEach(() => {
    vi.useFakeTimers();
    win = new EventTarget();
    doc = new FakeDocument();
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends the delete once the wait is over", () => {
    const store = createDeleteStore();
    const send = vi.fn();
    store.use(send);
    const seen = vi.fn();
    store.subscribe(seen);
    store.queue.schedule(["a", "b"]);
    expect([...store.queue.waiting()]).toEqual(["a", "b"]);
    expect(seen).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(DELETE_WAIT_MS - 1);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledWith(["a", "b"], { leaving: false });
    expect(store.queue.waiting().size).toBe(0);
  });

  it("keeps them on Undo", () => {
    const store = createDeleteStore(1000);
    const send = vi.fn();
    store.use(send);
    const token = store.queue.schedule(["a"]);
    expect(store.queue.undo(token)).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(send).not.toHaveBeenCalled();
    expect(store.queue.undo(token)).toBe(false);
  });

  it("sends at once, kept alive, when the page is left or hidden", () => {
    const store = createDeleteStore();
    const send = vi.fn();
    store.use(send);
    store.queue.schedule(["a"]);
    win.dispatchEvent(new Event("pagehide"));
    expect(send).toHaveBeenCalledWith(["a"], { leaving: true });
    store.queue.schedule(["b"]);
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(send).toHaveBeenCalledTimes(1);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(send).toHaveBeenLastCalledWith(["b"], { leaving: true });
    vi.advanceTimersByTime(DELETE_WAIT_MS);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("listens to the page only while something waits, and sends with the latest function", () => {
    const add = vi.spyOn(win, "addEventListener");
    const remove = vi.spyOn(win, "removeEventListener");
    const store = createDeleteStore();
    expect(add).not.toHaveBeenCalled();
    const first = vi.fn();
    const latest = vi.fn();
    store.use(first);
    store.queue.schedule(["a"]);
    store.queue.schedule(["b"]);
    expect(add).toHaveBeenCalledTimes(1);
    store.use(latest);
    vi.advanceTimersByTime(DELETE_WAIT_MS);
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith("pagehide", expect.any(Function));
  });
});

describe("the hook", () => {
  it("says what is happening in plain words", () => {
    expect(defaultPendingText(1)).toBe("Deleting");
    expect(defaultPendingText(3)).toBe("Deleting 3");
    expect(defaultKeptText(1)).toBe("Kept");
    expect(defaultKeptText(3)).toBe("Kept all 3");
  });

  it("renders with nothing waiting on the server, shared by key or its own", () => {
    function Probe({ k }: { k?: string }) {
      const own = useDeleteWithUndo(() => {}, { key: k });
      const shared = useWaitingDeletes("probe");
      return createElement("i", null, `${own.waiting.size}/${shared.size}/${typeof own.remove}`);
    }
    expect(renderToStaticMarkup(createElement(Probe, {}))).toBe("<i>0/0/function</i>");
    expect(renderToStaticMarkup(createElement(Probe, { k: "probe" }))).toBe("<i>0/0/function</i>");
  });
});

describe("the toast drives the send", () => {
  type Opts = { id: string; duration?: number; action?: { onClick: (e: { preventDefault: () => void }) => void }; onAutoClose?: () => void; onDismiss?: () => void };
  let win: EventTarget;
  let doc: FakeDocument;
  let shown: { text: string; o: Opts }[];
  const last = () => shown[shown.length - 1];
  const click = (o: Opts) => {
    const e = { preventDefault: vi.fn() };
    o.action!.onClick(e);
    return e;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    win = new EventTarget();
    doc = new FakeDocument();
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    shown = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const setup = (id: string) => {
    const store = createDeleteStore(DELETE_WAIT_MS + DELETE_SAFETY_MS);
    const send = vi.fn();
    store.use(send);
    const restore = vi.fn();
    const d = deleteWithUndo(store, { toastId: id, restore }, (text, o) => shown.push({ text, o: o as Opts }));
    return { store, send, restore, d };
  };

  it("keeps Undo working for as long as the toast shows (paused under the pointer or keyboard)", () => {
    const { send, restore, d } = setup("paused");
    d.remove(["a"]);
    const pending = last().o;
    expect(pending.duration).toBe(DELETE_WAIT_MS);
    // The toast is paused: its own time is long past, and nothing was sent.
    vi.advanceTimersByTime(DELETE_WAIT_MS * 3);
    expect(send).not.toHaveBeenCalled();
    const e = click(pending);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(restore).toHaveBeenCalledWith(["a"]);
    expect(last()).toMatchObject({ text: "Kept", o: { action: undefined, onAutoClose: undefined, onDismiss: undefined } });
    // Its close afterwards sends nothing.
    pending.onAutoClose!();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends when the toast closes, once, and says so when Undo comes too late", () => {
    const { send, restore, d } = setup("closes");
    d.remove(["a"]);
    const pending = last().o;
    pending.onAutoClose!();
    pending.onDismiss!();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(["a"], { leaving: false });
    click(pending);
    expect(restore).not.toHaveBeenCalled();
    expect(last()).toMatchObject({ text: "Already deleted", o: { action: undefined } });
  });

  it("takes Undo off the toast once the hidden page sent them, and says nothing of how it went before the answer", () => {
    const { send, d } = setup("hidden");
    d.remove(["a", "b"]);
    const pending = last().o;
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(send).toHaveBeenCalledWith(["a", "b"], { leaving: true });
    expect(last()).toMatchObject({ text: "Deleting 2", o: { id: "hidden", action: undefined, onAutoClose: undefined } });
    pending.onAutoClose!();
    expect(send).toHaveBeenCalledTimes(1);
    // The answer says it (deleteFn's say).
    d.say("Deleted 2");
    expect(last()).toMatchObject({ text: "Deleted 2", o: { action: undefined } });
  });

  it("sends anyway after the safety wait, with no Undo left", () => {
    const { send, d } = setup("safety");
    d.remove(["a"]);
    vi.advanceTimersByTime(DELETE_WAIT_MS + DELETE_SAFETY_MS);
    expect(send).toHaveBeenCalledTimes(1);
    expect(last()).toMatchObject({ text: "Deleting", o: { action: undefined } });
  });

  it("a delete for good sent from a hidden page says how it went: done, or not taken", async () => {
    const { answeredText } = await import("@/components/studio/delete-for-good");
    expect(answeredText(1, 0)).toBe("Deleted for good");
    expect(answeredText(3, 0)).toBe("Deleted 3 for good");
    expect(answeredText(0, 1)).toBe("It couldn't be deleted. Try again.");
    expect(answeredText(0, 2)).toBe("These 2 couldn't be deleted. Try again.");
    expect(answeredText(2, 1)).toBe("Deleted 2 for good. 1 couldn't be deleted. Try again.");
  });

  it("a second delete joins the toast, and its Undo keeps both", () => {
    const { send, restore, d } = setup("joins");
    d.remove(["a"]);
    d.remove(["b"]);
    expect(last().text).toBe("Deleting 2");
    click(last().o);
    expect(restore).toHaveBeenCalledWith(["a", "b"]);
    expect(last().text).toBe("Kept all 2");
    vi.advanceTimersByTime(DELETE_WAIT_MS + DELETE_SAFETY_MS);
    expect(send).not.toHaveBeenCalled();
  });

  it("say() waits while a delete is in the toast", () => {
    const { d } = setup("say");
    d.remove(["a"]);
    const n = shown.length;
    d.say("Deleted for good");
    expect(shown.length).toBe(n);
    last().o.onAutoClose!();
    d.say("Deleted for good");
    expect(last()).toMatchObject({ text: "Deleted for good", o: { action: undefined } });
  });
});

describe("signing out", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends the waiting deletes and waits for them before the session ends", async () => {
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", new FakeDocument());
    const order: string[] = [];
    const store = createDeleteStore();
    let answer = () => {};
    store.use((ids, { leaving }) => {
      order.push(`delete ${ids.join(",")} ${leaving ? "kept alive" : ""}`.trim());
      return new Promise<void>((r) => (answer = r));
    });
    store.queue.schedule(["a"]);
    const done = flushWaitingDeletes().then(() => order.push("flushed"));
    await Promise.resolve();
    expect(order).toEqual(["delete a kept alive"]);
    answer();
    await done;
    expect(order).toEqual(["delete a kept alive", "flushed"]);
    expect(store.queue.waiting().size).toBe(0);
  });

  it("signOut sends them before asking the server to sign out", async () => {
    const calls: string[] = [];
    const store = createDeleteStore();
    store.use((ids) => fetch(`/api/generations/${ids[0]}?forever=1`, { method: "DELETE", keepalive: true }));
    vi.stubGlobal("window", Object.assign(new EventTarget(), { location: { href: "https://example.test/library", reload: () => calls.push("reload"), replace: () => calls.push("reload") } }));
    vi.stubGlobal("document", new FakeDocument());
    vi.stubGlobal("localStorage", { setItem: () => {} });
    vi.stubGlobal("fetch", async (url: string, o?: RequestInit) => {
      calls.push(`${o?.method ?? "GET"} ${url}`);
      return new Response(null, { status: 200 });
    });
    store.queue.schedule(["g1"]);
    const { signOut } = await import("@/lib/api");
    await signOut();
    expect(calls).toEqual(["DELETE /api/generations/g1?forever=1", "POST /api/auth/logout", "reload"]);
  });
});
