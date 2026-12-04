"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, Check, Compass, Copy, Home, RefreshCw, RotateCcw, Search, TriangleAlert, Undo2 } from "lucide-react";
import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { useSearchPalette } from "@/components/nav/search-context";
import { PhoneBar } from "@/components/phone-bar";
import { Button } from "@/components/ui/button";
import { isChunkLoadError, reloadForNewBuild, shouldReloadFor } from "@/lib/chunk-reload";
import { copyWithToast } from "@/lib/clipboard";
import { cameFromHere, deadLinkQuery } from "@/lib/dead-link";
import { keyCombo, useModKey } from "@/lib/keys";

/** A calm full-page state (Liner style): serif headline, one muted line, one or two actions. */
export function PageState({
  icon: Icon = Compass,
  title,
  children,
  actions,
  bare,
}: {
  icon?: typeof Compass;
  title: string;
  children?: React.ReactNode;
  actions?: React.ReactNode;
  /** Outside the app frame (no phone header): the whole window. */
  bare?: boolean;
}) {
  return (
    <div className={bare ? "flex min-h-svh min-w-0 flex-col" : "flex min-h-content min-w-0 flex-col"}>
      {!bare && <PhoneBar className="bg-transparent backdrop-blur-none" />}
      <div className="mx-auto flex w-full max-w-[520px] flex-1 flex-col items-center justify-center px-6 pb-[12vh] text-center">
        <span className="grid size-12 place-items-center rounded-2xl bg-brand-faint text-brand-text">
          <Icon className="size-5" />
        </span>
        <h1 className="mt-5 font-heading text-[34px] leading-tight text-balance">{title}</h1>
        {children && <div className="mt-2 text-[15px] text-pretty text-muted-foreground">{children}</div>}
        {actions && <div className="mt-7 flex flex-wrap justify-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

/** Where to send someone from a dead link, based on the section they were in (the first that matches). */
export const SECTIONS: { prefix: string; href: string; label: string }[] = [
  { prefix: "/apps", href: "/apps", label: "Browse apps" },
  { prefix: "/elements", href: "/elements", label: "All elements" },
  { prefix: "/motions", href: "/motions", label: "Camera motions" },
  { prefix: "/effects", href: "/effects", label: "Effects" },
  { prefix: "/library", href: "/library", label: "Your library" },
  { prefix: "/cinema", href: "/cinema", label: "Cinema projects" },
  { prefix: "/canvas", href: "/canvas", label: "Your canvases" },
  { prefix: "/chat/make", href: "/chat/make", label: "Back to Assist" },
  { prefix: "/chat", href: "/chat", label: "Back to Chat" },
  { prefix: "/layers", href: "/layers", label: "Back to Layers" },
  { prefix: "/moodboards", href: "/moodboards", label: "Your moodboards" },
  { prefix: "/kinetic", href: "/kinetic", label: "Back to Kinetic" },
  { prefix: "/genjutsu", href: "/genjutsu", label: "Back to Genjutsu" },
];

/** The section a path is in, for the way back from a dead link there. */
export function sectionOf(pathname: string): (typeof SECTIONS)[number] | undefined {
  return SECTIONS.find((x) => pathname === x.prefix || pathname.startsWith(`${x.prefix}/`));
}

function SectionLink() {
  const pathname = usePathname() ?? "";
  const s = sectionOf(pathname);
  if (!s) return null;
  return (
    <Button asChild variant="outline">
      <Link href={s.href}>
        <ArrowLeft /> {s.label}
      </Link>
    </Button>
  );
}

const TOUCH = "(hover: none) and (pointer: coarse)";
const touchSubscribe = (onChange: () => void) => {
  const mq = window.matchMedia(TOUCH);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
};

/** Whether this is a touch screen without a mouse, after hydration (the server and the first render say no). */
function useTouchScreen(): boolean {
  return useSyncExternalStore(touchSubscribe, () => window.matchMedia(TOUCH).matches, () => false);
}

/** Search, already holding the words of the link that led here. */
function SearchButton() {
  const palette = useSearchPalette();
  return (
    <Button variant="outline" onClick={() => palette.open({ query: deadLinkQuery(window.location.pathname) })}>
      <Search /> Search
    </Button>
  );
}

const noSubscribe = () => () => {};

/** The Navigation API lists only this site's entries (a link followed inside the app counts); else the referrer. */
function cameFromThisSite(): boolean {
  const index = (window as { navigation?: { currentEntry?: { index: number } | null } }).navigation?.currentEntry?.index;
  if (typeof index === "number") return index > 0;
  return cameFromHere(document.referrer, window.location.origin) && window.history.length > 1;
}

/** Back to the page before, when that was on this site (read after hydration: the server has no referrer). */
function GoBackButton() {
  const here = useSyncExternalStore(noSubscribe, cameFromThisSite, () => false);
  if (!here) return null;
  return (
    <Button variant="outline" onClick={() => window.history.back()}>
      <Undo2 /> Go back
    </Button>
  );
}

/** "…or search with Ctrl+K." (⌘K on Apple keyboards); on a touch screen "…or tap Search to find it." */
function SearchHint() {
  const mod = useModKey();
  const touch = useTouchScreen();
  if (touch) return <>It may have moved. Head back to Home, or tap Search to find it.</>;
  return <>It may have moved. Head back to Home, or search with {keyCombo("K", { mod })}.</>;
}

export function NotFoundState({ title = "This page isn’t here", children }: { title?: string; children?: React.ReactNode }) {
  return (
    <PageState
      title={title}
      actions={
        <>
          <GoBackButton />
          <Suspense fallback={null}>
            <SectionLink />
          </Suspense>
          <SearchButton />
          <Button asChild>
            <Link href="/">
              <Home /> Back to Home
            </Link>
          </Button>
        </>
      }
    >
      {children ?? <SearchHint />}
    </PageState>
  );
}

/** "Reference abc123", copied with one tap (for whoever reports the problem). */
function ReferenceButton({ digest }: { digest: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <Button
      variant="ghost"
      size="xs"
      className="mt-3 font-normal text-muted-foreground"
      aria-label={`Copy reference ${digest}`}
      onClick={() => void copyWithToast(digest, "Reference copied").then((ok) => ok && setCopied(true))}
    >
      Reference {digest}
      {copied ? <Check data-icon="inline-end" /> : <Copy data-icon="inline-end" />}
    </Button>
  );
}

/**
 * A page that failed to draw. A code file a newer build replaced (a tab left open across an update) loads the page
 * again at once, fresh; Try again does the same for it, since drawing it again can't fetch the file.
 */
export function ErrorState({
  error,
  retry,
  bare,
  back,
}: {
  error: unknown;
  retry?: () => void;
  bare?: boolean;
  /** The way back to where the person came from, in place of Home. */
  back?: { href: string; label: string };
}) {
  const digest = error && typeof error === "object" && "digest" in error ? String((error as { digest?: string }).digest ?? "") : "";
  const stale = isChunkLoadError(error);
  // Read once: whether this tab may reload now (not again within a minute of the last, so it can't loop).
  const [reloading] = useState(() => shouldReloadFor(error));
  useEffect(() => {
    if (reloading) reloadForNewBuild();
  }, [reloading]);
  if (reloading)
    return (
      <PageState icon={RefreshCw} title="Loading the newest version" bare={bare}>
        Fuobe was just updated. One moment.
      </PageState>
    );
  const again = stale ? () => window.location.reload() : retry;
  return (
    <PageState
      icon={TriangleAlert}
      title="Something went wrong"
      bare={bare}
      actions={
        <>
          {again && (
            <Button onClick={again}>
              <RotateCcw /> Try again
            </Button>
          )}
          <Button asChild variant="outline">
            {back ? (
              <Link href={back.href}>
                <ArrowLeft /> {back.label}
              </Link>
            ) : (
              <Link href="/">
                <Home /> Back to Home
              </Link>
            )}
          </Button>
        </>
      }
    >
      <p>This page didn&apos;t load. Your work is safe: try again, or go back{back ? "" : " to Home"}.</p>
      {digest && <ReferenceButton digest={digest} />}
    </PageState>
  );
}
