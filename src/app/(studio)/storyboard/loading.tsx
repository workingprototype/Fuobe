import { ToolBoxSkeleton, ToolHeroSkeleton, ToolSkeleton } from "@/components/skeletons";
import { MAX_FRAMES } from "@/lib/catalog/storyboard";

/** Storyboard's bar, opening words and composer, where the page draws them. */
export default function Loading() {
  return (
    <ToolSkeleton title="Storyboard">
      <div className="mx-auto w-full max-w-[1240px] min-w-0 flex-1 px-4 pb-16 sm:px-6">
        <ToolHeroSkeleton
          className="mx-auto max-w-[820px] pt-6"
          subClassName="mt-2 text-[13px] text-muted-foreground"
          heading="Tell it frame by frame"
          sub={`Up to ${MAX_FRAMES} consistent frames. Each one is made from the one before, so faces, wardrobe and light carry through.`}
        >
          <ToolBoxSkeleton className="mt-6 h-[497px] sm:h-[365px]" />
        </ToolHeroSkeleton>
      </div>
    </ToolSkeleton>
  );
}
