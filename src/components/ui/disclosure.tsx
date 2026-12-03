"use client";

import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { hashId, keepInView } from "@/components/use-hash-anchor";
import { cn } from "@/lib/utils";

/*
 * A part of a page that opens with a tap: its button always says what is inside ("Advanced · Seed, negative prompt ·
 * 1 changed"). Open or closed is remembered per id in this browser (and kept in step across its tabs). It opens by
 * itself when it holds something changed, when the address points to it (#id, or an element inside), and when the
 * browser's find-in-page finds words inside (hidden="until-found"). What is inside stays rendered while closed.
 */

export const OPEN_PREFIX = "fuobe:open:";
export const openKey = (id: string) => `${OPEN_PREFIX}${id}`;

const listeners = new Map<string, Set<() => void>>();

/** The remembered choice for this id: true (open), false (closed) or null (never chosen). */
export function readOpen(id: string): boolean | null {
  try {
    const v = localStorage.getItem(openKey(id));
    return v === "1" ? true : v === "0" ? false : null;
  } catch {
    return null;
  }
}

export function writeOpen(id: string, open: boolean): void {
  try {
    localStorage.setItem(openKey(id), open ? "1" : "0");
  } catch {}
  listeners.get(id)?.forEach((l) => l());
}

function subscribe(id: string, cb: () => void) {
  let set = listeners.get(id);
  if (!set) listeners.set(id, (set = new Set()));
  set.add(cb);
  const key = openKey(id);
  const onStorage = (e: StorageEvent) => (e.key === key || e.key === null) && cb();
  window.addEventListener("storage", onStorage);
  return () => {
    set.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

/** The remembered choice, live. Null on the server and while hydrating, so the page hydrates as it was rendered. */
function useStoredOpen(id: string): boolean | null {
  return useSyncExternalStore(
    useCallback((cb: () => void) => subscribe(id, cb), [id]),
    () => readOpen(id),
    () => null,
  );
}

/** Open or closed, remembered under fuobe:open:<id>: `defaultOpen` until the person chooses. */
export function useOpenState(id: string, defaultOpen = false): [boolean, (open: boolean) => void] {
  const stored = useStoredOpen(id);
  const set = useCallback((open: boolean) => writeOpen(id, open), [id]);
  return [stored ?? defaultOpen, set];
}

/** The button's words: "Advanced · Seed, negative prompt · 1 changed". */
export function disclosureLabel(label: string, contents?: string | readonly string[], changed = 0): string {
  const what = typeof contents === "string" ? contents : contents?.filter(Boolean).join(", ");
  return [label, what, changed > 0 ? `${changed} changed` : ""].filter(Boolean).join(" · ");
}

/**
 * Runs while the HTML is parsed (server-rendered pages): applies the remembered choice and an address that points
 * inside before the first paint, so nothing moves when the page hydrates. `canClose` is false while something inside
 * is changed (it stays open).
 */
export function disclosureScript(id: string, canClose: boolean): string {
  return `(function(){try{var r=document.currentScript&&document.currentScript.parentElement;if(!r)return;var id=${JSON.stringify(id).replace(/</g, "\\u003c")};var v=localStorage.getItem(${JSON.stringify(OPEN_PREFIX)}+id);var t=r.querySelector(":scope>button,:scope>h2>button,:scope>h3>button"),c=r.querySelector(':scope>[data-slot="collapsible-content"]');if(!t||!c)return;var h="";try{h=decodeURIComponent(location.hash.slice(1))}catch(e){}var x=h&&document.getElementById(h);var o=h&&(h===id||(x&&c.contains(x)))||v==="1"?true:v==="0"&&${canClose ? "true" : "false"}?false:null;if(o===null)return;var s=o?"open":"closed";if(r.getAttribute("data-state")===s)return;r.setAttribute("data-state",s);t.setAttribute("data-state",s);t.setAttribute("aria-expanded",String(o));c.setAttribute("data-state",s);if(o)c.removeAttribute("hidden");else c.setAttribute("hidden","onbeforematch" in c?"until-found":"")}catch(e){}})()`;
}

export interface DisclosureProps {
  /** Remembered under fuobe:open:<id>; an address ending in #<id> opens it. */
  id: string;
  /** "Advanced", "More", "All 23 actions". */
  label: string;
  /** What is inside, named on the button ("Seed, negative prompt"). */
  contents?: string | readonly string[];
  /** How many settings inside differ from their defaults: said on the button, marked with a dot, and it opens. */
  changed?: number;
  /** Open until the person chooses. */
  defaultOpen?: boolean;
  /** Before the words on the button. */
  icon?: ReactNode;
  /** Heads a section: the button sits in an <h2> or <h3>, the label in a heading's size and what is inside on a line under it. */
  heading?: 2 | 3;
  /** The id of the section around it: an address ending in #<anchor> opens it too, and scrolls to the section. */
  anchor?: string;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  triggerClassName?: string;
  /** Around what is inside (spacing goes here: the outer box is hidden with until-found, which keeps its own margins). */
  contentClassName?: string;
  children: ReactNode;
}

/** The button alone, or inside the heading it is (a section's). */
function wrapHeading(level: 2 | 3 | undefined, trigger: ReactNode): ReactNode {
  if (level === 2) return <h2 className="min-w-0">{trigger}</h2>;
  if (level === 3) return <h3 className="min-w-0">{trigger}</h3>;
  return trigger;
}

export function Disclosure({ id, label, contents, changed = 0, defaultOpen = false, icon, heading, anchor, onOpenChange, className, triggerClassName, contentClassName, children }: DisclosureProps) {
  const stored = useStoredOpen(id);
  // Opened by itself (something changed inside, a link, find-in-page): until the person taps.
  const [forced, setForced] = useState(changed > 0);
  const [seen, setSeen] = useState(changed);
  if (changed !== seen) {
    setSeen(changed);
    if (changed > seen) setForced(true);
  }
  const open = forced || (stored ?? defaultOpen);
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = content.current;
    const found = () => setForced(true);
    el?.addEventListener("beforematch", found);
    let stop: (() => void) | undefined;
    let frame = 0;
    const onHash = () => {
      const h = hashId(window.location.hash);
      const mine = h === id || (!!anchor && h === anchor);
      const target = h && !mine ? document.getElementById(h) : null;
      if (!h || (!mine && !(target && el?.contains(target)))) return;
      setForced(true);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        stop?.();
        const at = target ?? (h === anchor ? document.getElementById(anchor) : null) ?? root.current;
        stop = at ? keepInView(at) : undefined;
      });
    };
    onHash();
    window.addEventListener("hashchange", onHash);
    return () => {
      el?.removeEventListener("beforematch", found);
      window.removeEventListener("hashchange", onHash);
      cancelAnimationFrame(frame);
      stop?.();
    };
  }, [id, anchor]);

  // Closed: hidden="until-found" where the browser has it, so find-in-page reaches what is inside (React writes a
  // plain hidden; one the page's own script already set stays as it is).
  useLayoutEffect(() => {
    const el = content.current;
    if (el && !open && el.getAttribute("hidden") === "" && "onbeforematch" in el) el.setAttribute("hidden", "until-found");
  }, [open]);

  return (
    <Collapsible
      ref={root}
      open={open}
      onOpenChange={(next) => {
        setForced(false);
        writeOpen(id, next);
        onOpenChange?.(next);
      }}
      data-disclosure={id}
      suppressHydrationWarning
      className={cn("min-w-0", className)}
    >
      {wrapHeading(
        heading,
        <CollapsibleTrigger
          suppressHydrationWarning
          className={cn(
            "group/disclosure flex w-full min-w-0 items-center gap-1.5 rounded-md py-1 text-left text-[12px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 pointer-coarse:min-h-11",
            heading && "gap-3 text-foreground hover:text-foreground",
            triggerClassName,
          )}
        >
          {icon}
          {heading ? (
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{label}</span>
              {(disclosureLabel("", contents) || changed > 0) && (
                <span className="mt-0.5 block text-[12.5px] font-normal text-pretty text-muted-foreground">
                  {disclosureLabel("", contents)}
                  {changed > 0 && (
                    <span className="whitespace-nowrap">
                      {disclosureLabel("", contents) ? " · " : ""}
                      {changed} changed
                    </span>
                  )}
                </span>
              )}
            </span>
          ) : (
            // The words wrap on a narrow screen (nothing inside goes unnamed), and "N changed" stays in one piece.
            <span className="min-w-0 text-pretty">
              {disclosureLabel(label, contents)}
              {changed > 0 && <span className="whitespace-nowrap"> · {changed} changed</span>}
            </span>
          )}
          {changed > 0 && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-brand-text" />}
          <ChevronDown
            aria-hidden
            className={cn(
              "ml-auto size-3.5 shrink-0 transition-transform group-data-[state=open]/disclosure:rotate-180 motion-reduce:transition-none",
              heading && "size-4 text-muted-foreground",
            )}
          />
        </CollapsibleTrigger>,
      )}
      <CollapsibleContent ref={content} forceMount hidden={!open} suppressHydrationWarning>
        <div className={cn("pt-3", contentClassName)}>{children}</div>
      </CollapsibleContent>
      <script type={typeof window === "undefined" ? "text/javascript" : "text/plain"} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: disclosureScript(id, changed <= 0) }} />
    </Collapsible>
  );
}
