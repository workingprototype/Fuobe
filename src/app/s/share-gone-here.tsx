import { headers } from "next/headers";
import { Suspense } from "react";
import { studioOpenTo } from "@/server/shares";
import { ShareGone } from "./share-page";

async function Here() {
  return <ShareGone studio={studioOpenTo((await headers()).get("host"))} />;
}

/** The "link unavailable" screen, with the way into the studio only where a visitor can open it. */
export function ShareGoneHere() {
  return (
    <Suspense fallback={<ShareGone />}>
      <Here />
    </Suspense>
  );
}
