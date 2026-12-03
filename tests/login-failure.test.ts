import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { OAuthButtons, oauthHref, oauthPress } from "@/components/oauth-buttons";
import { OAUTH_NEXT_MAX, shortNext } from "@/lib/safe-redirect";
import { FetchTimeoutError } from "@/lib/fetch-within";
import { loginFailure } from "@/lib/login-failure";
import { isNetworkError, NETWORK_WORDS, plainErrorMessage } from "@/lib/network-error";
import { toastError } from "@/lib/refusals";

// The sign-in form never keeps a spinner: a dropped connection, a slow answer or an error with no words each come back
// as plain words. The Google and GitHub buttons show the one on its way and wait for it.

describe("plain words for a dropped connection", () => {
  it("knows the browsers' own words for a request that never got an answer", () => {
    for (const m of ["Failed to fetch", "NetworkError when attempting to fetch resource.", "Load failed", "Network request failed", "The network connection was lost."]) {
      expect(isNetworkError(new TypeError(m))).toBe(true);
    }
    expect(isNetworkError(new TypeError("Failed to fetch (studio.example)"))).toBe(true);
    expect(isNetworkError(new Error("Wrong email or password."))).toBe(false);
    expect(isNetworkError(null)).toBe(false);
    // A server's or ComfyUI's own words that only contain the browsers' words are not a dropped connection.
    expect(isNetworkError(new Error("Failed to fetch"))).toBe(false);
    expect(isNetworkError(new TypeError("Failed to fetch image from https://example.com/a.png"))).toBe(false);
    expect(isNetworkError("Load failed")).toBe(false);
  });

  it("keeps a server's own words that mention a failed load", () => {
    for (const m of ["Model load failed", "LoRA load failed: file not found", "Checkpoint load failed: file is corrupt"]) {
      expect(plainErrorMessage(new Error(m))).toBe(m);
    }
    const spy = vi.spyOn(toast, "error").mockImplementation(() => 1);
    toastError(new Error("Model load failed"));
    expect(spy.mock.calls[0][0]).toBe("Model load failed");
    spy.mockRestore();
  });

  it("says a dropped connection plainly, keeps other messages, and falls back when there are none", () => {
    expect(plainErrorMessage(new TypeError("Failed to fetch"))).toBe(NETWORK_WORDS);
    expect(plainErrorMessage(new Error("This picture is too big."), "x")).toBe("This picture is too big.");
    expect(plainErrorMessage(new Error("  "), "Upload failed")).toBe("Upload failed");
    expect(plainErrorMessage(null, "Upload failed")).toBe("Upload failed");
    // A string (a transport's own words) is kept as it is.
    expect(plainErrorMessage("Load failed")).toBe("Load failed");
    expect(plainErrorMessage("", "That change didn't come through.")).toBe("That change didn't come through.");
  });

  it("toastError shows the plain words", () => {
    const spy = vi.spyOn(toast, "error").mockImplementation(() => 1);
    toastError(new TypeError("Failed to fetch"));
    toastError(new Error(""), "Couldn't save");
    expect(spy.mock.calls.map((c) => c[0])).toEqual([NETWORK_WORDS, "Couldn't save"]);
    spy.mockRestore();
  });
});

describe("loginFailure", () => {
  it("a dropped connection or a slow answer says so, never a raw error", () => {
    expect(loginFailure("login", { thrown: new TypeError("Failed to fetch") })).toEqual({ message: NETWORK_WORDS, taken: false });
    expect(loginFailure("signup", { thrown: new FetchTimeoutError("/api/auth/signup", 30_000) }).message).toMatch(/taking a while/);
    expect(loginFailure("owner", { thrown: new Error("boom") }).message).toBe("We couldn't log you in. Try again in a moment.");
  });

  it("keeps the server's own words, and offers Log in instead for a taken email", () => {
    expect(loginFailure("login", { status: 401, error: "Wrong email or password." })).toEqual({ message: "Wrong email or password.", taken: false });
    expect(loginFailure("signup", { status: 409, error: "That email has an account. Log in instead." })).toEqual({ message: "That email has an account. Log in instead.", taken: true });
  });

  it("an answer with no words (a proxy's error page) gets calm ones", () => {
    expect(loginFailure("signup", { status: 502 })).toEqual({ message: "Something went wrong. Try again in a moment.", taken: false });
    expect(loginFailure("login", { status: 500, error: { nested: true } }).message).toBe("We couldn't log you in. Try again in a moment.");
    expect(loginFailure("login", { status: 429 }).message).toMatch(/in a minute/);
  });
});

describe("Continue with Google or GitHub", () => {
  const press = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  it("goes on the first press, waits on a second, and lets a new-tab press through", () => {
    expect(oauthPress(null, press)).toBe("go");
    expect(oauthPress("google", press)).toBe("wait");
    expect(oauthPress("google", { ...press, metaKey: true })).toBe("new-tab");
    expect(oauthPress(null, { ...press, ctrlKey: true })).toBe("new-tab");
    expect(oauthPress(null, { ...press, button: 1 })).toBe("new-tab");
  });

  it("renders a full-height link per provider, nothing without providers", () => {
    const html = renderToStaticMarkup(createElement(OAuthButtons, { providers: ["google", "github"], next: "/image?x=1", mode: "signup", size: "sm" }));
    expect(html).toContain("Continue with Google");
    expect(html).toContain("Continue with GitHub");
    expect(html).toContain(`href="/api/auth/oauth/google?mode=signup&amp;next=%2Fimage%3Fx%3D1"`);
    expect(html).toContain("pointer-coarse:h-11");
    expect(renderToStaticMarkup(createElement(OAuthButtons, { providers: [], next: "/", mode: "login" }))).toBe("");
  });

  it("keeps where to come back short enough for the sign-in cookie", () => {
    expect(shortNext("/image?prompt=a+red+coat&model=flux")).toBe("/image?prompt=a+red+coat&model=flux");
    // A long Recreate prompt is left out (the guest's draft keeps it in the browser); other settings stay.
    const long = `/video?${new URLSearchParams({ prompt: "slow pan, ".repeat(400), model: "h3" })}`;
    expect(long.length).toBeGreaterThan(OAUTH_NEXT_MAX);
    expect(shortNext(long)).toBe("/video?model=h3");
    expect(shortNext(`/video?${new URLSearchParams({ other: "x".repeat(2000) })}`)).toBe("/video");
    expect(shortNext(`/${"a".repeat(2000)}`)).toBe("/");
    expect(oauthHref("google", long, "signup")).toBe("/api/auth/oauth/google?mode=signup&next=%2Fvideo%3Fmodel%3Dh3");
  });
});
