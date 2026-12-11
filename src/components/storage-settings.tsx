"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Cloud, HardDrive, Loader2, Pause, Play } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { storageSize } from "@/lib/format";
import type { StorageStatus } from "@/server/storage-move";

type Place = StorageStatus["active"];
type Action = { action: "move"; to: Place } | { action: "pause" | "resume" | "remove-old" };

const STORAGE_KEY = ["storage"] as const;
const NAME: Record<Place, string> = { disk: "This server's disk", s3: "S3-compatible storage" };
const TO: Record<Place, string> = { disk: "this server's disk", s3: "S3-compatible storage" };
const AT: Record<Place, string> = { disk: "on this server's disk", s3: "in S3-compatible storage" };
const ICON = { disk: HardDrive, s3: Cloud } as const;
const files = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "file" : "files"}`;

/** A move that is going on by itself now: the page looks again every 2 seconds. */
const busy = (s: StorageStatus | undefined) => !!s && ((!!s.move && !s.move.paused && s.move.phase !== "switched") || s.waiting > 0);

/** Where the stored files are kept and a move's progress (GET /api/storage, the owner only). The section's line reads it too. */
export function useStorageStatus() {
  return useQuery({
    queryKey: STORAGE_KEY,
    queryFn: async () => {
      const res = await fetch("/api/storage", { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as StorageStatus & { error?: string };
      if (!res.ok) throw new Error(body.error || "We couldn't load where the files are kept. Reload the page");
      return body as StorageStatus;
    },
    refetchInterval: (q) => (busy(q.state.data) ? 2000 : false),
  });
}

/** One fact about the connection: its name, then its value. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 font-medium [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/**
 * Settings → Storage (the owner's): the two places files can be kept, which one is in use, and a move between them
 * (POST /api/storage): its progress, Pause and Resume, and removing the old copies once it has switched over. The
 * connection's secret is never shown, only that it is set.
 */
export function StorageSettings() {
  const qc = useQueryClient();
  const q = useStorageStatus();
  // The question being asked before a move starts, is cancelled, or the old copies go: its words stay while it closes.
  const [asking, setAsking] = useState<{ action: Action; title: string; text: string; yes: string; forGood?: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const act = useMutation({
    mutationFn: async (action: Action) => {
      const res = await fetch("/api/storage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) });
      const body = (await res.json().catch(() => ({}))) as StorageStatus & { error?: string; status?: StorageStatus };
      if (!res.ok) {
        if (body.status) qc.setQueryData(STORAGE_KEY, body.status);
        throw new Error(body.error || "That didn't go through. Try again");
      }
      return body as StorageStatus;
    },
    onSuccess: (status) => qc.setQueryData(STORAGE_KEY, status),
    onError: (e) => toast.error((e as Error).message),
  });

  if (q.isLoading) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (q.isError || !q.data) return <p className="text-[13px] text-destructive">{(q.error as Error | null)?.message ?? "We couldn't load where the files are kept. Reload the page"}</p>;
  const s = q.data;
  const m = s.move;
  const other: Place = s.active === "disk" ? "s3" : "disk";
  const pending = act.isPending;
  // The other place can take the files now: it is connected (the disk always is), and no old copies are being removed.
  const canMove = (other === "disk" || s.s3.ready) && (!m || m.phase === "switched");
  const ask = (action: Action) => {
    if (action.action === "remove-old" && m)
      setAsking({
        action,
        title: "Remove the old copies?",
        text: `Each old copy ${AT[m.from]} is compared with the file in use by its size and SHA-256, then removed for good. A copy that differs is kept.`,
        yes: "Remove the old copies",
        forGood: true,
      });
    else if (action.action === "move" && m?.phase === "copying")
      setAsking({
        action,
        title: `Keep the files ${AT[action.to]}?`,
        text: `The move stops. Fuobe goes on reading and writing ${AT[action.to]}, and the copies made so far stay ${AT[m.to]} until you remove them.`,
        yes: "Cancel the move",
      });
    else if (action.action === "move")
      setAsking({
        action,
        title: `Move the files to ${TO[action.to]}?`,
        text: `Fuobe copies every file and checks each copy, then switches over in one step. Every file stays readable meanwhile, and the copies ${AT[s.active]} stay until you remove them.`,
        yes: "Move the files",
      });
    else return;
    setOpen(true);
  };
  const percent = m && m.bytes > 0 ? Math.min(100, Math.round((m.bytesDone / m.bytes) * 100)) : m && m.files > 0 ? Math.round((m.filesDone / m.files) * 100) : 0;

  return (
    <div className="space-y-4">
      <ul className="overflow-hidden rounded-xl border bg-background">
        {(["disk", "s3"] as const).map((place) => {
          const Icon = ICON[place];
          const inUse = s.active === place;
          return (
            <li key={place} className="flex flex-wrap items-start gap-x-4 gap-y-3 border-b px-4 py-3.5 last:border-b-0">
              <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1 basis-48 space-y-1">
                <p className="text-[14px] font-medium">{NAME[place]}</p>
                {place === "disk" ? (
                  <p className="text-[13px] leading-relaxed text-muted-foreground">The files folder in Fuobe&rsquo;s data folder.</p>
                ) : s.s3.ready ? (
                  <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-[13px]">
                    <Fact label="Endpoint">{s.s3.endpoint}</Fact>
                    <Fact label="Bucket">{s.s3.bucket}</Fact>
                    <Fact label="Key id">{s.s3.keyId}</Fact>
                    <Fact label="Secret">Set</Fact>
                  </dl>
                ) : (
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    {s.s3.problem ? `${s.s3.problem} ` : ""}
                    To connect it, set <code className="text-[12px]">FUOBE_S3_ENDPOINT</code>, <code className="text-[12px]">FUOBE_S3_BUCKET</code>,{" "}
                    <code className="text-[12px]">FUOBE_S3_KEY_ID</code> and <code className="text-[12px]">FUOBE_S3_SECRET</code> where Fuobe runs, then start it again.
                  </p>
                )}
              </div>
              {inUse ? (
                <span className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-muted px-2.5 text-[12px] font-medium">
                  <Check className="size-3.5" aria-hidden /> In use
                </span>
              ) : m?.phase === "copying" ? (
                <span className="inline-flex h-8 shrink-0 items-center text-[12px] text-muted-foreground">Files are moving here</span>
              ) : (
                canMove && (
                  <Button size="sm" variant="secondary" className="shrink-0" disabled={pending} onClick={() => ask({ action: "move", to: place })}>
                    Move files here
                  </Button>
                )
              )}
            </li>
          );
        })}
      </ul>

      {m && (
        <div className="space-y-3 rounded-xl border bg-background p-4" role="group" aria-labelledby="storage-move-title">
          <p id="storage-move-title" className="flex items-center gap-2 text-[14px] font-medium">
            {m.phase !== "switched" && !m.paused && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />}
            {m.phase === "copying" ? `Moving to ${TO[m.to]}` : m.phase === "removing" ? "Removing the old copies" : `Old copies ${AT[m.from]}`}
            {m.paused && m.phase !== "switched" && <span className="rounded-sm bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">Paused</span>}
          </p>
          {m.phase === "copying" && (
            <>
              <Progress value={percent} className="h-1.5" aria-label={`Moving to ${TO[m.to]}`} />
              <p className="text-[13px] leading-relaxed text-muted-foreground tabular-nums" aria-live="polite">
                {m.filesDone.toLocaleString("en-US")} of {files(m.files)} copied and checked · {storageSize(m.bytesDone)} of {storageSize(m.bytes)}
                {m.filesToCheck > 0 && ` · ${files(m.filesToCheck)} to copy again`}
              </p>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                Every file stays readable. Fuobe switches over when all of them are copied and checked, and goes on with the move after a restart.
              </p>
            </>
          )}
          {m.phase === "removing" && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              Each old copy {AT[m.from]} is compared with the file in use by its size and SHA-256, then removed. A copy that differs is kept.
            </p>
          )}
          {m.phase === "switched" && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              Fuobe reads and writes {AT[m.to]}. Copies of the files are still {AT[m.from]}, and stay there until you remove them. Removing them compares each one
              with the file in use by its size and SHA-256 first; a copy that differs is kept.
            </p>
          )}
          {m.stopped && (
            <p role="status" className="rounded-lg bg-muted px-3 py-2 text-[13px] leading-relaxed">
              {m.stopped}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {m.phase !== "switched" &&
              (m.paused ? (
                <Button size="sm" disabled={pending} onClick={() => act.mutate({ action: "resume" })}>
                  <Play /> Resume
                </Button>
              ) : (
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => act.mutate({ action: "pause" })}>
                  <Pause /> Pause
                </Button>
              ))}
            {m.phase === "copying" && (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => ask({ action: "move", to: m.from })}>
                Cancel the move
              </Button>
            )}
            {m.phase === "switched" && (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => ask({ action: "remove-old" })}>
                Remove the old copies
              </Button>
            )}
          </div>
        </div>
      )}

      {s.waiting > 0 && (
        <p className="text-[13px] text-muted-foreground" aria-live="polite">
          {files(s.waiting)} on the way to the storage.
        </p>
      )}

      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asking?.title}</AlertDialogTitle>
            <AlertDialogDescription>{asking?.text}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not now</AlertDialogCancel>
            <AlertDialogAction variant={asking?.forGood ? "destructive" : "default"} onClick={() => asking && act.mutate(asking.action)}>
              {asking?.yes}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
