import { ToolBoxSkeleton, ToolHeroSkeleton, ToolSkeleton } from "@/components/skeletons";

/** Content Factory's bar, opening words and composer, where the page draws them. */
export default function Loading() {
  return (
    <ToolSkeleton title="Content Factory">
      <div className="mx-auto w-full max-w-[1240px] min-w-0 flex-1 px-4 pb-16 sm:px-6">
        <ToolHeroSkeleton
          className="mx-auto max-w-[780px] pt-[5vh] sm:pt-[8vh]"
          subClassName="mx-auto mt-2 max-w-[600px] text-body text-muted-foreground"
          heading="Faceless shorts in the style of a video you love"
          sub="Show it a reference, say what to make, and get a whole series: script, narrator, pictures, motion, music and captions that follow the same pacing and look."
        >
          <ToolBoxSkeleton className="mt-7 h-[526px] sm:h-[408px]" />
        </ToolHeroSkeleton>
      </div>
    </ToolSkeleton>
  );
}
