"use client";

import { Fragment, useId, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from "@/components/ui/command";
import { Disclosure } from "@/components/ui/disclosure";
import { Kbd } from "@/components/ui/kbd";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

/*
 * A row of the first few actions, then every action one tap away ("All 23 actions"): labelled sections in order, a
 * field that finds one by name when there are many, the key that runs one beside it, and a destructive one last after a
 * line. Whether the list is open is remembered (Disclosure).
 */

export interface ActionItem {
  id: string;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  /** The section it is listed in ("Edit", "Sound"). */
  group?: string;
  /** The key that runs it, as shown ("D", "⇧C"). */
  shortcut?: string;
  /** Shown after its name (what it needs to run). */
  aside?: ReactNode;
  onSelect: () => void;
  /** Listed last, after a line, and never in the row. */
  destructive?: boolean;
  disabled?: boolean;
}

/** The section for actions without a group. */
export const OTHER_GROUP = "Other";
/** Above this many actions, the list has a field to find one by name. */
export const FILTER_AT = 10;

/** The row's actions: the first `primary` that aren't destructive, or these ids in this order. */
export function pickPrimary<T extends ActionItem>(actions: readonly T[], primary: number | readonly string[]): T[] {
  if (typeof primary === "number") return actions.filter((a) => !a.destructive).slice(0, Math.max(0, primary));
  return primary.map((id) => actions.find((a) => a.id === id && !a.destructive)).filter((a): a is T => !!a);
}

/** The list's sections: `order` first, then other groups as they come, then actions with no group; destructive ones apart. */
export function actionSections<T extends ActionItem>(actions: readonly T[], order: readonly string[] = []): { sections: { name: string; items: T[] }[]; destructive: T[] } {
  const byName = new Map<string, T[]>();
  for (const a of actions) {
    if (a.destructive) continue;
    const name = a.group || OTHER_GROUP;
    byName.set(name, [...(byName.get(name) ?? []), a]);
  }
  const names = [...order.filter((n) => byName.has(n) && n !== OTHER_GROUP), ...[...byName.keys()].filter((n) => !order.includes(n) && n !== OTHER_GROUP)];
  if (byName.has(OTHER_GROUP)) names.push(OTHER_GROUP);
  return { sections: names.map((name) => ({ name, items: byName.get(name)! })), destructive: actions.filter((a) => a.destructive) };
}

/** Whether an action is found by these words: each word is in its name or its section's, in any order. */
export function matchesAction(a: Pick<ActionItem, "label" | "group">, query: string): boolean {
  const text = `${a.label} ${a.group ?? ""}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.includes(w));
}

export const allActionsLabel = (n: number) => `All ${n} actions`;

export interface ActionSetProps<T extends ActionItem> {
  /** Whether the list is open is remembered under fuobe:open:<id>. */
  id: string;
  actions: readonly T[];
  /** How many lead the row (default 3), or which ids, in order. */
  primary?: number | readonly string[];
  /** Section order. */
  groups?: readonly string[];
  /** Above this many, a field finds an action by name (default FILTER_AT). */
  filterAt?: number;
  /** The row's own buttons (a link, a download); a plain button by default. */
  renderPrimary?: (action: T) => ReactNode;
  className?: string;
}

function Shortcut({ keys }: { keys?: string }) {
  return keys ? <Kbd className="ml-auto pointer-coarse:hidden">{keys}</Kbd> : null;
}

function ActionButton({ action: a, className }: { action: ActionItem; className?: string }) {
  const Icon = a.icon;
  return (
    <Button
      type="button"
      variant={a.destructive ? "ghost" : "secondary"}
      size="sm"
      disabled={a.disabled}
      aria-keyshortcuts={a.shortcut}
      data-action={a.id}
      onClick={a.onSelect}
      className={cn("min-w-0 pointer-coarse:min-h-11", a.destructive && "text-destructive hover:text-destructive", className)}
    >
      {Icon && <Icon />}
      <span className="min-w-0 truncate">{a.label}</span>
      {a.aside}
      <Shortcut keys={a.shortcut} />
    </Button>
  );
}

export function ActionSet<T extends ActionItem>({ id, actions, primary = 3, groups, filterAt = FILTER_AT, renderPrimary, className }: ActionSetProps<T>) {
  const row = pickPrimary(actions, primary);
  // Found ones keep their sections and their order (the field filters, it never re-sorts).
  const [search, setSearch] = useState("");
  const shown = search.trim() ? actions.filter((a) => matchesAction(a, search)) : actions;
  const { sections, destructive } = actionSections(shown, groups);
  const heading = useId();
  const listButton = "w-full justify-start";
  return (
    <div className={cn("min-w-0 space-y-2", className)}>
      {row.length > 0 && <div className="flex flex-wrap gap-2">{row.map((a) => <Fragment key={a.id}>{renderPrimary ? renderPrimary(a) : <ActionButton action={a} />}</Fragment>)}</div>}
      {actions.length > row.length && (
        <Disclosure id={id} label={allActionsLabel(actions.length)}>
          {actions.length > filterAt ? (
            <Command loop shouldFilter={false} label="Actions" className="rounded-none! bg-transparent p-0">
              <CommandInput value={search} onValueChange={setSearch} placeholder="Find an action" aria-label="Find an action" />
              <CommandList className="max-h-none">
                <CommandEmpty>Nothing by that name</CommandEmpty>
                {sections.map((s) => (
                  <CommandGroup key={s.name} heading={s.name}>
                    {s.items.map((a) => (
                      <ListItem key={a.id} action={a} />
                    ))}
                  </CommandGroup>
                ))}
                {destructive.length > 0 && (
                  <>
                    <CommandSeparator />
                    <CommandGroup>
                      {destructive.map((a) => (
                        <ListItem key={a.id} action={a} />
                      ))}
                    </CommandGroup>
                  </>
                )}
              </CommandList>
            </Command>
          ) : (
            <div className="space-y-3">
              {sections.map((s, i) => (
                <div key={s.name} role="group" aria-labelledby={`${heading}-${i}`} className="space-y-1">
                  <p id={`${heading}-${i}`} className="px-1 text-[11px] font-medium text-muted-foreground">
                    {s.name}
                  </p>
                  <div className="grid gap-1">
                    {s.items.map((a) => (
                      <ActionButton key={a.id} action={a} className={cn(listButton, "bg-transparent")} />
                    ))}
                  </div>
                </div>
              ))}
              {destructive.length > 0 && (
                <>
                  <Separator />
                  <div className="grid gap-1">
                    {destructive.map((a) => (
                      <ActionButton key={a.id} action={a} className={listButton} />
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </Disclosure>
      )}
    </div>
  );
}

function ListItem({ action: a }: { action: ActionItem }) {
  const Icon = a.icon;
  return (
    <CommandItem
      value={a.id}
      data-action={a.id}
      disabled={a.disabled}
      onSelect={a.onSelect}
      className={cn("pointer-coarse:min-h-11", a.destructive && "text-destructive data-selected:text-destructive")}
    >
      {Icon && <Icon />}
      <span className="min-w-0 truncate">{a.label}</span>
      {a.aside}
      {a.shortcut && <CommandShortcut className="pointer-coarse:hidden">{a.shortcut}</CommandShortcut>}
    </CommandItem>
  );
}
