"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Loader2, LogIn } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useHydrated, useStatus, type StatusInfo } from "@/lib/api";
import { copyWithToast } from "@/lib/clipboard";
import { refreshPriceChecks } from "@/lib/hosted";
import { LINK_EVENT, REMOTE_WORDS, accountOn, codePageWords, leadWords, linkedLink, signInTo, signedInAs, signedInTo, type LinkEventDetail, type RemoteCode, type RemoteStatus } from "@/lib/remote-place";
import { cn } from "@/lib/utils";

/**
 * A person's sign-in to the linked Fuobe (src/lib/remote-place.ts), in the browser: the button that starts it, the card
 * that asks for it when a run needs it, the code way, and what is said once signed in. Every call goes to this
 * install's own server (/api/link); the browser only ever opens the linked Fuobe's pages.
 */

type Answer = { remote?: RemoteStatus & { code?: RemoteCode; browser?: boolean }; url?: string; code?: RemoteCode; state?: "linked" | "waiting" | "denied" | "ended"; error?: string };

async function linkCall(body: Record<string, unknown>): Promise<Answer> {
  const res = await fetch("/api/link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const b = (await res.json().catch(() => ({}))) as Answer;
  if (!res.ok) throw new Error(b.error ?? "One moment, then try again.");
  return b;
}

/** A run kept while the browser is away at the sign-in page (this tab only): sent once it is back, signed in. */
const KEPT_RUN = "fuobe:link-run";
const KEPT_MS = 30 * 60_000;

function keepRun(request: { url: string; body: string } | undefined): void {
  try {
    if (request) window.sessionStorage.setItem(KEPT_RUN, JSON.stringify({ ...request, at: Date.now() }));
    else window.sessionStorage.removeItem(KEPT_RUN);
  } catch {
    // No storage in this browser: the draft stays, and Run is pressed once more.
  }
}

function takeRun(): { url: string; body: string } | null {
  try {
    const raw = window.sessionStorage.getItem(KEPT_RUN);
    window.sessionStorage.removeItem(KEPT_RUN);
    const r = raw ? (JSON.parse(raw) as { url?: unknown; body?: unknown; at?: unknown }) : null;
    return r && typeof r.url === "string" && r.url.startsWith("/api/") && typeof r.body === "string" && typeof r.at === "number" && Date.now() - r.at < KEPT_MS ? { url: r.url, body: r.body } : null;
  } catch {
    return null;
  }
}

/** Open the sign-in card (`code`: on the code way). */
export const openLinkCard = (detail: LinkEventDetail = { again: false }): void => void window.dispatchEvent(new CustomEvent<LinkEventDetail>(LINK_EVENT, { detail }));

/** Start a sign-in with the browser: it goes to the linked Fuobe's page and comes back to this one. False: the code way opened instead. */
export async function signInWithBrowser(request?: { url: string; body: string }): Promise<boolean> {
  const a = await linkCall({ action: "start", way: "browser", back: `${window.location.pathname}${window.location.search}` });
  if (a.url) {
    keepRun(request);
    window.location.assign(a.url);
    return true;
  }
  openLinkCard({ again: false, code: true });
  return false;
}

/** The linked Fuobe as the status gives it (undefined: none is linked to this install, or the status isn't here yet). */
export function useRemote(): StatusInfo["remote"] {
  const hydrated = useHydrated();
  const remote = useStatus().data?.remote;
  // (The server renders without the status: the page reads as it did there until it has hydrated.)
  return hydrated ? remote : undefined;
}

/**
 * The lead of a first start: one large button "Use <place name>", the line under it, the code way, and (with `onOwn`)
 * the smaller way to the person's own GPU. Nothing while no Fuobe is linked, or once signed in.
 */
export function UseLinkedFuobe({ remote, onOwn, className }: { remote: RemoteStatus | undefined; onOwn?: () => void; className?: string }) {
  const [going, setGoing] = useState(false);
  if (!remote || remote.state === "linked") return null;
  const again = remote.state === "again";
  const go = async () => {
    setGoing(true);
    try {
      if (!(await signInWithBrowser())) setGoing(false);
    } catch (e) {
      setGoing(false);
      toast((e as Error).message, { id: "link" });
    }
  };
  return (
    <div className={cn("flex min-w-0 flex-col items-start gap-2", className)} data-linked-lead>
      <Button size="lg" className="h-12 max-w-full px-6 text-[15px]" disabled={going} onClick={() => void go()}>
        {going ? <Loader2 className="animate-spin" /> : <LogIn />}
        <span className="truncate">{again ? REMOTE_WORDS.signInAgain : leadWords(remote.placeName)}</span>
      </Button>
      <p className="text-[13px] text-muted-foreground">{again ? REMOTE_WORDS.againText : REMOTE_WORDS.works}</p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
        <button type="button" className="text-brand-text underline-offset-2 hover:underline" onClick={() => openLinkCard({ again, code: true })}>
          {REMOTE_WORDS.useCode}
        </button>
        {onOwn && (
          <button type="button" className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={onOwn}>
            {REMOTE_WORDS.ownGpu}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The sign-in card, mounted once: opened when a run for the linked Fuobe waits for a sign-in, by "Use a code", and when
 * the browser comes back from the sign-in page (`?link=`). Signed in, it says so, and the run that waited is sent.
 */
export function LinkedSignInCard() {
  const qc = useQueryClient();
  const remote = useRemote();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<"ask" | "code" | "done">("ask");
  const [detail, setDetail] = useState<LinkEventDetail>({ again: false });
  const [code, setCode] = useState<RemoteCode | null>(null);
  const [ended, setEnded] = useState(false);
  const [busy, setBusy] = useState(false);
  const detailRef = useRef(detail);
  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  const fresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["status"] });
    void qc.invalidateQueries({ queryKey: ["generations"] });
    refreshPriceChecks(qc);
  }, [qc]);

  /** Signed in: said, and the run that waited is sent. */
  const signedIn = useCallback(
    async (run?: () => Promise<unknown>) => {
      setPhase("done");
      setOpen(true);
      fresh();
      await run?.();
      fresh();
    },
    [fresh],
  );

  const askCode = useCallback(async () => {
    setBusy(true);
    setEnded(false);
    try {
      const a = await linkCall({ action: "start", way: "code" });
      if (a.code) setCode(a.code);
      setPhase("code");
    } catch (e) {
      toast((e as Error).message, { id: "link" });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const onAsk = (e: Event) => {
      const d = (e as CustomEvent<LinkEventDetail>).detail;
      setDetail(d);
      setPhase("ask");
      setOpen(true);
      if (d.code) void askCode();
    };
    window.addEventListener(LINK_EVENT, onAsk);
    return () => window.removeEventListener(LINK_EVENT, onAsk);
  }, [askCode]);

  // Back from the sign-in page: the address says how it went, once.
  useEffect(() => {
    const u = new URL(window.location.href);
    const how = u.searchParams.get("link");
    if (!how) return;
    u.searchParams.delete("link");
    window.history.replaceState(window.history.state, "", `${u.pathname}${u.search}${u.hash}`);
    const kept = takeRun();
    if (how === "ok") {
      // Said beside the page (no card over a page that is still loading), then the run that waited is sent.
      void (async () => {
        const now = await fetch("/api/link", { cache: "no-store" })
          .then((r) => (r.ok ? (r.json() as Promise<Answer>) : null))
          .catch(() => null);
        const who = now?.remote;
        toast(who?.name ? signedInAs(who.name) : signedInTo(who?.placeName ?? ""), { id: "link", description: REMOTE_WORDS.library, duration: 8000 });
        fresh();
        if (kept) await fetch(kept.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: kept.body }).catch(() => {});
        fresh();
      })();
    } else if (how === "no") toast(REMOTE_WORDS.notNow, { id: "link" });
    else {
      toast(REMOTE_WORDS.startAgain, { id: "link" });
      // The run that waited is kept for the next try.
      if (kept) keepRun(kept);
    }
  }, [fresh]);

  // The code way: asked every few seconds whether it was typed, while the card shows it.
  useEffect(() => {
    if (!open || phase !== "code" || !code || ended) return;
    let stop = false;
    const timer = setInterval(async () => {
      try {
        const a = await linkCall({ action: "poll" });
        if (stop) return;
        if (a.state === "linked") void signedIn(detailRef.current.run);
        else if (a.state === "denied" || a.state === "ended") setEnded(true);
      } catch {
        // Asked again at the next turn.
      }
    }, 3000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [open, phase, code, ended, signedIn]);

  const close = (next: boolean) => {
    setOpen(next);
    if (!next && phase === "code" && code) void linkCall({ action: "cancel-code" }).catch(() => {});
    if (!next) setCode(null);
  };
  const browser = async () => {
    setBusy(true);
    try {
      if (!(await signInWithBrowser(detail.request))) setBusy(false);
    } catch (e) {
      setBusy(false);
      toast((e as Error).message, { id: "link" });
    }
  };
  if (!remote) return null;
  const place = remote.placeName;
  const page = code ? linkedLink(code.page, remote.origin) : undefined;
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-sm" data-linked-card={phase}>
        {phase === "done" ? (
          <>
            <DialogHeader>
              <div className="mb-1 grid size-10 place-items-center rounded-xl bg-brand-faint text-brand-text">
                <Check className="size-5" />
              </div>
              <DialogTitle>{remote.name ? signedInAs(remote.name) : signedInTo(place)}</DialogTitle>
              <DialogDescription>{REMOTE_WORDS.library}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button size="sm" onClick={() => close(false)}>
                OK
              </Button>
            </DialogFooter>
          </>
        ) : phase === "code" ? (
          <>
            <DialogHeader>
              <DialogTitle>{REMOTE_WORDS.codeTitle}</DialogTitle>
              <DialogDescription>{code ? codePageWords(code.page) : REMOTE_WORDS.codeWaiting}</DialogDescription>
            </DialogHeader>
            {code && !ended && (
              <div className="flex flex-col items-center gap-3">
                <button
                  type="button"
                  onClick={() => void copyWithToast(code.code, "Code copied")}
                  className="inline-flex max-w-full items-center gap-2 rounded-xl bg-muted px-4 py-3 font-mono text-[24px] tracking-[0.12em] ring-1 ring-border hover:bg-accent"
                  aria-label={`Copy the code ${code.code}`}
                  data-linked-code
                >
                  <span className="truncate">{code.code}</span> <Copy className="size-4 shrink-0 text-muted-foreground" />
                </button>
                <p className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
                  <Loader2 className="size-3.5 animate-spin" /> {REMOTE_WORDS.codeWaiting}
                </p>
              </div>
            )}
            {ended && (
              <p className="text-[13px] text-muted-foreground" role="status">
                {REMOTE_WORDS.codeEnded}
              </p>
            )}
            <DialogFooter className="gap-2 sm:justify-between">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void browser()}>
                <LogIn /> {REMOTE_WORDS.signIn}
              </Button>
              {ended || !code ? (
                <Button size="sm" disabled={busy} onClick={() => void askCode()}>
                  {busy && <Loader2 className="animate-spin" />} {REMOTE_WORDS.newCode}
                </Button>
              ) : (
                page && (
                  <Button asChild size="sm">
                    <a href={page} target="_blank" rel="noopener noreferrer">
                      Open the page <ExternalLink />
                    </a>
                  </Button>
                )
              )}
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <div className="mb-1 grid size-10 place-items-center rounded-xl bg-brand-faint text-brand-text">
                <LogIn className="size-5" />
              </div>
              <DialogTitle>{detail.again ? REMOTE_WORDS.againTitle : signInTo(place)}</DialogTitle>
              <DialogDescription>{detail.again ? REMOTE_WORDS.againText : detail.run ? REMOTE_WORDS.draftStays : REMOTE_WORDS.works}</DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2 sm:justify-between">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void askCode()}>
                {REMOTE_WORDS.useCode}
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void browser()}>
                {busy ? <Loader2 className="animate-spin" /> : <LogIn />} {detail.again ? REMOTE_WORDS.signInAgain : REMOTE_WORDS.signIn}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Settings: the person's sign-in to the linked Fuobe. Signed in: the name, the way to the account there, and Sign out.
 * Else the button that signs in. Nothing while no Fuobe is linked.
 */
export function LinkedAccount({ className }: { className?: string }) {
  const qc = useQueryClient();
  const remote = useRemote();
  const [busy, setBusy] = useState(false);
  if (!remote) return null;
  const account = linkedLink(remote.accountUrl, remote.origin);
  const signOut = async () => {
    setBusy(true);
    try {
      await linkCall({ action: "sign-out" });
      toast("Signed out", { id: "link" });
    } catch (e) {
      toast((e as Error).message, { id: "link" });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["status"] });
      refreshPriceChecks(qc);
    }
  };
  return (
    <section aria-label={remote.placeName} className={cn("flex min-w-0 flex-col gap-3 rounded-xl border bg-background p-4 text-left", className)} data-linked-account={remote.state}>
      <div className="min-w-0">
        <h3 className="truncate text-[14px] font-medium">{remote.placeName}</h3>
        {remote.state === "linked" && (
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {remote.name ? `${signedInAs(remote.name)}. ` : ""}
            {REMOTE_WORDS.library}
          </p>
        )}
      </div>
      {remote.state === "linked" ? (
        <div className="flex flex-wrap items-center gap-2">
          {account && (
            <Button asChild variant="secondary" size="sm" className="max-w-full">
              <a href={account} target="_blank" rel="noopener noreferrer">
                <span className="truncate">{accountOn(remote.hostName)}</span> <ExternalLink />
              </a>
            </Button>
          )}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void signOut()}>
            {busy && <Loader2 className="animate-spin" />} {REMOTE_WORDS.signOut}
          </Button>
        </div>
      ) : (
        <UseLinkedFuobe remote={remote} />
      )}
    </section>
  );
}
