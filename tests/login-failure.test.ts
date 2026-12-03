import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { OAuthButtons, oauthPress } from "@/components/oauth-buttons";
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
    expect(isNetworkError(new Error("Wrong email or password."))).toBe(false);
    expect(isNetworkError(null)).toBe(false);
  });

  it("says a dropped connection plainly, keeps other messages, and falls back when there are none", () => {
    expect(plainErrorMessage(new TypeError("Failed to fetch"))).toBe(NETWORK_WORDS);
    expect(plainErrorMessage(new Error("This picture is too big."), "x")).toBe("This picture is too big.");
    expect(plainErrorMessage(new Error("  "), "Upload failed")).toBe("Upload failed");
    expect(plainErrorMessage(null, "Upload failed")).toBe("Upload failed");
    expect(plainErrorMessage("Load failed")).toBe(NETWORK_WORDS);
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
});
