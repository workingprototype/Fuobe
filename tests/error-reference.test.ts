import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ErrorState } from "@/components/empty-state";

describe("error page reference", () => {
  it("is a button that copies the reference", () => {
    const html = renderToStaticMarkup(createElement(ErrorState, { error: Object.assign(new Error("x"), { digest: "abc123" }), bare: true }));
    expect(html).toMatch(/<button[^>]*aria-label="Copy reference abc123"[^>]*>Reference (<!-- -->)?abc123/);
  });

  it("shows no reference without a digest", () => {
    const html = renderToStaticMarkup(createElement(ErrorState, { error: new Error("x"), bare: true }));
    expect(html).not.toContain("Reference");
  });
});
