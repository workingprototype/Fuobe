import { describe, expect, it } from "vitest";
import { toast } from "sonner";
import { ERROR_TOAST_MS } from "@/components/ui/sonner";

const durationOf = (id: string | number) => (toast.getHistory().find((t) => t.id === id) as { duration?: number } | undefined)?.duration;

describe("toasts", () => {
  it("keep an error on screen longer, unless it sets its own time", () => {
    expect(ERROR_TOAST_MS).toBe(8000);
    expect(durationOf(toast.error("Couldn't save"))).toBe(ERROR_TOAST_MS);
    expect(durationOf(toast.error("Couldn't save", { duration: 2000 }))).toBe(2000);
    // Others keep the usual time (the Toaster's default).
    expect(durationOf(toast.success("Saved"))).toBeUndefined();
  });

  it("are wrapped once, however often the module loads", async () => {
    const before = toast.error;
    await import("@/components/ui/sonner");
    expect(toast.error).toBe(before);
  });
});
