"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { GitHubMark } from "@/components/github-mark";
import { GoogleMark } from "@/components/google-mark";
import type { OAuthProviderId } from "@/lib/api";
import { shortNext } from "@/lib/safe-redirect";
import { cn } from "@/lib/utils";

export const PROVIDER_LABEL: Record<OAuthProviderId, string> = { google: "Google", github: "GitHub" };

/** Where "Continue with …" goes: the provider's sign-in, then back to `next` (a path on this site). */
export function oauthHref(p: OAuthProviderId, next: string, mode: "signup" | "login"): string {
  const q = new URLSearchParams({ mode });
  const back = shortNext(next);
  if (back !== "/") q.set("next", back);
  return `/api/auth/oauth/${p}?${q}`;
}

/** How long a pressed button shows that it is on its way before it can be pressed again. */
export const OAUTH_WAIT_MS = 15_000;

/**
 * Whether a press on a provider's link goes on: the first plain press does and marks it as on its way; a second press
 * while one is on its way doesn't. A press that opens a new tab or window (a modifier, the middle button) always goes on
 * and marks nothing.
 */
export function oauthPress(going: OAuthProviderId | null, e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): "go" | "new-tab" | "wait" {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return "new-tab";
  return going ? "wait" : "go";
}

/**
 * "Continue with Google" and "Continue with GitHub": full-page links to the provider (GET /api/auth/oauth/<provider>).
 * The one pressed shows that it is on its way, and a second press waits for it.
 */
export function OAuthButtons({
  providers,
  next,
  mode,
  className,
  size = "lg",
}: {
  providers: OAuthProviderId[];
  next: string;
  mode: "signup" | "login";
  className?: string;
  size?: "lg" | "sm";
}) {
  const [going, setGoing] = useState<OAuthProviderId | null>(null);
  // Back to this page from the provider (the browser's page cache keeps it as it was): the buttons work again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setGoing(null);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
  // Still here a while later (the provider never opened): the buttons work again rather than spin for good.
  useEffect(() => {
    if (!going) return;
    const t = setTimeout(() => setGoing(null), OAUTH_WAIT_MS);
    return () => clearTimeout(t);
  }, [going]);
  if (!providers.length) return null;
  return (
    <div className={cn("grid gap-2.5", className)}>
      {providers.map((p) => (
        <Button key={p} asChild variant="outline" className={cn("w-full gap-2.5", size === "lg" ? "h-11" : "h-9 pointer-coarse:h-11", going && going !== p && "opacity-60")}>
          <a
            href={oauthHref(p, next, mode)}
            aria-busy={going === p || undefined}
            aria-disabled={(!!going && going !== p) || undefined}
            onClick={(e) => {
              const press = oauthPress(going, e);
              if (press === "wait") e.preventDefault();
              else if (press === "go") setGoing(p);
            }}
          >
            {going === p ? <Loader2 className="size-[18px] animate-spin" /> : p === "google" ? <GoogleMark className="size-[18px]" /> : <GitHubMark className="size-[18px]" />}
            {going === p ? `Opening ${PROVIDER_LABEL[p]}…` : `Continue with ${PROVIDER_LABEL[p]}`}
          </a>
        </Button>
      ))}
    </div>
  );
}
