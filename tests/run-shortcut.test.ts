import { describe, expect, it } from "vitest";
import { isRunShortcut, RUN_SHORTCUT_OFF } from "@/lib/keys";

const key = (over: Partial<KeyboardEvent>) => ({ key: "Enter", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, repeat: false, ...over });

describe("the tools' Run shortcut", () => {
  it("is Ctrl+Enter or ⌘Enter, nothing else", () => {
    expect(isRunShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isRunShortcut(key({ metaKey: true }))).toBe(true);
    expect(isRunShortcut(key({}))).toBe(false);
    expect(isRunShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isRunShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isRunShortcut(key({ ctrlKey: true, key: "k" }))).toBe(false);
  });

  it("waits while typing is being composed and doesn't repeat when held", () => {
    expect(isRunShortcut(key({ ctrlKey: true, isComposing: true }))).toBe(false);
    expect(isRunShortcut(key({ ctrlKey: true, repeat: true }))).toBe(false);
  });

  it("stays quiet in dialogs, menus and where keys are kept", () => {
    for (const s of ["[data-hotkeys-off]", '[role="dialog"]', '[role="menu"]']) expect(RUN_SHORTCUT_OFF).toContain(s);
  });
});
