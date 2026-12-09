import { describe, expect, it } from "vitest";
import {
  canon,
  compareVersions,
  isKey,
  isVersion,
  keysStatement,
  keysText,
  newKeyPair,
  nextVersion,
  parseKeyChanges,
  parseKeys,
  parseRelease,
  privateKeyOf,
  publicKeyOf,
  RELEASE_FIELDS,
  releaseProblems,
  releaseText,
  signText,
  textSha256,
  trustedAfter,
  verifyRelease,
  verifyText,
} from "../scripts/lib/release.mjs";

/** Every key here is made for the test and kept in memory only. */
const pair = () => {
  const p = newKeyPair();
  return { ...p, sign: (text: string) => signText(text, privateKeyOf(p.secret)) };
};

const RELEASE = {
  version: "0.2.0",
  commit: "a".repeat(40),
  date: "2026-01-31T09:00:00Z",
  node: "22.0.0",
  pnpm: "10.34.9",
  database: false,
  notes: ["Sign in from your own Fuobe.", "Your library on every device.", "One press to update."],
  minFrom: "0.1.0",
  packageSha256: "b".repeat(64),
};

describe("a release's text", () => {
  it("holds the fields in order, and reads back as it was written", () => {
    const text = releaseText(RELEASE);
    expect(Object.keys(JSON.parse(text))).toEqual([...RELEASE_FIELDS]);
    expect(text.endsWith("}\n")).toBe(true);
    expect(parseRelease(text)).toEqual(RELEASE);
  });

  it("leaves out a field it doesn't know, and is null for a text that isn't a release", () => {
    expect(parseRelease(JSON.stringify({ ...RELEASE, later: { any: "thing" } }))).toEqual(RELEASE);
    for (const bad of ["", "not json", "[]", "null", JSON.stringify({ ...RELEASE, version: "1.2" }), JSON.stringify({ ...RELEASE, commit: "abc" }), JSON.stringify({ ...RELEASE, notes: ["one", "two"] }), "x".repeat(20_000)]) {
      expect(parseRelease(bad), bad.slice(0, 40)).toBeNull();
    }
    expect(parseRelease(42)).toBeNull();
  });

  it("says in plain words what a field needs", () => {
    expect(releaseProblems(RELEASE)).toEqual([]);
    expect(releaseProblems({ ...RELEASE, notes: ["a", "b", "c", "d", "e", "f", "g"] })).toEqual(["What's new is 3 to 6 lines."]);
    expect(releaseProblems({ ...RELEASE, notes: ["a", "b\nc", "d"] })).toEqual(["Each line of what's new is one line of at most 200 characters."]);
    expect(releaseProblems({ ...RELEASE, minFrom: "0.3.0" })).toEqual(["The oldest version that may update to it can't be newer than the release."]);
    expect(releaseProblems({ ...RELEASE, database: "no" })).toEqual(["Whether it changes the database is true or false."]);
    expect(() => releaseText({ ...RELEASE, date: "yesterday" })).toThrow(/The date is a time/);
  });

  it("versions are three numbers, compared number by number", () => {
    expect(["0.1.0", "10.20.30"].every(isVersion)).toBe(true);
    expect(["1.2", "1.2.3.4", "01.2.3", "v1.2.3", "1.2.3-beta", "", 1].some(isVersion)).toBe(false);
    expect(compareVersions("0.2.0", "0.10.0")).toBe(-1);
    expect(compareVersions("1.0.0", "0.99.99")).toBe(1);
    expect(compareVersions("0.2.0", "0.2.0")).toBe(0);
    expect(nextVersion("0.2.9")).toBe("0.2.10");
  });

  it("a text file's fingerprint is the same with either line end", () => {
    expect(textSha256('{\r\n  "a": 1\r\n}\r\n')).toBe(textSha256('{\n  "a": 1\n}\n'));
    expect(canon("a\r\nb\n")).toBe("a\nb\n");
  });
});

describe("the keys file", () => {
  it("reads a name and a key per line, and leaves out notes and lines that aren't a key", () => {
    const a = pair();
    const b = pair();
    const text = `# a note\nworking ${a.key}\n\nspare ${b.key}\r\nworking ${a.key}\nbad notakey\n${b.key}\nthree words ${b.key}\n`;
    expect(parseKeys(text)).toEqual([{ name: "working", key: a.key }, { name: "spare", key: b.key }]);
    expect(parseKeys(keysText(parseKeys(text)))).toEqual(parseKeys(text));
    expect(parseKeys(keysText([]))).toEqual([]);
    expect(parseKeys(undefined)).toEqual([]);
  });

  it("a private key is read from one base64 line or from PEM, and gives its public half", () => {
    const a = pair();
    const key = privateKeyOf(a.secret);
    expect(publicKeyOf(key)).toBe(a.key);
    expect(isKey(a.key)).toBe(true);
    const pem = key.export({ format: "pem", type: "pkcs8" }) as string;
    expect(publicKeyOf(privateKeyOf(`\n${pem}\n`))).toBe(a.key);
    expect(() => privateKeyOf("not a key")).toThrow();
  });
});

describe("a signed release", () => {
  const working = pair();
  const spare = pair();
  const other = pair();
  const trusted = [working.key, spare.key];
  const text = releaseText(RELEASE);

  it("is believed when a trusted key signed it: the working key or the spare", () => {
    expect(verifyRelease({ release: text, signature: working.sign(text) }, trusted)).toEqual(RELEASE);
    expect(verifyRelease({ release: text, signature: spare.sign(text) }, trusted)).toEqual(RELEASE);
    // The signature file ends in a new line.
    expect(verifyRelease({ release: text, signature: `${working.sign(text)}\n` }, trusted)).toEqual(RELEASE);
  });

  it("is ignored with another key, a changed file, no signature, or no trusted key", () => {
    expect(verifyRelease({ release: text, signature: other.sign(text) }, trusted)).toBeNull();
    const changed = text.replace("0.2.0", "0.2.1");
    expect(parseRelease(changed)?.version).toBe("0.2.1");
    expect(verifyRelease({ release: changed, signature: working.sign(text) }, trusted)).toBeNull();
    expect(verifyRelease({ release: text }, trusted)).toBeNull();
    expect(verifyRelease({ release: text, signature: "" }, trusted)).toBeNull();
    expect(verifyRelease({ release: text, signature: "A".repeat(86) + "==" }, trusted)).toBeNull();
    expect(verifyRelease({ release: text, signature: working.sign(text) }, [])).toBeNull();
    expect(verifyRelease(null, trusted)).toBeNull();
    expect(verifyRelease({ release: JSON.parse(text), signature: working.sign(text) }, trusted)).toBeNull();
  });

  it("checks the same after a checkout turned the line ends into CRLF", () => {
    const crlf = text.replace(/\n/g, "\r\n");
    expect(verifyRelease({ release: crlf, signature: working.sign(text) }, trusted)).toEqual(RELEASE);
  });

  it("a signature of a text that isn't a release is not a release", () => {
    expect(verifyRelease({ release: "{}", signature: working.sign("{}") }, trusted)).toBeNull();
    expect(verifyText("{}", working.sign("{}"), trusted)).toBe(true);
  });
});

describe("a new list of trusted keys", () => {
  const working = pair();
  const spare = pair();
  const next = pair();
  const later = pair();
  const stranger = pair();
  const trusted = [working.key, spare.key];
  const text = releaseText(RELEASE);
  /** The working key is replaced: the spare signs the new list. */
  const first = { keys: [next.key, spare.key], signature: spare.sign(keysStatement(1, [next.key, spare.key])) };
  const second = { keys: [later.key, spare.key], signature: next.sign(keysStatement(2, [later.key, spare.key])) };

  it("signed by a trusted key is accepted: a release by the new key is believed", () => {
    expect(trustedAfter(trusted, 0, [first])).toEqual(first.keys);
    expect(verifyRelease({ release: text, signature: next.sign(text), keys: [first] }, trusted)).toEqual(RELEASE);
    // Without the signed change the install has never heard of the new key.
    expect(verifyRelease({ release: text, signature: next.sign(text) }, trusted)).toBeNull();
    // The key that was replaced is no longer believed once the change is read.
    expect(verifyRelease({ release: text, signature: working.sign(text), keys: [first] }, trusted)).toBeNull();
  });

  it("signed by an unknown key is ignored: the install keeps the keys it had", () => {
    const forged = { keys: [stranger.key], signature: stranger.sign(keysStatement(1, [stranger.key])) };
    expect(trustedAfter(trusted, 0, [forged])).toEqual(trusted);
    expect(verifyRelease({ release: text, signature: stranger.sign(text), keys: [forged] }, trusted)).toBeNull();
    expect(verifyRelease({ release: text, signature: working.sign(text), keys: [forged] }, trusted)).toEqual(RELEASE);
  });

  it("an install that missed several changes follows them in order", () => {
    expect(trustedAfter(trusted, 0, [first, second])).toEqual(second.keys);
    expect(verifyRelease({ release: text, signature: later.sign(text), keys: [first, second] }, trusted)).toEqual(RELEASE);
    // An install that already holds the first change starts from the second.
    expect(verifyRelease({ release: text, signature: later.sign(text), keys: [first, second] }, first.keys, 1)).toEqual(RELEASE);
    expect(verifyRelease({ release: text, signature: later.sign(text), keys: [first, second] }, second.keys, 2)).toEqual(RELEASE);
  });

  it("an earlier change can't be played again to bring a replaced key back", () => {
    // The install holds both changes (it trusts later + spare). An answer with only the first, older change must not
    // make it trust `next` again.
    expect(trustedAfter(second.keys, 2, [first])).toEqual(second.keys);
    expect(verifyRelease({ release: text, signature: next.sign(text), keys: [first] }, second.keys, 2)).toBeNull();
    // A change signed for one place doesn't count at another.
    const moved = { keys: first.keys, signature: first.signature };
    expect(trustedAfter(second.keys, 2, [first, second, moved])).toEqual(second.keys);
  });

  it("a list that isn't one makes the answer unreadable", () => {
    expect(parseKeyChanges(undefined)).toEqual([]);
    expect(parseKeyChanges("x")).toBeNull();
    expect(parseKeyChanges([{ keys: [], signature: first.signature }])).toBeNull();
    expect(parseKeyChanges([{ keys: ["short"], signature: first.signature }])).toBeNull();
    expect(parseKeyChanges([{ keys: first.keys, signature: "nope" }])).toBeNull();
    expect(parseKeyChanges(Array.from({ length: 40 }, () => first))).toBeNull();
    expect(verifyRelease({ release: text, signature: working.sign(text), keys: "x" }, trusted)).toBeNull();
  });
});
