"use client";

import { usePathname } from "next/navigation";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { useModKey } from "@/lib/keys";
import { keyLabel, keySpoken, shortcutGroups, type ShortcutGroup } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useAddedShortcuts } from "./shortcut-registry";

/*
 * Keyboard shortcuts: "?" opens it (search-context.tsx), as do the account menu, the You sheet and the search palette.
 * A dialog on a laptop, a bottom sheet on a phone. Loaded the first time it is opened.
 */

const cap = "h-6 min-w-6 rounded-md border border-b-2 bg-secondary px-1.5 font-sans text-[12px] text-foreground";

function Groups({ groups }: { groups: ShortcutGroup[] }) {
  const mod = useModKey();
  return (
    <div className={cn("grid gap-y-5 md:grid-cols-2 md:items-start md:gap-x-8", groups.length === 3 && "md:grid-rows-[auto_1fr]")}>
      {groups.map((g, i) => (
        // With three groups the second fills the right column, and the keys for everywhere sit under the first.
        <section key={g.id} aria-labelledby={`keys-${g.id}`} className={cn("min-w-0", groups.length === 3 && i === 1 && "md:row-span-2")}>
          <h3 id={`keys-${g.id}`} className="mb-1.5 text-[11px] leading-[14px] font-semibold tracking-[.08em] text-brand-text uppercase">
            {g.title}
          </h3>
          <dl className="divide-y">
            {g.items.map((s) => (
              <div key={s.what} className="flex min-h-9 items-center justify-between gap-3 py-1.5">
                <dt className="min-w-0 text-[13px] text-pretty">{s.what}</dt>
                <dd className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                  {s.keys.map((spec, i) => (
                    <Kbd key={i} className={cap}>
                      <span aria-hidden>{keyLabel(spec, mod)}</span>
                      <span className="sr-only">{keySpoken(spec, mod)}</span>
                    </Kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

const TITLE = "Keyboard shortcuts";

export function ShortcutsSheet({ open, onOpenChange, onCloseAutoFocus }: { open: boolean; onOpenChange: (open: boolean) => void; onCloseAutoFocus?: (e: Event) => void }) {
  const pathname = usePathname();
  const added = useAddedShortcuts();
  const mobile = useIsMobile();
  const groups = shortcutGroups(pathname, added);
  const description = groups.length > 1 ? "Keys for this page first, then the ones that work everywhere." : "Keys that work on every page.";
  if (mobile)
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="bottom" onCloseAutoFocus={onCloseAutoFocus} className="max-h-[88svh] gap-0 rounded-t-2xl pb-[env(safe-area-inset-bottom)]">
          <SheetHeader className="pr-12 pb-2">
            <SheetTitle className="font-sans text-[15px] font-semibold">{TITLE}</SheetTitle>
            <SheetDescription>{description}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
            <Groups groups={groups} />
          </div>
        </SheetContent>
      </Sheet>
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus} className="max-h-[min(720px,calc(100dvh-4rem))] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{TITLE}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Groups groups={groups} />
      </DialogContent>
    </Dialog>
  );
}
