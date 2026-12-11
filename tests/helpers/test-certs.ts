/**
 * Certificates for tests, made at run time with node:crypto only (no openssl, no files kept): a certificate authority
 * of the test's own, server certificates it signs for the names a test gives, and client certificates. P-256 keys, valid
 * from a day ago to a day from now (a client certificate: until when a test says). Nothing here is ever trusted outside the test that made it: a client trusts it only when the test hands
 * it the authority's certificate (`ca`).
 */
import crypto from "node:crypto";

export interface TestCert {
  /** PEM. */
  cert: string;
  /** PEM (PKCS #8). */
  key: string;
  /** The key pair, to sign other certificates (an authority's). */
  keys: crypto.KeyPairKeyObjectResult;
  /** The certificate's subject, DER (its issuer name for the certificates it signs). */
  subject: Buffer;
  /** Its subject key identifier. */
  keyId: Buffer;
}

// DER, the little of it a certificate needs.
const len = (n: number) => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...parts: Buffer[]) => tlv(0x30, ...parts);
const set = (...parts: Buffer[]) => tlv(0x31, ...parts);
/** A non-negative INTEGER in DER's one shortest form: no leading zero byte, unless the next byte's high bit is set. */
const integer = (bytes: Buffer) => {
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  const b = bytes.subarray(i);
  return tlv(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
};
/** A certificate's serial: 12 random bytes, positive (high bit clear) and with a first byte that isn't zero. */
const serial = () => {
  const s = crypto.randomBytes(12);
  s[0] = (s[0] & 0x7f) | 0x01;
  return s;
};
const oid = (text: string) => {
  const [a, b, ...rest] = text.split(".").map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
};
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, "utf8"));
const utcTime = (d: Date) => tlv(0x17, Buffer.from(`${d.toISOString().slice(2, 19).replace(/[-T:]/g, "")}Z`, "ascii"));
const bits = (bytes: Buffer, unused = 0) => tlv(0x03, Buffer.from([unused]), bytes);
const octets = (bytes: Buffer) => tlv(0x04, bytes);
const explicit = (n: number, ...parts: Buffer[]) => tlv(0xa0 + n, ...parts);
const TRUE = Buffer.from([0x01, 0x01, 0xff]);

const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));
const nameOf = (cn: string) => seq(set(seq(oid("2.5.4.3"), utf8(cn))));
const extension = (id: string, critical: boolean, value: Buffer) => seq(oid(id), ...(critical ? [TRUE] : []), octets(value));

function certificate(o: { subject: Buffer; issuer: Buffer; keys: crypto.KeyPairKeyObjectResult; signer: crypto.KeyObject; extensions: Buffer[]; until?: number }): string {
  const now = Date.now();
  const until = o.until ?? now + 86_400_000;
  const spki = o.keys.publicKey.export({ type: "spki", format: "der" });
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))),
    integer(serial()),
    ECDSA_SHA256,
    o.issuer,
    seq(utcTime(new Date(Math.min(now, until) - 86_400_000)), utcTime(new Date(until))),
    o.subject,
    spki,
    explicit(3, seq(...o.extensions)),
  );
  const signature = crypto.sign("sha256", tbs, o.signer);
  const der = seq(tbs, ECDSA_SHA256, bits(signature));
  const b64 = der.toString("base64").replace(/(.{64})/g, "$1\n");
  return `-----BEGIN CERTIFICATE-----\n${b64.replace(/\n$/, "")}\n-----END CERTIFICATE-----\n`;
}

const newKeys = () => crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const keyIdOf = (keys: crypto.KeyPairKeyObjectResult) => crypto.createHash("sha1").update(keys.publicKey.export({ type: "spki", format: "der" }).subarray(-65)).digest();
const keyPem = (keys: crypto.KeyPairKeyObjectResult) => keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

/** A certificate authority of the test's own (self-signed, CA:TRUE, signs certificates only). */
export function testAuthority(name = "Fuobe Test CA"): TestCert {
  const keys = newKeys();
  const subject = nameOf(name);
  const keyId = keyIdOf(keys);
  const cert = certificate({
    subject,
    issuer: subject,
    keys,
    signer: keys.privateKey,
    extensions: [extension("2.5.29.19", true, seq(TRUE)), extension("2.5.29.15", true, bits(Buffer.from([0x06]), 1)), extension("2.5.29.14", false, octets(keyId))],
  });
  return { cert, key: keyPem(keys), keys, subject, keyId };
}

/** A server certificate for `names` (DNS names), signed by `ca`. */
export function testServerCert(ca: TestCert, names: string[]): TestCert {
  const keys = newKeys();
  const subject = nameOf(names[0]);
  const keyId = keyIdOf(keys);
  const san = seq(...names.map((n) => tlv(0x82, Buffer.from(n, "ascii"))));
  const cert = certificate({
    subject,
    issuer: ca.subject,
    keys,
    signer: ca.keys.privateKey,
    extensions: [
      extension("2.5.29.19", true, seq()),
      extension("2.5.29.15", true, bits(Buffer.from([0x80]), 7)),
      extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1"))),
      extension("2.5.29.17", false, san),
      extension("2.5.29.14", false, octets(keyId)),
      extension("2.5.29.35", false, seq(tlv(0x80, ca.keyId))),
    ],
  });
  return { cert, key: keyPem(keys), keys, subject, keyId };
}

/** A client's certificate (for a TLS client a server asks for one), named `name`, signed by `ca`. */
export function testClientCert(ca: TestCert, name: string, o: { until?: number } = {}): TestCert {
  const keys = newKeys();
  const subject = nameOf(name);
  const keyId = keyIdOf(keys);
  const cert = certificate({
    subject,
    issuer: ca.subject,
    keys,
    signer: ca.keys.privateKey,
    until: o.until,
    extensions: [
      extension("2.5.29.19", true, seq()),
      extension("2.5.29.15", true, bits(Buffer.from([0x80]), 7)),
      extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.2"))),
      extension("2.5.29.14", false, octets(keyId)),
      extension("2.5.29.35", false, seq(tlv(0x80, ca.keyId))),
    ],
  });
  return { cert, key: keyPem(keys), keys, subject, keyId };
}
