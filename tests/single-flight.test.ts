import { describe, expect, it, vi } from "vitest";
import { singleFlight } from "@/lib/single-flight";

// One press, one run: a second call while the first is pending shares it; after it settles a call runs again.

const deferred = () => {
  let resolve!: (v: string) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<string>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};

describe("singleFlight", () => {
  it("runs once for two calls while the first is pending", async () => {
    const d = deferred();
    const fn = vi.fn(() => d.promise);
    const run = singleFlight(fn);
    const a = run();
    const b = run();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(b).toBe(a);
    d.resolve("done");
    await expect(a).resolves.toBe("done");
  });

  it("runs again once the last call has settled", async () => {
    const fn = vi.fn(async (n: number) => n * 2);
    const run = singleFlight(fn);
    await expect(run(1)).resolves.toBe(2);
    await expect(run(2)).resolves.toBe(4);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("runs again after a failure, and the failure reaches the caller", async () => {
    const d = deferred();
    const fn = vi.fn().mockReturnValueOnce(d.promise).mockResolvedValueOnce("second");
    const run = singleFlight(fn as () => Promise<string>);
    const a = run();
    d.reject(new Error("no"));
    await expect(a).rejects.toThrow("no");
    await expect(run()).resolves.toBe("second");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("turns a throw into a rejected promise and clears", async () => {
    let calls = 0;
    const run = singleFlight(() => {
      calls += 1;
      if (calls === 1) throw new Error("sync");
      return "ok";
    });
    await expect(run()).rejects.toThrow("sync");
    await expect(run()).resolves.toBe("ok");
  });
});
