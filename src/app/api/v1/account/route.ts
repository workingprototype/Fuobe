import { connection } from "next/server";
import { maskedEmail, type V1Account } from "@/lib/link-v1";
import { balance } from "@/server/billing";
import { poolReady } from "@/server/hosted";
import { v1Caller, v1Json, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";

/**
 * Who a linked app acts as: the name its "Signed in as" shows (the account's email, most of its name left out), and
 * the address of the account's page on this Fuobe, to open in a browser.
 */

/** The account's own page on this Fuobe. */
const ACCOUNT_PAGE = "/settings#account";

/** The address this Fuobe already has for the account's page: the one it was given for it, else its own page. */
async function accountUrl(accountId: string, origin: string): Promise<string> {
  const given = poolReady() ? (await balance(accountId))?.action?.url : undefined;
  if (typeof given === "string" && given.length <= 500 && !/[\u0000-\u0020\u007f]/.test(given)) {
    if (given.startsWith("/") && !given.startsWith("//") && !given.startsWith("/\\")) return `${origin}${given}`;
    try {
      if (new URL(given).protocol === "https:") return given;
    } catch {
      // Its own page, then.
    }
  }
  return `${origin}${ACCOUNT_PAGE}`;
}

export async function GET(request: Request): Promise<Response> {
  await connection();
  return v1Safe(async () => {
    const viewer = v1Caller(request, "account");
    if (viewer instanceof Response) return viewer;
    const account: V1Account = { name: maskedEmail(viewer.account.email), accountUrl: await accountUrl(viewer.account.id, siteOrigin(request)) };
    return v1Json(account);
  });
}
