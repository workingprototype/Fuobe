import type { Metadata } from "next";
import { ShareGoneHere } from "../share-gone-here";

export const metadata: Metadata = { title: { absolute: "Link unavailable · Fuobe" }, robots: { index: false, follow: false }, referrer: "no-referrer" };

/** Where the proxy sends a share link that doesn't work (with a 404): no studio chrome. */
export default function Page() {
  return <ShareGoneHere />;
}
