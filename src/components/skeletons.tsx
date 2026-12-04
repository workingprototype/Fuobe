import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { PageHeader, PageShell } from "@/components/page-shell";

/*
 * Route skeletons (loading.tsx). Server components with no data: they are part of each route's
 * prefetched shell, so a click in the menus paints the next page's frame immediately.
 */

/** A studio: sticky title bar, hero line, the pill composer. */
export function StudioSkeleton() {
  return (
    <div className="flex min-h-content min-w-0 flex-col" aria-busy="true" aria-label="Loading">
      <div className="max-md:sticky top-chrome z-20 flex h-14 items-center gap-2 bg-background/85 px-4 sm:px-6">
        <Skeleton className="h-6 w-32 rounded-lg" />
        <Skeleton className="ml-auto h-9 w-44 rounded-full" />
      </div>
      <div className="mx-auto flex w-full max-w-[760px] flex-col items-center px-4 pt-[16vh] sm:px-6">
        <Skeleton className="h-9 w-2/3 max-w-[420px] rounded-xl" />
        <Skeleton className="mt-3 h-4 w-1/2 max-w-[300px]" />
        <div className="mt-10 w-full rounded-[20px] border bg-background p-2.5 shadow-soft sm:rounded-composer">
          <Skeleton className="h-14 w-full rounded-xl bg-muted/60" />
          <div className="mt-2 flex items-center gap-1.5">
            <Skeleton className="h-8 w-28 rounded-full" />
            <Skeleton className="h-8 w-16 rounded-full" />
            <Skeleton className="h-8 w-16 rounded-full" />
            <Skeleton className="ml-auto size-10 rounded-full" />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * A hub mode's body (under the hub's own title bar and tabs, which stay on screen): the hero line and the main box, where
 * every mode has them. Shown only while a mode that wasn't prefetched yet loads.
 */
export function HubBodySkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col items-center px-4 pt-6 sm:px-6 sm:pt-[12vh]" aria-busy="true" aria-label="Loading" data-hub-skeleton>
      <Skeleton className="h-9 w-2/3 max-w-[420px] rounded-xl" />
      <Skeleton className="mt-3 h-4 w-1/2 max-w-[300px]" />
      <div className="mt-10 w-full rounded-[20px] border bg-background p-2.5 shadow-soft sm:rounded-composer">
        <Skeleton className="h-14 w-full rounded-xl bg-muted/60" />
        <div className="mt-2 flex items-center gap-1.5">
          <Skeleton className="h-8 w-28 rounded-full" />
          <Skeleton className="h-8 w-16 rounded-full" />
          <Skeleton className="ml-auto size-10 rounded-full" />
        </div>
      </div>
    </div>
  );
}

export const GALLERY_GRID = "grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5";

/** Gallery body: filter row, category strip, card grid. */
export function GallerySkeleton({ cards = 10 }: { cards?: number }) {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Skeleton className="h-9 w-full rounded-full sm:w-80" />
        <Skeleton className="h-9 w-64 rounded-full sm:ml-auto" />
      </div>
      <div className="flex gap-1 overflow-hidden">
        {Array.from({ length: 9 }, (_, i) => (
          <Skeleton key={i} className="h-8 w-20 shrink-0 rounded-full" />
        ))}
      </div>
      <div className={GALLERY_GRID}>
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className="space-y-2 p-1.5">
            <Skeleton className="aspect-[4/3] rounded-lg" />
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** A gallery page with its real title, so only the cards are placeholders. */
export function GalleryPageSkeleton({ title }: { title: string }) {
  return (
    <PageShell>
      <div className="pb-6">
        <h1 className="font-heading text-[34px] leading-tight">{title}</h1>
        <Skeleton className="mt-2 h-4 w-full max-w-[620px]" />
        <Skeleton className="mt-2 h-4 w-2/3 max-w-[420px]" />
      </div>
      <GallerySkeleton />
    </PageShell>
  );
}

/** A settings-style page: title, description, a few blocks. */
export function PageSkeleton({ title, wide, rows = 4 }: { title?: string; wide?: boolean; rows?: number }) {
  return (
    <PageShell wide={wide}>
      <div aria-busy="true" aria-label="Loading">
        {title ? <PageHeader title={title} /> : <Skeleton className="mb-8 h-10 w-56 rounded-xl" />}
        <div className="space-y-3">
          {Array.from({ length: rows }, (_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-xl" />
          ))}
        </div>
      </div>
    </PageShell>
  );
}

/**
 * A tool page with a title bar of its own (no hub): the real title in the same h-14 bar, then `children`, the page's body.
 * `plain`: a bar that neither sticks nor blurs, as on pages whose bar scrolls away.
 */
export function ToolSkeleton({ title, plain, badge, className, children }: { title: string; plain?: boolean; badge?: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("flex min-w-0 flex-col", className ?? "min-h-content")} aria-busy="true" aria-label="Loading">
      <div className={cn("flex h-14 shrink-0 items-center gap-2 px-4 sm:px-6", !plain && "max-md:sticky top-chrome z-20 bg-background/85 backdrop-blur")}>
        <h1 className="min-w-0 truncate font-heading text-[22px] leading-none">{title}</h1>
        {badge && <span className="ml-2 hidden rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success sm:inline">{badge}</span>}
      </div>
      {children}
    </div>
  );
}

/** A tool's centred opening words over its main box: the page's own words and spacing, so the box lands where the page's does. */
export function ToolHeroSkeleton({
  eyebrow,
  heading,
  sub,
  className,
  subClassName = "mx-auto mt-2 max-w-[560px] text-body text-muted-foreground",
  children,
}: {
  eyebrow?: string;
  heading: string;
  sub?: string;
  className: string;
  subClassName?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cn("text-center", className)}>
      {eyebrow && <p className="text-[12px] font-semibold tracking-[0.14em] text-brand-text uppercase">{eyebrow}</p>}
      <h2 className={cn("font-heading text-display text-balance", eyebrow && "mt-2")}>{heading}</h2>
      {sub && <p className={subClassName}>{sub}</p>}
      {children}
    </div>
  );
}

/** The one large box of a tool (its composer or drop box), in the page's own shape: `className` sets its height and corners. */
export function ToolBoxSkeleton({ className }: { className?: string }) {
  return <Skeleton className={cn("w-full rounded-[20px] border bg-muted/40 sm:rounded-composer", className)} />;
}

/**
 * A list page (PageShell): the real title and line under it (`action`: what sits beside it; `header`: a page's own
 * title row instead), then `children`, then a grid of cards in the page's own grid. `grid`: the page's grid classes;
 * `card`: one card's picture (aspect and corners); `caption`: a line under each picture.
 */
export function ListSkeleton({
  title,
  description,
  header,
  action,
  grid,
  card,
  cards = 10,
  caption,
  children,
}: {
  title: string;
  description?: string;
  header?: React.ReactNode;
  action?: React.ReactNode;
  grid: string;
  card: string;
  cards?: number;
  caption?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <PageShell wide>
      <div aria-busy="true" aria-label="Loading">
        {header ?? <PageHeader title={title} description={description}>{action}</PageHeader>}
        {children}
        <div className={grid}>
          {Array.from({ length: cards }, (_, i) => (
            <div key={i} className="min-w-0">
              <Skeleton className={card} />
              {caption && <Skeleton className="mt-2 h-3.5 w-2/3" />}
            </div>
          ))}
        </div>
      </div>
    </PageShell>
  );
}
