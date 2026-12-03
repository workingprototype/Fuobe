"use client";

import { useId, useState, type ReactNode } from "react";
import { useOpenState } from "@/components/ui/disclosure";
import { cn } from "@/lib/utils";

/** A help text's first sentence and the rest ("" when it is one sentence). */
export function splitFirstSentence(text: string): [string, string] {
  const t = text.trim();
  const m = /^([\s\S]+?[.!?…]["'”’)]*)\s+(?=["'“‘(]?[\p{Lu}\p{N}])([\s\S]+)$/u.exec(t);
  return m ? [m[1], m[2].trim()] : [t, ""];
}

/**
 * Long help text as its first sentence, with "More" for the rest (and "Less" to fold it again). With an `id`, open or
 * closed is remembered like a Disclosure's. With `children`, `text` is shown whole and the children are the rest (for a
 * rest with a link in it).
 */
export function LearnMore({ text, id, as: Tag = "p", className, children }: { text: string; id?: string; as?: "p" | "span" | "div"; className?: string; children?: ReactNode }) {
  const [first, rest]: [string, ReactNode] = children ? [text, children] : splitFirstSentence(text);
  const [local, setLocal] = useState(false);
  const [stored, setStored] = useOpenState(id ?? "", false);
  const open = id ? stored : local;
  const setOpen = id ? setStored : setLocal;
  const restId = useId();
  return (
    <Tag className={cn("text-[12px] leading-snug text-muted-foreground", className)}>
      {first}
      {rest && (
        <>
          <span id={restId} hidden={!open}>
            {" "}
            {rest}
          </span>{" "}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={restId}
            onClick={() => setOpen(!open)}
            className="relative rounded-sm font-medium text-foreground underline-offset-2 outline-none after:absolute after:-inset-x-1.5 after:-inset-y-1 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 pointer-coarse:after:-inset-3"
          >
            {open ? "Less" : "More"}
          </button>
        </>
      )}
    </Tag>
  );
}
