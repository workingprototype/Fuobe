"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const SPACE_KEY = ["admin", "account-space"] as const;
const URL_ = "/api/admin/site/accounts";

/** What the box holds, as a whole number of GB from 1 (null: not one yet). */
export function spaceGbOf(text: string): number | null {
  const t = text.trim();
  return /^\d{1,6}$/.test(t) && Number(t) >= 1 ? Number(t) : null;
}

/**
 * Settings → Accounts → Space for each account (the owner's): what every account may keep in all, in GB. It is saved
 * with PATCH /api/admin/site/accounts and applies to every account at once.
 */
export function AccountSpace() {
  const id = useId();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: SPACE_KEY,
    queryFn: async () => {
      const res = await fetch(URL_, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { spaceGb?: number; error?: string };
      if (!res.ok || typeof body.spaceGb !== "number") throw new Error(body.error || "We couldn't load the space for each account. Reload the page");
      return body.spaceGb;
    },
  });
  // What was typed since the last save (null: the box shows the saved number).
  const [typed, setTyped] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async (spaceGb: number) => {
      const res = await fetch(URL_, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spaceGb }) });
      const body = (await res.json().catch(() => ({}))) as { spaceGb?: number; error?: string };
      if (!res.ok || typeof body.spaceGb !== "number") throw new Error(body.error || "We couldn't save that. Try again");
      return body.spaceGb;
    },
    onSuccess: (spaceGb) => {
      qc.setQueryData(SPACE_KEY, spaceGb);
      setTyped(null);
      toast.success(`Each account now keeps up to ${spaceGb} GB`);
      // The accounts' own lines name what each may keep.
      void qc.invalidateQueries({ queryKey: ["admin-accounts"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (q.isError) return <p className="text-[13px] text-destructive">{(q.error as Error).message}</p>;
  if (q.data === undefined) return null;
  const text = typed ?? String(q.data);
  const value = spaceGbOf(text);
  const changed = typed !== null && value !== q.data;
  const invalid = typed !== null && value === null;
  return (
    <form
      className="space-y-1.5 rounded-xl border bg-background p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (value !== null && changed) save.mutate(value);
      }}
    >
      <Label htmlFor={id} className="text-[14px] font-medium">
        Space for each account
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          className="w-24 tabular-nums"
          value={text}
          onChange={(e) => setTyped(e.target.value)}
          aria-invalid={invalid}
          aria-describedby={`${id}-hint`}
          disabled={save.isPending}
        />
        <span className="text-[13px] text-muted-foreground" aria-hidden>
          GB
        </span>
        <Button type="submit" size="sm" disabled={!changed || invalid || save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save
        </Button>
      </div>
      <p id={`${id}-hint`} className={invalid ? "text-[13px] leading-relaxed text-destructive" : "text-[13px] leading-relaxed text-muted-foreground"}>
        {invalid
          ? "A whole number of GB, 1 or more."
          : "What each account keeps in all, in GB: its uploads (up to 1 GB of it) and everything it makes. A change applies to every account at once. An account that holds more than the new number keeps its files, and makes room before it adds more."}
      </p>
    </form>
  );
}
