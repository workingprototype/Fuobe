"use client";

import { useEffect, useState } from "react";
import { isChunkLoadError, reloadForNewBuild, shouldReloadFor } from "@/lib/chunk-reload";

/* Its own page (it replaces the root layout), so its own few styles: the app's colours, light or dark as the system is. */
const CSS = `
:root { color-scheme: light dark; --bg: #ffffff; --fg: #1e1e1f; --muted: #6e6e71; --brand: #5d4bdb; --faint: rgb(93 75 219 / 8%); --brand-text: #513dc5; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #121213; --fg: #fafafb; --muted: #a9a9ab; --brand: #6a5ee7; --faint: rgb(106 94 231 / 14%); --brand-text: #9ea0fa; }
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100svh; display: grid; place-items: center; background: var(--bg); color: var(--fg);
  font: 15px/1.5 Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; -webkit-font-smoothing: antialiased; }
main { width: 100%; max-width: 520px; padding: 24px 24px 12vh; text-align: center; }
.mark { display: inline-grid; place-items: center; width: 48px; height: 48px; border-radius: 16px; background: var(--faint); color: var(--brand-text);
  font: 400 26px/1 "Instrument Serif", Georgia, serif; }
h1 { margin: 20px 0 0; font: 400 34px/1.15 "Instrument Serif", Georgia, serif; text-wrap: balance; }
p { margin: 8px 0 0; color: var(--muted); text-wrap: pretty; }
.actions { margin-top: 28px; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
.btn { display: inline-flex; align-items: center; justify-content: center; min-height: 40px; padding: 0 16px; border-radius: 10px; font: inherit; font-weight: 500;
  border: 1px solid transparent; cursor: pointer; text-decoration: none; }
.primary { background: var(--brand); color: #fff; }
.primary:hover { filter: brightness(1.08); }
.outline { background: transparent; color: var(--fg); border-color: color-mix(in oklab, var(--fg) 18%, transparent); }
.outline:hover { background: color-mix(in oklab, var(--fg) 6%, transparent); }
.btn:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
@media (pointer: coarse) { .btn { min-height: 44px; } }
.ref { margin-top: 12px; font-size: 12px; }
`;

/**
 * When even the app's frame fails to draw: a calm page with Try again and Home. A code file a newer build replaced
 * loads the page again instead (once a minute at most, src/lib/chunk-reload.ts).
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  const [reloading] = useState(() => shouldReloadFor(error));
  useEffect(() => {
    if (reloading) reloadForNewBuild();
    else console.error(error);
  }, [reloading, error]);
  const digest = error && typeof error === "object" && "digest" in error ? String((error as { digest?: string }).digest ?? "") : "";
  const again = isChunkLoadError(error) ? () => window.location.reload() : retry;
  return (
    <html lang="en">
      <head>
        <title>{reloading ? "Loading · Fuobe" : "Something went wrong · Fuobe"}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <style>{CSS}</style>
      </head>
      <body>
        <main>
          <span className="mark" aria-hidden>
            F
          </span>
          {reloading ? (
            <>
              <h1>Loading the newest version</h1>
              <p>Fuobe was just updated. One moment.</p>
            </>
          ) : (
            <>
              <h1>Something went wrong</h1>
              <p>This page didn&apos;t load. Your work is safe: try again, or go back to Home.</p>
              <div className="actions">
                <button type="button" className="btn primary" onClick={again}>
                  Try again
                </button>
                {/* A plain link on purpose: a full page load draws the frame fresh. */}
                {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
                <a className="btn outline" href="/">
                  Back to Home
                </a>
              </div>
              {digest && <p className="ref">Reference {digest}</p>}
            </>
          )}
        </main>
      </body>
    </html>
  );
}
