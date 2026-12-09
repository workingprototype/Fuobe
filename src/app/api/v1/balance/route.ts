import { connection } from "next/server";
import { balanceOf } from "@/lib/link-lines";
import { cleanZone } from "@/lib/nav-link";
import { balance } from "@/server/billing";
import { poolReady } from "@/server/hosted";
import { noteAccountPage, v1Caller, v1Json, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";

/**
 * The lines of the account menu, as this Fuobe's own pages show them for this account now: the words for its top bar
 * (`chip`), the menu's own line (`text`, `sub`), its detail lines (`lines`: each a label and words, with a bar, a
 * note and a picture when this Fuobe gives them), and a link or a button. Every address is a full one.
 *
 * `?zone=` names the reader's time zone (an IANA name, "Asia/Kolkata"), so a time in the words is on their clock.
 * A Fuobe with nothing to say answers `{ lines: [] }`.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  return v1Safe(async () => {
    const viewer = v1Caller(request, "balance");
    if (viewer instanceof Response) return viewer;
    const zone = cleanZone(new URL(request.url).searchParams.get("zone"));
    const given = poolReady() ? await balance(viewer.account.id, zone) : null;
    if (poolReady()) noteAccountPage(viewer.account.id, given);
    return v1Json(balanceOf(siteOrigin(request), given));
  });
}
