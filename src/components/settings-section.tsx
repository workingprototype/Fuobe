"use client";

import { Link2 } from "lucide-react";
import { Disclosure } from "@/components/ui/disclosure";
import { LearnMore } from "@/components/ui/learn-more";
import { sectionStartsOpen, type SectionSummary } from "@/lib/settings-summary";
import { cn } from "@/lib/utils";

/**
 * A section of the owner's Settings: its name and what it is set to now, open with a tap (remembered as
 * settings.<id>). Engine mode and a section that still needs setting up start open; a link to #<id> opens it. Inside:
 * the help (its first sentence, the rest under More) and the controls.
 */
export function SettingsSection({
  id,
  title,
  description,
  more,
  inactive,
  summary,
  children,
}: {
  id: string;
  title: string;
  /** The help text; with `more`, its first part (the rest is `more`). */
  description: string;
  more?: React.ReactNode;
  /** Shown when the current engine mode doesn't use this section. */
  inactive?: string;
  summary?: SectionSummary;
  children: React.ReactNode;
}) {
  return (
    <section id={id} aria-label={title} className="group/section scroll-mt-28 border-b py-3 last:border-b-0 md:scroll-mt-20">
      <Disclosure
        id={`settings.${id}`}
        anchor={id}
        heading={2}
        label={title}
        contents={summary?.text}
        defaultOpen={sectionStartsOpen(id, summary)}
        triggerClassName="py-2"
        contentClassName="grid grid-cols-[minmax(0,1fr)] gap-6 pt-2 pb-5 md:grid-cols-[260px_minmax(0,1fr)]"
      >
        <div className="min-w-0">
          <LearnMore as="p" text={description} className="text-[13px] leading-relaxed">
            {more}
          </LearnMore>
          {inactive && <p className="mt-2 inline-flex rounded-md bg-muted px-2 py-1 text-[12px] text-muted-foreground">{inactive}</p>}
          <a
            href={`#${id}`}
            aria-label={`Link to ${title}`}
            className="mt-2 flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/section:opacity-100 hover:text-foreground focus-visible:opacity-100 pointer-coarse:hidden"
          >
            <Link2 className="size-3.5" />
          </a>
        </div>
        <div className={cn("min-w-0 space-y-5", inactive && "opacity-55")}>{children}</div>
      </Disclosure>
    </section>
  );
}
