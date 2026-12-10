"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpCircle, Copy, Loader2 } from "lucide-react";
import { useId, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useHydrated, useViewer } from "@/lib/api";
import { copyWithToast } from "@/lib/clipboard";
import { releaseDay, shortCommit, updateCommands, updateLabel, type NewerVersion, type UpdateInfo } from "@/lib/updates";
import { cn } from "@/lib/utils";

const UPDATE_KEY = ["update"] as const;
/** How often an open page reads what the install knows of updates (the install itself asks once a day). */
const EVERY_MS = 30 * 60_000;

/**
 * What the install knows of updates, for its owner only: nobody else asks, and nobody else is answered. Nothing while
 * the page takes over the server's HTML (a part of the page that does so late would else find the answer already
 * there, and show what the server didn't send).
 */
export function useUpdates(): { data: UpdateInfo | undefined } {
  const hydrated = useHydrated();
  const owner = !!useViewer().data?.owner;
  const q = useQuery({
    queryKey: UPDATE_KEY,
    queryFn: async () => {
      const res = await fetch("/api/update", { cache: "no-store" });
      if (!res.ok) throw new Error("no answer");
      return (await res.json()) as UpdateInfo;
    },
    enabled: hydrated && owner,
    staleTime: 60_000,
    refetchInterval: EVERY_MS,
    retry: false,
  });
  return { data: hydrated && owner ? q.data : undefined };
}

/**
 * What's new in a newer version, ending with the two commands that update to that version by hand. Closed, it gives
 * the focus back to the button that opened it.
 */
export function WhatsNew({ update, open, onOpenChange, opener }: { update: NewerVersion; open: boolean; onOpenChange: (open: boolean) => void; opener?: RefObject<HTMLButtonElement | null> }) {
  const day = releaseDay(update.date);
  const commands = updateCommands(update.version);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
        data-testid="whats-new"
        onCloseAutoFocus={(e) => {
          if (!opener?.current) return;
          e.preventDefault();
          opener.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-8">What&rsquo;s new</DialogTitle>
          <DialogDescription>
            Fuobe {update.version}
            {day && <> · {day}</>}
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1.5 pl-5 text-[14px] leading-relaxed">
          {update.notes.map((note, i) => (
            <li key={i} className="break-words">
              {note}
            </li>
          ))}
        </ul>
        <DialogFooter className="min-w-0 flex-col items-stretch gap-2 sm:flex-col sm:justify-start">
          <p id="update-by-hand" className="text-[13px] leading-relaxed text-muted-foreground">
            To update, run these two commands in Fuobe&rsquo;s folder, then start Fuobe again.
          </p>
          {/* Copy sits under the commands on a narrow screen, beside them from sm. A command longer than its box goes
              on in a second line, set in from the first, so each command still reads as one. */}
          <div className="flex min-w-0 flex-col items-start gap-2 sm:flex-row">
            <pre aria-labelledby="update-by-hand" tabIndex={0} className="w-full min-w-0 flex-1 overflow-x-auto rounded-lg border bg-background px-3 py-2 font-mono text-[13px] leading-relaxed whitespace-pre-wrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
              {commands.map((command) => (
                <code key={command} className="block pl-[2ch] -indent-[2ch] font-[inherit]">
                  {command}
                </code>
              ))}
            </pre>
            <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => void copyWithToast(commands.join("\n"), "Commands copied")}>
              <Copy /> Copy
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The top bar's "Update available · <version>", for the install's owner when a newer version is out. A press opens
 * what's new. A bar under 400 px wide reads "Update · <version>"; the button's name is the whole line at every width.
 */
export function UpdateButton({ className }: { className?: string }) {
  const newest = useUpdates().data?.newest;
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  if (!newest) return null;
  return (
    <>
      <button
        ref={opener}
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={updateLabel(newest.version)}
        data-testid="update-button"
        className={cn(
          "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-brand-faint px-3 text-[13px] font-medium whitespace-nowrap text-brand-text transition-colors hover:bg-brand-faint-hover focus-visible:ring-4 focus-visible:ring-brand-faint focus-visible:outline-none",
          className,
        )}
      >
        <ArrowUpCircle aria-hidden className="size-3.5" />
        <span className="max-[399px]:hidden">Update available</span>
        <span className="min-[400px]:hidden">Update</span>
        <span>· {newest.version}</span>
      </button>
      <WhatsNew update={newest} open={open} onOpenChange={setOpen} opener={opener} />
    </>
  );
}

/** About's line: "Fuobe <version>" and the commit, as /api/version says them. */
export function AppVersion() {
  const hydrated = useHydrated();
  const q = useQuery({
    queryKey: ["app-version"],
    queryFn: async () => {
      const res = await fetch("/api/version", { cache: "no-store" });
      if (!res.ok) throw new Error("no answer");
      return (await res.json()) as { version?: string; commit?: string | null };
    },
    staleTime: 5 * 60_000,
    retry: false,
  });
  if (!hydrated || !q.data?.version) return null;
  const commit = shortCommit(q.data.commit);
  return (
    <p className="basis-full text-[13px] text-muted-foreground" data-testid="app-version">
      <span className="font-medium text-foreground">Fuobe {q.data.version}</span>
      {commit && (
        <>
          {" · "}commit <span className="font-mono text-[12px]">{commit}</span>
        </>
      )}
    </p>
  );
}

interface Offer {
  tell: boolean;
  share: number;
}
const OFFER_KEY = ["admin", "update-settings"] as const;
const OFFER_URL = "/api/admin/site/updates";

/** What the box holds, as a whole number from 0 to 100 (null: not one yet). */
export function shareOf(text: string): number | null {
  const t = text.trim();
  return /^\d{1,3}$/.test(t) && Number(t) <= 100 ? Number(t) : null;
}

/**
 * Settings → Updates (the owner's): the version this Fuobe runs and the newer one when one is out, then what it
 * answers the Fuobes that ask it for the newest version (saved with PATCH /api/admin/site/updates).
 */
export function UpdatesSettings() {
  const id = useId();
  const qc = useQueryClient();
  const update = useUpdates().data;
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const q = useQuery({
    queryKey: OFFER_KEY,
    queryFn: async () => {
      const res = await fetch(OFFER_URL, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as Partial<Offer> & { error?: string };
      if (!res.ok || typeof body.tell !== "boolean" || typeof body.share !== "number") throw new Error(body.error || "We couldn't load the update settings. Reload the page");
      return { tell: body.tell, share: body.share };
    },
  });
  const [typed, setTyped] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async (patch: Partial<Offer>) => {
      const res = await fetch(OFFER_URL, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      const body = (await res.json().catch(() => ({}))) as Partial<Offer> & { error?: string };
      if (!res.ok || typeof body.tell !== "boolean" || typeof body.share !== "number") throw new Error(body.error || "We couldn't save that. Try again");
      return { tell: body.tell, share: body.share };
    },
    onSuccess: (offer) => {
      qc.setQueryData(OFFER_KEY, offer);
      setTyped(null);
      toast.success("Saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const offer = q.data;
  const text = typed ?? (offer ? String(offer.share) : "");
  const value = shareOf(text);
  const changed = typed !== null && value !== offer?.share;
  const invalid = typed !== null && value === null;
  return (
    <div className="space-y-4">
      {update && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border bg-background p-4" data-testid="updates-now">
          <div className="min-w-0 space-y-0.5">
            <p className="text-[14px] font-medium">Fuobe {update.version}</p>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {update.newest ? updateLabel(update.newest.version) : update.asks ? (update.askedAt ? "This is the newest version." : "Fuobe looks for a newer version once a day.") : "This is the version this Fuobe runs."}
            </p>
          </div>
          {update.newest && (
            <>
              <Button ref={opener} type="button" size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
                What&rsquo;s new
              </Button>
              <WhatsNew update={update.newest} open={open} onOpenChange={setOpen} opener={opener} />
            </>
          )}
        </div>
      )}

      {q.isError && <p className="text-[13px] text-destructive">{(q.error as Error).message}</p>}
      {offer && (
        <div role="group" aria-labelledby={`${id}-group`} className="overflow-hidden rounded-xl border bg-background">
          <p id={`${id}-group`} className="border-b bg-muted/40 px-4 py-2 text-[12px] font-medium tracking-wide text-muted-foreground uppercase">
            For the Fuobes that ask this one
          </p>
          <label htmlFor={`${id}-tell`} className="flex cursor-pointer items-start justify-between gap-4 border-b px-4 py-3.5">
            <span className="min-w-0 space-y-0.5">
              <span className="block text-[14px] font-medium">Tell them about the newest version</span>
              <span className="block text-[13px] leading-relaxed text-muted-foreground">While it&rsquo;s off, each Fuobe that asks is told the version it already has.</span>
            </span>
            <Switch id={`${id}-tell`} className="mt-0.5" checked={offer.tell} disabled={save.isPending} onCheckedChange={(tell) => save.mutate({ tell })} />
          </label>
          <form
            className="space-y-1.5 px-4 py-3.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (value !== null && changed) save.mutate({ share: value });
            }}
          >
            <Label htmlFor={`${id}-share`} className="text-[14px] font-medium">
              Share that is told
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={`${id}-share`}
                inputMode="numeric"
                autoComplete="off"
                className="w-20 tabular-nums"
                value={text}
                onChange={(e) => setTyped(e.target.value)}
                aria-invalid={invalid}
                aria-describedby={`${id}-share-hint`}
                disabled={save.isPending}
              />
              <span className="text-[13px] text-muted-foreground" aria-hidden>
                %
              </span>
              <Button type="submit" size="sm" disabled={!changed || invalid || save.isPending}>
                {save.isPending && <Loader2 className="animate-spin" />}
                Save
              </Button>
            </div>
            <p id={`${id}-share-hint`} className={invalid ? "text-[13px] leading-relaxed text-destructive" : "text-[13px] leading-relaxed text-muted-foreground"}>
              {invalid
                ? "A whole number from 0 to 100."
                : "The share of the Fuobes that ask, from 0 to 100, that are told about the newest version. Each one is in or out by its install id, and one that is in stays in as the share grows."}
            </p>
          </form>
        </div>
      )}
    </div>
  );
}
