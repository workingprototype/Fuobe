import { Skeleton } from "@/components/ui/skeleton";
import { ToolBoxSkeleton, ToolHeroSkeleton, ToolSkeleton } from "@/components/skeletons";
import { Steps } from "@/components/shorts/ui";

/** Shorts Studio's bar and opening words, then its presets and the setup card, where the page draws them. */
export default function Loading() {
  return (
    <ToolSkeleton title="Shorts Studio">
      <div className="mx-auto w-full max-w-[1240px] min-w-0 flex-1 px-4 pb-28 sm:px-6 lg:pb-16">
        <ToolHeroSkeleton className="mx-auto max-w-[720px] pt-8 pb-6 sm:pt-12" eyebrow="Restyle your own footage" heading="Give your footage the spotlight">
          <p className="mx-auto mt-2 max-w-[560px] text-(length:--text-body) leading-[1.7] text-pretty text-muted-foreground">
            Upload a clip up to 2 minutes, pick a look, and get a finished short. <span className="font-medium text-foreground">More</span>
          </p>
          <Steps steps={["Choose preset", "Upload video", "Download"]} current={0} className="mt-5" />
        </ToolHeroSkeleton>
        <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_400px] lg:items-start">
          <div className="min-w-0 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <Skeleton className="h-7 w-40 rounded-lg" />
              <Skeleton className="h-9 w-full rounded-full sm:ml-auto sm:w-64" />
            </div>
            <Skeleton className="h-9 w-72 max-w-full rounded-full" />
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="flex min-w-0 flex-col gap-2 p-1.5">
                  <Skeleton className="aspect-[4/5] w-full rounded-lg" />
                  <Skeleton className="h-3.5 w-2/3" />
                </div>
              ))}
            </div>
          </div>
          <ToolBoxSkeleton className="h-[420px] rounded-2xl sm:rounded-2xl" />
        </div>
      </div>
    </ToolSkeleton>
  );
}
