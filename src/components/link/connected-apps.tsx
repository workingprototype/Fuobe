"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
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
import { timeAgo } from "@/lib/format";

/** A linked app as GET /api/account/apps lists it (src/server/account-apps.ts connectedApp): never a token. */
interface ConnectedApp {
  id: string;
  name: string;
  /** Null: linked with a typed code (the app gave no address). */
  address: string | null;
  version: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}

/** What an app is called on its row: its address, or its name when it was linked with a code. */
const titleOf = (a: ConnectedApp) => a.address ?? `${a.name}, linked with a code`;

/**
 * Settings → Account → Connected apps: the apps this account let act as it, each with its address, version, when it
 * was added and last used, and Remove (the app stops at once). Shown while this studio links apps.
 */
export function ConnectedApps() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["account-apps"],
    queryFn: async () => {
      const res = await fetch("/api/account/apps", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      return ((await res.json()) as { items: ConnectedApp[] }).items;
    },
    staleTime: 15_000,
  });
  const [removing, setRemoving] = useState<ConnectedApp | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const remove = async (app: ConnectedApp) => {
    setBusy(app.id);
    try {
      const res = await fetch(`/api/account/apps/${encodeURIComponent(app.id)}`, { method: "DELETE" });
      // Gone already (removed in another tab) reads the same: it is no longer connected.
      if (res.status === 204 || res.status === 404) {
        qc.setQueryData<ConnectedApp[]>(["account-apps"], (items) => items?.filter((x) => x.id !== app.id));
        toast("App removed", { description: "It can no longer run on your account." });
      } else toast.error("That app is still connected", { description: "Press Remove once more in a moment." });
    } catch {
      toast.error("We couldn't reach Fuobe", { description: "Check your connection, then press Remove once more." });
    }
    setBusy(null);
    void qc.invalidateQueries({ queryKey: ["account-apps"] });
  };

  return (
    <div className="space-y-2" data-connected-apps>
      <h3 className="text-[13px] font-medium">Connected apps</h3>
      {q.isPending ? (
        <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Loading
        </p>
      ) : q.isError ? (
        <p className="text-[13px] text-muted-foreground">
          Your connected apps will show here in a moment.{" "}
          <button type="button" className="font-medium text-foreground underline underline-offset-4" onClick={() => void q.refetch()}>
            Load them now
          </button>
        </p>
      ) : q.data.length === 0 ? (
        <p className="max-w-xl text-[13px] text-pretty text-muted-foreground">A connected app is another Fuobe you let make runs on your account.</p>
      ) : (
        <ul className="max-w-xl divide-y rounded-lg border">
          {q.data.map((app) => (
            <li key={app.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-[13px] font-medium [overflow-wrap:anywhere]">{titleOf(app)}</p>
                <p className="mt-0.5 text-[12px] [overflow-wrap:anywhere] text-muted-foreground">
                  {[app.version && `Version ${app.version}`, `Added ${timeAgo(app.createdAt)}`, app.lastUsedAt ? `Last used ${timeAgo(app.lastUsedAt)}` : "Not used yet"].filter(Boolean).join(" · ")}
                </p>
              </div>
              <Button size="sm" variant="outline" disabled={busy === app.id} onClick={() => setRemoving(app)} aria-label={`Remove ${titleOf(app)}`}>
                {busy === app.id && <Loader2 className="animate-spin" />} Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <AlertDialog open={!!removing} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">Remove {removing ? titleOf(removing) : "this app"}?</AlertDialogTitle>
            <AlertDialogDescription>It stops running on your account at once. You can link it again any time.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (removing) void remove(removing);
                setRemoving(null);
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
