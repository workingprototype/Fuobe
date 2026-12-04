import { ToolBoxSkeleton, ToolHeroSkeleton, ToolSkeleton } from "@/components/skeletons";

/** Faceless Studio's bar, opening words and composer, where the page draws them. */
export default function Loading() {
  return (
    <ToolSkeleton title="Faceless Studio">
      <div className="mx-auto w-full max-w-[1240px] min-w-0 flex-1 px-4 pb-16 sm:px-6">
        <ToolHeroSkeleton
          className="mx-auto max-w-[760px] pt-[6vh] sm:pt-[9vh]"
          heading="Create your Faceless channel"
          sub="A narrated, illustrated show — scripts, voice-over, animation, music and subtitles — with the same look in every episode."
        >
          <ToolBoxSkeleton className="mt-7 h-[245px] sm:h-[217px]" />
        </ToolHeroSkeleton>
      </div>
    </ToolSkeleton>
  );
}
