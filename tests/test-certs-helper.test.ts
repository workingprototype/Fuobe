import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { testAuthority, testClientCert, testServerCert } from "./helpers/test-certs";

/**
 * The test certificate helper (tests/helpers/test-certs.ts): every certificate it makes is one OpenSSL takes. Its serial
 * is a positive DER integer in its shortest form (12 bytes, the high bit clear, no leading zero byte), so no test fails
 * now and then on a certificate OpenSSL refuses.
 */
describe("test certificates", () => {
  it("thousands in a row all parse, each with a 12-byte positive serial", () => {
    const ca = testAuthority();
    const refused: string[] = [];
    const odd: string[] = [];
    for (let i = 0; i < 4000; i++) {
      const c = i % 2 ? testClientCert(ca, `pc-${i}`) : testServerCert(ca, ["studio.test"]);
      try {
        const serial = new crypto.X509Certificate(c.cert).serialNumber;
        if (!/^(0[1-9A-F]|[1-7][0-9A-F])[0-9A-F]{22}$/.test(serial)) odd.push(serial);
      } catch (e) {
        refused.push((e as Error).message);
      }
    }
    expect(refused).toEqual([]);
    expect(odd).toEqual([]);
  });

  it("the authority's own certificate and one that has ended parse too", () => {
    for (let i = 0; i < 200; i++) {
      const ca = testAuthority();
      expect(new crypto.X509Certificate(ca.cert).ca).toBe(true);
      const ended = testClientCert(ca, "pc", { until: Date.now() - 60_000 });
      expect(new Date(new crypto.X509Certificate(ended.cert).validTo).getTime()).toBeLessThan(Date.now());
    }
  });
});
