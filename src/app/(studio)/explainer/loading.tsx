import { Skeleton } from "@/components/ui/skeleton";
import { ToolBoxSkeleton, ToolSkeleton } from "@/components/skeletons";

/** Explainer's bar, the composer on the left and the history grid beside it, where the page draws them. */
export default function Loading() {
  return (
    <ToolSkeleton title="Explainer">
      <div className="mx-auto grid w-full max-w-[1240px] min-w-0 flex-1 gap-8 px-4 pt-6 pb-16 sm:px-6 lg:grid-cols-[minmax(0,520px)_minmax(0,1fr)]">
        <ToolBoxSkeleton className="h-[499px] md:h-[370px] lg:h-[452px] lg:self-start" />
        <div className="min-w-0 space-y-4">
          <h2 className="font-heading text-[24px]">History</h2>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="aspect-video rounded-xl" />
            ))}
          </div>
        </div>
      </div>
    </ToolSkeleton>
  );
}
