"use client";

import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { UpdateButton } from "@/components/updates";
import { cn } from "@/lib/utils";

/** The build this page was loaded from (next.config.ts). */
const LOADED = process.env.NEXT_PUBLIC_FUOBE_BUILD;

/** How often an open page asks which build the server runs (and each time the tab comes back into view). */
const EVERY_MS = 3 * 60_000;

/** Whether a plain click on this link should load its page fully (an in-app page of this site, not this one). */
export function loadsFully(e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented">, a: Pick<HTMLAnchorElement, "href" | "target"> & { download?: string }, here: string): boolean {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  if ((a.target && a.target !== "_self") || a.download) return false;
  let to: URL;
  let from: URL;
  try {
    to = new URL(a.href, here);
    from = new URL(here);
  } catch {
    return false;
  }
  return to.origin === from.origin && (to.protocol === "http:" || to.protocol === "https:") && (to.pathname !== from.pathname || to.search !== from.search);
}

let fullLoads = false;

/**
 * Once a newer build is known, the next link to another page loads it fully (the new build's code), instead of an
 * in-app move that could ask for files the server no longer has.
 */
function loadFullyFromNowOn() {
  if (fullLoads) return;
  fullLoads = true;
  document.addEventListener(
    "click",
    (e) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(a instanceof HTMLAnchorElement) || !loadsFully(e, { href: a.href, target: a.target, download: a.hasAttribute("download") ? "1" : "" }, window.location.href)) return;
      // Before the app's own handler (capture), which then leaves the click alone.
      e.preventDefault();
      window.location.assign(a.href);
    },
    true,
  );
}

/**
 * "Update available": shown when the site has a newer version than the one this page was loaded with (a tab left open
 * across a deploy). A click loads the page again, fresh.
 *
 * In the same place, for the install's owner: "Update available · <version>" when a newer Fuobe is out
 * (src/components/updates.tsx), which opens what's new. A page that is older than its server is loaded again first.
 */
export function UpdateAvailable({ className }: { className?: string }) {
  const [newer, setNewer] = useState(false);
  useEffect(() => {
    if (!LOADED) return;
    let done = false;
    const check = async () => {
      if (done || document.visibilityState !== "visible") return;
      try {
        const r = await fetch("/api/version", { cache: "no-store" });
        const { build } = (await r.json()) as { build?: string | null };
        if (!done && build && build !== LOADED) {
          done = true;
          setNewer(true);
          loadFullyFromNowOn();
        }
      } catch {
        // Offline for a moment: the next check asks again.
      }
    };
    const timer = window.setInterval(() => void check(), EVERY_MS);
    const onVisible = () => void check();
    document.addEventListener("visibilitychange", onVisible);
    void check();
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  if (!newer) return <UpdateButton className={className} />;
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full bg-brand-faint px-3 text-[13px] font-medium text-brand-text transition-colors hover:bg-brand-faint-hover focus-visible:ring-4 focus-visible:ring-brand-faint focus-visible:outline-none",
        className,
      )}
      title="A newer version of Fuobe is ready. Load it now."
    >
      <RefreshCw className="size-3.5" />
      Update available
    </button>
  );
}
