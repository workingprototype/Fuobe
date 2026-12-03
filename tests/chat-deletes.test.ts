import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendChatDeletes } from "@/components/chat/talk-menu";
import { dropFromLists } from "@/lib/query-lists";

// Deleting chats with Undo: they leave every cached list at once (Chat's `items`, Assist's `threads`), and a delete sent
// while the page is being left goes with keepalive.

describe("dropFromLists", () => {
  it("leaves the ids out of every list under the key, and nothing else", () => {
    const qc = new QueryClient();
    qc.setQueryData(["chat", "threads", ""], { items: [{ id: "a" }, { id: "b" }, { id: "c" }], more: true });
    qc.setQueryData(["chat", "threads", "", true], { items: [{ id: "b" }, { id: "d" }] });
    qc.setQueryData(["chat", "thread", "b"], { id: "b", items: [{ id: "b" }] });
    qc.setQueryData(["assist-chats"], { threads: [{ id: "b" }, { id: "x" }] });
    dropFromLists(qc, ["chat", "threads"], "items", ["b", "c"]);
    expect(qc.getQueryData(["chat", "threads", ""])).toEqual({ items: [{ id: "a" }], more: true });
    expect(qc.getQueryData(["chat", "threads", "", true])).toEqual({ items: [{ id: "d" }] });
    expect(qc.getQueryData(["chat", "thread", "b"])).toEqual({ id: "b", items: [{ id: "b" }] });
    expect(qc.getQueryData(["assist-chats"])).toEqual({ threads: [{ id: "b" }, { id: "x" }] });
    dropFromLists(qc, ["assist-chats"], "threads", ["b"]);
    expect(qc.getQueryData(["assist-chats"])).toEqual({ threads: [{ id: "x" }] });
  });

  it("leaves answers without that list as they are", () => {
    const qc = new QueryClient();
    qc.setQueryData(["chat", "threads", "odd"], { error: "x" });
    dropFromLists(qc, ["chat", "threads"], "items", ["a"]);
    expect(qc.getQueryData(["chat", "threads", "odd"])).toEqual({ error: "x" });
  });
});

describe("sendChatDeletes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("leaving the page, each delete goes with keepalive", () => {
    const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal("fetch", fetch);
    sendChatDeletes(new QueryClient(), ["a", "b"], { leaving: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith("/api/chat/threads/a", { method: "DELETE", keepalive: true });
    expect(fetch).toHaveBeenCalledWith("/api/chat/threads/b", { method: "DELETE", keepalive: true });
  });

  it("otherwise the delete is sent and the chat's own cache goes when it is done", async () => {
    const fetch = vi.fn(() => Promise.resolve(Response.json({ ok: true })));
    vi.stubGlobal("fetch", fetch);
    const qc = new QueryClient();
    qc.setQueryData(["chat", "thread", "a"], { id: "a" });
    sendChatDeletes(qc, ["a"], { leaving: false });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/chat/threads/a");
    expect(init.method).toBe("DELETE");
    expect(init.keepalive).toBeUndefined();
    await vi.waitFor(() => expect(qc.getQueryData(["chat", "thread", "a"])).toBeUndefined());
  });
});
