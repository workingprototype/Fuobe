import { Skeleton } from "@/components/ui/skeleton";
import { ListSkeleton } from "@/components/skeletons";

/** Canvas's title and New canvas, the short intro, then the template grid, where the page draws them. */
export default function Loading() {
  return (
    <ListSkeleton
      title="Canvas"
      header={
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
          <h1 className="min-w-0 flex-1 font-heading text-[34px] leading-tight">Canvas</h1>
          <Skeleton className="h-8 w-32 rounded-full" />
        </div>
      }
      grid="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
      card="aspect-[16/9] rounded-xl"
      cards={6}
      caption
    >
      <Skeleton className="mt-4 h-[326px] w-full rounded-2xl sm:h-[300px] lg:h-[230px]" />
      <Skeleton className="mt-8 mb-4 h-8 w-56 rounded-lg" />
    </ListSkeleton>
  );
}
