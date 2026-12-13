// A linked Fuobe, end to end, with two installs on this machine.
//
// The script starts everything itself: a stand-in ComfyUI, a stand-in billing service, the Fuobe that is linked to
// ("the host": public sign-up, linked apps and hosted runs on) and this checkout as the install that links to it ("the
// copy", with FUOBE_REMOTE_URL at the host). Two dev servers can't share one folder, so the host runs from a second
// checkout of the same code (--host-dir). Nothing outside this machine is reached.
//
// What it walks through: first start (one button to use the linked Fuobe, the own-GPU setup one tap away), sign-in with
// the browser and with a code, a picture run whose result lands in the copy's library, the account menu's lines, Cancel,
// Sign out, the host stopped in the middle of a run and started again, the copy restarted in the middle of a run, the
// app removed on the host in the middle of a run, a run the host holds with a card of its own, and a run the copy's own
// GPU couldn't make handed over (asked for, by itself, and before signing in; where the host shows a price first, at
// the press on its card).
//
// Usage: node tests/e2e/remote-place.mjs --host-dir <second checkout> [--ports <host>,<copy>,<comfy>] [--data <dir>]
//          [--shots <dir>] [--widths] [--only <stage,stage>]
//   --widths: also take each screen at 320 to 1920 px, light and dark, and check that nothing scrolls sideways.
//
// With a Fuobe that is already running (scripts/old-apps.mjs: this checkout's app against a newer Fuobe):
//   node tests/e2e/remote-place.mjs --host <its address> --app-port <a free port>
//   (or FUOBE_E2E_HOST and FUOBE_E2E_APP_PORT). That Fuobe has sign-in, public sign-up and linked apps on and runs
//   nothing for others, so the script starts only the copy, linked to that address, and walks through what needs no
//   GPU there: first start, sign-in with the browser, a run asked for, Sign out, sign-in with a code. It leaves the
//   copy signed in.
// Exits 1 on a failed check.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startFakeBilling } from "../helpers/fake-billing.ts";
import { startLocalComfy } from "../helpers/fake-local-comfy.ts";
import { launch, root } from "./_browser.mjs";
import { serverEnv } from "./_env.mjs";

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
/** A Fuobe that is already running, to link to: the script then starts only the copy. */
const given = flag("--host") ?? process.env.FUOBE_E2E_HOST ?? "";
const hostDir = flag("--host-dir");
if (!given && (!hostDir || !fs.existsSync(path.join(hostDir, "node_modules/next/dist/bin/next")))) {
  console.error("Give --host-dir: a second checkout of this code with its packages installed (two dev servers can't share one folder). Or --host: the address of a Fuobe that is already running.");
  process.exit(2);
}
const ports = (flag("--ports") ?? "3441,3442,3443").split(",").map(Number);
const hostPort = ports[0];
const copyPort = given ? Number(flag("--app-port") ?? process.env.FUOBE_E2E_APP_PORT ?? ports[1]) : ports[1];
const comfyPort = ports[2];
const data = path.resolve(flag("--data") ?? path.join(os.tmpdir(), "fuobe-remote-place-e2e"));
const shots = flag("--shots");
const widths = argv.includes("--widths");
const only = flag("--only")?.split(",");
const HOST = given ? new URL(given).origin : `http://localhost:${hostPort}`;
const COPY = `http://localhost:${copyPort}`;
const HOST_NAME = new URL(HOST).host;
/** The name the linked Fuobe gives itself: set for the one started here, asked of one that is already running. */
const PLACE = given
  ? await fetch(`${HOST}/api/v1/site`, { signal: AbortSignal.timeout(120_000) })
      .then((r) => r.json())
      .then((site) => (typeof site?.placeName === "string" && site.placeName.trim()) || HOST_NAME, () => HOST_NAME)
  : "Fuobe Test";
const PASSWORD = "a long test password";

fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
if (shots) fs.mkdirSync(shots, { recursive: true });

const failures = [];
const check = (label, ok, extra = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label.padEnd(96)}${extra ? ` ${String(extra).slice(0, 300)}` : ""}`);
  if (!ok) failures.push(label);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Ask until `read` answers something true (its answer), or null after `ms`. */
async function until(read, ms = 60_000, every = 500) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve()
      .then(read)
      .catch(() => null);
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(every);
  }
}
const flat = (s) => (s ?? "").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------
// The stand-ins and the two installs

const holdFile = path.join(data, "hold");
const hold = (step) => fs.writeFileSync(holdFile, String(step));
const letGo = () => fs.rmSync(holdFile, { force: true });
// A ComfyUI that has everything the studios' workflows name, so a run on it is made as on a real one.
const has = JSON.parse(fs.readFileSync(path.join(root, "workflows/comfyui/requirements.json"), "utf8"));
const comfy = given ? null : await startLocalComfy({ cors: "off", steps: 6, stepMs: 300, holdFile, has }, comfyPort);
const billing = given ? null : await startFakeBilling();
// Runs past a limit wait instead of being refused, so the host can hold one with a card.
if (billing) billing.policy = { ...billing.policy, limits: { ...billing.policy.limits, held: 5 } };

const portFree = (port) =>
  new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    s.once("connect", () => (s.destroy(), resolve(false)));
    s.once("error", () => resolve(true));
  });

/** One install's dev server: started, stopped (with every process it made) and started again with the same data. */
function install(name, dir, port, env, pages) {
  const me = { name, port, url: `http://localhost:${port}`, env, child: null, log: path.join(data, `${name}.log`) };
  me.start = async (more = {}) => {
    me.env = { ...me.env, ...more };
    const out = fs.openSync(me.log, "a");
    me.child = spawn(process.execPath, [path.join(dir, "node_modules/next/dist/bin/next"), "dev", "-p", String(port), "-H", "127.0.0.1"], {
      cwd: dir,
      env: serverEnv(me.env),
      stdio: ["ignore", out, out],
      detached: process.platform !== "win32",
    });
    fs.closeSync(out);
    const up = await until(async () => (await fetch(`${me.url}/api/status`, { signal: AbortSignal.timeout(20_000) })).status < 500, 300_000, 1000);
    if (!up) throw new Error(`${name} didn't start: see ${me.log}`);
    // The dev server builds each page at its first visit: done here, so the browser never loads one half-built.
    for (const page of pages) await fetch(`${me.url}${page}`, { signal: AbortSignal.timeout(180_000) }).catch(() => {});
  };
  me.stop = async () => {
    const child = me.child;
    me.child = null;
    if (child && child.exitCode === null) {
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {}
      }
    }
    await until(() => portFree(port), 30_000, 300);
  };
  return me;
}

const host = given
  ? { start: async () => {}, stop: async () => {} }
  : install("host", hostDir, hostPort, {
      FUOBE_DATA_DIR: path.join(data, "host"),
      FUOBE_PASSWORD: "host owner password 1",
      FUOBE_PUBLIC_SIGNUP: "1",
      FUOBE_ACCOUNT_APPS: "1",
      FUOBE_HOSTED_RUNS: "1",
      FUOBE_BILLING_URL: billing.url,
      FUOBE_BILLING_TOKEN: "test-billing-token",
      FUOBE_PLACE_NAME: PLACE,
      FUOBE_REMOTE_URL: "",
      COMFYUI_URL: comfy.url,
    }, ["/login", "/link/allow", "/link/code", "/settings", "/api/v1/site"]);
// The copy starts with nothing of its own connected (its ComfyUI address answers nothing).
const copy = install("copy", root, copyPort, { FUOBE_DATA_DIR: path.join(data, "copy"), FUOBE_REMOTE_URL: HOST, FUOBE_PASSWORD: "", COMFYUI_URL: "http://127.0.0.1:9" }, ["/", "/settings", "/image", "/library", "/api/link", "/api/generations"]);

let browser;
async function end(code) {
  await browser?.close().catch(() => {});
  await Promise.all([host.stop(), copy.stop()]);
  await comfy?.close().catch(() => {});
  await billing?.close().catch(() => {});
  process.exit(code);
}
process.on("SIGINT", () => void end(130));

console.log(given ? `linked to ${HOST} (already running)   copy ${COPY}   data ${data}` : `host ${HOST}   copy ${COPY}   stand-in ComfyUI ${comfy.url}   data ${data}`);
await Promise.all([host.start(), copy.start()]);

// ---------------------------------------------------------------------------
// The browser

browser = await launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
// These checks read the Large view of the results.
await context.addInitScript(() => localStorage.setItem("fuobe.results.view", "large"));
const tab = await context.newPage();
tab.setDefaultTimeout(60_000);
const errors = [];
tab.on("pageerror", (e) => errors.push(`${new URL(tab.url()).pathname}: ${String(e).slice(0, 200)}`));
// The browser's last words, printed when a stage stops half-way.
const said = [];
tab.on("console", (m) => ["error", "warning"].includes(m.type()) && (said.push(`${m.type()}: ${m.text().slice(0, 240)}`), said.length > 12 && said.shift()));
// Nothing the copy answers the browser may hold a token of the linked Fuobe.
const leaks = [];
context.on("response", async (res) => {
  if (!res.url().startsWith(COPY) || !/json|text\/plain|event-stream/.test(res.headers()["content-type"] ?? "")) return;
  const body = await res.text().catch(() => "");
  if (/fuobe_ap[pr]_/.test(body)) leaks.push(new URL(res.url()).pathname);
});
const email = `linked-e2e-${crypto.randomBytes(5).toString("hex")}@example.com`;
const shot = async (page, name) => shots && (await page.screenshot({ path: path.join(shots, `${name}.png`) }).catch(() => {}));
const open = async (page, url, settle = 1500) => {
  await page.goto(url, { waitUntil: "load", timeout: 120_000 });
  await page.waitForTimeout(settle);
};
const api = async (base, route, init) => {
  const res = await fetch(`${base}${route}`, init);
  return { status: res.status, body: await res.json().catch(() => null) };
};
const linkState = async () => (await api(COPY, "/api/link")).body?.remote;
const runOf = async (id) => (await api(COPY, `/api/generations/${id}`)).body;
const lead = (page) => page.locator("[data-linked-lead]").first();
const card = (page) => page.locator("[data-linked-card]");
const toastWith = (page, text) => page.locator("[data-sonner-toast]").filter({ hasText: text });

/** The host's sign-in page, as a new account or an existing one. */
async function signInOnHost(page, mode) {
  await page.locator("#login-password").waitFor();
  if (mode === "signup") await page.getByRole("button", { name: "Create a free account" }).click();
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(PASSWORD);
  await page.getByRole("button", { name: mode === "signup" ? "Sign up" : "Log in", exact: true }).click();
}

/** From a press that opens the host's Allow page: sign in there if asked, Allow, and wait to be back on the copy. */
async function allowOnHost(page, mode) {
  await page.waitForURL((u) => u.origin === HOST, { timeout: 90_000 });
  const allow = page.getByRole("button", { name: "Allow", exact: true });
  const asked = await Promise.race([allow.waitFor().then(() => "allow"), page.locator("#login-password").waitFor().then(() => "login")]);
  if (asked === "login") await signInOnHost(page, mode);
  await allow.waitFor();
  const names = flat(await page.locator("[data-link-exact]").innerText());
  await allow.click();
  await page.waitForURL((u) => u.origin === COPY, { timeout: 90_000 });
  return names;
}

/** Type a code on the host's code page (in a tab of its own, signed in there) and Allow. */
async function typeCodeOnHost(code) {
  const other = await context.newPage();
  other.setDefaultTimeout(60_000);
  await open(other, `${HOST}/link/code`);
  if (await other.locator("#login-password").count()) await signInOnHost(other, "login");
  await other.locator("#link-code").fill(code);
  await other.getByRole("button", { name: "Continue", exact: true }).click();
  await other.getByRole("button", { name: "Allow", exact: true }).click();
  await other.waitForTimeout(1500);
  await other.close();
}

/** Press Run in the image studio with these words; resolves to the POST's status and body. */
async function pressRun(page, words, { fresh = true } = {}) {
  if (fresh) await open(page, `${COPY}/image`, 3000);
  const box = page.locator("textarea").first();
  await box.fill(words);
  await page.waitForTimeout(1800);
  const answer = page.waitForResponse((r) => r.url() === `${COPY}/api/generations` && r.request().method() === "POST", { timeout: 90_000 });
  await box.press("Control+Enter");
  const res = await answer;
  return { status: res.status(), body: await res.json().catch(() => null), headers: res.headers() };
}
const tile = (page, id) => page.locator(`[data-gen-id="${id}"]`);
const ended = (id, ms = 120_000) => until(async () => ((await runOf(id))?.status === "succeeded" ? runOf(id) : null), ms, 1000);
const state = (id, status, ms = 90_000) => until(async () => (await runOf(id))?.status === status, ms, 700);

/** The stages that need nothing but a Fuobe to link to: what is walked through with one that is already running. */
const WITH_GIVEN = ["first-start", "browser-sign-in", "run-asked", "sign-out-and-code"];
const stage = async (name, run) => {
  if (only && !only.includes(name)) return;
  if (given ? !WITH_GIVEN.includes(name) : name === "run-asked") return;
  console.log(`\n--- ${name}`);
  try {
    await run();
  } catch (e) {
    check(`${name}: went through`, false, String(e?.message ?? e).split("\n")[0]);
    if (said.length) console.log(`     the browser said: ${said.join("\n     ")}`);
    await shot(tab, `failed-${name}`);
  }
};

/** Signed in already (a stage run on its own), or signs in with the browser. */
async function signedIn() {
  if ((await linkState())?.state === "linked") return;
  await open(tab, `${COPY}/settings`, 2500);
  await tab.locator("[data-linked-lead] button, [data-linked-account] button").first().click();
  await allowOnHost(tab, (await api(HOST, "/api/status")).status === 200 && !signedIn.made ? "signup" : "login");
  signedIn.made = true;
  await until(async () => (await linkState())?.state === "linked", 30_000);
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Every width, light and dark (--widths)

const SIZES = [320, 375, 414, 768, 1024, 1280, 1440, 1920];
const misfits = [];
/** One screen at every width, light and dark: no sideways scroll, and what `inside` picks stays inside the window. */
async function sweep(name, set, inside, before) {
  for (const scheme of ["light", "dark"]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: scheme, storageState: await context.storageState() });
    // These checks read the Large view of the results.
    await ctx.addInitScript(() => localStorage.setItem("fuobe.results.view", "large"));
    if (before) await ctx.addInitScript(before);
    const page = await ctx.newPage();
    page.setDefaultTimeout(60_000);
    for (const w of SIZES) {
      await page.setViewportSize({ width: w, height: w < 600 ? 800 : 900 });
      await set(page);
      // (In view, and after a card has finished opening, so the picture shows what the person sees.)
      if (inside) await page.locator(inside).first().scrollIntoViewIfNeeded().catch(() => {});
      await page.waitForTimeout(450);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const box = inside ? await page.locator(inside).first().boundingBox() : null;
      if (over > 1) misfits.push(`${name} ${w} ${scheme}: scrolls sideways by ${over}`);
      if (inside && (!box || box.x < -1 || box.x + box.width > w + 1)) misfits.push(`${name} ${w} ${scheme}: ${inside} leaves the window`);
      if (shots) await page.screenshot({ path: path.join(shots, `w-${name}-${w}-${scheme}.png`) });
    }
    await ctx.close();
  }
}
const ask = (detail) => (page) => page.evaluate((d) => window.dispatchEvent(new CustomEvent("fuobe:link", { detail: d })), detail);

await stage("first-start", async () => {
  await open(tab, `${COPY}/`, 2500);
  await lead(tab).waitFor();
  // The place's name comes from the linked Fuobe; until it has answered, the address stands in.
  const first = flat(await lead(tab).innerText());
  check("first start leads with one button to use the linked Fuobe", first.startsWith(`Use ${PLACE}`) || first.startsWith(`Use ${HOST_NAME}`), first);
  await until(async () => (await linkState())?.placeName === PLACE, 30_000);
  await open(tab, `${COPY}/`, 2500);
  const words = flat(await lead(tab).innerText());
  check("the button names the place as the linked Fuobe names itself", words.startsWith(`Use ${PLACE}`), words);
  check("with the line under it, the code way and the way to an own GPU", words.includes("Works on any computer. Sign in once.") && words.includes("Use a code") && words.includes("Run on your own GPU (advanced)"), words);
  check("and no word about a price", !/free|\$|credit|price|plan|upgrade|limit/i.test(words), words);
  const big = await lead(tab).locator("button").first().boundingBox();
  const small = await lead(tab).getByRole("button", { name: "Run on your own GPU (advanced)" }).boundingBox();
  check("the button is the large one", !!big && !!small && big.height > small.height, `${big?.height} > ${small?.height}`);
  check("today's setup stays out of the way until it is asked for", !(await tab.locator("[data-own-setup]").first().isVisible()));
  await shot(tab, "01-first-start");
  await lead(tab).getByRole("button", { name: "Run on your own GPU (advanced)" }).click();
  await tab.locator("[data-own-setup]").first().waitFor({ state: "visible" });
  check('"Run on your own GPU (advanced)" opens today\'s setup', flat(await tab.locator("[data-own-setup]").first().innerText()).length > 20);
  await shot(tab, "02-own-setup");
  await open(tab, `${COPY}/settings`, 2500);
  check("Settings leads with the same button", (await lead(tab).count()) === 1 && flat(await lead(tab).innerText()).startsWith(`Use ${PLACE}`));
  const guest = await api(COPY, "/api/link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "poll" }) });
  check("nobody is signed in yet", (await linkState())?.state === "none" && guest.status < 500);
});

if (widths) {
  // Before anyone signed in, and with nothing of the person's own connected.
  await stage("widths-first", async () => {
    const closed = () => localStorage.removeItem("fuobe:open:get-started-own");
    const opened = () => localStorage.setItem("fuobe:open:get-started-own", "1");
    await sweep("first-start", (p) => open(p, `${COPY}/`, 1500), "[data-linked-lead]", closed);
    await sweep("first-start-own-setup", (p) => open(p, `${COPY}/`, 1500), "[data-own-setup]", opened);
    await sweep("first-start-settings", (p) => open(p, `${COPY}/settings`, 1500), "[data-linked-lead]", closed);
    await sweep("sign-in-card", async (p) => (await open(p, `${COPY}/image`, 1500), await ask({ again: false })(p), await p.locator("[data-linked-card]").waitFor()), "[data-linked-card]");
    await sweep("sign-in-again-card", async (p) => (await open(p, `${COPY}/image`, 1500), await ask({ again: true })(p), await p.locator("[data-linked-card]").waitFor()), "[data-linked-card]");
    // (One code per page: the card stays open while the window changes its width.)
    await sweep("code-card", async (p) => (await p.locator("[data-linked-code]").count()) || (await open(p, `${COPY}/image`, 1500), await ask({ again: false, code: true })(p), await p.locator("[data-linked-code]").waitFor()), "[data-linked-card]");
    // (The code a card asked for is put away, so the next stage starts as a first start does.)
    await api(COPY, "/api/link", { method: "POST", headers: { "Content-Type": "application/json", Origin: COPY }, body: JSON.stringify({ action: "cancel-code" }) });
    check("first start and the sign-in cards fit at 320 to 1920 px, light and dark", misfits.length === 0, misfits.join("; "));
  });
}

await stage("browser-sign-in", async () => {
  await open(tab, `${COPY}/`, 2500);
  await lead(tab).locator("button").first().click();
  const names = await allowOnHost(tab, "signup");
  check("the linked Fuobe's Allow page names this install by its address", names === COPY, names);
  const said = toastWith(tab, "Signed in as");
  await said.waitFor();
  const text = flat(await said.innerText());
  check('back here it says "Signed in as <name>" and that everything made is in the Library', /^Signed in as \S+/.test(text) && text.includes("Everything you make is in your Library."), text);
  await shot(tab, "03-signed-in");
  const now = await linkState();
  check("the install is signed in, by a name the linked Fuobe gave", now?.state === "linked" && !!now.name && now.placeName === PLACE, JSON.stringify(now));
  check("the address no longer says how the sign-in went", !new URL(tab.url()).searchParams.has("link"));
  await open(tab, `${COPY}/`, 2500);
  check("the first-start button is gone once signed in", (await lead(tab).count()) === 0);
  await open(tab, `${COPY}/settings`, 2500);
  const account = flat(await tab.locator("[data-linked-account]").innerText());
  check("Settings shows the sign-in, the way to the account there, and Sign out", account.includes("Signed in as") && account.includes(`Your account on ${HOST_NAME}`) && account.includes("Sign out"), account);
  await shot(tab, "04-settings-signed-in");
});

// With a Fuobe that is already running and runs nothing for others: the run is asked for, and answered in words.
await stage("run-asked", async () => {
  await signedIn();
  const sent = await pressRun(tab, "a red kite over a green hill");
  const words = typeof sent.body?.error === "string" ? sent.body.error : "";
  check("a run asked of a Fuobe that runs nothing for others is answered in words", sent.status === 201 || (sent.status >= 400 && sent.status < 500 && words.length > 0), `${sent.status} ${JSON.stringify(sent.body ?? null).slice(0, 240)}`);
  check("and the install is still signed in", (await linkState())?.state === "linked", JSON.stringify(await linkState()));
});

await stage("picture-run", async () => {
  await signedIn();
  billing.calls.length = 0;
  const before = comfy.posts();
  await open(tab, `${COPY}/image`, 3000);
  const box = tab.locator("textarea").first();
  await box.fill("a red kite over a green hill");
  const form = tab.locator("[data-composer-toolbar]").locator("..");
  const slot = await until(async () => {
    const t = flat(await form.innerText());
    return t.includes("7 units") && t.includes(PLACE) ? t : null;
  }, 30_000);
  check("before Run, the place is named and the price slot shows the linked Fuobe's own words", !!slot, slot ?? flat(await form.innerText()).slice(-200));
  await shot(tab, "05-before-run");
  const sent = await pressRun(tab, "a red kite over a green hill", { fresh: false });
  const id = sent.body?.items?.[0]?.id;
  check("Run makes the run here first", sent.status === 201 && !!id, `${sent.status}`);
  await tile(tab, id).waitFor();
  const head = flat(await tile(tab, id).locator("header").innerText());
  check("its tile is headed with the place's name", head.includes(PLACE), head);
  const done = await ended(id);
  check("the run ends with its result", !!done, JSON.stringify((await runOf(id))?.status));
  const url = done?.outputs?.[0]?.url ?? "";
  const file = url ? await fetch(`${COPY}${url}`) : null;
  const bytes = file?.ok ? Buffer.from(await file.arrayBuffer()) : Buffer.alloc(0);
  check("the result is a file in this install's own library", url.startsWith("/api/files/") && bytes.subarray(1, 4).toString() === "PNG", url);
  check("the row says where it ran", done?.provider === "remote" && done?.place === "pool", `${done?.provider} ${done?.place}`);
  await tile(tab, id).locator("img").first().waitFor();
  await shot(tab, "06-run-done");
  check("the linked Fuobe ran it once, on its own GPU", comfy.posts() === before + 1, `${comfy.posts() - before}`);
  const reserve = billing.calls_of("/v1/reserve").at(-1)?.body;
  check("the price that was shown went with the run", reserve?.shown?.amount === 7 && reserve?.shown?.priceVersion === "v7", JSON.stringify(reserve?.shown));
  await open(tab, `${COPY}/library`, 3000);
  check("the Library shows it", (await tab.locator("main img").count()) > 0);
  await shot(tab, "07-library");

  // The account menu: the linked Fuobe's lines, asked when the menu opens.
  await open(tab, `${COPY}/image`, 2500);
  await tab.getByRole("button", { name: /account|menu|profile/i }).last().click();
  const menu = tab.locator("[data-linked-menu]");
  await menu.waitFor();
  const lines = await until(async () => (flat(await menu.innerText()).includes("70 units") ? flat(await menu.innerText()) : null), 20_000);
  check("the account menu shows the linked Fuobe's balance lines as it sends them", !!lines && lines.includes(PLACE), lines ?? flat(await menu.innerText()));
  const link = menu.locator("[data-linked-account-link]");
  check('and "Your account on <host name>", which opens there in a new tab', flat(await link.innerText()).includes(`Your account on ${HOST_NAME}`) && ((await link.getAttribute("href")) ?? "").startsWith(HOST) && (await link.getAttribute("target")) === "_blank", await link.getAttribute("href"));
  await shot(tab, "08-account-menu");
  await tab.keyboard.press("Escape");
});

await stage("cancel", async () => {
  await signedIn();
  hold(2);
  const sent = await pressRun(tab, "a blue kite over a grey hill");
  const id = sent.body?.items?.[0]?.id;
  check("a second run starts", sent.status === 201 && !!id);
  check("and is under way on the linked Fuobe", await state(id, "running"));
  const progress = await until(async () => {
    const t = flat(await tile(tab, id).innerText());
    return /\d+%/.test(t) ? t : null;
  }, 30_000);
  check("its tile shows how far it is", !!progress, progress ?? flat(await tile(tab, id).innerText()).slice(0, 200));
  await shot(tab, "09-running");
  await tile(tab, id).getByRole("button", { name: /cancel/i }).first().click();
  check("Cancel ends it here", await state(id, "canceled", 30_000), (await runOf(id))?.status);
  const stopped = await until(async () => (await api(comfy.url, "/__fake/stats")).body?.running === null, 30_000);
  letGo();
  check("and on the linked Fuobe", !!stopped);
});

await stage("sign-out-and-code", async () => {
  await signedIn();
  await open(tab, `${COPY}/settings`, 2500);
  await tab.locator("[data-linked-account]").getByRole("button", { name: "Sign out", exact: true }).click();
  check("Sign out forgets the sign-in here", !!(await until(async () => (await linkState())?.state === "none", 30_000)));
  await lead(tab).waitFor();
  // (Read on the page of the Fuobe started here. One that is already running may lay its pages out another way.)
  if (!given) {
    const hostTab = await context.newPage();
    await open(hostTab, `${HOST}/settings#account`, 2500);
    const apps = hostTab.locator("[data-connected-apps]");
    await apps.waitFor();
    check("and the linked Fuobe no longer lists this install", !!(await until(async () => (await apps.locator("li").count()) === 0, 20_000)), `${await apps.locator("li").count()}`);
    await hostTab.close();
  }

  // The code way.
  await lead(tab).getByRole("button", { name: "Use a code", exact: true }).focus();
  await tab.keyboard.press("Enter");
  await card(tab).waitFor();
  const shown = tab.locator("[data-linked-code]");
  await shown.waitFor();
  const code = flat(await shown.innerText());
  const words = flat(await card(tab).innerText());
  check("Use a code (by keyboard) shows a code and where to type it", /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) && words.includes(`${HOST_NAME}/link/code`), words);
  await shot(tab, "10-code");
  await typeCodeOnHost(code);
  await tab.locator('[data-linked-card="done"]').waitFor({ timeout: 30_000 });
  const done = (await until(async () => (flat(await card(tab).innerText()).includes("Signed in as") ? flat(await card(tab).innerText()) : null), 20_000)) ?? flat(await card(tab).innerText());
  check("once it is typed there, the card says who is signed in", done.includes("Signed in as") && done.includes("Everything you make is in your Library."), done);
  await shot(tab, "11-code-done");
  await card(tab).getByRole("button", { name: "OK", exact: true }).click();
  check("the install is signed in again", (await linkState())?.state === "linked");
});

await stage("host-stops", async () => {
  await signedIn();
  hold(2);
  const before = comfy.posts();
  const sent = await pressRun(tab, "a kite while the other Fuobe restarts");
  const id = sent.body?.items?.[0]?.id;
  check("a run is under way", sent.status === 201 && (await state(id, "running")));
  await host.stop();
  const waits = await until(async () => {
    const t = flat(await tile(tab, id).innerText());
    return t.includes(`Reconnecting to ${PLACE}`) ? t : null;
  }, 60_000);
  check('with the linked Fuobe stopped, its tile says "Reconnecting to <place name>"', !!waits, waits ?? flat(await tile(tab, id).innerText()).slice(0, 200));
  check("and the run is still going here", ["running", "queued"].includes((await runOf(id))?.status));
  await shot(tab, "12-reconnecting");
  await host.start();
  letGo();
  const done = await ended(id, 240_000);
  check("started again, the run goes on to its result", !!done?.outputs?.length, (await runOf(id))?.status + " " + ((await runOf(id))?.error ?? ""));
  check("made once", comfy.posts() - before === 1, `${comfy.posts() - before}`);
});

await stage("copy-restarts", async () => {
  await signedIn();
  hold(2);
  const before = comfy.posts();
  const sent = await pressRun(tab, "a kite while this install restarts");
  const id = sent.body?.items?.[0]?.id;
  check("a run is under way", sent.status === 201 && (await state(id, "running")));
  await copy.stop();
  letGo();
  await until(async () => (await api(comfy.url, "/__fake/stats")).body?.running === null, 60_000);
  // From here on the copy has a GPU of its own: the stand-in ComfyUI.
  await copy.start({ COMFYUI_URL: comfy.url });
  const done = await ended(id, 180_000);
  check("this install, started again, finds the run and saves its result", !!done?.outputs?.length, (await runOf(id))?.status + " " + ((await runOf(id))?.error ?? ""));
  check("made once", comfy.posts() - before === 1, `${comfy.posts() - before}`);
  await open(tab, `${COPY}/image`, 3000);
  check("its tile shows the result", !!(await until(async () => (await tile(tab, id).locator("img").count()) > 0, 30_000)));
});

await stage("removed-on-host", async () => {
  await signedIn();
  hold(2);
  const sent = await pressRun(tab, "a kite while the app is removed");
  const id = sent.body?.items?.[0]?.id;
  check("a run is under way", sent.status === 201 && (await state(id, "running")));
  const hostTab = await context.newPage();
  await open(hostTab, `${HOST}/settings#account`, 2500);
  const apps = hostTab.locator("[data-connected-apps]");
  await apps.locator("li").first().waitFor();
  await apps.getByRole("button", { name: /^Remove / }).first().click();
  await hostTab.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
  await until(async () => (await apps.locator("li").count()) === 0, 20_000);
  await hostTab.close();
  const asked = await until(async () => (await linkState())?.state === "again", 60_000);
  check("removed on the linked Fuobe, this install asks to sign in again", !!asked, JSON.stringify(await linkState()));
  const words = await until(async () => {
    const t = flat(await tile(tab, id).innerText());
    return t.includes("Sign in again") ? t : null;
  }, 30_000);
  check("the run waits, and its tile says so", !!words && ["running", "queued"].includes((await runOf(id))?.status), words ?? flat(await tile(tab, id).innerText()).slice(0, 200));
  await shot(tab, "13-sign-in-again-tile");
  letGo();
  await open(tab, `${COPY}/settings`, 2500);
  const again = flat(await tab.locator("#linked-fuobe").innerText());
  check('Settings offers "Sign in again"', again.includes("Sign in again"), again);
  await shot(tab, "14-sign-in-again");
  await tab.locator("#linked-fuobe").getByRole("button", { name: "Sign in again" }).first().click();
  await allowOnHost(tab, "login");
  await toastWith(tab, "Signed in as").waitFor();
  const done = await ended(id, 180_000);
  check("signed in again, the waiting run goes on to its result", !!done?.outputs?.length, (await runOf(id))?.status + " " + ((await runOf(id))?.error ?? ""));
});

await stage("held-run", async () => {
  await signedIn();
  billing.refuse = { code: "blocked", title: "One quick step", text: "One more step and your run starts.", tone: "info", hold: true, action: { label: "Details", url: "/account" } };
  const sent = await pressRun(tab, "a kite the other Fuobe holds");
  const id = sent.body?.items?.[0]?.id;
  check("a run the linked Fuobe holds is made all the same", sent.status === 201 && !!id, `${sent.status} ${JSON.stringify(sent.body).slice(0, 200)}`);
  const box = tab.getByRole("dialog");
  await box.waitFor();
  const words = flat(await box.innerText());
  check("its card opens with the linked Fuobe's own words", words.includes("One quick step") && words.includes("One more step and your run starts."), words);
  const button = box.getByRole("link", { name: "Details" });
  check("the card's button opens the linked Fuobe in a new tab", ((await button.getAttribute("href")) ?? "") === `${HOST}/account` && (await button.getAttribute("target")) === "_blank", await button.getAttribute("href").catch(() => "none"));
  await shot(tab, "15-held-card");
  await tab.keyboard.press("Escape");
  const line = await until(async () => {
    const t = flat(await tile(tab, id).innerText());
    return t.includes("One quick step") ? t : null;
  }, 30_000);
  check("its tile shows the linked Fuobe's line", !!line && (await runOf(id))?.status === "queued", line ?? flat(await tile(tab, id).innerText()).slice(0, 200));
  await shot(tab, "16-held-tile");
  billing.refuse = null;
  const done = await ended(id, 180_000);
  check("and the run moves on by itself once the linked Fuobe lets it", !!done?.outputs?.length, (await runOf(id))?.status + " " + ((await runOf(id))?.error ?? ""));

  // A refusal with a card: nothing is made, and the card is the linked Fuobe's.
  billing.policy = { ...billing.policy, limits: { ...billing.policy.limits, held: undefined } };
  billing.refuse = { code: "limit", title: "That's today's runs", text: "More tomorrow.", action: { label: "See your account", url: "/account" } };
  await sleep(1500);
  const refused = await pressRun(tab, "a kite the other Fuobe turns down");
  billing.refuse = null;
  billing.policy = { ...billing.policy, limits: { ...billing.policy.limits, held: 5 } };
  const refusal = tab.getByRole("dialog");
  const shownCard = await until(async () => ((await refusal.count()) ? flat(await refusal.innerText()) : null), 20_000);
  check("a run the linked Fuobe turns down makes nothing here, and opens its card", refused.status >= 400 && !refused.body?.items && !!shownCard?.includes("More tomorrow."), `${refused.status} ${JSON.stringify(refused.body)} ${JSON.stringify(refused.headers)} ${shownCard}`);
  await shot(tab, "17-refusal-card");
  await tab.keyboard.press("Escape");
});

/** Until the returned stop is called, every job the stand-in ComfyUI takes runs out of memory. */
function ownGpuCant() {
  comfy.opts.failNext = "oom";
  const t = setInterval(() => (comfy.opts.failNext = "oom"), 50);
  return () => {
    clearInterval(t);
    comfy.opts.failNext = undefined;
  };
}

await stage("hand-over", async () => {
  await signedIn();
  if (copy.env.COMFYUI_URL !== comfy.url) {
    await copy.stop();
    await copy.start({ COMFYUI_URL: comfy.url });
  }
  await open(tab, `${COPY}/settings`, 3000);
  const where = tab.locator("#where-runs-go");
  await where.waitFor();
  const rows = flat(await where.innerText());
  check("Where your runs go lists the linked Fuobe beside the own GPU", rows.includes(PLACE) && /your gpu/i.test(rows), rows);
  check("signed in, the linked Fuobe is where runs go until the person picks", (await linkState())?.runs === true, JSON.stringify(await linkState()));
  await shot(tab, "18-where-runs-go");
  await where.getByRole("radio", { name: /your gpu/i }).first().click();
  check("the person's own pick is kept", !!(await until(async () => (await linkState())?.pick === "own", 20_000)), JSON.stringify(await linkState()));

  // A run the own GPU can't make: the offer, then the question.
  let cant = ownGpuCant();
  const sent = await pressRun(tab, "a kite the own GPU can't make");
  const id = sent.body?.items?.[0]?.id;
  check("with the own GPU picked, the run goes to it", sent.status === 201 && (await runOf(id))?.provider === "comfyui", `${sent.status} ${(await runOf(id))?.provider ?? JSON.stringify(sent.body)}`);
  check("where it fails", await state(id, "failed", 90_000), (await runOf(id))?.status);
  cant();
  const offer = tile(tab, id).getByRole("button", { name: `Run on ${PLACE}` });
  await offer.waitFor();
  await shot(tab, "19-offer");
  // The linked Fuobe has a price for it that nobody saw yet: its card says it, and the run goes at that price.
  const posted = (status) => tab.waitForResponse((r) => r.url() === `${COPY}/api/generations` && r.request().method() === "POST" && (!status || r.status() === status), { timeout: 60_000 });
  const first = posted();
  await offer.click();
  const firstRes = await first;
  const firstBody = await firstRes.json().catch(() => null);
  const priced = tab.getByRole("dialog");
  const pricedWords = await until(async () => ((await priced.count()) ? flat(await priced.innerText()) : null), 20_000);
  check("a price the person hasn't seen is shown first, in the linked Fuobe's words", firstRes.status() === 409 && firstBody?.code === "price-changed" && !!pricedWords?.startsWith(`Run on ${PLACE}`) && pricedWords.includes("7 units"), `${firstRes.status()} ${JSON.stringify(firstBody).slice(0, 300)} ${pricedWords}`);
  await shot(tab, "19b-price-card");
  const atPrice = posted(201);
  await priced.getByRole("button", { name: "Run at this price" }).click();
  const second = (await (await atPrice).json().catch(() => null))?.items?.[0]?.id;
  const done = second ? await ended(second) : null;
  check('its tile offers "Run on <place name>", and the run is made there', !!done?.outputs?.length && done.provider === "remote", `${second} ${(await runOf(second ?? "x"))?.status}`);
  check("at the price it showed", billing.calls_of("/v1/reserve").some((c) => c.body?.shown?.amount === 7 && c.body?.shown?.priceVersion === "v7" && String(c.body?.requestId ?? "").length > 0));

  const question = tab.getByText(`Next time, run on ${PLACE} automatically when your GPU can't?`);
  check("a run that went through the card isn't followed by a question", (await question.count()) === 0);

  /** A run the own GPU can't make, and its tile's offer. */
  const failedRun = async (prompt) => {
    const stop = ownGpuCant();
    const run = await pressRun(tab, prompt);
    const runId = run.body?.items?.[0]?.id;
    await state(runId, "failed", 90_000);
    stop();
    return runId;
  };
  const remoteRunOf = async (prompt) => {
    const list = (await api(COPY, "/api/generations?limit=12")).body;
    return (list?.items ?? list?.generations ?? []).find((g) => g.provider === "remote" && g.prompt === prompt);
  };

  // Nothing to pay, and still something the linked Fuobe shows first: its card, never a run at the press.
  billing.price.amount = 0;
  const zeroId = await failedRun("a kite that shows its line first");
  const offer0 = tile(tab, zeroId).getByRole("button", { name: `Run on ${PLACE}` });
  await offer0.waitFor();
  const zeroFirst = posted();
  await offer0.click();
  const zeroRes = await zeroFirst;
  const zeroCard = tab.getByRole("dialog");
  const zeroWords = await until(async () => ((await zeroCard.count()) ? flat(await zeroCard.innerText()) : null), 20_000);
  check("a line the person hasn't read is shown first, whatever it says", zeroRes.status() === 409 && !!zeroWords?.startsWith(`Run on ${PLACE}`) && zeroWords.includes("0 units"), `${zeroRes.status()} ${zeroWords}`);
  const zeroAt = posted(201);
  await zeroCard.getByRole("button", { name: "Run at this price" }).click();
  const zeroRun = (await (await zeroAt).json().catch(() => null))?.items?.[0]?.id;
  check("and the run is made at the press on the card", (await runOf(zeroRun ?? "x"))?.provider === "remote", `${zeroRun}`);
  if (zeroRun) await ended(zeroRun);
  check("with no question after it", (await question.count()) === 0);

  // A run the linked Fuobe has nothing to show for: made at the press, then the question.
  billing.price.version = "";
  const againId = await failedRun("one more kite the own GPU can't make");
  const offer2 = tile(tab, againId).getByRole("button", { name: `Run on ${PLACE}` });
  await offer2.waitFor();
  const direct = posted(201);
  await offer2.click();
  const directId = (await (await direct).json().catch(() => null))?.items?.[0]?.id;
  check("where the linked Fuobe has nothing to show first, a press on the offer makes the run there", (await runOf(directId ?? "x"))?.provider === "remote", `${directId}`);
  const asked = await until(async () => (await question.count()) > 0, 20_000);
  check("then it asks whether to do so by itself next time", !!asked);
  await shot(tab, "20-question");
  if (asked) await tab.getByRole("button", { name: /^(yes|turn on|always)/i }).first().click();
  check("a yes turns the switch on", !!(await until(async () => (await linkState())?.auto === "on", 20_000)), JSON.stringify(await linkState()));
  if (directId) await ended(directId);

  const failed = await failedRun("another kite the own GPU can't make");
  const byItself = await until(async () => {
    const g = await remoteRunOf("another kite the own GPU can't make");
    return g?.status === "succeeded" ? g : null;
  }, 120_000, 1500);
  check("with the switch on, the next such run goes to the linked Fuobe by itself", !!byItself?.outputs?.length, (await runOf(failed))?.status);
  await shot(tab, "21-moved");

  // With the switch on and a price nobody saw: nothing is sent by itself, and the linked Fuobe's card opens.
  billing.price.amount = 7;
  billing.price.version = "v7";
  const reservesBefore = billing.calls_of("/v1/reserve").length;
  const keptId = await failedRun("a kite that has a price there");
  const opened = tab.getByRole("dialog");
  const openedWords = await until(async () => ((await opened.count()) ? flat(await opened.innerText()) : null), 60_000);
  check("a run with a price nobody saw opens the linked Fuobe's card by itself", !!openedWords?.startsWith(`Run on ${PLACE}`) && openedWords.includes("7 units"), `${openedWords} ${JSON.stringify((await runOf(keptId))?.moveAsks)}`);
  check("and nothing was made or set aside for it before a press", !(await remoteRunOf("a kite that has a price there")) && billing.calls_of("/v1/reserve").length === reservesBefore, `${billing.calls_of("/v1/reserve").length - reservesBefore} reserves`);
  await shot(tab, "21b-price-card-by-itself");
  const keptAt = posted(201);
  await opened.getByRole("button", { name: "Run at this price" }).click();
  const keptRun = (await (await keptAt).json().catch(() => null))?.items?.[0]?.id;
  const keptDone = keptRun ? await ended(keptRun) : null;
  check("the press on the card makes the run there, at the price it showed", !!keptDone?.outputs?.length && keptDone.provider === "remote" && billing.calls_of("/v1/reserve").slice(reservesBefore).some((c) => c.body?.shown?.amount === 7 && c.body?.shown?.priceVersion === "v7"), `${keptRun}`);
  // The card opened once: the page read again shows the tile with its offer, and no card.
  await open(tab, `${COPY}/image`, 4000);
  check("the card opens once for a run", (await tab.getByRole("dialog").count()) === 0 && (await tile(tab, keptId).getByRole("button", { name: `Run on ${PLACE}` }).count()) > 0);
  billing.price.amount = 0;
  billing.price.version = "";

  // Not signed in: the sign-in card comes first, and the run goes once signed in.
  await open(tab, `${COPY}/settings`, 2500);
  await tab.locator("[data-linked-account]").getByRole("button", { name: "Sign out", exact: true }).click();
  await until(async () => (await linkState())?.state === "none", 30_000);
  // (Signed out, the studios are on the browser's own switch again: this person's is on Open source.)
  await tab.evaluate(() => localStorage.setItem("fuobe.engine", "open"));
  cant = ownGpuCant();
  const fourth = await pressRun(tab, "a kite before signing in");
  const lost = fourth.body?.items?.[0]?.id;
  check("signed out, the run goes to the own GPU", (await runOf(lost))?.provider === "comfyui" && (await state(lost, "failed", 90_000)), `${fourth.status} ${JSON.stringify(fourth.body).slice(0, 300)}`);
  cant();
  const offered = tile(tab, lost).getByRole("button", { name: `Run on ${PLACE}` });
  await offered.waitFor();
  await offered.click();
  await tab.locator('[data-linked-card="ask"]').waitFor();
  const ask = flat(await card(tab).innerText());
  check("the offer asks for the sign-in first, and says the draft stays", ask.includes(`Sign in to ${PLACE}`) && ask.includes("Your draft stays as it is"), ask);
  await shot(tab, "22-sign-in-card");
  await card(tab).getByRole("button", { name: "Use a code", exact: true }).click();
  await tab.locator("[data-linked-code]").waitFor();
  const resent = tab.waitForResponse((r) => r.url() === `${COPY}/api/generations` && r.request().method() === "POST" && r.status() === 201, { timeout: 60_000 });
  await typeCodeOnHost(flat(await tab.locator("[data-linked-code]").innerText()));
  const fifth = (await (await resent).json().catch(() => null))?.items?.[0]?.id;
  const made = fifth ? await ended(fifth) : null;
  check("and the run is made on the linked Fuobe once signed in", !!made?.outputs?.length && made.provider === "remote", `${fifth}`);
  billing.price.version = "v7";
});

if (widths) {
  await stage("widths", async () => {
    const before = misfits.length;
    await signedIn();
    await sweep("where-runs-go", async (p) => (await open(p, `${COPY}/settings`, 1500), await p.locator("#where-runs-go").scrollIntoViewIfNeeded()), "#where-runs-go");
    // The account menu: under the avatar, and on a phone in the "You" sheet.
    await sweep(
      "account-menu",
      async (p) => {
        await open(p, `${COPY}/image`, 1500);
        const avatar = p.locator('button[aria-label^="Account and settings"]:visible').first();
        if (await avatar.count()) await avatar.click();
        else await p.locator('button[data-tab="you"]:visible').first().click();
        await p.locator("[data-linked-menu]:visible").first().waitFor();
      },
      "[data-linked-menu]:visible",
    );

    // A held run: its tile and its card.
    await api(COPY, "/api/link", { method: "POST", headers: { "Content-Type": "application/json", Origin: COPY }, body: JSON.stringify({ action: "pick", pick: "linked" }) });
    billing.refuse = { code: "blocked", title: "One quick step", text: "One more step and your run starts.", tone: "info", hold: true, action: { label: "Details", url: "/account" } };
    const sent = await pressRun(tab, "a kite held for the screens");
    const id = sent.body?.items?.[0]?.id;
    await tab.keyboard.press("Escape");
    await sweep("held-tile", async (p) => (await open(p, `${COPY}/image`, 1500), await p.locator(`[data-gen-id="${id}"]`).waitFor()), `[data-gen-id="${id}"]`);
    await sweep(
      "held-card",
      async (p) => {
        await open(p, `${COPY}/image`, 1500);
        await p.evaluate(() => window.dispatchEvent(new CustomEvent("fuobe:billing", { detail: { code: "held", heldRun: true, title: "One quick step", error: "One more step and your run starts.", tone: "info", action: { label: "Details", url: "/account" } } })));
        await p.getByRole("dialog").waitFor();
      },
      '[role="dialog"]',
    );
    // The cards a run's answer opens: a run not started as asked, one way on to the linked Fuobe, a price to say yes to.
    const cardOf = (detail) => async (p) => {
      await open(p, `${COPY}/image`, 1500);
      await p.evaluate((d) => window.dispatchEvent(new CustomEvent("fuobe:billing", { detail: d.code === "price-changed" ? { ...d, runAgain: async () => true } : d })), detail);
      await p.getByRole("dialog").waitFor();
    };
    await sweep("refusal-card", cardOf({ code: "limit", title: "That's today's runs", error: "More tomorrow.", action: { label: "See your account", url: `${HOST}/account` } }), '[role="dialog"]');
    await sweep("continue-card", cardOf({ code: "action-needed", error: "", action: { label: `Continue on ${HOST_NAME}`, url: `${HOST}/account` } }), '[role="dialog"]');
    await sweep("price-card", cardOf({ code: "price-changed", error: "The price is now 7 units.", quote: { allowed: true, amount: 0, priceVersion: "linked:x", text: "7 units", sub: "from your test balance" } }), '[role="dialog"]');
    billing.refuse = null;
    await ended(id, 120_000);
    check("Where your runs go, the account menu, a held tile and each card fit at 320 to 1920 px, light and dark", misfits.length === before, misfits.slice(before).join("; "));
  });
}

console.log("");
check("no page error in the browser", errors.length === 0, errors.join(" | "));
check("nothing this install answered the browser held a token", leaks.length === 0, leaks.join(" "));
const logged = fs.readFileSync(copy.log, "utf8");
check("and none is in its log", !/fuobe_ap[pr]_/.test(logged));
console.log(failures.length ? `\n${failures.length} failed:\n  ${failures.join("\n  ")}` : "\nAll passed.");
await end(failures.length ? 1 : 0);
