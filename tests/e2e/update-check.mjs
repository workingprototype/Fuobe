// Updates between two installs, end to end.
//
// The script starts both itself: a Fuobe that answers (this checkout, with sign-in, public sign-up and linked apps on)
// and a Fuobe that asks it (another checkout, with the first one's address as its linked Fuobe). It gives the first a
// release.json for a newer version, signed with a key it makes for the run and keeps in memory, and gives the second
// that key's public half as its release-keys.pub.
//
// It checks that the asking install hears of the newer version a few seconds after it starts, that its owner sees
// "Update available" with the version in the top bar, that a press (or Enter) opens what's new with the two commands,
// that Settings shows Updates and About the version, that the answering Fuobe wrote down one row for the install and
// nothing else about it, that switching "Tell them about the newest version" off there puts the button away, that
// an install started again within the hour of its last ask doesn't ask at its start, and that a release signed with
// another key is not believed. With --widths it also looks at the bar, the panel and
// Settings at eight widths, light and dark: no sideways scroll, nothing over anything else, the panel inside the page.
//
// Usage: node tests/e2e/update-check.mjs --app-dir <another checkout of Fuobe, installed>
//          [--host-port 3471] [--app-port 3472] [--data <folder>] [--shots <folder>] [--widths]
// It stops the two servers it started. Exits 1 on a failed check.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { KEYS_FILE, keysText, newKeyPair, privateKeyOf, RELEASE_FILE, releaseText, SIGNATURE_FILE, signText } from "../../scripts/lib/release.mjs";
import { launch, root } from "./_browser.mjs";
import { serverEnv } from "./_env.mjs";

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const appDir = flag("--app-dir") && path.resolve(flag("--app-dir"));
const hostPort = Number(flag("--host-port") ?? 3471);
const appPort = Number(flag("--app-port") ?? 3472);
const data = path.resolve(flag("--data") ?? fs.mkdtempSync(path.join(os.tmpdir(), "fuobe-update-check-")));
const shots = flag("--shots") && path.resolve(flag("--shots"));
const widths = argv.includes("--widths");
if (!appDir || !fs.existsSync(path.join(appDir, "package.json")) || path.resolve(appDir) === root) {
  console.error("Give another checkout of Fuobe for the install that asks: --app-dir <folder> (two dev servers can't share one folder).");
  process.exit(1);
}
if (shots) fs.mkdirSync(shots, { recursive: true });

const HOST = `http://localhost:${hostPort}`;
const APP = `http://localhost:${appPort}`;
const PASSWORD = "update check owner";
const failures = [];
const check = (label, ok, extra = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label.padEnd(92)}${extra ? ` ${extra}` : ""}`);
  if (!ok) failures.push(label);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 90_000, every = 500) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(every);
  }
};

// ---------------------------------------------------------------------------
// The files of the two installs

const pair = () => {
  const p = newKeyPair();
  return { key: p.key, sign: (text) => signText(text, privateKeyOf(p.secret)) };
};
const working = pair();
const spare = pair();
const stranger = pair();
const own = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8")).version;
const [major, minor] = own.split(".").map(Number);
const NEWER = `${major}.${minor + 1}.0`;
const NOTES = ["Sign in from your own Fuobe.", "Everything you make is in your Library.", "One press brings in the next version."];
const RELEASE = releaseText({ version: NEWER, commit: "c".repeat(40), date: "2026-01-31T09:00:00Z", node: "22.0.0", pnpm: "10.34.9", database: false, notes: NOTES, minFrom: "0.0.1", packageSha256: "d".repeat(64), filesSha256: "e".repeat(64) });

const dirs = { hostData: path.join(data, "e2e-host"), appData: path.join(data, "e2e-app"), hostFiles: path.join(data, "e2e-host-files"), appFiles: path.join(data, "e2e-app-files") };
for (const d of Object.values(dirs)) {
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
}
const signedBy = (who) => {
  fs.writeFileSync(path.join(dirs.hostFiles, RELEASE_FILE), RELEASE);
  fs.writeFileSync(path.join(dirs.hostFiles, SIGNATURE_FILE), `${who.sign(RELEASE)}\n`);
};
signedBy(working);
fs.writeFileSync(path.join(dirs.hostFiles, KEYS_FILE), keysText([{ name: "working", key: working.key }, { name: "spare", key: spare.key }]));
fs.writeFileSync(path.join(dirs.appFiles, KEYS_FILE), keysText([{ name: "working", key: working.key }, { name: "spare", key: spare.key }]));

// ---------------------------------------------------------------------------
// The two servers

const started = new Map();
function start(name, dir, port, env) {
  const log = fs.openSync(path.join(data, `e2e-${name}.log`), "a");
  const child = spawn(process.execPath, [path.join(dir, "node_modules", "next", "dist", "bin", "next"), "dev", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: dir,
    env: serverEnv({ NEXT_TELEMETRY_DISABLED: "1", COMFYUI_URL: "http://127.0.0.1:9", ...env }),
    stdio: ["ignore", log, log],
    detached: process.platform !== "win32",
  });
  started.set(name, child);
  return child;
}
function stop(name) {
  const child = started.get(name);
  if (!child || child.exitCode !== null) return;
  started.delete(name);
  try {
    // The server and the processes it started, and nothing else.
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}
const stopAll = () => [...started.keys()].forEach(stop);
process.on("exit", stopAll);
process.on("SIGINT", () => process.exit(1));

const up = (url) => until(async () => (await fetch(`${url}/api/version`, { signal: AbortSignal.timeout(20_000) })).ok, 180_000, 1000);
const startHost = () =>
  start("host", root, hostPort, { FUOBE_DATA_DIR: dirs.hostData, FUOBE_RELEASE_DIR: dirs.hostFiles, FUOBE_REMOTE_URL: "", FUOBE_PASSWORD: PASSWORD, FUOBE_PUBLIC_SIGNUP: "1", FUOBE_ACCOUNT_APPS: "1" });
const startApp = () => start("app", appDir, appPort, { FUOBE_DATA_DIR: dirs.appData, FUOBE_RELEASE_DIR: dirs.appFiles, FUOBE_REMOTE_URL: HOST, FUOBE_PASSWORD: "", FUOBE_PUBLIC_SIGNUP: "", FUOBE_ACCOUNT_APPS: "" });
/** The stopped asking install's last ask is moved two hours back: as if it were started again that much later. */
function twoHoursLater() {
  const d = new DatabaseSync(path.join(dirs.appData, "fuobe.db"));
  try {
    d.prepare("UPDATE settings SET value = ? WHERE key = 'update.triedAt'").run(String(Date.now() - 2 * 3_600_000));
  } finally {
    d.close();
  }
}
/**
 * The asking install is stopped and started again. `fresh`: as a new install, with no data. `later`: as if two hours
 * went by while it was stopped (an install started again within the hour of its last ask doesn't ask at its start).
 */
async function restartApp(o = {}) {
  stop("app");
  await until(async () => !(await fetch(`${APP}/api/version`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)), 30_000);
  // Windows lets go of a stopped server's files a moment after it.
  if (o.fresh) fs.rmSync(dirs.appData, { recursive: true, force: true, maxRetries: 40, retryDelay: 500 });
  if (o.later) await until(async () => (twoHoursLater(), true), 30_000, 500);
  startApp();
  return up(APP);
}

const json = async (url, init) => {
  const res = await fetch(url, init);
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
};
const updateOf = async () => (await json(`${APP}/api/update`)).body;
/** The asking install's row on the answering Fuobe: it changes each time the install asked. */
let cookie = "";
const installs = async () => (await json(`${HOST}/api/admin/apps/installs`, { headers: { cookie } })).body;
const lastAsked = async (install) => (await installs())?.items?.find((r) => r.install === install)?.lastAsked ?? 0;
const askedAgain = (install, since) => until(async () => (await lastAsked(install)) > since, 90_000);

/** The words of a button that show (the parts kept for screen readers alone are a pixel wide). */
const shownWords = (el) =>
  [...el.querySelectorAll("span")]
    .filter((s) => s.getBoundingClientRect().width > 2)
    .map((s) => s.textContent.trim())
    .join(" ");

/** What the pages wrote as errors, by page. */
const pageErrors = [];
const listen = (page, at) => {
  const where = () => page.url().replace(APP, "") || "/";
  page.on("pageerror", (e) => pageErrors.push(`${at} ${where()}: ${String(e?.message ?? e)}`));
  page.on("console", (m) => m.type() === "error" && pageErrors.push(`${at} ${where()}: ${m.text()}`));
};

let browser;
try {
  startHost();
  check("the answering Fuobe starts", !!(await up(HOST)));
  startApp();
  check("the asking Fuobe starts", !!(await up(APP)));

  // -------------------------------------------------------------------------
  // The version, and the check on start

  const hostVersion = await json(`${HOST}/api/version`);
  check("/api/version answers the version and the commit", hostVersion.body?.version === own && /^[0-9a-f]{40}$/.test(hostVersion.body?.commit ?? ""), JSON.stringify(hostVersion.body));
  const plain = await json(`${HOST}/api/v1/site`);
  check("a read of the site with no version gets the answer it got before", plain.status === 200 && !("newest" in plain.body) && !("appVersion" in plain.body) && plain.headers.get("cache-control") === "public, max-age=60");

  const heard = await until(async () => (await updateOf())?.newest, 120_000);
  check("the asking install hears of the newer version a few seconds after it starts", heard?.version === NEWER, JSON.stringify(heard?.version));
  check("what's new came with it", JSON.stringify(heard?.notes) === JSON.stringify(NOTES));

  const login = await fetch(`${HOST}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: HOST }, body: JSON.stringify({ password: PASSWORD }) });
  cookie = (login.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  check("the answering Fuobe's owner signs in", login.ok && !!cookie);
  const rows = await installs();
  const row = rows?.items?.[0];
  check("the answering Fuobe wrote down one row for the install", rows?.total === 1 && rows.items.length === 1, JSON.stringify(rows?.total));
  check("the row holds its id, its version, changed or not, first and last asked, and nothing else", !!row && Object.keys(row).sort().join() === "changed,firstAsked,install,lastAsked,version" && row.version === own && typeof row.changed === "boolean" && /^[0-9a-f]{32}$/.test(row.install), JSON.stringify(row));
  check("the counts by version name the install's version", rows?.versions?.[0]?.version === own && rows.versions[0].installs === 1);
  const guest = await json(`${HOST}/api/admin/apps/installs`);
  check("a visitor who isn't signed in doesn't get the rows", guest.status === 401 || guest.status === 403, String(guest.status));
  const hostUpdate = await json(`${HOST}/api/update`, { headers: { cookie } });
  check("the answering Fuobe asks nobody itself", hostUpdate.status === 200 && hostUpdate.body?.asks === false && !hostUpdate.body?.newest);
  check("a visitor who isn't signed in gets nothing of updates there", [401, 403].includes((await json(`${HOST}/api/update`)).status));

  // -------------------------------------------------------------------------
  // The top bar, the panel, Settings

  browser = await launch();
  const LABEL = `Update available · ${NEWER}`;
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  listen(page, "1280px");
  await page.goto(APP, { waitUntil: "domcontentloaded" });
  const button = page.getByRole("button", { name: LABEL }).first();
  await button.waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
  check(`the owner sees "${LABEL}" in the top bar`, await button.isVisible());
  const reads = await button.evaluate(shownWords).catch(() => "");
  check("the button reads Update available and the version", reads === LABEL, JSON.stringify(reads));
  await button.click();
  const panel = page.getByRole("dialog");
  await panel.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
  const text = (await panel.innerText().catch(() => "")) || "";
  check("a press opens What's new", /What.s new/.test(text) && text.includes(`Fuobe ${NEWER}`) && text.includes("31 January 2026"));
  check("with every line of it", NOTES.every((n) => text.includes(n)));
  check("ending with the two commands to update by hand, to that version's release", text.includes("To update, run these two commands in Fuobe’s folder, then start Fuobe again.") && text.replace(/\s+/g, " ").includes(`git pull --ff-only origin v${NEWER} pnpm install`), JSON.stringify(text.slice(-160)));
  if (shots) await page.screenshot({ path: path.join(shots, "panel-1280-light.png") });
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
  check("Escape closes it, and the button has the focus again", !(await panel.isVisible()) && (await button.evaluate((el) => el === document.activeElement)));
  await page.keyboard.press("Enter");
  await panel.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  check("Enter opens it from the keyboard", await panel.isVisible());
  await page.keyboard.press("Tab");
  const copy = panel.getByRole("button", { name: "Copy" });
  await copy.focus();
  check("Copy is reached by the keyboard", await copy.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Escape");

  await page.goto(`${APP}/settings#updates`, { waitUntil: "domcontentloaded" });
  const section = page.locator("section#updates");
  await section.getByText("Share that is told").waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
  const sectionText = ((await section.innerText().catch(() => "")) || "").replace(/\s+/g, " ");
  check("Settings has Updates: the version, and the newer one", sectionText.includes(`Fuobe ${own}`) && sectionText.includes(LABEL), sectionText.slice(0, 120));
  check("and the two update settings in plain words", sectionText.includes("Tell them about the newest version") && sectionText.includes("Share that is told"));
  if (shots) await page.screenshot({ path: path.join(shots, "settings-updates-1280-light.png"), fullPage: false });
  await section.getByRole("button", { name: /What.s new/ }).click();
  await panel.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  check("What's new opens from Settings too", await panel.isVisible());
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
  await page.goto(`${APP}/settings#about`, { waitUntil: "domcontentloaded" });
  const about = page.getByTestId("app-version").first();
  await about.waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
  const aboutText = ((await about.innerText().catch(() => "")) || "").replace(/\s+/g, " ");
  check('About shows "Fuobe <version>" and the commit', aboutText.includes(`Fuobe ${own}`) && /commit [0-9a-f]{12}/.test(aboutText), aboutText);
  await about.scrollIntoViewIfNeeded().catch(() => {});
  await sleep(500);
  if (shots) await page.screenshot({ path: path.join(shots, "settings-about-1280-light.png") });

  // The share box and the switch, by keyboard and click, saved on the asking install's own settings.
  await page.goto(`${APP}/settings#updates`, { waitUntil: "domcontentloaded" });
  const share = section.getByLabel("Share that is told");
  await share.waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
  await share.fill("250");
  check("a share over 100 is told so, and can't be saved", (await section.getByText("A whole number from 0 to 100.").isVisible()) && (await section.getByRole("button", { name: "Save" }).isDisabled()));
  await share.fill("10");
  await share.press("Enter");
  const saved = await until(async () => (await json(`${APP}/api/admin/site/updates`)).body?.share === 10, 15_000);
  check("Enter in the box saves the share", !!saved);
  await section.getByRole("switch", { name: "Tell them about the newest version" }).click();
  check("the switch saves at a press", !!(await until(async () => (await json(`${APP}/api/admin/site/updates`)).body?.tell === false, 15_000)));
  await fetch(`${APP}/api/admin/site/updates`, { method: "PATCH", headers: { "Content-Type": "application/json", Origin: APP }, body: JSON.stringify({ tell: true, share: 100 }) });

  // -------------------------------------------------------------------------
  // Widths

  if (widths) {
    for (const scheme of ["light", "dark"]) {
      for (const width of [320, 375, 414, 768, 1024, 1280, 1440, 1920]) {
        const ctx = await browser.newContext({ viewport: { width, height: width < 768 ? 760 : 900 }, colorScheme: scheme, ...(width < 768 && { hasTouch: true }) });
        const p = await ctx.newPage();
        const at = `${width}px ${scheme}`;
        listen(p, at);
        await p.goto(APP, { waitUntil: "domcontentloaded" });
        const b = p.locator('[data-testid="update-button"]:visible').first();
        await b.waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
        check(`${at}: the button shows`, await b.isVisible().catch(() => false));
        const facts = await p.evaluate(() => {
          const el = [...document.querySelectorAll('[data-testid="update-button"]')].find((e) => e.getBoundingClientRect().width > 0);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const over = [...(el.parentElement?.children ?? [])]
            .filter((s) => s !== el && s.getBoundingClientRect().width > 0)
            .filter((s) => {
              const q = s.getBoundingClientRect();
              return q.left < r.right - 0.5 && q.right > r.left + 0.5 && q.top < r.bottom - 0.5 && q.bottom > r.top + 0.5;
            }).length;
          // The bar the button is in: nothing in it may lie over anything else, and nothing may be pushed out of it.
          let bar = el.parentElement;
          while (bar && !["sticky", "fixed"].includes(getComputedStyle(bar).position)) bar = bar.parentElement;
          const parts = [...(bar?.querySelectorAll("a, button") ?? [])].map((x) => ({ x, q: x.getBoundingClientRect() })).filter((p) => p.q.width > 2 && p.q.height > 2);
          const crossed = [];
          for (let i = 0; i < parts.length; i++)
            for (let j = i + 1; j < parts.length; j++) {
              const [a, b] = [parts[i], parts[j]];
              if (a.x.contains(b.x) || b.x.contains(a.x)) continue;
              if (a.q.left < b.q.right - 1 && a.q.right > b.q.left + 1 && a.q.top < b.q.bottom - 1 && a.q.bottom > b.q.top + 1) crossed.push(`${(a.x.textContent || a.x.getAttribute("aria-label") || "").trim().slice(0, 20)} / ${(b.x.textContent || b.x.getAttribute("aria-label") || "").trim().slice(0, 20)}`);
            }
          const out = parts.filter((p) => p.q.left < -0.5 || p.q.right > window.innerWidth + 0.5).length;
          const reads = [...el.querySelectorAll("span")].filter((s) => s.getBoundingClientRect().width > 2).map((s) => s.textContent.trim()).join(" ");
          return { sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, inside: r.left >= 0 && r.right <= window.innerWidth + 0.5, over, name: el.getAttribute("aria-label"), clipped: el.scrollWidth > el.clientWidth + 1, reads, width: Math.round(r.width), crossed, out };
        });
        check(`${at}: no sideways scroll, the button inside the bar and over nothing`, !!facts && facts.sideways <= 0 && facts.inside && facts.over === 0 && !facts.clipped && facts.crossed.length === 0 && facts.out === 0, JSON.stringify(facts));
        const words = width < 400 ? `Update · ${NEWER}` : LABEL;
        check(`${at}: it reads "${words}", and its name is "${LABEL}"`, facts?.reads === words && facts?.name === LABEL, JSON.stringify(facts?.reads));
        if (shots) await p.screenshot({ path: path.join(shots, `bar-${width}-${scheme}.png`), clip: { x: 0, y: 0, width, height: 120 } });
        // The page under the panel has finished loading before the press: the panel marks the rest of the page as
        // behind it, and a part that React takes over after that writes a note about the marks.
        await p.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
        await b.click().catch(() => {});
        const d = p.getByRole("dialog");
        await d.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
        await sleep(250);
        const fit = await p.evaluate(() => {
          const el = document.querySelector('[data-testid="whats-new"]');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const pre = el.querySelector("pre");
          const copy = [...el.querySelectorAll("button")].find((x) => x.textContent?.includes("Copy"));
          const c = copy?.getBoundingClientRect();
          const q = pre?.getBoundingClientRect();
          return {
            // Each command is whole in its box: nothing of it is to the side of what shows.
            whole: !!pre && pre.scrollWidth <= pre.clientWidth + 1 && !!q && q.left >= r.left && q.right <= r.right,
            inside: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5,
            sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            wide: el.scrollWidth - el.clientWidth,
            copyInside: !!c && c.right <= r.right && c.left >= r.left,
            apart: !!c && !!q && (q.right <= c.left + 0.5 || q.bottom <= c.top + 0.5),
          };
        });
        check(`${at}: the panel is inside the page, with nothing cut off or over anything`, !!fit && fit.inside && fit.sideways <= 0 && fit.wide <= 0 && fit.whole && fit.copyInside && fit.apart, JSON.stringify(fit));
        if (shots) await p.screenshot({ path: path.join(shots, `panel-${width}-${scheme}.png`) });
        await p.keyboard.press("Escape");
        await p.goto(`${APP}/settings#updates`, { waitUntil: "domcontentloaded" });
        const s = p.locator("section#updates");
        await s.getByText("Share that is told").waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
        await s.scrollIntoViewIfNeeded().catch(() => {});
        const set = await p.evaluate(() => {
          const el = document.querySelector("section#updates");
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const wide = [...el.querySelectorAll("*")].filter((x) => x.getBoundingClientRect().right > window.innerWidth + 0.5).length;
          return { sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, inside: r.left >= 0 && r.right <= window.innerWidth + 0.5, wide };
        });
        check(`${at}: Settings → Updates fits`, !!set && set.sideways <= 0 && set.inside && set.wide === 0, JSON.stringify(set));
        if (shots) await s.screenshot({ path: path.join(shots, `settings-${width}-${scheme}.png`) }).catch(() => {});
        await ctx.close();
      }
    }
  }

  check("no page wrote an error", pageErrors.length === 0, pageErrors.slice(0, 3).map((e) => e.slice(0, 4000)).join("\n"));

  // -------------------------------------------------------------------------
  // The answering Fuobe stops telling; a release signed by another key

  const since = await lastAsked(row?.install);
  const off = await json(`${HOST}/api/admin/site/updates`, { method: "PATCH", headers: { "Content-Type": "application/json", cookie, Origin: HOST }, body: JSON.stringify({ tell: false }) });
  check("the answering Fuobe's owner switches telling off", off.status === 200 && off.body?.tell === false, JSON.stringify(off.body));
  const held = await json(`${HOST}/api/v1/site?v=${own}&install=e2e-install-0001`);
  check("an install that asks is then told the version it already has", held.body?.appVersion === own && !("newest" in held.body));
  await restartApp();
  await sleep(15_000);
  check("started again within the hour of its last ask, the asking install doesn't ask at its start", since > 0 && (await lastAsked(row?.install)) === since);
  await restartApp({ later: true });
  check("started again more than an hour after, it asks when it starts", !!(await askedAgain(row?.install, since)));
  check("and no longer shows a newer version", !!(await until(async () => !(await updateOf())?.newest, 30_000)));
  await page.goto(APP, { waitUntil: "domcontentloaded" });
  await sleep(3000);
  check("the top bar has no Update available then", (await page.locator('[data-testid="update-button"]:visible').count()) === 0);

  await json(`${HOST}/api/admin/site/updates`, { method: "PATCH", headers: { "Content-Type": "application/json", cookie, Origin: HOST }, body: JSON.stringify({ tell: true }) });
  signedBy(stranger);
  // The answering Fuobe reads its files again within half a minute.
  await until(async () => (await json(`${HOST}/api/v1/site?v=${own}&install=e2e-install-0002`)).body?.newest?.signature === stranger.sign(RELEASE), 60_000, 2000);
  await restartApp({ fresh: true });
  await until(async () => ((await installs())?.total ?? 0) >= 4, 90_000);
  await sleep(1500);
  check("a release signed by a key the install doesn't trust is not believed", !(await updateOf())?.newest);

  signedBy(working);
  await until(async () => (await json(`${HOST}/api/v1/site?v=${own}&install=e2e-install-0003`)).body?.newest?.signature === working.sign(RELEASE), 60_000, 2000);
  await restartApp({ later: true });
  check("signed by the trusted key again, it is believed again", (await until(async () => (await updateOf())?.newest, 120_000))?.version === NEWER);
  const rest = fs.readFileSync(path.join(data, "e2e-app.log"), "utf8") + fs.readFileSync(path.join(data, "e2e-host.log"), "utf8");
  check("neither server wrote a key or a signature to its log", ![working, spare, stranger].some((k) => rest.includes(k.key) || rest.includes(k.sign(RELEASE))));
} catch (e) {
  check(`the run reached its end (${e?.message ?? e})`, false);
} finally {
  await browser?.close().catch(() => {});
  stopAll();
}

console.log(failures.length ? `\n${failures.length} failed:\n${failures.map((f) => `  - ${f}`).join("\n")}` : "\nAll checks passed.");
process.exit(failures.length ? 1 : 0);
