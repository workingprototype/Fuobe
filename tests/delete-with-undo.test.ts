import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createDeleteStore, defaultKeptText, defaultPendingText, useDeleteWithUndo, useWaitingDeletes } from "@/components/use-delete-with-undo";
import { DELETE_WAIT_MS } from "@/lib/delete-later";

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
