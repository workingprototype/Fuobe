import { Skeleton } from "@/components/ui/skeleton";
import { ToolSkeleton } from "@/components/skeletons";

/** Color grading's bar, the large drop stage and the looks panel beside it, where the page draws them. */
export default function Loading() {
  return (
    <ToolSkeleton title="Color grading" badge="Free · runs in your browser" plain className="lg:h-content">
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-3 sm:px-6 lg:flex-row">
        <Skeleton className="min-h-[max(40vh,413px)] rounded-xl md:min-h-[40vh] lg:flex-1" />
        <div className="flex w-full shrink-0 flex-col gap-3 rounded-xl border bg-card p-4 lg:w-[340px]">
          <div className="grid grid-cols-4 gap-1.5">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="aspect-square rounded-md" />
            ))}
          </div>
          <Skeleton className="h-24 w-full rounded-lg" />
        </div>
      </div>
    </ToolSkeleton>
  );
}
