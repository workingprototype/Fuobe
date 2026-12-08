import { connection } from "next/server";
import { maskedEmail, type V1Account } from "@/lib/link-v1";
import { accountPage, v1Caller, v1Json, v1Safe } from "@/server/link-v1";
import { siteOrigin } from "@/server/oauth";

/**
 * Who a linked app acts as: the name its "Signed in as" shows (the account's email, most of its name left out), and
 * the address of the account's page on this Fuobe, to open in a browser.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  return v1Safe(async () => {
    const viewer = v1Caller(request, "account");
    if (viewer instanceof Response) return viewer;
    const account: V1Account = { name: maskedEmail(viewer.account.email), accountUrl: await accountPage(viewer.account.id, siteOrigin(request)) };
    return v1Json(account);
  });
}
