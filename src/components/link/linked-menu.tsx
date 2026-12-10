"use client";

import { useQuery } from "@tanstack/react-query";
import { ExternalLink, LogIn } from "lucide-react";
import { toast } from "sonner";
import { Actionable, BalanceLine, CHIP, DotSlot, useShownStatus } from "@/components/nav/status-chips";
import { LINKED_BALANCE_KEY, useInterest, type HostedBalance } from "@/lib/hosted";
import { REMOTE_WORDS, accountOn, leadWords, linkedLink } from "@/lib/remote-place";
import { cn } from "@/lib/utils";
import { signInWithBrowser } from "./linked-fuobe";

/**
 * The account menu's part for a linked Fuobe: its name, the lines it gives for the person's account there (asked when
 * the menu opens, and again after a run ends), its link and button as they are, and "Your account on <host name>".
 * Not signed in: the way to sign in. Nothing while no Fuobe is linked. Every word about the account is that Fuobe's own.
 */
export function LinkedMenu({ item }: { item?: boolean }) {
  const status = useShownStatus();
  const remote = status?.viewer?.hosted || status?.viewer?.kind === "guest" ? undefined : status?.remote;
  const interest = useInterest();
  const lines = useQuery({
    queryKey: [LINKED_BALANCE_KEY],
    enabled: remote?.state === "linked",
    staleTime: 0,
    refetchOnMount: "always",
    retry: false,
    queryFn: async (): Promise<HostedBalance | null> => {
      const res = await fetch("/api/link?balance=1", { cache: "no-store" });
      if (!res.ok) return null;
      return ((await res.json()) as { balance?: HostedBalance }).balance ?? null;
    },
  });
  if (!remote) return null;
  const b = remote.state === "linked" ? lines.data : null;
  const account = linkedLink(remote.accountUrl, remote.origin);
  const action = linkedLink(b?.action?.url, remote.origin);
  const row = cn(CHIP, "flex-row items-center gap-3");
  const signIn = () => void signInWithBrowser().catch((e) => toast((e as Error).message, { id: "link" }));
  return (
    <div className="flex flex-col" data-linked-menu={remote.state}>
      <div className={cn(CHIP, "px-2.5")}>
        <span className="flex w-full items-center gap-3">
          <DotSlot ok={remote.state === "linked" && !remote.away} />
          <span className="min-w-0 truncate font-medium text-foreground">{remote.placeName}</span>
          {b?.chip && <span className="ml-auto shrink-0">{b.chip}</span>}
        </span>
        {b?.text && <span className="pl-7">{b.text}</span>}
        {b?.sub && <span className="pl-7 text-[11px]">{b.sub}</span>}
      </div>
      {b?.detail.map((d, i) => (
        <BalanceLine key={i} row={d} />
      ))}
      {action && b?.action && (
        <Actionable item={item} className={row}>
          <a href={action} target="_blank" rel="noopener noreferrer">
            <DotSlot ok={undefined} hidden /> <span className="min-w-0 truncate">{b.action.label}</span> <ExternalLink className="ml-auto size-3.5 shrink-0" />
          </a>
        </Actionable>
      )}
      {b?.offer && (
        <Actionable item={item} className={row}>
          <button type="button" disabled={interest.isPending} onClick={() => interest.mutate(b.offer!.key)}>
            <DotSlot ok={undefined} hidden /> <span className="min-w-0 truncate">{b.offer.label}</span>
          </button>
        </Actionable>
      )}
      {remote.state === "linked" ? (
        account && (
          <Actionable item={item} className={row}>
            <a href={account} target="_blank" rel="noopener noreferrer" data-linked-account-link>
              <DotSlot ok={undefined} hidden /> <span className="min-w-0 truncate">{accountOn(remote.hostName)}</span> <ExternalLink className="ml-auto size-3.5 shrink-0" />
            </a>
          </Actionable>
        )
      ) : (
        <Actionable item={item} className={row}>
          <button type="button" onClick={signIn}>
            <LogIn className="size-4 shrink-0" /> <span className="min-w-0 truncate">{remote.state === "again" ? REMOTE_WORDS.signInAgain : leadWords(remote.placeName)}</span>
          </button>
        </Actionable>
      )}
    </div>
  );
}
