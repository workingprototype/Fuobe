// Linking an app to an account, in the browser, end to end.
//
// The script plays the other app itself: a small server on this machine (another Fuobe would do the same) that sends the
// browser to this studio's /link/allow, takes the answer at /api/link/callback and trades the code for tokens.
//
// With a browser: a visitor who isn't signed in is sent to sign in, signs up there, and lands back on the Allow page
// with every value the app sent. The page names the app's address, waits for a press (it never answers by itself),
// and Allow takes the browser back to the app, which gets its tokens. The tokens work on the linked apps' API only.
// Settings → Account → Connected apps lists the app, and Remove stops it at once. Not now tells the app so. An account
// that logs in in the middle comes back the same way.
// With a code: the app asks for a code, the signed-in account types it at /link/code, sees which app it is, presses
// Allow, and the app (which has been asking) gets its tokens. A guest who opens /link/code signs in and comes back.
// Requests that can't be taken say what to do next.
//
// Usage: node tests/e2e/link-allow.mjs [studioUrl] [--app-port <port>] [--shots <dir>]
//   (the studio with a password, FUOBE_PUBLIC_SIGNUP=1 and FUOBE_ACCOUNT_APPS=1; default http://localhost:3000).
// Signs up throwaway accounts. Exits 1 on a failed check.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { launch } from "./_browser.mjs";

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const flagged = new Set(["--app-port", "--shots"].flatMap((f) => (argv.includes(f) ? [argv.indexOf(f), argv.indexOf(f) + 1] : [])));
const studio = (argv.find((a, i) => !flagged.has(i) && !a.startsWith("--")) ?? "http://localhost:3000").replace(/\/$/, "");
const appPort = Number(flag("--app-port") ?? 0);
const shots = flag("--shots");
if (shots) fs.mkdirSync(shots, { recursive: true });

const failures = [];
const check = (label, ok, extra = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label.padEnd(84)}${extra ? ` ${extra}` : ""}`);
  if (!ok) failures.push(label);
};
const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// The other app

const random = () => crypto.randomBytes(32).toString("base64url");
const INSTALL_ID = `e2e-${crypto.randomBytes(6).toString("hex")}`;
/** Each link the app started, by its state: its verifier, and how it ended. */
const started = new Map();
let appUrl = "";

const tokenCall = async (body) => {
  const res = await fetch(`${studio}/api/v1/link/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title><h1 data-standin>${title}</h1><p>${text}</p>`;

const handle = async (request, response) => {
  const url = new URL(request.url ?? "/", appUrl);
  const html = (status, body) => response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(body);
  if (url.pathname === "/start") {
    const state = random().slice(0, 24);
    const verifier = random();
    started.set(state, { verifier });
    const q = new URLSearchParams({
      redirect_uri: `${appUrl}/api/link/callback`,
      code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state,
      app_name: "Sketchpad",
      app_version: "0.1.0-e2e",
      install_id: INSTALL_ID,
    });
    return response.writeHead(302, { Location: `${studio}/link/allow?${q}` }).end();
  }
  if (url.pathname === "/api/link/callback") {
    const state = url.searchParams.get("state") ?? "";
    const mine = started.get(state);
    if (!mine) return html(400, page("Not this app's link", "Start again from the app."));
    mine.query = Object.fromEntries(url.searchParams);
    if (url.searchParams.get("error")) {
      mine.error = url.searchParams.get("error");
      return html(200, page("Not linked", "You chose Not now."));
    }
    mine.code = url.searchParams.get("code");
    mine.answer = await tokenCall({ grant_type: "authorization_code", code: mine.code, code_verifier: mine.verifier, redirect_uri: `${appUrl}/api/link/callback` });
    return html(200, mine.answer.status === 200 ? page("Linked", "This app can now run on your account.") : page("Something went wrong", "Start again from the app."));
  }
  html(404, page("Not found", ""));
};
// On this computer only, at both of localhost's addresses (a browser may try either first).
const server = http.createServer(handle);
await new Promise((resolve) => server.listen(appPort, "127.0.0.1", resolve));
const server6 = http.createServer(handle);
await new Promise((resolve) => server6.once("error", resolve).listen(server.address().port, "::1", resolve));
appUrl = `http://localhost:${server.address().port}`;
console.log(`studio ${studio}   the other app ${appUrl}`);

/** The link the app started last. */
const lastLink = () => [...started.values()].at(-1);

// ---------------------------------------------------------------------------
// The browser

const browser = await launch();
const contextFor = async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const tab = await context.newPage();
  tab.setDefaultTimeout(45_000);
  return { context, tab };
};
const pathOf = (tab) => new URL(tab.url()).pathname;
const email = `link-e2e-${crypto.randomBytes(5).toString("hex")}@example.com`;
const PASSWORD = "a long test password";
const allowButton = (tab) => tab.getByRole("button", { name: "Allow", exact: true });
const notNowButton = (tab) => tab.getByRole("button", { name: "Not now", exact: true });

/** Fill the sign-in page's form, as a new account ("signup") or an existing one ("login"), and send it. */
async function signIn(tab, mode, who = email) {
  await tab.locator("#login-password").waitFor();
  if (mode === "signup") await tab.getByRole("button", { name: "Create a free account" }).click();
  await tab.locator("#login-email").fill(who);
  await tab.locator("#login-password").fill(PASSWORD);
  await tab.getByRole("button", { name: mode === "signup" ? "Sign up" : "Log in", exact: true }).click();
}

try {
  // --- With a browser: a guest signs up in the middle ----------------------
  const first = await contextFor();
  let tab = first.tab;
  await tab.goto(`${appUrl}/start`);
  await tab.waitForURL((u) => u.pathname === "/login");
  const sent = lastLink();
  const next = new URL(tab.url()).searchParams.get("next") ?? "";
  check("a guest the app sends to /link/allow is asked to sign in first", next.startsWith("/link/allow?"), next.slice(0, 40));
  await shot(tab, "01-sign-in");
  await signIn(tab, "signup");
  await tab.waitForURL((u) => u.pathname === "/link/allow");
  const back = new URL(tab.url()).searchParams;
  const state = [...started.keys()].at(-1);
  check(
    "after signing up, the visitor is back on the Allow page with every value the app sent",
    back.get("redirect_uri") === `${appUrl}/api/link/callback` && back.get("state") === state && back.get("code_challenge_method") === "S256" && back.get("code_challenge")?.length === 43 && back.get("app_version") === "0.1.0-e2e" && back.get("install_id") === INSTALL_ID,
    JSON.stringify(Object.fromEntries(back)).slice(0, 120),
  );
  await allowButton(tab).waitFor();
  const heading = (await tab.locator("h1").innerText()).replace(/\s+/g, " ").trim();
  check("the page asks: Allow the app at <address> to run on your account?", heading === `Allow the app at ${appUrl} to run on your account?`, heading);
  const notes = await tab.locator("[data-link-note]").allInnerTexts();
  check("under it: where the app runs, and the name it gives itself in quotes", notes.join(" | ") === "It runs on this computer. | It calls itself “Sketchpad”.", notes.join(" | "));
  check("and the line saying to allow only an app started here, just now", (await tab.locator("[data-link-caution]").innerText()).startsWith("Only allow an app you started yourself, just now"));
  check("the address is exact, and the largest words of the question", (await tab.locator("[data-link-exact]").innerText()) === appUrl && (await tab.locator("[data-link-exact]").evaluate((el) => parseFloat(getComputedStyle(el).fontSize) >= 19 && getComputedStyle(el).fontWeight >= "600")));
  const body = await tab.locator("main").innerText();
  check("it says what the app may do in two short lines, and who is signed in", body.includes("Make runs as you") && body.includes("Open your library") && body.includes(`Signed in as ${email}.`));
  check("Allow and Not now are both there; the page ends after them", (await allowButton(tab).isEnabled()) && (await notNowButton(tab).isEnabled()) && !body.includes("Everything you make is in your Library."));
  const headers = (await tab.request.get(tab.url())).headers();
  check("the page is never shown inside a frame", /frame-ancestors 'none'/.test(headers["content-security-policy"] ?? "") && headers["x-frame-options"] === "DENY", headers["content-security-policy"]);
  await sleep(2500);
  check("it waits for a press: nothing is allowed by opening it", pathOf(tab) === "/link/allow" && !sent.query);
  await shot(tab, "02-allow");

  // Keyboard: Tab reaches Allow, Enter presses it.
  await tab.locator("body").click({ position: { x: 5, y: 5 } });
  let reached = false;
  for (let i = 0; i < 12 && !reached; i++) {
    await tab.keyboard.press("Tab");
    reached = await allowButton(tab).evaluate((el) => el === document.activeElement);
  }
  check("the keyboard reaches Allow", reached);
  await tab.keyboard.press("Enter");
  await tab.waitForURL((u) => u.origin === appUrl && u.pathname === "/api/link/callback");
  await tab.locator("h1[data-standin]").waitFor();
  check("Allow takes the browser back to the app with a code and the app's state", Object.keys(sent.query ?? {}).sort().join() === "code,state" && sent.query.state === state, Object.keys(sent.query ?? {}).join());
  const t = sent.answer?.body ?? {};
  check(
    "the app trades the code for an access token (1 hour) and a refresh token",
    sent.answer?.status === 200 && /^fuobe_app_[\w-]{43}$/.test(t.access_token) && /^fuobe_apr_[\w-]{43}$/.test(t.refresh_token) && t.token_type === "Bearer" && t.expires_in === 3600 && t.scope === "runs library feedback" && /^[0-9a-f]{18}$/.test(t.grant_id),
    `${sent.answer?.status} ${Object.keys(t).join()}`,
  );
  check("and the app's page says Linked", (await tab.locator("h1[data-standin]").innerText()) === "Linked");
  const replay = await tokenCall({ grant_type: "authorization_code", code: sent.code, code_verifier: sent.verifier, redirect_uri: `${appUrl}/api/link/callback` });
  check("a code works once: sent again it gives nothing", replay.status === 400 && replay.body?.code === "invalid_grant", `${replay.status} ${replay.body?.code}`);

  // A code sent twice ends what it gave (someone else may have it), so the app links again for the checks that follow.
  await tab.goto(`${appUrl}/start`);
  await tab.waitForURL((u) => u.pathname === "/link/allow");
  await allowButton(tab).waitFor();
  await sleep(1500);
  const second = lastLink();
  check("an app that was allowed before is asked about again: the page waits", pathOf(tab) === "/link/allow" && !second.query);
  await allowButton(tab).click();
  await tab.waitForURL((u) => u.origin === appUrl);
  await tab.locator("h1[data-standin]").waitFor();
  const tokens = second.answer?.body ?? {};
  check("pressing Allow links it again", second.answer?.status === 200 && !!tokens.access_token, String(second.answer?.status));

  // --- What the token reaches ------------------------------------------------
  const withToken = async (route, init = {}) => {
    const res = await fetch(`${studio}${route}`, { ...init, headers: { Authorization: `Bearer ${tokens.access_token}`, ...init.headers } });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const outside = [];
  for (const [route, method] of [["/api/generations", "GET"], ["/api/account/apps", "GET"], ["/api/auth/me", "GET"], ["/api/settings", "GET"], [`/api/account/apps/${tokens.grant_id}`, "DELETE"], ["/settings", "GET"]]) {
    const r = await withToken(route, { method });
    outside.push(`${method} ${route} ${r.status} ${r.body?.code ?? ""}`);
  }
  check("the app's token is refused on every route outside the linked apps' API", outside.every((x) => x.endsWith("403 app-token")), outside.filter((x) => !x.endsWith("403 app-token")).join("; "));
  const refreshed = await tokenCall({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });
  check("a refresh gives a new pair", refreshed.status === 200 && refreshed.body.refresh_token !== tokens.refresh_token && refreshed.body.grant_id === tokens.grant_id, String(refreshed.status));

  // --- Connected apps --------------------------------------------------------
  await tab.goto(`${studio}/settings#account`);
  const apps = tab.locator("[data-connected-apps]");
  await apps.waitFor();
  await apps.locator("li").first().waitFor();
  const row = (await apps.locator("li").first().innerText()).replace(/\s+/g, " ");
  check("Settings → Account → Connected apps lists the app: its address, version, when it was added and last used", (await apps.locator("li").count()) === 1 && row.includes(appUrl) && row.includes("Version 0.1.0-e2e") && /Added (just now|\d+m ago)/.test(row) && /(Last used|Not used yet)/.test(row), row);
  await shot(tab, "03-connected-apps");
  await apps.getByRole("button", { name: /^Remove / }).click();
  await tab.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
  await apps.getByText("A connected app is another Fuobe you let make runs on your account.").waitFor();
  check("Remove takes it off the list, which then says what a connected app is", (await apps.locator("li").count()) === 0);
  const after = await tokenCall({ grant_type: "refresh_token", refresh_token: refreshed.body.refresh_token });
  check("and the app stops at once: its refresh token gives nothing", after.status === 401 && after.body?.code === "sign-in-again", `${after.status} ${after.body?.code}`);
  await shot(tab, "04-connected-apps-empty");

  // --- Not now ---------------------------------------------------------------
  await tab.goto(`${appUrl}/start`);
  await tab.waitForURL((u) => u.pathname === "/link/allow");
  await notNowButton(tab).click();
  await tab.waitForURL((u) => u.origin === appUrl);
  await tab.locator("h1[data-standin]").waitFor();
  const refused = lastLink();
  check("Not now takes the browser back to the app, which is told so", refused.error === "access_denied" && !refused.code && (await tab.locator("h1[data-standin]").innerText()) === "Not linked", JSON.stringify(refused.query));

  // --- An account that logs in in the middle --------------------------------
  const other = await contextFor();
  tab = other.tab;
  await tab.goto(`${appUrl}/start`);
  await tab.waitForURL((u) => u.pathname === "/login");
  await signIn(tab, "login");
  await tab.waitForURL((u) => u.pathname === "/link/allow");
  await allowButton(tab).waitFor();
  check("an account that logs in from the Allow page comes back to it", (await tab.locator("[data-link-exact]").innerText()) === appUrl && new URL(tab.url()).searchParams.get("state") === [...started.keys()].at(-1));

  // --- Requests that can't be taken ------------------------------------------
  await tab.goto(`${studio}/link/allow?redirect_uri=${encodeURIComponent("http://studio.example.com/api/link/callback")}&code_challenge=${"a".repeat(43)}&code_challenge_method=S256&state=x`);
  await tab.getByRole("heading", { name: "Link this one with a code" }).waitFor();
  check("an app at a plain http address on the internet is pointed to the code page", (await tab.getByRole("link", { name: "Type a code" }).getAttribute("href")) === "/link/code");
  await shot(tab, "05-use-a-code");
  await tab.goto(`${studio}/link/allow?redirect_uri=${encodeURIComponent("https://studio.example.com/elsewhere")}&state=x`);
  await tab.getByRole("heading", { name: "This link needs a fresh start" }).waitFor();
  check("a link that isn't whole says what to do next", (await tab.locator("main").innerText()).includes("Open Fuobe on that computer and try again."));
  check("and neither offers Allow", (await allowButton(tab).count()) === 0);

  // --- With a code -----------------------------------------------------------
  const deviceRes = await fetch(`${studio}/api/v1/link/device`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ app_name: "Render box", app_version: "0.1.0-e2e", install_id: `${INSTALL_ID}-box` }) });
  const device = await deviceRes.json();
  check(
    "an app without a browser gets a code to show, the page to open, and how often to ask",
    deviceRes.status === 200 && /^[A-Z]{4}-[A-Z]{4}$/.test(device.user_code) && device.verification_uri === `${studio}/link/code` && device.interval === 5 && device.expires_in === 600 && typeof device.device_code === "string",
    JSON.stringify({ ...device, device_code: "…" }),
  );
  const poll = () => tokenCall({ grant_type: "device_code", device_code: device.device_code });
  const waiting = await poll();
  check("while nobody has answered, the app is told to wait", waiting.status === 400 && waiting.body?.code === "pending", `${waiting.status} ${waiting.body?.code}`);

  // A guest opens the code page: signs in, and is back on it.
  const third = await contextFor();
  tab = third.tab;
  await tab.goto(device.verification_uri);
  await tab.waitForURL((u) => u.pathname === "/login");
  await signIn(tab, "login");
  await tab.waitForURL((u) => u.pathname === "/link/code");
  const box = tab.locator("#link-code");
  await box.waitFor();
  check("a guest who opens the code page signs in and comes back to it", true);
  await shot(tab, "06-code");
  await box.fill("BCDF-BCDF");
  await tab.getByRole("button", { name: "Continue", exact: true }).click();
  await tab.getByRole("alert").filter({ hasText: "That code didn't match" }).waitFor();
  check("a code that doesn't match says so, and what to do", (await tab.getByRole("alert").filter({ hasText: "That code" }).innerText()).includes("Check it in the app and type it once more."));
  await box.fill("");
  await box.pressSequentially(device.user_code.replace("-", "").toLowerCase());
  check("the code is shown as it is typed: upper case, with its dash", (await box.inputValue()) === device.user_code, await box.inputValue());
  await box.press("Enter");
  await allowButton(tab).waitFor();
  const question = (await tab.locator("h1").innerText()).replace(/\s+/g, " ").trim();
  check("the same question, with the code that was typed", question === `Allow the app with the code ${device.user_code} to run on your account?`, question);
  const codeNotes = await tab.locator("[data-link-note]").allInnerTexts();
  check("with the name the app gives itself in quotes, and when it asked for the code", codeNotes.join(" | ") === "It calls itself “Render box”. | The app asked for this code just now.", codeNotes.join(" | "));
  check("and the line saying to allow only an app started here, just now", (await tab.locator("[data-link-caution]").innerText()).startsWith("Only allow an app you started yourself, just now"));
  const focusOn = () => tab.evaluate(() => (document.activeElement?.tagName === "H1" ? "h1" : (document.activeElement?.tagName ?? "none")));
  check("the question's heading has the focus, and the page says the code was found", (await focusOn()) === "h1" && (await tab.locator("[data-link-status]").innerText()) === "Code found." && (await tab.locator("[data-link-status]").getAttribute("role")) === "status", await focusOn());
  await tab.keyboard.press("Tab");
  check("the next key reaches Allow", await allowButton(tab).evaluate((el) => el === document.activeElement));
  await shot(tab, "07-code-allow");
  await sleep(5200);
  const still = await poll();
  check("the app still waits until Allow is pressed", still.status === 400 && still.body?.code === "pending", `${still.status} ${still.body?.code}`);
  await allowButton(tab).click();
  await tab.getByRole("heading", { name: "Linked", exact: true }).waitFor();
  check("after Allow the page says Linked, and to go back to the app", (await tab.locator("main").innerText()).includes("Go back to the app"));
  check("and its heading has the focus", (await focusOn()) === "h1", await focusOn());
  await shot(tab, "08-code-linked");
  await sleep(5200);
  const got = await poll();
  check("the app, asking again, gets its tokens", got.status === 200 && /^fuobe_app_/.test(got.body?.access_token ?? "") && /^fuobe_apr_/.test(got.body?.refresh_token ?? ""), `${got.status} ${got.body?.code ?? ""}`);
  await tab.goto(`${studio}/settings#account`);
  await tab.locator("[data-connected-apps] li").first().waitFor();
  const boxRow = (await tab.locator("[data-connected-apps] li").first().innerText()).replace(/\s+/g, " ");
  check("Connected apps lists it by its name, as linked with a code", boxRow.includes("Render box, linked with a code") && boxRow.includes("Version 0.1.0-e2e"), boxRow);
  await shot(tab, "09-connected-apps-code");

  // Not now, with a code.
  const device2 = await (await fetch(`${studio}/api/v1/link/device`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json();
  await tab.goto(`${studio}/link/code`);
  await tab.locator("#link-code").fill(device2.user_code);
  await tab.getByRole("button", { name: "Continue", exact: true }).click();
  await notNowButton(tab).click();
  await tab.getByRole("heading", { name: "Nothing was linked" }).waitFor();
  const denied = await tokenCall({ grant_type: "device_code", device_code: device2.device_code });
  check("Not now on a typed code: the page says nothing was linked, and the app is told", denied.status === 400 && denied.body?.code === "denied", `${denied.status} ${denied.body?.code}`);

  // Leave nothing linked behind.
  await tab.goto(`${studio}/settings#account`);
  await tab.locator("[data-connected-apps] li").first().waitFor();
  await tab.locator("[data-connected-apps]").getByRole("button", { name: /^Remove / }).first().click();
  await tab.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
  await tab.locator("[data-connected-apps]").getByText("A connected app is another Fuobe").waitFor();
  const gone = await tokenCall({ grant_type: "refresh_token", refresh_token: got.body?.refresh_token });
  check("removed in Settings, the app linked with a code stops too", gone.status === 401, String(gone.status));
} catch (e) {
  check("the flow ran to its end", false, e instanceof Error ? e.message.split("\n")[0] : String(e));
} finally {
  await browser.close();
  server.closeAllConnections();
  server6.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (server6.listening) await new Promise((resolve) => server6.close(resolve));
}

console.log(failures.length ? `\n${failures.length} failed` : "\nall passed");
process.exit(failures.length ? 1 : 0);
