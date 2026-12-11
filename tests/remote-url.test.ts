import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "./helpers/temp-dir";

/**
 * The address of the linked Fuobe (FUOBE_REMOTE_URL) and this install's id. The address is an origin or nothing: unset
 * it is the default on an install that runs for use and nothing on one being worked on, empty it is off, and an
 * address that is this install's own is off too, since an install never links to itself. An install others run on
 * links to none.
 */

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
// One test loads several route modules at once: slow on a busy machine, never stuck.
vi.setConfig({ testTimeout: 60_000 });

const dir = tempDir("fuobe-remote-url-");
process.env.FUOBE_DATA_DIR = dir;

const { REMOTE_URL_DEFAULT, ownAddress, remoteUrl, remoteUrlFor, remoteUrlSetting, remoteUrlWritten } = await import("@/server/remote-url");
const { installId } = await import("@/server/install-id");

const KEYS = ["FUOBE_REMOTE_URL", "FUOBE_ALLOWED_ORIGINS", "FUOBE_SELF_ADDRESSES", "PORT", "FUOBE_PASSWORD", "FUOBE_PUBLIC_SIGNUP", "FUOBE_HOSTED_RUNS", "FUOBE_ACCOUNT_APPS"] as const;
const before: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of KEYS) {
    before[k] = process.env[k];
    delete process.env[k];
  }
  globalThis.__fuobeSelfAddresses = undefined;
});
afterEach(() => {
  vi.unstubAllEnvs();
  globalThis.__fuobeSelfAddresses = undefined;
  for (const k of KEYS) {
    if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  }
});

const at = (host: string, forwarded?: string) => new Request(`http://${host}/api/status`, { headers: { host, ...(forwarded && { "x-forwarded-host": forwarded }) } });

describe("FUOBE_REMOTE_URL", () => {
  it("is https://fuobe.com when it isn't set, on an install that runs for use", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(REMOTE_URL_DEFAULT).toBe("https://fuobe.com");
    expect(remoteUrlSetting()).toBe("https://fuobe.com");
    expect(remoteUrl()).toBe("https://fuobe.com");
    expect(remoteUrlWritten()).toBe(false);
  });

  it("not set on an install that is being worked on, links to nothing", () => {
    for (const env of ["development", "test"]) {
      vi.stubEnv("NODE_ENV", env);
      expect(remoteUrlSetting(), env).toBeNull();
      expect(remoteUrl(), env).toBeNull();
      expect(remoteUrlFor(at("localhost:3000")), env).toBeNull();
    }
    // An address that was written is linked to wherever the install runs.
    process.env.FUOBE_REMOTE_URL = "https://studio.example.org";
    expect(remoteUrl()).toBe("https://studio.example.org");
    expect(remoteUrlWritten()).toBe(true);
  });

  it("set empty, links to nothing", () => {
    for (const v of ["", "   "]) {
      process.env.FUOBE_REMOTE_URL = v;
      expect(remoteUrlSetting()).toBeNull();
      expect(remoteUrl()).toBeNull();
      expect(remoteUrlFor(at("localhost:3000"))).toBeNull();
    }
  });

  it("is kept as an origin: no path, no query, no trailing slash", () => {
    process.env.FUOBE_REMOTE_URL = " https://Studio.Example.org/some/page?x=1 ";
    expect(remoteUrl()).toBe("https://studio.example.org");
    process.env.FUOBE_REMOTE_URL = "https://studio.example.org:8443/";
    expect(remoteUrl()).toBe("https://studio.example.org:8443");
  });

  it("takes plain http only on this computer or a private network", () => {
    for (const ok of ["http://localhost:3441", "http://127.0.0.1:3441", "http://192.168.1.20:3000", "http://studio.lan"]) {
      process.env.FUOBE_REMOTE_URL = ok;
      expect(remoteUrl(), ok).toBe(new URL(ok).origin);
    }
    process.env.FUOBE_REMOTE_URL = "http://studio.example.org";
    expect(remoteUrl()).toBeNull();
  });

  it("links to nothing when it isn't an address a call can go to", () => {
    for (const bad of ["studio.example", "ftp://studio.example", "https://user:secret@studio.example", "javascript:alert(1)", "https://", `https://${"a".repeat(400)}.example`]) {
      process.env.FUOBE_REMOTE_URL = bad;
      expect(remoteUrl(), bad).toBeNull();
    }
  });
});

describe("an install others run on links to none", () => {
  it("with its GPUs running for its accounts, or with apps linking to it: whoever asks, whatever address it was reached at", () => {
    for (const [key, value] of [["FUOBE_HOSTED_RUNS", "1"], ["FUOBE_ACCOUNT_APPS", "1"], ["FUOBE_ACCOUNT_APPS", " 1 "]] as const) {
      process.env[key] = value;
      for (const set of [undefined, "https://fuobe.example", "http://localhost:3441"]) {
        if (set === undefined) delete process.env.FUOBE_REMOTE_URL;
        else process.env.FUOBE_REMOTE_URL = set;
        vi.stubEnv("NODE_ENV", "production");
        expect(remoteUrl(), `${key} ${set}`).toBeNull();
        for (const host of ["fuobe.example", "other.fuobe.example", "203.0.113.7", "internal-name:3000", "localhost:3000"]) {
          expect(remoteUrlFor(at(host)), `${key} ${set} ${host}`).toBeNull();
          expect(remoteUrlFor(at("127.0.0.1:3000", host)), `${key} ${set} forwarded ${host}`).toBeNull();
        }
      }
      delete process.env[key];
    }
    // Neither set: the address is linked to.
    process.env.FUOBE_REMOTE_URL = "https://fuobe.example";
    expect(remoteUrlFor(at("other.fuobe.example"))).toBe("https://fuobe.example");
    // (Any other value of the switches is off, as they read it themselves.)
    process.env.FUOBE_HOSTED_RUNS = "0";
    process.env.FUOBE_ACCOUNT_APPS = "0";
    expect(remoteUrl()).toBe("https://fuobe.example");
  });
});

describe("an install never links to itself", () => {
  it("an install whose FUOBE_REMOTE_URL is its own address links to nothing, and is the app it is without the setting", async () => {
    // The install at fuobe.example: its allowed origins name it, its requests come to it.
    process.env.FUOBE_REMOTE_URL = "https://fuobe.example";
    process.env.FUOBE_ALLOWED_ORIGINS = "https://fuobe.example";
    process.env.FUOBE_PUBLIC_SIGNUP = "1";
    expect(remoteUrl()).toBeNull();
    expect(remoteUrlFor(at("fuobe.example"))).toBeNull();

    const called: string[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      called.push(String(input instanceof Request ? input.url : input));
      return real(input, init);
    });
    try {
      const auth = await import("@/server/auth");
      const { remoteTablesExist } = await import("@/server/remote-link");
      const { remoteStatus } = await import("@/server/remote-place");
      const { visitorStatus } = await import("@/server/account-gpu");
      const link = await import("@/app/api/link/route");
      const callback = await import("@/app/api/link/callback/route");
      const status = await import("@/app/api/status/route");
      auth.setPassword("install password");
      const account = auth.createAccount("own-address@example.com", "long enough");
      const cookie = `${auth.SESSION_COOKIE}=${auth.createSession(account.id).value}`;
      const ask = (route: string, init: RequestInit = {}) => new Request(`https://fuobe.example${route}`, { ...init, headers: { host: "fuobe.example", cookie, ...(init.headers as Record<string, string> | undefined) } });

      // Its routes aren't there.
      expect((await link.GET(ask("/api/link"))).status).toBe(404);
      const post = await link.POST(ask("/api/link", { method: "POST", headers: { "content-type": "application/json", origin: "https://fuobe.example" }, body: JSON.stringify({ action: "start", way: "code" }) }));
      expect(post.status).toBe(404);
      expect((await callback.GET(ask("/api/link/callback?state=x&code=y"))).status).toBe(404);
      // The status says nothing of a linked Fuobe: the same fields as with the setting empty.
      const withIt = (await (await status.GET(ask("/api/status"))).json()) as Record<string, unknown>;
      process.env.FUOBE_REMOTE_URL = "";
      const without = (await (await status.GET(ask("/api/status"))).json()) as Record<string, unknown>;
      process.env.FUOBE_REMOTE_URL = "https://fuobe.example";
      expect(withIt).not.toHaveProperty("remote");
      expect(Object.keys(withIt).sort()).toEqual(Object.keys(without).sort());
      expect(Object.keys((withIt.viewer ?? {}) as object).sort()).toEqual(Object.keys((without.viewer ?? {}) as object).sort());
      expect(remoteStatus(ask("/api/status"), { kind: "account", account }, false)).toBeUndefined();
      expect(JSON.stringify((await visitorStatus(account)).viewer)).not.toMatch(/remote|linked/);
      // Nothing is stored for it, and nothing was asked of any address.
      expect(remoteTablesExist()).toBe(false);
      expect(called).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("FUOBE_ALLOWED_ORIGINS names the address: with or without www, a scheme or a port", () => {
    process.env.FUOBE_REMOTE_URL = "https://fuobe.example";
    for (const own of ["fuobe.example", "https://fuobe.example", "www.fuobe.example", "https://other.example, https://www.fuobe.example", "fuobe.example:443"]) {
      process.env.FUOBE_ALLOWED_ORIGINS = own;
      expect(remoteUrl(), own).toBeNull();
    }
    for (const other of ["other.example", "fuobe.example:8443", "http://fuobe.example", "notfuobe.example", "*"]) {
      process.env.FUOBE_ALLOWED_ORIGINS = other;
      expect(remoteUrl(), other).toBe("https://fuobe.example");
    }
  });

  it("the request came to the address: its Host or its X-Forwarded-Host", () => {
    process.env.FUOBE_REMOTE_URL = "https://fuobe.example";
    expect(remoteUrlFor(at("fuobe.example"))).toBeNull();
    expect(remoteUrlFor(at("www.fuobe.example"))).toBeNull();
    expect(remoteUrlFor(at("127.0.0.1:3000", "fuobe.example"))).toBeNull();
    expect(remoteUrlFor(at("127.0.0.1:3000", "edge.example, fuobe.example"))).toBeNull();
    expect(remoteUrlFor(at("studio.example"))).toBe("https://fuobe.example");
    // Work that no request asked for has no host to go by.
    expect(remoteUrl()).toBe("https://fuobe.example");
    // A host with a port is that port only.
    process.env.FUOBE_REMOTE_URL = "http://localhost:3441";
    expect(remoteUrlFor(at("localhost:3441"))).toBeNull();
    expect(remoteUrlFor(at("localhost:3442"))).toBe("http://localhost:3441");
  });

  it("the address is this machine at this server's own port", () => {
    process.env.PORT = "3441";
    for (const own of ["http://localhost:3441", "http://127.0.0.1:3441", "http://[::1]:3441"]) {
      process.env.FUOBE_REMOTE_URL = own;
      expect(remoteUrl(), own).toBeNull();
    }
    process.env.FUOBE_REMOTE_URL = "http://localhost:3442";
    expect(remoteUrl()).toBe("http://localhost:3442");
    // An address of this machine named in FUOBE_SELF_ADDRESSES.
    process.env.FUOBE_SELF_ADDRESSES = "10.20.30.40";
    process.env.FUOBE_REMOTE_URL = "http://10.20.30.40:3441";
    expect(ownAddress("http://10.20.30.40:3441")).toBe(true);
    expect(remoteUrl()).toBeNull();
    process.env.FUOBE_REMOTE_URL = "http://10.20.30.41:3441";
    expect(remoteUrl()).toBe("http://10.20.30.41:3441");
  });

  it("an IPv6 address of this machine is its own however it is written", () => {
    process.env.PORT = "3441";
    for (const [mine, set] of [
      ["fd00::5", "http://[fd00::5]:3441"],
      ["fd00:0:0:0:0:0:0:5", "http://[fd00::5]:3441"],
      ["FD00:0000:0000:0000:0000:0000:0000:0005", "http://[fd00::5]:3441"],
      ["fd00::5", "http://[fd00:0:0:0:0:0:0:5]:3441"],
      ["2001:db8::1:0:0:1", "http://[2001:db8:0:0:1::1]:3441"],
    ]) {
      globalThis.__fuobeSelfAddresses = undefined;
      process.env.FUOBE_SELF_ADDRESSES = mine;
      process.env.FUOBE_REMOTE_URL = set;
      expect(remoteUrl(), `${mine} ${set}`).toBeNull();
    }
    // Another machine's address, and this machine at another port, are linked to.
    process.env.FUOBE_REMOTE_URL = "http://[fd00::6]:3441";
    expect(remoteUrl()).toBe("http://[fd00::6]:3441");
    process.env.FUOBE_REMOTE_URL = "http://[fd00::5]:3442";
    expect(remoteUrl()).toBe("http://[fd00::5]:3442");
  });

  it("this machine's own host name is its own address, at this server's port", () => {
    const named = vi.spyOn(os, "hostname");
    try {
      process.env.PORT = "3441";
      named.mockReturnValue("Studio-PC");
      // As the machine says it, in any case, under the endings a home network gives it, with a dot at the end or "www.".
      for (const own of ["http://studio-pc:3441", "http://STUDIO-PC:3441", "http://studio-pc.local:3441", "http://studio-pc.lan:3441", "http://studio-pc.:3441", "https://studio-pc.home.arpa:3441"]) {
        process.env.FUOBE_REMOTE_URL = own;
        expect(ownAddress(own), own).toBe(true);
        expect(remoteUrl(), own).toBeNull();
        expect(remoteUrlFor(at("localhost:3441")), own).toBeNull();
      }
      // A machine with a full name: the whole name, and its first part.
      named.mockReturnValue("studio-pc.corp.example");
      for (const own of ["https://studio-pc.corp.example:3441", "http://studio-pc:3441"]) {
        process.env.FUOBE_REMOTE_URL = own;
        expect(remoteUrl(), own).toBeNull();
      }
      // Another machine, a name that only starts the same, and this machine at another port (another Fuobe on it) are linked to.
      named.mockReturnValue("Studio-PC");
      for (const other of ["http://render-pc:3441", "http://studio-pc-2:3441", "https://studio-pc.example.com:3441", "http://studio-pc:3442", "http://studio-pc"]) {
        process.env.FUOBE_REMOTE_URL = other;
        expect(remoteUrl(), other).toBe(new URL(other).origin);
      }
      // A machine that says no name.
      named.mockReturnValue("");
      process.env.FUOBE_REMOTE_URL = "http://studio-pc:3441";
      expect(remoteUrl()).toBe("http://studio-pc:3441");
    } finally {
      named.mockRestore();
    }
  });

  it("another Fuobe's address is linked to, whatever this install's own is", () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.FUOBE_ALLOWED_ORIGINS = "https://studio.example";
    process.env.PORT = "3000";
    expect(remoteUrlFor(at("studio.example"))).toBe("https://fuobe.com");
  });
});

describe("this install's id", () => {
  it("is made once, kept in the data folder, and names nothing", () => {
    const id = installId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(installId()).toBe(id);
    expect(fs.readFileSync(path.join(dir, "install.id"), "utf8").trim()).toBe(id);
    // Read again from the file by a process that starts later.
    globalThis.__fuobeInstallId = undefined;
    expect(installId()).toBe(id);
  });

  it("is made again when its file isn't an id", () => {
    fs.writeFileSync(path.join(dir, "install.id"), "not an id!");
    globalThis.__fuobeInstallId = undefined;
    const id = installId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(fs.readFileSync(path.join(dir, "install.id"), "utf8").trim()).toBe(id);
  });
});
