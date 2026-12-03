import Link from "next/link";
import { cn } from "@/lib/utils";

const studio = "font-medium text-foreground underline underline-offset-4";

const STUDIOS = { image: ["/image", "Image"], video: ["/video", "Video"], audio: ["/audio", "Audio"] } as const;
type Studio = keyof typeof STUDIOS;

/**
 * A tool or a save that guests and accounts can't use: says so up front, with the studios they can use, instead of a
 * form the server refuses.
 * Hidden in a browser the owner used last (`<html data-viewer="owner">`, set before paint by CHROME_STATE_SCRIPT in src/lib/nav.ts), where a page
 * that shows it until the viewer is known (useLikelyVisitor) would otherwise draw it and take it away.
 */
export function SelfHostNote({
  children,
  className,
  studios = ["image", "video", "audio"],
}: {
  children?: React.ReactNode;
  className?: string;
  /** The studios it offers (the ones that fit the page's own words). */
  studios?: Studio[];
}) {
  return (
    <p role="note" className={cn("text-[13px] text-pretty text-muted-foreground [html[data-viewer='owner']_&]:hidden", className)}>
      {children && <>{children} </>}
      Try{" "}
      {studios.map((s, i) => (
        <span key={s}>
          {i > 0 && (i === studios.length - 1 ? " or " : ", ")}
          <Link href={STUDIOS[s][0]} className={studio}>
            {STUDIOS[s][1]}
          </Link>
        </span>
      ))}
      .
    </p>
  );
}
