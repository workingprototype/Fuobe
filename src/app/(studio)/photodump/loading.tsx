import { Skeleton } from "@/components/ui/skeleton";
import { ListSkeleton } from "@/components/skeletons";

/** Photodump's title and words, its steps, then the pack grid, where the page draws them. */
export default function Loading() {
  return (
    <ListSkeleton
      title="Photodump"
      description="A whole set of photos of you in one go, from one selfie or a saved character, in a pack of styles."
      grid="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
      card="aspect-[3/4] rounded-xl"
      caption
      action={<Skeleton className="h-8 w-[76px] rounded-full sm:h-9" />}
    >
      <Skeleton className="mb-6 h-8 w-80 max-w-full rounded-full" />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Skeleton className="h-9 w-72 max-w-full rounded-full" />
        <Skeleton className="h-9 w-full rounded-full sm:w-auto sm:max-w-xs sm:flex-1" />
      </div>
    </ListSkeleton>
  );
}
