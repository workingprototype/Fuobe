import { CODE_PATH, cleanAppName, cleanToken, MAX_APP_VERSION, MAX_INSTALL_ID, showUserCode } from "@/lib/account-apps";
import { startDevice } from "@/server/account-apps";
import { askedCountry, linkError, linkOff, tooMany, visitorLimit } from "@/server/account-app-requests";
import { accountAppsOn } from "@/server/auth";
import { siteOrigin } from "@/server/oauth";

/**
 * An app with no browser on its machine asks for a code to show (device code, RFC 8628). The answer holds the
 * `device_code` the app shows to nobody, the `user_code` a person types at `verification_uri` on this Fuobe, how long
 * both last and how often to ask the token route (`grant_type=device_code`). The body may name the app: `app_name`,
 * `app_version`, `install_id` (JSON); a name that reads like this site's own is kept as none (cleanAppName). The code
 * page later says when the code was asked for, and from which country when the proxy in front says it (askedCountry).
 * 404 while linked apps are off.
 */

/** Codes a visitor may ask for a minute. */
const PER_MINUTE = 10;
const MAX_BODY = 4 * 1024;

export async function POST(request: Request): Promise<Response> {
  if (!accountAppsOn(request.headers.get("host"))) return linkOff();
  const limited = visitorLimit(request, "link-device", PER_MINUTE, 60_000);
  if (limited) return limited;
  let body: Record<string, unknown> = {};
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) return linkError(400, "Send the app's name, version and install id only.", "invalid_request");
    const v = text ? (JSON.parse(text) as unknown) : {};
    if (!v || typeof v !== "object" || Array.isArray(v)) return linkError(400, "Send the request as JSON.", "invalid_request");
    body = v as Record<string, unknown>;
  } catch {
    return linkError(400, "Send the request as JSON.", "invalid_request");
  }
  const text = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : null);
  const started = startDevice({ appName: cleanAppName(text("app_name")), appVersion: cleanToken(text("app_version"), MAX_APP_VERSION), installId: cleanToken(text("install_id"), MAX_INSTALL_ID), country: askedCountry(request.headers) });
  if (!started) return tooMany(60);
  return Response.json(
    {
      device_code: started.deviceCode,
      user_code: showUserCode(started.userCode),
      verification_uri: `${siteOrigin(request)}${CODE_PATH}`,
      expires_in: started.expiresIn,
      interval: started.interval,
    },
    { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
  );
}
